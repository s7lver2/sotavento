"""Prueba de extremo a extremo: API local + motor CUDA real.

Arranca backend/server.py con native/build/lbm_cuda.exe, lanza un caso pequeño de esfera (con
material y SDF adjuntos), espera a que termine y comprueba fuerzas y snapshots.

Uso: python tools/check_api.py [--d 12]
"""

from __future__ import annotations

import argparse
import base64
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

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import cases  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
ENGINE = ROOT / "native" / "build" / "lbm_cuda.exe"


def request(method: str, url: str, body: object = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--d", type=int, default=12, help="diámetro de la esfera en celdas")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    if not ENGINE.exists():
        print(f"No existe {ENGINE}; ejecuta native/build.ps1", file=sys.stderr)
        return 1

    tmp = Path(tempfile.mkdtemp(prefix="sotavento-e2e-"))
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = {**os.environ, "SOTAVENTO_ENGINE": str(ENGINE), "SOTAVENTO_JOBS": str(tmp / "jobs"),
           "SOTAVENTO_PORT": str(port)}
    with open(tmp / "server.log", "wb") as log:
        server = subprocess.Popen([sys.executable, str(ROOT / "backend" / "server.py")], cwd=ROOT, env=env,
                                  stdout=log, stderr=subprocess.STDOUT)
    try:
        health = None
        for _ in range(100):
            if server.poll() is not None:
                break
            try:
                _, body = request("GET", f"{base}/api/health")
                health = json.loads(body)
                break
            except OSError:
                time.sleep(0.2)
        if health is None:
            print((tmp / "server.log").read_text(encoding="utf-8", errors="replace"), file=sys.stderr)
            return 1
        print(f"health: {health}")

        every, down = 500, 2
        case_file = cases.sphere(tmp / "case", d=args.d, snapshot_every=every, live_downsample=down)
        case = case_file.read_text(encoding="utf-8")
        files = {name: base64.b64encode((case_file.parent / name).read_bytes()).decode()
                 for name in ("material.u8", "sdf.f32")}
        status, body = request("POST", f"{base}/api/jobs", {"case": case, "files": files})
        if status != 200:
            print(f"POST /api/jobs → {status}: {body!r}", file=sys.stderr)
            return 1
        job = json.loads(body)["id"]

        t0 = time.time()
        state = {}
        while time.time() - t0 < 600:
            _, body = request("GET", f"{base}/api/jobs/{job}")
            state = json.loads(body)
            if state["state"] != "running":
                break
            time.sleep(0.5)
        if state.get("state") != "done":
            print(f"el trabajo no terminó: {state}", file=sys.stderr)
            return 1
        print(f"trabajo {job[:8]}…: done en {time.time() - t0:.1f} s, {state['step']} pasos, "
              f"{state['mlups']:.0f} MLUPS")

        _, body = request("GET", f"{base}/api/jobs/{job}/forces")
        rows = np.loadtxt(body.decode().splitlines(), delimiter=",", skiprows=1, ndmin=2)
        u = 0.1
        ref = 0.5 * u * u * np.pi * (args.d / 2) ** 2
        cds = [row[1] / every / ref for row in rows if row[0] > 0.6 * rows[-1, 0]]
        print(f"fuerzas: {len(rows)} filas, Cd medio {np.mean(cds):.3f} (ref 1.09, D={args.d})")

        kv = {k: v for k, v in (line.split() for line in case.splitlines() if len(line.split()) == 2)}
        dims = tuple(-(-int(kv[k]) // down) for k in ("nx", "ny", "nz"))
        for name in ("live", "final"):
            status, body = request("GET", f"{base}/api/jobs/{job}/snapshots/{name}")
            magic, version, sx, sy, sz, step = struct.unpack("<4s5I", body[:24])
            ok = (status == 200 and magic == b"STVN" and version == 1 and (sx, sy, sz) == dims
                  and step == state["step"] and len(body) == 24 + 16 * sx * sy * sz)
            print(f"snapshot {name}: {'OK' if ok else 'FALLO'} ({sx}x{sy}x{sz}, paso {step}, {len(body)} bytes)")
            if not ok:
                return 1
    finally:
        server.terminate()
        try:
            server.wait(timeout=15)
        except subprocess.TimeoutExpired:
            server.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    print("TODO OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
