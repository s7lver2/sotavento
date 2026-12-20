"""Prueba de la API con el motor falso. Solo urllib: sin dependencias nuevas.

Uso:  python backend/tests/test_api.py
"""

import base64
import gzip
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

TESTS = Path(__file__).resolve().parent
BACKEND = TESTS.parent
ROOT = BACKEND.parent
ENGINE = TESTS / "fake_engine.cmd"

NX, NY, NZ, STEPS, EVERY = 8, 6, 4, 20, 2
CASE = f"""# caso de prueba
nx {NX}
ny {NY}
nz {NZ}
mode tunnel
tau 0.6
u_in 0.05
sponge_cells 4
sponge_sigma 0.01
wall_mode bounce
steps {STEPS}
snapshot_every {EVERY}
live_downsample 1
material material.u8
end
"""

failures: list[str] = []


def check(name: str, ok: bool, detail: object = "") -> bool:
    print(("OK   " if ok else "FAIL ") + name + (f"\n     {detail}" if not ok and detail else ""))
    if not ok:
        failures.append(name)
    return ok


def request(method: str, url: str, body: object = None, headers: dict | None = None):
    """Devuelve (status, cabeceras, datos)."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def request_raw(method: str, url: str, data: bytes):
    """Envía bytes crudos (sin JSON). Devuelve (status, cabeceras, datos)."""
    req = urllib.request.Request(url, data=data, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def engine_pids() -> list[int]:
    """PIDs de procesos con fake_engine.py en la línea de comandos (menos el propio powershell)."""
    out = subprocess.run(
        [
            "powershell",
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*fake_engine.py*'"
            " -and $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }",
        ],
        capture_output=True,
        text=True,
    )
    if out.returncode != 0:
        raise RuntimeError(f"no se pudo listar procesos: {out.stderr.strip()}")
    return [int(x) for x in out.stdout.split()]


def check_snapshot(base: str, job: str, name: str, step: int) -> None:
    status, headers, body = request("GET", f"{base}/api/jobs/{job}/snapshots/{name}")
    magic, version, nx, ny, nz, snap_step = struct.unpack("<4s5I", body[:24])
    ok = (
        status == 200
        and "application/octet-stream" in headers.get("content-type", "")
        and magic == b"STVN"
        and version == 1
        and (nx, ny, nz) == (NX, NY, NZ)
        and snap_step == step
        and len(body) == 24 + 16 * nx * ny * nz
    )
    check(
        f"snapshot {name}: magic, versión, dimensiones y tamaño",
        ok,
        f"status={status} magic={magic!r} v={version} {nx}x{ny}x{nz} step={snap_step} bytes={len(body)}",
    )


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="sotavento_test_"))
    jobs = tmp / "jobs"
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = {
        **os.environ,
        "SOTAVENTO_ENGINE": str(ENGINE),
        "SOTAVENTO_JOBS": str(jobs),
        "SOTAVENTO_PORT": str(port),
    }
    with open(tmp / "server.log", "wb") as log:
        server = subprocess.Popen(
            [sys.executable, str(BACKEND / "server.py")],
            cwd=ROOT,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
    try:
        # --- arranque y health ---
        health = None
        for _ in range(100):
            if server.poll() is not None:  # el servidor ha muerto: no esperes más
                break
            try:
                status, _, body = request("GET", f"{base}/api/health")
                health = json.loads(body)
                break
            except OSError:  # URLError incluido: aún no escucha
                time.sleep(0.2)
        if not check("el servidor arranca y responde /api/health", health is not None):
            print((tmp / "server.log").read_text(encoding="utf-8", errors="replace"))
            return 1
        check(
            "health: ok, engine y gpu",
            status == 200
            and health["ok"] is True
            and health["engine"] == str(ENGINE)
            and isinstance(health["gpu"], str)
            and "vramFree" in health
            and "vramTotal" in health,
            health,
        )

        status, headers, _ = request(
            "OPTIONS",
            f"{base}/api/jobs",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
            },
        )
        check(
            "CORS para http://localhost:5173",
            headers.get("access-control-allow-origin") == "http://localhost:5173",
            headers,
        )

        if (ROOT / "web" / "dist" / "index.html").is_file():
            status, _, _ = request("GET", f"{base}/")
            check("sirve web/dist en /", status == 200, status)

        # --- trabajo completo ---
        material = bytes(NX * NY * NZ)
        status, _, body = request(
            "POST",
            f"{base}/api/jobs",
            {"case": CASE, "files": {"material.u8": base64.b64encode(material).decode()}},
        )
        job = json.loads(body).get("id", "")
        check("POST /api/jobs crea el trabajo", status == 200 and len(job) == 32, body)
        check(
            "case.txt y adjunto guardados",
            (jobs / job / "case.txt").read_text(encoding="utf-8") == CASE
            and (jobs / job / "material.u8").read_bytes() == material,
        )

        status, _, body = request("POST", f"{base}/api/jobs", {"case": CASE})
        check("segundo POST con un trabajo en marcha -> 409", status == 409, body)

        state = {}
        deadline = time.time() + 60
        while time.time() < deadline:
            status, _, body = request("GET", f"{base}/api/jobs/{job}")
            state = json.loads(body)
            if state.get("state") != "running":
                break
            time.sleep(0.2)
        check(
            f"el trabajo llega a done (step {STEPS})",
            state.get("state") == "done" and state.get("step") == STEPS and state.get("id") == job,
            state,
        )

        status, headers, body = request("GET", f"{base}/api/jobs/{job}/forces")
        rows = body.decode().splitlines()
        check(
            "forces.csv: cabecera y una fila por intervalo",
            status == 200
            and "text/csv" in headers.get("content-type", "")
            and rows[0] == "step,fx,fy,fz"
            and len(rows) == 1 + STEPS // EVERY,
            rows,
        )

        status, _, body = request("GET", f"{base}/api/jobs/{job}/snapshots")
        check("snapshots disponibles", json.loads(body) == {"live": True, "final": True}, body)
        check_snapshot(base, job, "live", STEPS)
        check_snapshot(base, job, "final", STEPS)

        status, _, _ = request("GET", f"{base}/api/jobs/{'0' * 32}")
        check("trabajo inexistente -> 404", status == 404, status)

        # --- camino nuevo: POST case, PUT adjunto crudo, POST start ---
        material3 = bytes(NX * NY * NZ)
        status, _, body = request("POST", f"{base}/api/jobs", {"case": CASE})
        job3 = json.loads(body).get("id", "")
        check("POST solo case crea trabajo (sin motor)", status == 200 and len(job3) == 32, body)
        check(
            "solo case.txt existe, ningún adjunto",
            (jobs / job3 / "case.txt").is_file()
            and not (jobs / job3 / "material.u8").exists(),
        )
        status, _, _ = request_raw("PUT", f"{base}/api/jobs/{job3}/files/material.u8", material3)
        check("PUT material.u8 en crudo -> 200", status == 200, status)
        check("material.u8 escrito igual", (jobs / job3 / "material.u8").read_bytes() == material3)
        status, _, _ = request_raw("PUT", f"{base}/api/jobs/{job3}/files/evil.txt", b"x")
        check("PUT nombre no permitido -> 400", status == 400, status)
        status, _, body = request("POST", f"{base}/api/jobs/{job3}/start")
        check("POST start arranca el motor", status == 200, body)
        deadline = time.time() + 60
        state3 = {}
        while time.time() < deadline:
            status, _, body = request("GET", f"{base}/api/jobs/{job3}")
            state3 = json.loads(body)
            if state3.get("state") != "running":
                break
            time.sleep(0.2)
        check(
            "trabajo nuevo llega a done",
            state3.get("state") == "done" and state3.get("step") == STEPS and state3.get("id") == job3,
            state3,
        )
        limpio = False
        for _ in range(50):
            if (not (jobs / job3 / "material.u8").exists()
                    and (jobs / job3 / "case.txt").is_file()
                    and (jobs / job3 / "engine.log").is_file()):
                limpio = True
                break
            time.sleep(0.2)
        check("limpieza: adjunto borrado, case.txt y engine.log conservados", limpio)

        # --- cancelar un trabajo en curso (con un adjunto comprimido) ---
        status, _, body = request(
            "POST",
            f"{base}/api/jobs",
            {
                "case": CASE.replace(f"steps {STEPS}", "steps 2000"),
                "files": {"material.u8.gz": base64.b64encode(gzip.compress(material)).decode()},
            },
        )
        job2 = json.loads(body).get("id", "")
        check("POST de un trabajo largo", status == 200 and len(job2) == 32, body)
        check(
            "adjunto .gz guardado descomprimido",
            (jobs / job2 / "material.u8").read_bytes() == material,
        )
        time.sleep(0.6)
        status, _, body = request("GET", f"{base}/api/jobs/{job2}")
        check("el trabajo largo está en running", json.loads(body).get("state") == "running", body)
        status, _, body = request("DELETE", f"{base}/api/jobs/{job2}")
        cancelled = json.loads(body)
        check(
            "DELETE -> failed con error 'cancelled'",
            status == 200 and cancelled.get("state") == "failed" and cancelled.get("error") == "cancelled",
            cancelled,
        )
        status, _, body = request("GET", f"{base}/api/jobs/{job2}")
        check("tras cancelar sigue failed", json.loads(body).get("state") == "failed", body)
    finally:
        server.terminate()
        try:
            server.wait(timeout=15)
        except subprocess.TimeoutExpired:
            server.kill()

    pids = engine_pids()
    check("no queda ningún proceso del motor vivo", not pids, pids)

    shutil.rmtree(tmp, ignore_errors=True)
    if failures:
        print(f"\n{len(failures)} comprobación(es) fallida(s): {failures}")
        return 1
    print("\nTODO OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
