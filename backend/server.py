"""API local de Sotavento: lanza lbm_cuda.exe y sirve progreso, fuerzas y snapshots.

Arranque:  python backend/server.py
Entorno:   SOTAVENTO_ENGINE (ejecutable), SOTAVENTO_JOBS (carpeta de trabajos),
           SOTAVENTO_PORT (8787).
La API no interpreta el caso ni lee los snapshots: solo guarda ficheros y los sirve.

Va sobre Starlette a pelo (lo que hay debajo de FastAPI) porque el FastAPI instalado
(0.111.0) es incompatible con el Starlette instalado (1.3.1): `FastAPI()` revienta con
`Router.__init__() got an unexpected keyword argument 'on_startup'`.
"""

import asyncio
import base64
import gzip
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
JOBS = Path(os.environ.get("SOTAVENTO_JOBS") or BACKEND / "jobs")
ENGINE = os.environ.get("SOTAVENTO_ENGINE") or str(ROOT / "native" / "build" / "lbm_cuda.exe")
PORT = int(os.environ.get("SOTAVENTO_PORT") or 8787)

STATUS_DEFAULT = {"state": "running", "step": 0, "steps": 0, "error": "", "mlups": 0.0}

_lock = threading.Lock()  # un solo trabajo a la vez: la GPU es una
_job_id: str | None = None  # trabajo en marcha
_proc: subprocess.Popen | None = None
_gpu: str | None = None  # nombre de la GPU, se consulta una vez
_GPU_CACHE = {"t": 0.0, "free": None, "total": None}  # vramFree/vramTotal en bytes, caché de 5 s
ATTACHMENTS = ("material.u8", "sdf.f32", "init.f32")
_monitor: threading.Thread | None = None  # vigila que el motor termine y limpia adjuntos


def job_dir(job_id: str) -> Path:
    """Carpeta del trabajo; 404 si el id no es uno nuestro o no existe."""
    d = JOBS / job_id
    if not re.fullmatch(r"[0-9a-f]{32}", job_id) or not d.is_dir():
        raise HTTPException(404, "job not found")
    return d


def read_status(out: Path) -> dict:
    """Lee out/status.json; si falta o el motor lo está reescribiendo, valores por defecto."""
    for _ in range(5):
        try:
            return json.loads((out / "status.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            break
        except (ValueError, OSError):
            time.sleep(0.02)
    return dict(STATUS_DEFAULT)


def write_status(out: Path, status: dict) -> None:
    (out / "status.json").write_text(json.dumps(status), encoding="utf-8")


def kill(proc: subprocess.Popen) -> None:
    """Termina el árbol del motor (un .cmd deja un hijo python vivo)."""
    if proc.poll() is None:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)


def gpu_memory() -> tuple[int | None, int | None]:
    """VRAM libre/total en bytes (nvidia-smi), caché de 5 s; None si falla."""
    now = time.time()
    if now - _GPU_CACHE["t"] < 5:
        return _GPU_CACHE["free"], _GPU_CACHE["total"]
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free,memory.total",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10,
        )
        if out.returncode == 0:
            line = out.stdout.strip().splitlines()[0]
            free, total = (int(x) for x in line.split(","))
            _GPU_CACHE.update(t=now, free=free * 1024 * 1024, total=total * 1024 * 1024)
        else:
            _GPU_CACHE.update(t=now, free=None, total=None)
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        _GPU_CACHE.update(t=now, free=None, total=None)
    return _GPU_CACHE["free"], _GPU_CACHE["total"]


def cleanup_attachments(d: Path) -> None:
    """Borra los adjuntos de un trabajo terminado; conserva case.txt, engine.log y snapshots."""
    for name in ATTACHMENTS:
        try:
            (d / name).unlink()
        except FileNotFoundError:
            pass


def prune_jobs() -> None:
    """Al arrancar y al crear un trabajo: solo se conservan los 3 más recientes (más el en marcha)."""
    dirs = [d for d in JOBS.iterdir() if d.is_dir() and re.fullmatch(r"[0-9a-f]{32}", d.name)]
    dirs.sort(key=lambda d: d.stat().st_mtime, reverse=True)
    keep = set()
    with _lock:
        if _job_id is not None:
            keep.add(_job_id)
    for d in dirs[3:]:
        if d.name in keep:
            continue
        shutil.rmtree(d, ignore_errors=True)


def _monitor_loop() -> None:
    """Espera a que acabe el motor y limpia los adjuntos si el estado es terminal."""
    global _proc, _job_id
    while True:
        with _lock:
            proc = _proc
            job = _job_id
        if proc is None:
            time.sleep(0.2)
            continue
        proc.wait()
        with _lock:
            still_current = _proc is proc and _job_id == job
        if still_current and job is not None:
            status = read_status(JOBS / job / "out")
            if status.get("state") in ("done", "failed"):
                cleanup_attachments(JOBS / job)
        with _lock:
            if _proc is proc:
                _proc = None
                _job_id = None


@asynccontextmanager
async def lifespan(app):
    JOBS.mkdir(parents=True, exist_ok=True)
    prune_jobs()
    # Lo que quedó en "running" es de otra sesión del servidor: su motor ya no existe.
    for d in JOBS.iterdir():
        out = d / "out"
        if (out / "status.json").is_file():
            status = read_status(out)
            if status.get("state") == "running":
                write_status(out, {**status, "state": "failed", "error": "interrupted"})
    global _monitor
    _monitor = threading.Thread(target=_monitor_loop, daemon=True)
    _monitor.start()
    yield
    if _proc is not None:
        kill(_proc)


async def http_exception(request, exc):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)


async def health(request):
    global _gpu
    if _gpu is None:
        gpu_file = BACKEND / "gpu.txt"
        if gpu_file.is_file():
            _gpu = gpu_file.read_text(encoding="utf-8").strip()
        else:
            # El motor sabe el nombre de la GPU; se le pregunta una sola vez.
            try:
                _gpu = subprocess.run([ENGINE, "--gpu"], capture_output=True, text=True, timeout=30).stdout.strip()
            except (OSError, subprocess.SubprocessError):
                _gpu = ""
    vram_free, vram_total = gpu_memory()
    return JSONResponse({"ok": True, "engine": ENGINE, "gpu": _gpu,
                         "vramFree": vram_free, "vramTotal": vram_total})


async def create_job(request):
    """POST /api/jobs con {"case": "<texto>"} crea el trabajo y escribe case.txt sin lanzar el motor.
    El camino antiguo (con "files" en base64) se mantiene: crea, escribe adjuntos y arranca el motor."""
    global _job_id, _proc
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "no valid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(400, "expected a JSON object")
    case = body.get("case")
    files = body.get("files") or {}
    if not isinstance(case, str) or not isinstance(files, dict):
        raise HTTPException(400, "expected {'case': text[, 'files': {name: base64}]}")

    blobs = []
    for name, data in files.items():
        if name in ("", ".", "..") or Path(name).name != name:
            raise HTTPException(400, f"invalid attachment name: {name}")
        try:
            blob = base64.b64decode(data, validate=True)
        except (ValueError, TypeError):
            raise HTTPException(400, f"attachment {name} is not valid base64")
        if name.endswith(".gz"):
            try:
                blob = gzip.decompress(blob)
            except OSError:
                raise HTTPException(400, f"attachment {name} is not valid gzip")
            name = name[:-3]
        blobs.append((name, blob))

    with _lock:
        if _proc is not None and _proc.poll() is None:
            raise HTTPException(409, "a job is already running")
        job_id = uuid.uuid4().hex
        d = JOBS / job_id
        (d / "out").mkdir(parents=True)
        (d / "case.txt").write_text(case, encoding="utf-8", newline="")
        for name, blob in blobs:
            (d / name).write_bytes(blob)
        started = False
        if blobs:
            # Camino antiguo: los adjuntos viajan ya en el cuerpo, así que se arranca el motor ahora.
            try:
                with open(d / "engine.log", "wb") as log:
                    _proc = subprocess.Popen(
                        [ENGINE, "--case", str(d / "case.txt"), "--out", str(d / "out")],
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                    )
            except OSError as e:
                shutil.rmtree(d, ignore_errors=True)
                raise HTTPException(503, f"could not launch the engine {ENGINE}: {e}")
            _job_id = job_id
            started = True
    prune_jobs()
    return JSONResponse({"id": job_id})


async def put_file(request):
    """PUT /api/jobs/{id}/files/{name}: escribe los bytes en crudo a disco en streaming."""
    job_id = request.path_params["job_id"]
    name = request.path_params["name"]
    if name not in ATTACHMENTS:
        raise HTTPException(400, f"attachment not allowed: {name}")
    d = job_dir(job_id)
    max_size = 4 * 1024 ** 3  # 4 GB
    total = 0
    with open(d / name, "wb") as f:
        async for chunk in request.stream():
            total += len(chunk)
            if total > max_size:
                raise HTTPException(400, f"attachment too large: {name}")
            f.write(chunk)
    return JSONResponse({"ok": True})


async def start_job(request):
    """POST /api/jobs/{id}/start: lanza el motor (409 si otro está en marcha)."""
    global _job_id, _proc
    job_id = request.path_params["job_id"]
    d = job_dir(job_id)
    if not (d / "case.txt").is_file():
        raise HTTPException(400, "missing case.txt")
    if not (d / "material.u8").is_file():
        raise HTTPException(400, "missing material.u8")
    with _lock:
        if _proc is not None and _proc.poll() is None:
            raise HTTPException(409, "a job is already running")
        try:
            with open(d / "engine.log", "wb") as log:
                _proc = subprocess.Popen(
                    [ENGINE, "--case", str(d / "case.txt"), "--out", str(d / "out")],
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
        except OSError as e:
            raise HTTPException(503, f"could not launch the engine {ENGINE}: {e}")
        _job_id = job_id
    return JSONResponse({"id": job_id})


async def get_job(request):
    job_id = request.path_params["job_id"]
    return JSONResponse({**read_status(job_dir(job_id) / "out"), "id": job_id})


async def get_forces(request):
    f = job_dir(request.path_params["job_id"]) / "out" / "forces.csv"
    if not f.is_file():
        raise HTTPException(404, "forces not available")
    # Se lee de una vez: servirlo en streaming mientras el motor lo amplía daría Content-Length corto.
    try:
        body = f.read_bytes()
    except OSError:
        raise HTTPException(503, "forces are being written")
    return Response(body, media_type="text/csv", headers={"Cache-Control": "no-store"})


async def list_snapshots(request):
    out = job_dir(request.path_params["job_id"]) / "out"
    return JSONResponse({"live": (out / "live.bin").is_file(), "final": (out / "final.bin").is_file()})


async def get_snapshot(request):
    name = request.path_params["name"]
    if name not in ("live", "final"):
        raise HTTPException(404, "snapshot not found")
    f = job_dir(request.path_params["job_id"]) / "out" / f"{name}.bin"
    # El motor escribe el snapshot en un temporal y lo renombra: el fichero destino siempre está
    # completo, pero el renombrado en Windows puede bloquearlo un instante. Se lee en memoria y se
    # reintenta ese bloqueo; servirlo en streaming mientras cambia daría un Content-Length falso.
    for _ in range(50):
        try:
            body = f.read_bytes()
            break
        except FileNotFoundError:
            raise HTTPException(404, "snapshot not available")
        except PermissionError:
            await asyncio.sleep(0.01)
    else:
        raise HTTPException(503, "snapshot is being replaced")
    return Response(body, media_type="application/octet-stream", headers={"Cache-Control": "no-store"})


async def delete_job(request):
    global _job_id, _proc
    job_id = request.path_params["job_id"]
    out = job_dir(job_id) / "out"
    with _lock:
        if _job_id == job_id and _proc is not None:
            kill(_proc)
            _proc = None
            _job_id = None
    status = {**read_status(out), "state": "failed", "error": "cancelled"}
    write_status(out, status)
    cleanup_attachments(job_dir(job_id))
    return JSONResponse({**status, "id": job_id})


routes = [
    Route("/api/health", health),
    Route("/api/jobs", create_job, methods=["POST"]),
    Route("/api/jobs/{job_id}", get_job),
    Route("/api/jobs/{job_id}", delete_job, methods=["DELETE"]),
    Route("/api/jobs/{job_id}/files/{name}", put_file, methods=["PUT"]),
    Route("/api/jobs/{job_id}/start", start_job, methods=["POST"]),
    Route("/api/jobs/{job_id}/forces", get_forces),
    Route("/api/jobs/{job_id}/snapshots", list_snapshots),
    Route("/api/jobs/{job_id}/snapshots/{name}", get_snapshot),
]

# El catálogo se sirve tal cual (índice y modelos); después, el build del frontend en la raíz.
CATALOG = ROOT / "catalog"
if CATALOG.is_dir():
    routes.append(Mount("/catalog", app=StaticFiles(directory=CATALOG)))
DIST = ROOT / "web" / "dist"
if DIST.is_dir():
    routes.append(Mount("/", app=StaticFiles(directory=DIST, html=True)))

app = Starlette(
    routes=routes,
    middleware=[
        Middleware(
            CORSMiddleware,
            allow_origin_regex=r"^http://(localhost|127\.0\.0\.1):\d+$",
            allow_methods=["*"],
            allow_headers=["*"],
        )
    ],
    exception_handlers={HTTPException: http_exception},
    lifespan=lifespan,
)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT)
