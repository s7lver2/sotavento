"""Motor falso con el contrato de lbm_cuda.exe, para probar la API sin GPU.

Uso:  python fake_engine.py --case <case.txt> --out <dir>
"""

import argparse
import json
import struct
import sys
import time
from pathlib import Path


def read_case(path: str) -> dict:
    """Devuelve {clave: valor} del case.txt: una línea 'clave valor', '#' comenta, 'end' cierra."""
    case = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        if line == "end":
            break
        key, _, value = line.partition(" ")
        case[key] = value.strip()
    return case


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    status = {"state": "running", "step": 0, "steps": 0, "error": "", "mlups": 0.0}

    def write_status() -> None:
        (out / "status.json").write_text(json.dumps(status), encoding="utf-8")

    try:
        case = read_case(args.case)
        nx, ny, nz = int(case["nx"]), int(case["ny"]), int(case["nz"])
        steps, every = int(case["steps"]), int(case["snapshot_every"])
        status["steps"] = steps
        write_status()

        def snapshot(step: int) -> bytes:
            # magic, versión, nx, ny, nz, step + rho, ux, uy, uz (float32 a cero)
            return b"STVN" + struct.pack("<5I", 1, nx, ny, nz, step) + bytes(16 * nx * ny * nz)

        with open(out / "forces.csv", "w", encoding="utf-8", newline="") as csv:
            csv.write("step,fx,fy,fz\n")
            for step in range(1, steps + 1):
                if step % every and step != steps:
                    continue
                fx, fy, fz, mlups = 0.001 * step, 0.0, 0.0, 1000.0
                csv.write(f"{step},{fx},{fy},{fz}\n")
                csv.flush()
                (out / "live.bin").write_bytes(snapshot(step))
                status.update(step=step, mlups=mlups)
                write_status()
                print(f"step={step} steps={steps} fx={fx} fy={fy} fz={fz} mlups={mlups}", flush=True)
                time.sleep(0.2)

        (out / "final.bin").write_bytes(snapshot(steps))
        status["state"] = "done"
        write_status()
    except Exception as e:  # contrato: estado failed, mensaje en error y código 1
        status.update(state="failed", error=str(e))
        write_status()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
