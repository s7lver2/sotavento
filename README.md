# Sotavento — Technical demo for MiniMax M4

Sotavento is an interactive wind tunnel that runs in the browser. Pick or upload a 3D model, set wind angle, quality and view, and watch the flow develop around it: pressure field and material view, drag/lift history, and an adjustable smoke rake. The solver is Lattice Boltzmann (D3Q19): a WebGPU preview in the browser and an optional CUDA engine on the local GPU.

## Quick start

Requirements: Python 3.12+, Node 22+ (only for the dev server or rebuilding the UI), and a WebGPU-capable browser (Chrome/Edge).

```powershell
python -m pip install -r requirements.txt

# Option A — run the included production bundle + local API + catalog
python backend/server.py
# http://127.0.0.1:8787

# Option B — Vite dev server (hot reload, API/catalog proxied to :8787)
cd web
npm install
cd ..
python tools/build.py
# http://localhost:5173
```

Option A serves `web/dist/` and `/catalog` from the local API. Without the CUDA engine the interactive view and browser preview still work; fine/ultra CUDA modes need the engine built below.

## What's in this package

| Path | Contents |
|---|---|
| `web/` | React 19 + TypeScript UI, custom WebGL2 renderer, WebGPU LBM preview, import pipeline (STL/OBJ/GLB), prebuilt `web/dist/` |
| `backend/` | Local Python API (Starlette + uvicorn): jobs, forces, snapshots, serves the built app and catalog |
| `native/` | C++17/CUDA LBM engine sources (`src/`, `smoke/`, `CMakeLists.txt`) |
| `catalog/` | 35 CC0 / CC-BY / public-domain models (converted `.bin` + metadata `.json`) and `index.json` |
| `tools/` | Build, import, validation and screenshot helpers |
| `docs/` | Engineering notes in Spanish: physics primer, solver spec, catalog provenance |
| `requirements.txt` | Python dependencies for the API and validation scripts |

Raw source downloads and high-resolution originals are not included; each model's license, author and source URL are kept in its JSON entry and in the catalog docs.

## Features

- **Model catalog and upload:** 35 free-license models across cars, F1, motorcycles/bikes/boats, planes, trains, buildings and objects, plus local STL/OBJ/GLB import with voxelization.
- **Wind angle:** yaw the model from −180° to 180° while the wind stays along +x; the solver is unchanged.
- **Plane symmetry:** optional mirror-half simulation. Configurable on any model; only enabled at 0°/180° yaw and kept as a manual choice across quality changes.
- **Smoke rake:** Columns (1–15) and Lines per column (1–128), up to 1,920 nozzles and 48,000 particles, with the rake kept inside the tunnel.
- **Views and overlays:** pressure (Cp) and per-part material coloring, slice plane, streamlines/smoke, tunnel environment and force history.
- **English interface**, with pressure, force coefficients and convergence readouts.

## CUDA engine (optional, for fine/ultra modes)

Requirements: CUDA 13.x, MSVC 2022, CMake 3.24+ and Ninja.

```powershell
cd native
cmake -S . -B build -G Ninja
cmake --build build
```

This produces `native/build/lbm_cuda.exe`, which `backend/server.py` looks for by default (`SOTAVENTO_ENGINE` overrides the path). Rebuild the frontend with `python tools/build.py --build` after UI changes; restart the server to pick up a new bundle.

Environment variables: `SOTAVENTO_ENGINE`, `SOTAVENTO_JOBS`, `SOTAVENTO_PORT` (default 8787).

## Validation

```powershell
python tools/validate.py          # WebGPU solver validation in headless Chrome
python tools/validate_cuda.py     # CUDA engine: Taylor-Green, cavity, sphere (needs native build)
python backend/tests/test_api.py  # local API checks (fake engine, no GPU needed)
node tools/import_selftest.mjs    # STL/OBJ/GLB import self-test (needs catalog/raw/ originals)
node tools/validate.mjs
```

The package ships converted models and metadata only; the original source downloads under `catalog/raw/` are not included. `tools/import_selftest.mjs`, `tools/import_model.mjs` and `tools/check_api.py` therefore expect the full development checkout with those originals present.

## Known limits

- Materials are kept in memory and reset when the model is re-picked.
- Symmetry uses the 0.01 `isSymmetric` threshold; clearly asymmetric models can still be forced, producing the mirrored half.
- Model parts are mesh connected components, so a single-mesh model is one piece.
- Smoke plume length is fixed; the effective Reynolds number is grid-limited (comparisons are meaningful, absolute values are not).
- Only the 3 most recent jobs are kept.

## Notes

This package is a snapshot prepared as a technical demo for MiniMax M4. See `docs/APRENDIZAJE.md` for the physics in plain language (Spanish) and `docs/SOLVER-SPEC.md` for the solver specification and validation numbers.
