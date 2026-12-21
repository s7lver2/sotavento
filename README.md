<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Sotavento — Technical demo for MiniMax M4" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/MiniMax_M4-Technical_Demo-cc624e?style=for-the-badge&labelColor=171a18" alt="Technical demo for MiniMax M4" />
  <img src="https://img.shields.io/badge/Catalog-35_models-3f8f72?style=for-the-badge&labelColor=171a18" alt="35 models" />
  <img src="https://img.shields.io/badge/Licenses-CC0_%C2%B7_CC--BY_%C2%B7_PD-3f8f72?style=for-the-badge&labelColor=171a18" alt="CC0, CC-BY and public domain" />
</p>
<p align="center">
  <img src="https://img.shields.io/badge/Solver-D3Q19_LBM-3f7396?style=for-the-badge&labelColor=171a18" alt="D3Q19 Lattice Boltzmann solver" />
  <img src="https://img.shields.io/badge/LES-Smagorinsky-3f7396?style=for-the-badge&labelColor=171a18" alt="Smagorinsky LES" />
  <img src="https://img.shields.io/badge/Validation-Taylor--Green_0.72%25-3f7396?style=for-the-badge&labelColor=171a18" alt="Taylor-Green validation 0.72 percent" />
</p>

**Technical demo for MiniMax M4.** Sotavento is an interactive wind tunnel that runs in the browser. Pick one of 35 free-license models or upload your own STL, OBJ or GLB, set the wind angle and quality, and watch a D3Q19 Lattice Boltzmann flow develop around it: pressure, speed and vorticity fields, a slice plane, smoke from an adjustable rake or volume, live drag and lift coefficients, and a convergence chart.

The interface, catalog, import pipeline and WebGL2 viewer live in the browser; the simulation itself runs in a local C++/CUDA engine launched by a small Python API. A separate WGSL/WebGPU implementation of the solver is included as an in-browser validation reference (`web/validate.html`).

## Screenshots

[![Formula Race Car pressure field, slice plane and smoke rake](docs/assets/screenshot-pressure.png)](docs/assets/screenshot-pressure.png)

*Pressure field around the Formula Race Car — 60 mm voxel, Re 1375, 3 × 48 smoke rake, slice plane and live Cd convergence; final Cd 0.936, Cl 0.838.*

| Smoke rake &amp; wind angle | Volume smoke |
| :---: | :---: |
| [![1920s Boattail Speedster at +20° yaw with rake smoke](docs/assets/screenshot-smoke.png)](docs/assets/screenshot-smoke.png) | [![Formula Race Car with volume smoke](docs/assets/screenshot-volume.png)](docs/assets/screenshot-volume.png) |
| *1920s Boattail Speedster, yaw +20°, speed field, 3 × 64 rake — Cd 1.118, Cl 0.556.* | *Formula Race Car, speed field with volume smoke — Cd 0.936, Cl 0.838.* |

<p align="center">
  <a href="docs/assets/screenshot-mobile.png"><img src="docs/assets/screenshot-mobile.png" width="300" alt="Sotavento mobile layout with pressure result" /></a>
</p>
<p align="center"><sub>Responsive layout at 390 × 844: the tunnel stays on top, controls and results below.</sub></p>

## Features

- **Model catalog and upload:** 35 models across 7 categories, plus local STL (binary/ASCII), OBJ and GLB import with placement, length, up/nose axes, part splitting and voxelization in a Web Worker.
- **Wind angle and symmetry:** yaw the mesh from −180° to +180° while the wind stays along +x. Optional plane symmetry mirrors one half of the domain at 0°/180°.
- **D3Q19 solver:** Lattice Boltzmann with BGK collision, optional Smagorinsky LES, bounce-back boundaries and momentum-exchange forces. Quality modes range from 3 M cells (Fast) to 55 M cells (Ultra); float32 and half storage are selectable.
- **Views and overlays:** speed, pressure (Cp) and vorticity on the surface and on a movable slice plane; per-part materials and colors; smoke rake with 1–15 columns × 1–128 lines (up to 1,920 nozzles, 48,000 particles), volume smoke or off; procedural tunnel with moving floor grid, lights and fan.
- **Live results:** Cd and Cl readouts, Reynolds number, convergence chart with stability flag, progress in MLUPS with ETA, and cancellation at any stage.
- **Interactive viewer:** custom WebGL2 renderer (no 3D library), orbit camera with inertia, frame and fullscreen actions, responsive layout and an English interface.

## Quick start

**Requirements:** Windows 10/11 with a recent NVIDIA GPU and CUDA 13.x driver for the engine; Python 3.12+; Node 22+ only for the dev server or rebuilding the UI; a browser with WebGL2 (Chrome, Edge, Firefox or Safari).

> **Engine binary not included.** The zip ships source and the prebuilt UI bundle, not `native/build/lbm_cuda.exe`. The catalog, upload, voxelization and viewer work immediately; **Simulate** returns HTTP 503 until you build the CUDA engine (step 0 below).

### 0. Build the CUDA engine

Requirements: CUDA 13.x toolkit, MSVC 2022, CMake 3.24+ and Ninja. Run these commands from an **x64 Native Tools Command Prompt for VS 2022** (or a Developer PowerShell), so `cl.exe` is on PATH:

```powershell
cd native
cmake -S . -B build -G Ninja
cmake --build build
cd ..
```

This produces `native/build/lbm_cuda.exe`. `CMAKE_CUDA_ARCHITECTURES native` targets the GPU installed on the build machine. The server looks for that path by default; set `SOTAVENTO_ENGINE` to use another location.

### Option A — production bundle + local API

```powershell
python -m pip install -r requirements.txt
python backend/server.py
# open http://127.0.0.1:8787
```

`backend/server.py` serves `web/dist/`, `/catalog` and the local job API. Open the URL after building the engine, pick a model and press **Simulate**.

### Option B — Vite dev server (hot reload)

```powershell
python -m pip install -r requirements.txt
python backend/server.py        # terminal 1 — API + engine host on :8787

cd web
npm install
cd ..
python tools/build.py           # terminal 2 — Vite on http://localhost:5173
```

Vite proxies `/api` and `/catalog` to `127.0.0.1:8787`. To rebuild the production bundle after UI changes:

```powershell
python tools/build.py --build
```

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `SOTAVENTO_ENGINE` | `native/build/lbm_cuda.exe` | Path to the compiled CUDA engine |
| `SOTAVENTO_JOBS` | `backend/jobs` | Scratch directory for jobs, logs and snapshots |
| `SOTAVENTO_PORT` | `8787` | Local API port |

## Using the app

1. **Model** — pick one of the catalog entries (author, license and source are shown) or upload an STL, OBJ or GLB and set its length and axis orientation.
2. **Quality** — choose Fast (3 M cells), Standard (12 M), Fine (30 M) or Ultra (55 M), and float32 or half storage. Optionally enable **Model symmetry** at 0°/180° yaw; the UI estimates voxel size, cell count, VRAM and runtime before you start.
3. **Wind** — choose Slow, Real or Extreme wind mode and set the angle; the mesh rotates while the wind stays along +x.
4. **View** — choose Speed, Pressure or Vorticity; choose Rake, Volume or Off smoke and tune columns, lines, offset and height; toggle the slice plane and its axis/position; paint materials per part.
5. **Simulate** — watch live progress and MLUPS/ETA, cancel whenever you like, then inspect the Cd/Cl HUD, the convergence chart and the stability readout while orbiting the finished flow.

Editing the view (field, smoke, slice, materials) stays available when a run finishes, so you can inspect the same result in different ways without re-running the solver.

## Architecture

```mermaid
flowchart LR
  subgraph browser["Browser"]
    ui["React UI<br/>controls · results · Cd chart"]
    viewer["WebGL2 viewer<br/>field · slice · smoke"]
    worker["Web Worker<br/>STL / OBJ / GLB → voxel SDF"]
    wgsl["WGSL solver<br/>validation page"]
  end

  subgraph local["Local machine"]
    api["Starlette API<br/>backend/server.py"]
    engine["lbm_cuda.exe<br/>C++17 · CUDA · D3Q19 + LES"]
    data["Catalog + web/dist<br/>35 models · metadata"]
  end

  ui -->|"mesh + plan"| worker
  worker -->|"material.u8 · sdf.f32"| api
  ui -->|"POST /api/jobs · poll status"| api
  api -->|"case.txt"| engine
  engine -->|"live.bin · final.bin · forces.csv"| api
  api -->|"snapshots · forces"| ui
  ui --> viewer
  api --> data
  ui -.->|"validate.html"| wgsl
```

- The browser voxelizes the mesh into a material field (`material.u8`) and signed distance field (`sdf.f32`), then creates a job with the case file. The API launches `lbm_cuda.exe`; the UI polls status and reads snapshots and forces from the local API.
- Snapshots are written atomically by the engine (temporary file + rename) and read whole by the API, so the viewer never receives a truncated file while the engine is running. Snapshot format: `STVN` magic, 24-byte little-endian header (`version, nx, ny, nz, step`) followed by float32 `rho, ux, uy, uz` arrays.
- The interactive solver path is always the CUDA engine. The WGSL solver in `web/src/solver/` is a browser-side reference used by `web/validate.html` and `tools/validate.py`; it shares the D3Q19 scheme and validation cases but is not the path used by **Simulate**.

## Solver and validation

Sotavento solves incompressible flow with a D3Q19 Lattice Boltzmann method (BGK collision with optional Smagorinsky subgrid model), voxelized no-slip solids and momentum-exchange forces. Surface pressure for the vertex colors is sampled from the nearest fluid cell.

| Case | Reference | Tolerance | WGSL (browser) | CUDA |
|---|---|---:|---:|---:|
| Taylor–Green vortex decay, 64³ | theoretical viscosity | ±2 % | 0.58 % | 0.72 % |
| Lid-driven cavity, Re 100, 128² | Ghia et al. 1982, centerline | max u/U < 0.03 | 0.0146 | 0.0147 |
| Sphere, Re 100, D = 24 | Cd ≈ 1.09 | ±10 % | 7.7 % * | 8.7 % |
| Sphere, Re 100, D = 64, 4.5 D tunnel | Cd ≈ 1.09 | ±10 % | — | 8.5 % |
| Sphere, Re 1000, D = 32 | Cd ≈ 0.47 | ±15 % | — | 14.1 % (Cs = 0.08); 18.8 % (Cs = 0.12) |

\* The browser force accumulator uses a 1e-4 scale and biases Cd low by about 0.9 %. The Taylor–Green difference comes from the estimator (30-sample regression in the browser vs a two-point CUDA estimate). `docs/SOLVER-SPEC.md` (Spanish) has the full breakdown and error budget.

```powershell
python tools/validate.py          # WGSL solver validation in headless Chrome (WebGPU)
python tools/validate_cuda.py     # CUDA engine: Taylor–Green, cavity, sphere (needs native build)
python backend/tests/test_api.py  # local API checks with a fake engine (no GPU needed)
node tools/import_selftest.mjs    # STL / OBJ / GLB import self-test (needs catalog/raw/ originals)
```

`tools/import_selftest.mjs`, `tools/import_model.mjs` and `tools/check_api.py` are development-checkout helpers: they expect the original downloads under `catalog/raw/` and/or a live local engine. The packaged zip contains the converted models and metadata only.

## Catalog and licenses

The catalog holds **35 models** (33 under CC0 1.0 and 2 public-domain NASA models) across 7 categories: road cars (8), planes & wings (6), bikes & boats (6), objects & buildings (6), F1 cars (4), trains (3) and spacecraft (2). Each entry keeps its author, license and source URL; the model authors are Mint (26), Kenney (3, one with credits to Guus Vermeulen and Tony Schaer), NASA (2), Smithsonian Institution (NASM) (2), Smithsonian Institution / Estate of Orville Wright (1) and Khronos Group (glTF Sample Assets) (1).

Converted geometry lives in `catalog/models/` as `.bin` files with JSON metadata (35 models, ~31 MB of `.bin` data); `catalog/index.json` is the authoritative list loaded by the app. Raw downloads and high-resolution originals (`catalog/raw/`) are not shipped; provenance and conversion notes are in `docs/CATALOGO.md` and `docs/CATALOGO-HIRES.md` (Spanish). The catalog policy keeps only CC0, CC-BY or public-domain assets without embedded logos or liveries.

## Project layout

| Path | Contents |
|---|---|
| `web/` | React 19 + TypeScript 7 UI, custom WebGL2 viewer, import pipeline (STL/OBJ/GLB + vendored Draco decoder), WGSL validation solver, prebuilt `web/dist/` |
| `backend/` | Starlette + uvicorn local API (`server.py`) and API tests |
| `native/` | C++17/CUDA D3Q19 engine sources (`src/`, `smoke/`, `CMakeLists.txt`); build output is not included |
| `catalog/` | Converted `.bin` models, per-model metadata JSON and `index.json` |
| `tools/` | Build, validation, case generation, import and screenshot helpers |
| `docs/` | Engineering notes in Spanish (`APRENDIZAJE.md`, `SOLVER-SPEC.md`, `CATALOGO.md`, `CATALOGO-HIRES.md`) |
| `docs/assets/` | README screenshots and brand artwork (`banner.svg`, `footer.svg`, `logo.svg`, `logo-mark.svg`) |
| `requirements.txt` | Python dependencies for the API and validation scripts |

## Stack

<p align="center">
  <img src="https://skillicons.dev/icons?i=react,ts,vite,python,cpp,cmake&theme=dark" alt="React, TypeScript, Vite, Python, C++ and CMake" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-202523?style=for-the-badge&logo=react&logoColor=61DAFB&labelColor=171a18" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-7-202523?style=for-the-badge&logo=typescript&logoColor=3178C6&labelColor=171a18" alt="TypeScript 7" />
  <img src="https://img.shields.io/badge/Vite-8-202523?style=for-the-badge&logo=vite&logoColor=BD34FE&labelColor=171a18" alt="Vite 8" />
  <img src="https://img.shields.io/badge/WebGL-2-202523?style=for-the-badge&logo=webgl&logoColor=e5e9e7&labelColor=171a18" alt="WebGL 2" />
  <img src="https://img.shields.io/badge/CUDA-13-202523?style=for-the-badge&logo=nvidia&logoColor=76B900&labelColor=171a18" alt="CUDA 13" />
  <img src="https://img.shields.io/badge/Python-3.12%2B-202523?style=for-the-badge&logo=python&logoColor=FFD43B&labelColor=171a18" alt="Python 3.12+" />
  <img src="https://img.shields.io/badge/C%2B%2B-17-202523?style=for-the-badge&logo=cplusplus&logoColor=00599C&labelColor=171a18" alt="C++17" />
</p>

- **UI:** React 19, TypeScript 7, Vite 8, hand-written CSS with OKLCH design tokens, dark laboratory palette.
- **Viewer:** custom WebGL2 renderer and GLSL shaders (orbit camera, pressure/speed/vorticity colormaps, slice plane, procedural tunnel, 48,000-particle smoke system).
- **Import:** STL, OBJ and GLB parsers; Google Draco decoder 1.5.9 (Apache-2.0) vendored under `web/src/import/draco/`; voxelization with BVH, narrow-band SDF and flood fill inside a Web Worker.
- **Engine:** C++17, CUDA 13, CMake + Ninja; float32 or half storage.
- **Backend:** Python 3.12+, Starlette and uvicorn; filesystem-backed jobs.

## Known limits

- **CUDA engine required:** the zip does not include `lbm_cuda.exe`; without building it, **Simulate** returns 503. All interactive quality modes use the engine.
- **Grid-limited Reynolds:** the effective Reynolds number is set by wind mode and voxel size; use Cd/Cl to compare shapes and settings rather than as absolute wind-tunnel values. Sphere error grows at high Re (see table).
- **Symmetry:** available only at 0°/180° yaw and mirrors one half of the domain. Models failing the 0.01 symmetry test show a hint but can still be forced manually.
- **Parts and materials:** parts are mesh connected components (a single-mesh model is one part). Material edits are kept in memory and reset when the model is re-picked.
- **Smoke:** rake supports up to 15 columns × 128 lines (1,920 nozzles) within 48,000 particles; plume length is fixed.
- **Jobs:** the local server keeps the 3 most recent jobs and runs one engine process at a time.
- **Catalog:** original high-resolution downloads are not included; only converted geometry and metadata are shipped.
- **Platform:** the engine and validation tooling target Windows + NVIDIA CUDA; the viewer needs WebGL2, and the WGSL validation page needs WebGPU (Chrome/Edge).

## Credits

- Models: Mint, Kenney, NASA, Smithsonian Institution (NASM), Estate of Orville Wright and Khronos Group; every entry lists its author, license and source in its catalog JSON.
- Third-party software: React, TypeScript, Vite, Starlette, uvicorn, NumPy, Google Draco and the CUDA Toolkit; all trademarks belong to their respective owners.
- README presentation: custom animated banner, footer and logo in `docs/assets/` (vector artwork with outlined type, no external fonts), plus feature and stack badges from [shields.io](https://shields.io) and stack icons from [skillicons.dev](https://skillicons.dev). Screenshots were captured from the running app with `tools/shot.mjs` on an NVIDIA GeForce RTX 4070 SUPER.

<p align="center">
  <img src="docs/assets/footer.svg" width="100%" alt="Sotavento — D3Q19 Lattice Boltzmann · WebGL2 + CUDA" />
</p>
