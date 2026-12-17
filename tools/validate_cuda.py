"""Valida el motor CUDA (native/build/lbm_cuda.exe) con los mismos casos que el navegador.

Uso: python tools/validate_cuda.py [--only taylor|cavity|sphere] [--d 24] [--nx N --ny N --nz N]
                                   [--ft 6] [--every 100] [--downsample 1] [--verbose] [--keep]

Casos y tolerancias: docs/SOLVER-SPEC.md. Devuelve 0 si todos pasan.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import cases  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
EXE = ROOT / "native" / "build" / "lbm_cuda.exe"

# Perfil de u en la línea central vertical de la cavidad, Re = 100 (Ghia et al., 1982).
GHIA_RE100 = [
    (1.0, 1.0), (0.9766, 0.84123), (0.9688, 0.78871), (0.9609, 0.73722), (0.9531, 0.68717),
    (0.8516, 0.23151), (0.7344, 0.00332), (0.6172, -0.13641), (0.5, -0.20581), (0.3828, -0.2109),
    (0.2656, -0.15662), (0.1484, -0.1015), (0.1016, -0.06434), (0.0703, -0.04775), (0.0625, -0.04192),
    (0.0547, -0.03717), (0.0, 0.0),
]
CD_SPHERE = {10: 4.21, 100: 1.09, 1000: 0.47}
CD_TOLERANCE = {10: 0.1, 100: 0.1, 1000: 0.15}


def run_engine(case: Path, out: Path, verbose: bool = False) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    cmd = [str(EXE), "--case", str(case), "--out", str(out)]
    if verbose:
        proc = subprocess.run(cmd)
    else:
        proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"lbm_cuda falló ({proc.returncode}): {getattr(proc, 'stderr', '').strip()}")
    return json.loads((out / "status.json").read_text(encoding="utf-8"))


def read_snapshot(path: Path):
    """Devuelve (step, [rho, ux, uy, uz]) con arrays de forma (nz, ny, nx)."""
    with open(path, "rb") as f:
        magic, version, nx, ny, nz, step = struct.unpack("<4s5I", f.read(24))
        if magic != b"STVN" or version != 1:
            raise RuntimeError(f"{path}: cabecera no válida")
        n = nx * ny * nz
        data = np.frombuffer(f.read(), dtype="<f4")
    if data.size != 4 * n:
        raise RuntimeError(f"{path}: {data.size} float32, se esperaban {4 * n}")
    shape = (nz, ny, nx)
    return step, [data[i * n:(i + 1) * n].reshape(shape) for i in range(4)]


def check_taylor_green(work: Path, verbose: bool) -> bool:
    n, nu, u0, steps = 64, 0.05, 0.02, 3000
    case = cases.taylor_green(work / "taylor", n=n, nu=nu, u0=u0, steps=steps)
    st = run_engine(case, work / "taylor" / "out", verbose)
    step, (_, ux, _, _) = read_snapshot(work / "taylor" / "out" / "final.bin")
    # Amplitud del modo: proyección de u_x sobre sin(kx)·cos(ky)·cos(kz); en t = 0 vale u0.
    k = 2 * np.pi / n
    a = np.arange(n)
    basis = np.sin(k * a)[None, None, :] * np.cos(k * a)[None, :, None] * np.cos(k * a)[:, None, None]
    amp = float((ux * basis).sum() / (basis * basis).sum())
    nu_meas = -math.log(amp / u0) / (3 * k * k * step)
    err = abs(nu_meas - nu) / nu
    ok = err < 0.02
    print(f"Taylor-Green {n}³, {step} pasos: ν objetivo {nu}, medida {nu_meas:.5f}, "
          f"error {err * 100:.2f} % → {'OK' if ok else 'FALLO'}")
    print(f"Rendimiento: {st['mlups']:.0f} MLUPS")
    return ok


def check_cavity(work: Path, verbose: bool) -> bool:
    n, u, re, steps = 128, 0.1, 100.0, 400000
    case = cases.cavity(work / "cavity", n=n, u=u, re=re, steps=steps)
    run_engine(case, work / "cavity" / "out", verbose)
    step, (_, ux, _, _) = read_snapshot(work / "cavity" / "out" / "final.bin")
    # u/U en la línea central x = 0,5 (media de los dos nodos centrales) para cada z.
    prof = (ux[:, 0, n // 2 - 1] + ux[:, 0, n // 2]) / 2 / u
    # El nodo z está en (z + ½)/n; las paredes, en 0 y 1.
    max_dev, sum_sq = 0.0, 0.0
    for yg, ug in GHIA_RE100:
        jf = yg * n - 0.5
        if jf <= -0.5:
            value = 0.0
        elif jf >= n - 0.5:
            value = 1.0
        else:
            j0 = int(math.floor(jf))
            t = jf - j0
            value = prof[j0] * (1 - t) + prof[j0 + 1] * t
        dev = abs(value - ug)
        max_dev = max(max_dev, dev)
        sum_sq += dev * dev
    rms = math.sqrt(sum_sq / len(GHIA_RE100))
    ok = max_dev < 0.03
    print(f"Cavidad Re {re:g}, {n}², {step} pasos: desviación máx de u/U {max_dev:.4f} "
          f"(rms {rms:.4f}) → {'OK' if ok else 'FALLO'}")
    return ok


def check_sphere(work: Path, args) -> bool:
    d, u, re = args.d, args.u, args.re
    case = cases.sphere(work / "sphere", d=d, u=u, re=re, ft=args.ft, nx=args.nx, ny=args.ny, nz=args.nz,
                        wall=args.wall, snapshot_every=args.every, live_downsample=args.downsample,
                        cs=args.cs, tau_max=args.tau_max, center=args.center, storage=args.storage)
    st = run_engine(case, work / "sphere" / "out", args.verbose)
    rows = np.loadtxt(work / "sphere" / "out" / "forces.csv", delimiter=",", skiprows=1, ndmin=2)
    steps = int(rows[-1, 0])
    ref = 0.5 * u * u * math.pi * (d / 2) ** 2
    warm = 0.6 * steps
    ts, cds = [], []
    prev = 0
    for row in rows:
        s, fx = int(row[0]), float(row[1])
        every = s - prev
        prev = s
        if s > warm:
            ts.append(s - every / 2)
            cds.append(fx / every / ref)
    cd_mean = float(np.mean(cds))
    # El arranque deja un transitorio viscoso que decae como 1/√t: se ajusta Cd = Cd∞ + c/√t.
    cd = cd_mean
    if re <= 100 and len(ts) > 2:
        slope, intercept = np.polyfit(1 / np.sqrt(np.array(ts, dtype=float)), np.array(cds), 1)
        if slope > 0:
            cd = float(intercept)
    cd_ref = CD_SPHERE.get(int(re), float("nan"))
    err = abs(cd - cd_ref) / cd_ref
    ok = err < CD_TOLERANCE.get(int(re), 0.1)
    print(f"Esfera Re {re:g}, D={d}, {steps} pasos: Cd {cd:.3f} (media {cd_mean:.3f}, ref {cd_ref}), "
          f"error {err * 100:.2f} % → {'OK' if ok else 'FALLO'}")
    print(f"Rendimiento: {st['mlups']:.0f} MLUPS")
    return ok


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", choices=["taylor", "cavity", "sphere"], action="append")
    ap.add_argument("--d", type=int, default=24, help="diámetro de la esfera en celdas")
    ap.add_argument("--u", type=float, default=0.1, help="velocidad de entrada")
    ap.add_argument("--re", type=float, default=100.0)
    ap.add_argument("--ft", type=float, default=6.0, help="tiempos de paso del flujo por el dominio")
    ap.add_argument("--nx", type=int)
    ap.add_argument("--ny", type=int)
    ap.add_argument("--nz", type=int)
    ap.add_argument("--wall", default="bounce", choices=["bounce", "interpolated"])
    ap.add_argument("--cs", type=float, default=0.0, help="constante de Smagorinsky (0 = BGK puro)")
    ap.add_argument("--tau-max", type=float, default=1.0, help="límite superior de τ efectivo")
    ap.add_argument("--storage", choices=["float", "half"], default="float", help="almacenamiento de poblaciones")
    ap.add_argument("--every", type=int, default=100, help="pasos por intervalo")
    ap.add_argument("--downsample", type=int, default=1, help="factor de reducción de los snapshots")
    ap.add_argument("--center", type=float, default=None, help="posición del centro de la esfera en celdas")
    ap.add_argument("--verbose", action="store_true", help="muestra el progreso del motor")
    ap.add_argument("--keep", action="store_true", help="no borra la carpeta de casos")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    if not EXE.exists():
        print(f"No existe {EXE}; ejecuta native/build.ps1", file=sys.stderr)
        return 1

    which = args.only or ["taylor", "cavity", "sphere"]
    work = Path(tempfile.mkdtemp(prefix="sotavento-"))
    results = []
    try:
        if "taylor" in which:
            results.append(check_taylor_green(work, args.verbose))
        if "cavity" in which:
            results.append(check_cavity(work, args.verbose))
        if "sphere" in which:
            results.append(check_sphere(work, args))
    except Exception as e:  # noqa: BLE001
        print(f"Error: {e}", file=sys.stderr)
        return 1
    finally:
        if args.keep:
            print(f"Casos en {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
