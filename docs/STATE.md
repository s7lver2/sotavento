# Estado

**Hito actual:** M1 — solver LBM en WebGPU + validación
**Actualizado:** 16 dic 2026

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

## En curso

- M1: kernel D3Q19 (patrón AA, BGK, caja periódica) en `web/src/solver/`. Caso de Taylor-Green validado: ν medida 0,05029 frente a 0,05 (error 0,58 %; tolerancia 2 %). Rendimiento medido: ~2.500 MLUPS en 64³ (Chromium, RTX 4070 SUPER).
- `web/validate.html`: página de validación. Se abre con el servidor de dev o desde `web/dist` tras el build.

## Siguiente paso

- M1: sólidos (máscara desde SDF), rebote, fuerzas por intercambio de momento y contorno de túnel (entrada, salida, laterales). Validación: esfera a Re 100 (Cd ≈ 1,09 ±5 %).

## Cómo retomar tras una pausa

1. Leer `docs/STATE.md` y `docs/PLAN.md`.
2. Si falta `workflow/`, ejecutar el instalador (ver `AGENTS.md`).
3. `/study` para recargar las convenciones.
