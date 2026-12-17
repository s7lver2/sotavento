# Estado

**Hito actual:** M5 terminado (motor CUDA + API local). M2 (visor) y M3 (importación) en curso.
**Actualizado:** 17 dic 2026

## Hecho

### M0 — bootstrap (terminado)

- Repo git en `main`, ClaudeChan en `workflow/` (ignorado por git), hook `SessionStart` corregido (git-bash por ruta corta), MCP `workflow` en `opencode.json`, `AGENTS.md`.
- `web/`: Vite 8 + React 19 + TypeScript 7. `python tools/build.py` levanta el dev en `:5173`; con `--build` genera `web/dist`.
- `native/smoke/`: prueba de toolchain CUDA (RTX 4070 SUPER, CUDA 13.2, MSVC 2022, Ninja).
- Documentos: `PLAN.md`, `STATE.md`, `DECISIONES.md`, `APRENDIZAJE.md`, `SOLVER-SPEC.md`, `CATALOGO.md`.

### M1 — solver en WebGPU (terminado; se queda como preview)

- Kernel D3Q19 (patrón AA, BGK) con caja periódica, túnel de viento y cavidad; fuerza por intercambio de momento. Validación en verde: Taylor-Green 0,58 %, cavidad 0,0146, esfera D=24 Cd 1,174.
- No recibe más funciones: su medida de fuerza tiene un sesgo de ~0,9 % a la baja (escala 1e-4) y el navegador no pasa de unos 20 M de celdas.

### M5 — motor CUDA y API local (terminado)

- `native/`: `lbm_cuda.exe` (C++17 + CUDA 13.2, CMake + Ninja, `native/build.ps1`). Kernel D3Q19 con patrón AA, BGK y Smagorinsky opcional (`smagorinsky_cs`), modos periódico, túnel y cavidad, y fuerza por intercambio de momento con acumulador de 64 bits (escala 1e-7), menos el término estático de la presión ambiente (nulo para un sólido cerrado; sin él, un coche apoyado en el suelo daba un Cl de −80). Lee un fichero de caso y escribe `status.json`, `forces.csv`, `live.bin` y `final.bin`; `--gpu` imprime el nombre de la GPU.
- `tools/cases.py` genera casos y `python tools/validate_cuda.py` valida: Taylor-Green 0,72 %, cavidad 0,0147, esfera Re 100 con D=24 Cd 1,185 (8,7 %) y con D=64 Cd 1,183 (8,5 %). Esfera a Re 1000 con D=32: 14,1 % con C_s = 0,08 y 18,8 % con C_s = 0,12.
- Rendimiento: 1500-2400 MLUPS; 37 M de celdas con 6,2 GB de VRAM en 10 min.
- `backend/server.py`: API local (Starlette + uvicorn) con trabajos, estado, fuerzas y snapshots; adjuntos comprimidos con gzip; sirve `web/dist` y `/catalog`. `python backend/tests/test_api.py` (19 comprobaciones) y `python tools/check_api.py` (API + motor real) en verde.
- El error de la esfera a Re 100 está desglosado en `docs/SOLVER-SPEC.md` (sección 10): escalón, bloqueo, distancia a la entrada y un resto de ~2 %.

## En curso

- **M2 (visor WebGL2)** y **M3 (importación y catálogo)**: un subagente de NVIDIA (Nemotron 3.5 Super) cada uno, a partir del código a medias que dejaron dos agentes interrumpidos.
- Shell de la aplicación (`web/src/App.tsx`, `styles.css`, `sim.ts`, `catalog.ts`, `api/client.ts`): escrito y sin errores de tipos, pendiente de probar con el visor y la importación.

## Siguiente paso

- Integrar visor e importación, probar la app de punta a punta (elegir modelo → simular → ver el flujo en vivo) y hacer el commit de M2 + M3.
- Después: M4 (modos y educativo) y M6 (F1: suelo móvil, ruedas, desglose por piezas).

## Cómo retomar tras una pausa

1. Leer `docs/STATE.md` y `docs/PLAN.md`.
2. Si falta `workflow/`, ejecutar el instalador (ver `AGENTS.md`).
3. `python tools/validate_cuda.py` para comprobar que el motor sigue en verde.
4. `python backend/server.py` para la edición local (sirve `web/dist` en http://127.0.0.1:8787).
