# Estado

**Hito actual:** M8 en progreso (pulido y despliegue final).
**Actualizado:** 21 dic 2026

## Hecho

### M0 — bootstrap (terminado)

- Repo git en `main`, workflow en `workflow/` (ignorado por git), hook `SessionStart` corregido (git-bash por ruta corta), MCP `workflow` en la configuración local, `AGENTS.md`.
- `web/`: Vite 8 + React 19 + TypeScript 7. `python tools/build.py` levanta el dev en `:5173`; con `--build` genera `web/dist`.
- `native/smoke/`: prueba de toolchain CUDA (RTX 4070 SUPER, CUDA 13.2, MSVC 2022, Ninja).
- Documentos: `PLAN.md`, `STATE.md`, `DECISIONES.md`, `APRENDIZAJE.md`, `SOLVER-SPEC.md`, `CATALOGO.md`.

### M1 — solver en WebGPU (terminado; se queda como preview)

- Kernel D3Q19 (patrón AA, BGK) con caja periódica, túnel de viento y cavidad; fuerza por intercambio de momento. Validación en verde: Taylor-Green 0,58 %, cavidad 0,0146, esfera D=24 Cd 1,174.
- No recibe más funciones: su medida de fuerza tiene un sesgo de ~0,9 % a la baja (escala 1e-4) y el navegador no pasa de unos 20 M de celdas.

### M5 — motor CUDA y API local (terminado)

- `native/`: `lbm_cuda.exe` (C++17 + CUDA 13.2, CMake + Ninja, `native/build.ps1`). Kernel D3Q19 con patrón AA, BGK y Smagorinsky opcional (`smagorinsky_cs`), modos periódico, túnel y cavidad, y fuerza por intercambio de momento con acumulador de 64 bits (escala 1e-7), menos el término estático de la presión ambiente (nulo para un sólido cerrado; sin él, un coche apoyado en el suelo daba un Cl de −80). Lee un fichero de caso y escribe `status.json`, `forces.csv`, `live.bin` y `final.bin`; `--gpu` imprime el nombre de la GPU.
- `tools/cases.py` genera casos y `python tools/validate_cuda.py` valida: Taylor-Green 0,72 %, cavidad 0,0147, esfera Re 100 con D=24 Cd 1,185 (8,7 %) y con D=64 Cd 1,183 (8,5 %). Esfera a Re 1000 con D=32: 14,1 % con C_s = 0,08.
- Rendimiento: 1500-2400 MLUPS; 37 M de celdas con 6,2 GB de VRAM en 10 min.
- `backend/server.py`: API local (Starlette + uvicorn) con trabajos, estado, fuerzas y snapshots; adjuntos comprimidos con gzip; sirve `web/dist` y `/catalog`. `python backend/tests/test_api.py` (19 comprobaciones) y `python tools/check_api.py` (API + motor real) en verde.
- El error de la esfera a Re 100 está desglosado en `docs/SOLVER-SPEC.md` (sección 10): escalón, bloqueo, distancia a la entrada y un resto de ~2 %.
- **Precisión:** se mantiene float32. El modo half (FP16) no cumple la regla de que el error de Cd no empeore más de un 1 % respecto a float32, así que no se adopta en el motor CUDA.

### M3 — importación y catálogo (terminado)

- `web/src/import/`: parsers de STL (binario y ASCII), OBJ y GLB (con Draco), colocación en el túnel y voxelización a campo de distancias (BVH, banda estrecha, relleno por inundación y engordado de piezas finas) en un worker. Autotest: `node tools/import_selftest.mjs` (56/56 comprobaciones).
- Decodificador Draco vendorizado en `web/src/import/draco/` (Google Draco 1.5.9, Apache-2.0), sin CDN ni dependencia en tiempo de ejecución.
- Catálogo: 35 modelos con licencia libre (CC0/CC-BY/dominio público) en `catalog/raw/` y `catalog/models/`. 5 modelos de alta fidelidad (>50k triángulos) convertidos o descartados:
  - `nasaj-space-shuttle-a` (NASA, dominio público, 212,608 tris) ✅ convertido
  - `si-bell-x-1` (Smithsonian, CC0, 99,755 tris) ✅ convertido
  - `si-apollo-11-cm` (Smithsonian, CC0, 481,452 tris) ✅ convertido
  - `coche-khronos-toycar` (Khronos, CC0, 108,936 tris) ✅ convertido
  - `gh-carconcept` (Khronos, CC-BY-4.0, 213,347 tris) ❌ **descartado** por logotipos/insignias embebidos (regla "sin logotipos")
- Totales: ~100.5 MB en catálogo; todos los modelos tienen metadata completa (id, name, category, license, author, source, min/max, triangles, vertices).

### M4 — modos y educativo (terminado)

- Controles del visor (pause/cancel/resume), indicador de convergencia, etiquetas de precisión por modo (±20/±15/±10/±8 %), panel educativo con física del solver.
- Atribución de licencias, agrupación por categorías, ETA de simulación, convergencia, materiales por pieza y selector de precisión numérica.
- Simetría de plano (media rejilla) y aviso de VRAM libre de la GPU antes de lanzar.

### M2 — visor WebGL2 y shell (terminado)

- `web/src/viewer/`: renderizador propio sin librerías: cámara orbital con inercia, malla con color por presión (Cp) o por materiales, humo, plano de corte, sombra de contacto y fundidos. Materiales por pieza con sombreado físico sencillo. Página de prueba: `viewer.html`.
- `web/src/App.tsx`: shell de la aplicación (modelo, calidad, viento, vista, materiales, simulación y resultados), con estética de laboratorio minimalista. Piezas por componentes conexas (`web/src/parts.ts`).
- Edición local: `python backend/server.py` sirve `web/dist` en http://127.0.0.1:8787.
- Entorno procedural del túnel en `web/src/viewer/tunnel.ts`: tobera con rectificador, cinta, plataforma, difusor con ventilador giratorio, tiras de luz y rejilla del suelo.

### M6/M7 — primera pasada (integrada; quedan extras)

- M6: entorno del túnel, **suelo con rejilla desplazándose en +x** (cinta transportadora real; rectángulo y sombra fijos en el mundo; se detiene con `prefers-reduced-motion`), materiales por pieza.
- Pendiente de M6: ruedas giratorias reales (se retiraron las primitivas rotas), desglose de fuerzas por piezas en la UI, DRS y validación con el cuerpo de Ahmed.
- M7: la convergencia y la nota provisional ya se muestran en «Resultado»; el comparador A/B, los barridos y la exportación siguen pendientes.

### M8 — pulido en curso (19 dic 2026)

- **Fix carga de modelo:** eliminado el bloque de «ruedas primitivas» de `viewer.ts` (código placeholder roto: `new Mat4()` sobre un alias de tipo, `_meshBounds` inexistente, `mesh.positions` es un `WebGLBuffer`) que lanzaba excepción en el render loop al cargar cualquier modelo. Eliminado también el `gl.disable(gl.BLEND); gl.depthMask(true)` que se colaba tras el suelo y rompía la transparencia de aristas, humo y plano de corte.
- **Suelo y entorno:** el shader del suelo ya no rota la escena entera: desplaza solo la rejilla (`uFloorShift`) a lo largo del flujo y deja rectángulo y sombra fijos. Túnel y rejilla más legibles (paleta de `tunnel.ts` y `colormaps.ts`), tiras de luz más anchas.
- **UI/UX:** rediseño del panel con tokens OKLCH de contraste corregido, `color-scheme: dark`, foco de 2 px, cabecera con marca y estado de fase real, `CdChart` reescrito (hooks siempre arriba, medición con `ResizeObserver`, tooltip con coordenadas reales, sin `Sparkline` duplicada), HUD visible durante `running` y `done`, leyenda solo cuando hay datos, acordeones plegados por defecto (Modelo/Calidad/Viento/Vista abiertos), Resultado con desplazamiento automático al terminar, estado vacío con nota y velo de contraste, móvil con `dvh`, favicon inline, formularios accesibles (checkbox Simetría y toggle de material como `<label>`, radios de precisión en columna, `role=alert`/`role=progressbar`).
- **Simetría de plano (corregida el 19 dic 2026):** con simetría se simula la mitad `y ∈ [0, W/2]` y se refleja. La malla **no se desplaza** (`shiftY(-W/2)` sacaba media pieza del dominio y la dejaba pegada a la pared); la mitad inferior del modelo ya cae en esa mitad y su plano de simetría es `y = W/2`. `mirrorSnapshot`/`mirrorMaterial` leen con el stride de la media rejilla y escriben con el de la completa (antes pisaban las losas con `z ≥ 1`). `area` es el área frontal de la mitad: la fuerza que devuelve el motor también es la mitad, así que `Cd = F_mitad / (½ρU² A_mitad)` es el del cuerpo completo; doblar el área daba la mitad de Cd. `isSymmetric` voxeliza en una rejilla gruesa centrada en `y = W/2` (con `ny` par) y compara mitades. F1 Kenney en modo rápido: Cd 1,035 en rejilla completa y 1,007 con simetría (2,7 %), Cl 0,725 frente a 0,715; ~31 s frente a ~11 s con SwiftShader.
- **Robustez:** token de generación + `AbortController` para que cancelar durante la voxelización o cambiar de modelo no deje trabajos huérfanos ni pinte datos viejos; `apply` deriva la rejilla completa de `job` (no del plan actual); calidad, simetría y largo quedan deshabilitados mientras simula; errores de WebGL2 se muestran en el lienzo en vez de desmontar la app; validación de longitudes en `parseSnapshot`/`parseMeshBin` y `api.cancel`.
- **Simetría, ángulo de viento e interfaz en inglés (20 dic 2026):**
  - **Simetría seleccionable:** el `useEffect` revertía la casilla a `false` cuando `isSymmetric` fallaba (solo `f1-kenney-race` pasaba el umbral 0,005). Ahora el umbral es 0,01 (Kenney sedan y locomotora también pasan), la casilla se puede marcar siempre (con la pista «mirrors one half» si el modelo es asimétrico) y la elección manual se conserva al cambiar calidad o ángulo. Se deshabilita solo mientras simula o con un ángulo distinto de 0°/180°.
  - **Ángulo del viento:** nuevo `web/src/rotate.ts` (`yaw`) que gira la malla sobre z en el túnel; el viento sigue en +x, sin tocar el solver. Deslizador en Wind de −180° a 180° (paso 5°), indicado en la leyenda. La simetría de plano solo se aplica con 0° o 180°.
  - **Interfaz:** todo en inglés y sin textos innecesarios (fuera «Qué estás viendo», glosario, notas de campo, ayuda de materiales y notas de túnel; decimales con punto; categorías del catálogo traducidas en la UI; nombres de materiales, etiquetas de calidad/viento, errores del cliente/importación/voxelización/solver/visor y mensajes del servidor traducidos). La locomotora de Kenney pasa a «Steam Locomotive (Train Kit)» y «credits» en `catalog/index.json` y su JSON.
  - **Humo del peine (rake):** deslizadores para **Columns** (1–15, antes 1/3/5/7) y **Lines** por columna (1–128, por defecto 48; antes automático con tope 64). El sistema de partículas sube a 48 000 y admite hasta 15 × 128 = 1920 toberas; la separación entre columnas se estrecha a partir de 7 para que el grupo quepa en el túnel y el `offset` mantiene el peine dentro del ancho.
  - **Verificado:** `tsc --noEmit` limpio; `vite build` correcto; `python backend/tests/test_api.py` TODO OK; en vivo la casilla persiste en bici/F1/sedán, el ángulo 30° deshabilita la simetría y la leyenda muestra `yaw +30°`, simulación con `yaw +30°` termina en `phase-done` (Cd 1,209, Cl 0,457), capturas 1440×900 y 390×844 sin errores de consola; humo con 1×48, 3×128 y 15×128 columnas×rayos sin errores de consola.
- **Verificado:** `tsc --noEmit` limpio; F1 Kenney en modo rápido simulada hasta `phase-done` en headless con simetría activada (Cd 1,007, Cl 0,715, 52 intervalos, ~11 s con SwiftShader; sin simetría Cd 1,035, ~31 s); cancelar en `phase-voxelizing` vuelve a `idle` sin error y una nueva simulación termina bien; capturas 1440×900 y 390×844 sin errores de consola.

### M8 — paquete de demo (21 dic 2026)

- `tools/package.py` genera `sotavento-minimax-m4.zip` con lista blanca (sin configuración local del editor, `node_modules`, builds, jobs, originales del catálogo ni documentos internos) y comprueba que no queden marcas ajenas a MiniMax M4 ni rutas personales.
- La cabecera muestra «Technical demo for MiniMax M4» (versión corta en móvil), el título de la página la incluye y `README.md` presenta el paquete en inglés con arranque, funciones y validación; `requirements.txt` añade dependencias Python.
- Catálogo y `docs/CATALOGO.md`: autor `Mint` sin otras marcas; interfaz y atribución limpias.
- Documentos internos (`PLAN`, `STATE`, `DECISIONES`), `AGENTS.md`, `.gitignore` y los `SOURCE.md` del catálogo sin referencias a marcas ajenas; la configuración local del editor y del workflow deja de versionarse (sigue en local).
- **Snapshots en vivo sin carreras:** `native/src/main.cpp` escribe cada snapshot en un `.tmp` y lo renombra sobre el destino (reintentos hasta ~5 s); `backend/server.py` lee `live.bin`/`final.bin` y `forces.csv` completos en memoria, reintenta `PermissionError` en snapshots y responde 503 si no puede, con `Cache-Control: no-store`. Validado en vivo con F1 Mint, Speedster a +20° y Bell X-1; `python backend/tests/test_api.py` en verde y sin errores de consola.
- **README de presentación:** `README.md` en inglés con capturas reales (`docs/assets/screenshot-pressure.png`, `-smoke.png`, `-volume.png`, `-mobile.png`), badge de shields.io, iconos de skillicons.dev, diagrama de arquitectura Mermaid y arte de marca propio en `docs/assets/`: `banner.svg` (1200×320, animado), `footer.svg` (1200×102, animado), `logo.svg` y `logo-mark.svg`, con texto convertido a trazados (Bahnschrift y Cascadia Mono) para que no dependan de fuentes externas. Corrige la nota antigua de «preview WebGPU» (la app simula con la API local + `lbm_cuda.exe`; el solver WGSL es validación en navegador) y avisa de que el zip no trae el ejecutable del motor. `tools/package.py` añade `.svg` a `TEXT_EXT` para revisar también los SVG; el favicon de `web/index.html` usa la nueva marca y `web/dist` está recompilado.

## Limitaciones conocidas

- Los materiales se guardan solo en memoria: se recuperan al volver a elegir el modelo, pero no al recargar la página.
- La simetría del modelo usa el umbral 0,01 de `isSymmetric`; los modelos claramente asimétricos se pueden marcar igualmente, pero el resultado será el de la mitad reflejada. Solo vale con el modelo a 0° o 180° respecto al viento; en la rejilla media las paredes del túnel son de deslizamiento libre, igual que el plano de simetría.
- Las piezas son componentes conexas de la malla: un modelo de una sola malla da una sola pieza (el monoplaza de Mint); el de Kenney da carrocería y cuatro ruedas.
- La longitud de estela del humo es fija; no depende de la velocidad.
- El Reynolds efectivo lo limita la rejilla (ver `docs/APRENDIZAJE.md`): los números sirven para comparar, no como valor absoluto.
- Los snapshots y fuerzas se limpian: solo se conservan los 3 trabajos más recientes.
- En modo web estático (sin backend local) no hay simulación CUDA; el solver WGSL de `web/src/solver/` queda como validación en navegador.

## Siguiente paso

- **M8 (resto):** atribuciones de modelos en el repo, prueba en Firefox/Edge y en un portátil con GPU integrada, y sitio estático.
- **M6 (resto):** ruedas giratorias y desglose por piezas coherente; validación con el cuerpo de Ahmed.
- **M7 (resto):** comparador A/B, barridos y exportación de informe.

## Cómo retomar tras una pausa

1. Leer `docs/STATE.md` y `docs/PLAN.md`.
2. Si falta `workflow/`, ejecutar el instalador (ver `AGENTS.md`).
3. `python tools/validate_cuda.py` para comprobar que el motor sigue en verde (Taylor-Green, cavidad, esfera).
4. `python tools/build.py` (dev en `:5173`) y `python backend/server.py` (API y edición local en `:8787`).
5. Para capturas: `node tools/shot.mjs http://localhost:5173/ salida.png --size 1440x900 --wait 2500 --step "<js>" --pause 2500` (Vite escucha en `localhost`, no en `127.0.0.1`; `--pause` solo se lee una vez).
