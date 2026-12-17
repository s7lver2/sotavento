# Estado

**Hito actual:** M2 (visor) y M3 (importación) terminados. Siguiente: M4 (modos y educativo).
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

### M3 — importación y catálogo (terminado)

- `web/src/import/`: parsers de STL (binario y ASCII), OBJ y GLB (con Draco), colocación en el túnel y voxelización a campo de distancias (BVH, banda estrecha, relleno por inundación y engordado de piezas finas) en un worker. Autotest: `node tools/import_selftest.mjs` (36 comprobaciones).
- Decodificador Draco vendorizado en `web/src/import/draco/` (Google Draco 1.5.9, Apache-2.0), sin CDN ni dependencia en tiempo de ejecución.
- Catálogo: 12 modelos con licencia libre en `catalog/raw/` (CC0 o dominio público, con su `SOURCE.md`; tabla en `docs/CATALOGO.md`) y 11 convertidos en `catalog/models/`. El X-57 de la NASA (1,37 M de triángulos) se parsea, pero no se convierte por peso.

### M2 — visor WebGL2 y shell (terminado)

- `web/src/viewer/`: renderizador propio sin librerías: cámara orbital con inercia, malla con color por presión (Cp) o por materiales, humo, plano de corte, sombra de contacto y fundidos. Materiales por pieza con sombreado físico sencillo. Página de prueba: `viewer.html`.
- `web/src/App.tsx`: shell de la aplicación (modelo, calidad, viento, vista, materiales, simulación y resultados), con estética de laboratorio minimalista. Piezas por componentes conexas (`web/src/parts.ts`).
- Edición local: `python backend/server.py` sirve `web/dist` en http://127.0.0.1:8787.

## Limitaciones conocidas

- Los materiales se guardan solo en memoria: se recuperan al volver a elegir el modelo, pero no al recargar la página.
- Las piezas son componentes conexas de la malla: un modelo de una sola malla da una sola pieza (el monoplaza de Mint); el de Kenney da carrocería y cuatro ruedas.
- La longitud de estela del humo es fija; no depende de la velocidad.
- El Reynolds efectivo lo limita la rejilla (ver `docs/APRENDIZAJE.md`): los números sirven para comparar, no como valor absoluto.

## Siguiente paso

- M4 (modos y educativo): pausa, cancelar y reanudar; indicador de convergencia; recorridos guiados; etiqueta de precisión por modo.
- Después: M6 (F1: suelo móvil, ruedas, desglose por piezas), M7 (comparador A/B, nota) y M8 (pulido y despliegue).

## Cómo retomar tras una pausa

1. Leer `docs/STATE.md` y `docs/PLAN.md`.
2. Si falta `workflow/`, ejecutar el instalador (ver `AGENTS.md`).
3. `python tools/validate_cuda.py` para comprobar que el motor sigue en verde.
4. `python tools/build.py` (dev en `:5173`) y `python backend/server.py` (API y edición local en `:8787`).
