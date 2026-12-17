#!/usr/bin/env python3
"""Valida el solver: build de web/, servidor local y Chrome headless con WebGPU.

Abre validate.html, espera a que termine y devuelve 0 si todos los casos están en
verde (ningún FALLO ni Error y al menos una línea que acabe en «→ OK»).
"""
import argparse
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "web" / "dist"
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
MAX_WAIT = 900  # segundos que puede tardar la página

# WebGPU en headless necesita que la GPU real esté accesible.
CHROME_FLAGS = [
    "--headless=new",
    "--enable-unsafe-webgpu",
    "--enable-features=Vulkan",
    "--use-angle=d3d11",
    "--disable-gpu-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
]


def free_port() -> int:
    """Pide al sistema un puerto libre en 127.0.0.1."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for(url: str, proc: subprocess.Popen, what: str) -> None:
    """Espera a que url responda, o a que el proceso que la sirve muera."""
    deadline = time.time() + 60
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"{what} terminó antes de tiempo (código {proc.returncode})")
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                response.read(1)
                return
        except Exception:
            time.sleep(0.2)
    raise RuntimeError(f"{what} no respondió en {url}")


def stop(proc: subprocess.Popen | None) -> None:
    """Termina el proceso lanzado (y sus hijos) por PID, nunca por nombre."""
    if proc is None or proc.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
    else:
        proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--query", default="", help="parámetros para validate.html, p. ej. 'd=32'")
    args = ap.parse_args()

    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    try:
        subprocess.run([sys.executable, str(ROOT / "tools" / "build.py"), "--build"], cwd=ROOT, check=True)
    except subprocess.CalledProcessError as e:
        print(f"El build falló (código {e.returncode})", file=sys.stderr)
        return 1

    http_port = free_port()
    debug_port = free_port()
    profile = Path(tempfile.mkdtemp(prefix="sotavento-chrome-"))
    server = chrome = None
    try:
        server = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "http.server",
                str(http_port),
                "--directory",
                str(DIST),
                "--bind",
                "127.0.0.1",
            ],
            cwd=ROOT,
        )
        wait_for(f"http://127.0.0.1:{http_port}/", server, "El servidor HTTP")

        chrome = subprocess.Popen(
            [
                str(CHROME),
                *CHROME_FLAGS,
                f"--remote-debugging-port={debug_port}",
                f"--user-data-dir={profile}",
                "about:blank",
            ],
            cwd=ROOT,
        )
        wait_for(f"http://127.0.0.1:{debug_port}/json/version", chrome, "Chrome")

        url = f"http://127.0.0.1:{http_port}/validate.html"
        if args.query:
            url += f"?{args.query}"
        run = subprocess.run(
            [
                "node",
                str(ROOT / "tools" / "validate.mjs"),
                url,
                f"http://127.0.0.1:{debug_port}",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=MAX_WAIT + 30,
        )
        out = run.stdout
        if run.stderr.strip():
            print(run.stderr.strip(), file=sys.stderr)
        print(out.rstrip())

        verde = (
            run.returncode == 0
            and "FALLO" not in out
            and "Error" not in out
            and any(line.rstrip().endswith("→ OK") for line in out.splitlines())
        )
        return 0 if verde else 1
    except subprocess.TimeoutExpired:
        print(f"La validación no terminó en {MAX_WAIT + 30} s", file=sys.stderr)
        return 1
    except RuntimeError as e:
        print(str(e), file=sys.stderr)
        return 1
    finally:
        stop(chrome)
        stop(server)
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
