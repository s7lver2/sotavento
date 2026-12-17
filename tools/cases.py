"""Generadores de casos para el motor CUDA (native/build/lbm_cuda.exe).

Cada función escribe en `out` un case.txt y los ficheros binarios que necesita, y devuelve la
ruta del case.txt. Los parámetros y las geometrías son los mismos que usan los casos de
validación del navegador (web/src/solver/*.ts).
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

CX = np.array([0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0])
CY = np.array([0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1])
CZ = np.array([0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1])
W = np.array([1 / 3] + [1 / 18] * 6 + [1 / 36] * 12)


def _write_case(path: Path, **kv) -> Path:
    lines = ["# caso generado por tools/cases.py"]
    lines += [f"{k} {v}" for k, v in kv.items() if v is not None]
    lines.append("end")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def taylor_green(out, n: int = 64, nu: float = 0.05, u0: float = 0.02, steps: int = 3000,
                 snapshot_every: int = 1000) -> Path:
    """Caja periódica con u = (sin kx·cos ky·cos kz, −cos kx·sin ky·cos kz, 0); la amplitud decae
    como exp(−3 ν k² t)."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    k = 2 * np.pi / n
    a = np.arange(n)
    s, c = np.sin(k * a), np.cos(k * a)
    # Índice x + nx·(y + ny·z): arrays con forma (nz, ny, nx).
    ux = u0 * s[None, None, :] * c[None, :, None] * c[:, None, None]
    uy = -u0 * c[None, None, :] * s[None, :, None] * c[:, None, None]
    u2 = 1.5 * (ux * ux + uy * uy)
    f = np.empty((19, n * n * n), dtype=np.float32)
    for i in range(19):
        cu = CX[i] * ux + CY[i] * uy
        f[i] = (W[i] * (1 + 3 * cu + 4.5 * cu * cu - u2)).ravel()
    (out / "init.f32").write_bytes(f.tobytes())
    return _write_case(out / "case.txt", nx=n, ny=n, nz=n, mode="periodic", tau=3 * nu + 0.5,
                       steps=steps, snapshot_every=snapshot_every, live_downsample=1, init="init.f32")


def cavity(out, n: int = 128, u: float = 0.1, re: float = 100.0, steps: int = 400000,
           snapshot_every: int = 100000) -> Path:
    """Cavidad con tapa móvil en +x, periódica en y con una sola capa: equivale a D2Q9."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    return _write_case(out / "case.txt", nx=n, ny=1, nz=n, mode="cavity", tau=3 * (u * n / re) + 0.5,
                       u_in=u, steps=steps, snapshot_every=snapshot_every, live_downsample=1)


def sphere(out, d: int = 24, u: float = 0.1, re: float = 100.0, ft: float = 6.0, nx: int | None = None,
           ny: int | None = None, nz: int | None = None, wall: str = "bounce", snapshot_every: int = 100,
           live_downsample: int = 1, cs: float = 0.0, tau_max: float = 1.0, center: float | None = None,
           storage: str | None = None) -> Path:
    """Esfera en un túnel de viento. Por defecto el túnel mide 9D × 6D × 6D, como en el navegador.
    Con cs > 0 se activa Smagorinsky (necesario a Reynolds alto). `center` es la posición del
    centro en celdas (por defecto, a 2,5 D de la entrada)."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    nx = nx or 9 * d
    ny = ny or 6 * d
    nz = nz or 6 * d
    r = d / 2
    cx, cy, cz = center if center is not None else 2.5 * d + 1, ny / 2, nz / 2
    x = (np.arange(nx) + 0.5 - cx)[None, None, :]
    y = (np.arange(ny) + 0.5 - cy)[None, :, None]
    z = (np.arange(nz) + 0.5 - cz)[:, None, None]
    dist = np.sqrt(x * x + y * y + z * z) - r
    (out / "material.u8").write_bytes((dist < 0).astype(np.uint8).tobytes())
    (out / "sdf.f32").write_bytes(dist.astype(np.float32).tobytes())
    steps = round(ft * nx / u / 100) * 100
    return _write_case(out / "case.txt", nx=nx, ny=ny, nz=nz, mode="tunnel", tau=3 * (u * d / re) + 0.5,
                       u_in=u, sponge_cells=10, sponge_sigma=0.5, wall_mode=wall, steps=steps,
                       snapshot_every=snapshot_every, live_downsample=live_downsample,
                       smagorinsky_cs=cs if cs > 0 else None, tau_max=tau_max if cs > 0 else None,
                       material="material.u8", sdf="sdf.f32", storage=storage)
