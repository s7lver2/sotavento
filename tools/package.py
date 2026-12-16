#!/usr/bin/env python3
"""Comprime en zip todo lo que no está excluido en .gitignore."""
import subprocess
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "sotavento.zip"


def main():
    listing = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
        cwd=ROOT, check=True, capture_output=True, text=True,
    ).stdout.splitlines()

    count = 0
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        for name in listing:
            path = ROOT / name
            if path.is_file() and path != OUT:
                z.write(path, name)
                count += 1
    print(f"{count} archivos -> {OUT}")


if __name__ == "__main__":
    main()
