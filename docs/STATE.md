# Estado

**Hito actual:** M1 — solver LBM en WebGPU + validación
**Actualizado:** 17 dic 2026

## Hecho

### M0 — bootstrap (terminado)

- Repo git en `main`.
- ClaudeChan instalado en `workflow/` (ignorado por git).
- Hook `SessionStart` corregido: usa git-bash por ruta corta (`C:/PROGRA~1/Git/bin/bash.exe`), porque el primer `bash` del PATH es el de WSL y no entiende rutas `E:/...`.
- MCP `workflow` registrado en Claude Code (local) y en OpenCode (`opencode.json`, protocolo `legacy`).
- `AGENTS.md` con la regla de bootstrap y las convenciones del proyecto.
- `web/`: Vite 8 + React 19 + TypeScript 7. `npm run build` pasa; `python tools/build.py` sirve en `:5173` (HTTP 200).
- `native/smoke/`: kernel CUDA mínimo que compila (CMake + Ninja + MSVC 2022 + CUDA 13.2) y corre en la RTX 4070 SUPER.
- `tools/build.py` y `tools/package.py`.
- Documentos: `PLAN.md`, `STATE.md`, `DECISIONES.md`, `APRENDIZAJE.md`, `SOLVER-SPEC.md`.

### M1 — en curso

- Kernel D3Q19 (patrón AA, BGK, colisión en GPU) en `web/src/solver/`, con tres modos: caja periódica, túnel de viento y cavidad con tapa móvil.
- Sólidos con rebote simple; rebote interpolado experimental (`?wall=interpolated`).
- Fuerza sobre el sólido por intercambio de momento (reducción por workgroup).
- Inicialización en GPU con un shader propio (`INIT_WGSL`).
- Validación: `python tools/validate.py [--query "d=24"]` (build + Chrome headless + CDP). Casos en verde:
  - Taylor-Green: ν medida 0,05029 frente a 0,05 (0,58 %).
  - Cavidad Re 100, 128²: desviación máx de u/U 0,0146 frente a Ghia.
  - Esfera Re 100, D=24: Cd 1,174 frente a 1,09 (7,7 %). Con D=40: 1,164 (6,8 %).
- Rendimiento medido: ~2.000 MLUPS en el navegador (RTX 4070 SUPER).

## Siguiente paso

- M1: modelo de turbulencia (Smagorinsky) y esfera a Re 1000 (Cd ≈ 0,47); cubo a Reynolds alto.
- Valorar el rebote regularizado (opción D) para bajar el error de escalón.
- Después, M2: visor WebGL2.

## Cómo retomar tras una pausa

1. Leer `docs/STATE.md` y `docs/PLAN.md`.
2. Si falta `workflow/`, ejecutar el instalador (ver `AGENTS.md`).
3. `/study` para recargar las convenciones.
4. `python tools/validate.py` para comprobar que el solver sigue en verde.
