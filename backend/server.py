"""API local de Sotavento: lanza lbm_cuda.exe y sirve progreso, fuerzas y snapshots.

Arranque:  python backend/server.py
Entorno:   SOTAVENTO_ENGINE (ejecutable), SOTAVENTO_JOBS (carpeta de trabajos),
           SOTAVENTO_PORT (8787).
La API no interpreta el caso ni lee los snapshots: solo guarda ficheros y los sirve.

Va sobre Starlette a pelo (lo que hay debajo de FastAPI) porque el FastAPI instalado
(0.111.0) es incompatible con el Starlette instalado (1.3.1): `FastAPI()` revienta con
`Router.__init__() got an unexpected keyword argument 'on_startup'`.
"""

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
from starlette.responses import FileResponse, JSONResponse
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


def job_dir(job_id: str) -> Path:
    """Carpeta del trabajo; 404 si el id no es uno nuestro o no existe."""
    d = JOBS / job_id
    if not re.fullmatch(r"[0-9a-f]{32}", job_id) or not d.is_dir():
        raise HTTPException(404, "trabajo no encontrado")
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


@asynccontextmanager
async def lifespan(app):
    JOBS.mkdir(parents=True, exist_ok=True)
    # Lo que quedó en "running" es de otra sesión del servidor: su motor ya no existe.
    for d in JOBS.iterdir():
        out = d / "out"
        if (out / "status.json").is_file():
            status = read_status(out)
            if status.get("state") == "running":
                write_status(out, {**status, "state": "failed", "error": "interrumpido"})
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
    return JSONResponse({"ok": True, "engine": ENGINE, "gpu": _gpu})


async def create_job(request):
    global _job_id, _proc
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "el cuerpo no es JSON válido")
    if not isinstance(body, dict):
        raise HTTPException(400, "se esperaba un objeto JSON")
    case, files = body.get("case"), body.get("files") or {}
    if not isinstance(case, str) or not isinstance(files, dict):
        raise HTTPException(400, "se esperaba {'case': texto, 'files': {nombre: base64}}")

    blobs = []
    for name, data in files.items():
        if name in ("", ".", "..") or Path(name).name != name:
            raise HTTPException(400, f"nombre de adjunto no válido: {name}")
        try:
            blob = base64.b64decode(data, validate=True)
        except (ValueError, TypeError):
            raise HTTPException(400, f"el adjunto {name} no es base64 válido")
        if name.endswith(".gz"):
            # Los adjuntos grandes (material y SDF de millones de celdas) viajan comprimidos.
            try:
                blob = gzip.decompress(blob)
            except OSError:
                raise HTTPException(400, f"el adjunto {name} no es gzip válido")
            name = name[:-3]
        blobs.append((name, blob))

    with _lock:
        if _proc is not None and _proc.poll() is None:
            raise HTTPException(409, "ya hay un trabajo en ejecución")
        job_id = uuid.uuid4().hex
        d = JOBS / job_id
        (d / "out").mkdir(parents=True)
        (d / "case.txt").write_text(case, encoding="utf-8", newline="")
        for name, blob in blobs:
            (d / name).write_bytes(blob)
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
            raise HTTPException(503, f"no se pudo lanzar el motor {ENGINE}: {e}")
        _job_id = job_id
    return JSONResponse({"id": job_id})


async def get_job(request):
    job_id = request.path_params["job_id"]
    return JSONResponse({**read_status(job_dir(job_id) / "out"), "id": job_id})


async def get_forces(request):
    f = job_dir(request.path_params["job_id"]) / "out" / "forces.csv"
    if not f.is_file():
        raise HTTPException(404, "fuerzas no disponibles")
    return FileResponse(f, media_type="text/csv")


async def list_snapshots(request):
    out = job_dir(request.path_params["job_id"]) / "out"
    return JSONResponse({"live": (out / "live.bin").is_file(), "final": (out / "final.bin").is_file()})


async def get_snapshot(request):
    name = request.path_params["name"]
    if name not in ("live", "final"):
        raise HTTPException(404, "snapshot no encontrado")
    f = job_dir(request.path_params["job_id"]) / "out" / f"{name}.bin"
    if not f.is_file():
        raise HTTPException(404, "snapshot no disponible")
    return FileResponse(f, media_type="application/octet-stream")


async def delete_job(request):
    global _job_id, _proc
    job_id = request.path_params["job_id"]
    out = job_dir(job_id) / "out"
    with _lock:
        if _job_id == job_id and _proc is not None:
            kill(_proc)
            _proc = None
            _job_id = None
    status = {**read_status(out), "state": "failed", "error": "cancelado"}
    write_status(out, status)
    return JSONResponse({**status, "id": job_id})


routes = [
    Route("/api/health", health),
    Route("/api/jobs", create_job, methods=["POST"]),
    Route("/api/jobs/{job_id}", get_job),
    Route("/api/jobs/{job_id}", delete_job, methods=["DELETE"]),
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
