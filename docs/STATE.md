# Estado

**Hito actual:** M0 — bootstrap
**Actualizado:** 16 dic 2026

## Hecho

- Repo git en `main`.
- ClaudeChan instalado en `workflow/` (ignorado por git).
- Hook `SessionStart` corregido: usa git-bash por ruta corta (`C:/PROGRA~1/Git/bin/bash.exe`), porque el primer `bash` del PATH es el de WSL y no entiende rutas `E:/...`.
- MCP `workflow` registrado en Claude Code (local) y en OpenCode (`opencode.json`, protocolo `legacy`).
- `AGENTS.md` con la regla de bootstrap y las convenciones del proyecto.
- Estructura: `web/`, `native/`, `backend/`, `tools/`, `docs/`, `.crew/`.

## En curso

- Scaffold de `web/` (Vite + React + TypeScript).
- Prueba de toolchain CUDA en `native/`.

## Siguiente paso

- M1: solver LBM 3D en WebGPU + validación. Empezar por `docs/SOLVER-SPEC.md` y el kernel D3Q19 in-place.

## Cómo retomar tras una pausa

1. Leer `docs/STATE.md` y `docs/PLAN.md`.
2. Si falta `workflow/`, ejecutar el instalador (ver `AGENTS.md`).
3. `/study` para recargar las convenciones.
