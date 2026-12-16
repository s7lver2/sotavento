#!/usr/bin/env python3
"""Levanta el servidor de dev de web/ o hace el build de producción."""
import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
PORT = 5173


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--build", action="store_true", help="build de producción en web/dist")
    args = ap.parse_args()

    npm = "npm.cmd" if sys.platform == "win32" else "npm"
    if args.build:
        cmd = [npm, "run", "build"]
    else:
        cmd = [npm, "run", "dev", "--", "--port", str(PORT), "--strictPort"]
    subprocess.run(cmd, cwd=WEB, check=True)


if __name__ == "__main__":
    main()
