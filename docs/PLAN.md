# Plan: túnel de viento virtual en el navegador

**Fecha:** 16 dic 2026
**Estado:** acordado tras la entrevista inicial; M0 en curso (16 dic 2026)
**Nombre:** Sotavento (elegido el 16 dic 2026). `airflow` descartado por choque con Apache AirFlow. La carpeta de trabajo sigue siendo `E:\airflow`; el nombre del producto y del repositorio es Sotavento.
**Siguiente paso:** M1 (solver LBM en WebGPU + validación). Estado vivo en `docs/STATE.md`.

---

## 1. Qué construimos

**Sotavento** es un túnel de viento virtual que corre en el navegador. Eliges un modelo del catálogo o subes el tuyo, eliges modo y viento, y ves **en directo** cómo se desarrolla el flujo a su alrededor:

- Números: Cd (resistencia), Cl (carga aerodinámica) y balance delante/detrás.
- Mapa de presión sobre la superficie.
- Líneas de corriente y humo.
- Vorticidad y estela.
- Comparador A/B entre ejecuciones.
- Nota y ranking de aerodinámica.
- Modo educativo que explica qué estás viendo.

**Lo que no es:** un sustituto de un túnel de viento real ni de un CFD de ingeniería. Sirve para entender y comparar. Los números son comparables entre ejecuciones; el valor absoluto es aproximado. La precisión real se mide en M1 y M6, y la interfaz debe mostrar siempre el modo usado y su precisión estimada.

---

## 2. Decisiones de la entrevista

| Tema | Decisión | Consecuencia |
|---|---|---|
| Propósito | Aprender y disfrutar | Lo visual manda; física explicada en cada hito; modo educativo |
| Usuarios | Otros en sus propios PCs | Sin servidor: edición web estática + edición local con backend |
| Arquitectura | Navegador + backend local | WebGPU en el navegador (rápido, estándar, fino) + CUDA local (fino, ultra) |
| Backend local | CUDA desde el principio | Dos solvers (WGSL y CUDA) con una misma especificación y una misma validación |
| Precisión | Varios modos | Presets con tiempo, memoria y precisión estimados antes de lanzar |
| Modos | Calidad, usuario, educativo y viento | Los cuatro: rápido/estándar/fino, simple/experto, educativo, lento/real/extremo |
| Catálogo | Subida del usuario + modelos realistas de terceros | Pipeline de importación; licencias CC0, CC-BY o dominio público |
| Origen de modelos | Los busco yo con licencia libre; el usuario descarga lo que pida login | Lista de candidatos en M3 |
| Dimensión | 3D directo | LBM 3D desde el primer día, validado con casos simples |
| Dibujo | WebGL2 propio, sin Three.js | Renderizador propio + puente de snapshots desde WebGPU |
| Stack | React + TypeScript (Vite) | WebGL2 para dibujar, WebGPU para calcular |
| Resultados | Todos, y en tiempo real | M2 (en vivo), M6 (fuerzas por piezas), M7 (A/B, nota) |
| Validación | Obligatoria | Casos de referencia antes de construir encima |
| Tests | Sin tests unitarios | Convención ClaudeChan; la validación física los sustituye |
| Tiempo | Irregular, a rachas | Hitos autocontenidos y `docs/STATE.md` para retomar |
| Voz | Claude-chan (kawaii) | Envolvente kawaii; código, comandos y salidas exactos |
| Nombre | Renombrar | `airflow` descartado |

---

## 3. Arquitectura

```
 NAVEGADOR (edición web)                          PC DEL USUARIO (edición local)
┌────────────────────────────────────┐          ┌──────────────────────────────┐
│ React ──► Visor WebGL2 (propio)    │◄─snapshots─│ Backend local (Python)      │
│   │               ▲                │          │  API HTTP + sirve web/dist   │
│   ├─► Solver WebGPU (WGSL) ────────┼─lectura──┤  lbm_cuda.exe (C++/CUDA)     │
│   └─► Worker: STL/OBJ/GLB → SDF    │          │  (modos fino y ultra)        │
└────────────────────────────────────┘          └──────────────────────────────┘
```

- **Contrato de datos único ("snapshot"):** rejilla, densidad, velocidad, máscara sólida, fuerzas y presión por vértice. El visor no sabe quién calculó, así que el solver del navegador y el backend local son intercambiables.
- **Edición web:** sitio estático. Solo navegador: modos rápido y estándar (y fino si la GPU da).
- **Edición local:** la sirve el backend en `localhost` y añade fino y ultra con CUDA.
- **Puente WebGPU → WebGL2:** el solver escribe cada pocos pasos un snapshot reducido (campos muestreados a menor resolución); se lee a CPU y se sube al visor. Unos pocos MB, 10-20 veces por segundo.
- **Sin WebGPU:** no hay simulación en el navegador, pero el visor WebGL2 sigue funcionando para ver resultados del backend local.

---

## 4. Stack

| Capa | Elección |
|---|---|
| Frontend | Vite + React + TypeScript |
| Dibujo | WebGL2 con renderizador propio (cámara orbital, mallas, cortes, partículas, HUD). Sin Three.js |
| Solver navegador | WebGPU compute (WGSL), en un Web Worker |
| Importación | Parsers propios STL/OBJ/GLB; campo de distancias en un worker (BVH + número de enrollamiento) |
| Backend local | Python (Starlette + uvicorn) que lanza y vigila `lbm_cuda.exe`; C++17 + CUDA 13.2 + CMake + MSVC 2022 BuildTools |
| Herramientas | `tools/` en Python: `build.py`, `package.py`, `validate.py`, `validate_cuda.py`, `cases.py`, `check_api.py`. Puerto fijo |
| Documentación | `docs/PLAN.md`, `STATE.md`, `DECISIONES.md`, `APRENDIZAJE.md`, `SOLVER-SPEC.md`, `CATALOGO.md` |

---

## 5. Especificación del solver (común a WGSL y CUDA)

Las dos implementaciones siguen esta misma especificación, que se detalla en `docs/SOLVER-SPEC.md` durante M1.

- **Método:** Lattice Boltzmann 3D, red D3Q19, patrón AA (dos buffers): 38 floats por celda. Libre de carreras por construcción; ver `docs/SOLVER-SPEC.md`.
- **Colisión:** BGK + LES tipo Smagorinsky (C_s ≈ 0,1-0,12), con limitador de τ efectivo. Si la estabilidad lo exige, pasar a colisión regularizada o MRT.
- **Geometría:** campo de distancias (SDF) muestreado a la rejilla; máscara sólida por signo.
- **Paredes:** rebote (bounce-back) con velocidad de pared, para suelo móvil y ruedas giratorias.
- **Entrada:** equilibrio con velocidad impuesta. **Salida:** gradiente cero + zona de amortiguación. **Laterales y techo:** deslizamiento libre.
- **Fuerzas:** intercambio de momento en los enlaces de rebote. Cd y Cl con el área frontal proyectada de la máscara.
- **Presión:** densidad de las celdas de fluido adyacentes a la pared, mapeada a los vértices de la malla.
- **Unidades de malla:** U = 0,1 (Ma ≈ 0,17); ν = U·L/Re, con L en celdas.
- **Piezas finas:** el preprocesado engorda lo que sea más fino que ~1,5 vóxeles.
- **Salidas cada N pasos:** snapshot de campos (reducido), fuerzas, presión por vértice, paso y tiempo.

### Casos de validación obligatorios

| Caso | Referencia | Tolerancia objetivo | Medido (CUDA) |
|---|---|---|---|
| Decaimiento de vórtices de Taylor-Green, 64³ | Viscosidad teórica | ±2 % | 0,72 % |
| Cavidad con tapa móvil, Re 100, 128² | Perfil de u de Ghia et al. 1982 en la línea central | Desviación máx de u/U < 0,03 | 0,0147 |
| Esfera, Re 100, D = 24 | Cd ≈ 1,09 | ±10 % | 8,7 % |
| Esfera, Re 100, D = 64 | Cd ≈ 1,09 | ±10 % | 8,5 % |
| Esfera, Re 1000 | Cd ≈ 0,47 | ±15 % | 14,1 % (D = 32, C_s = 0,08) |
| Cubo, Re alto | Cd ≈ 1,05 | ±15 % | pendiente |
| Cuerpo de Ahmed, 25° (M6) | Cd ≈ 0,298 | ±15 % | pendiente |

---

## 6. Modos

El túnel se dimensiona a partir del modelo: 2,5 × su largo, 5 × su ancho y 2,5 × su alto, con la nariz a 0,8 × su largo de la entrada. Con un coche el bloqueo queda en torno al 6 %, que es lo que hace falta para que el Cd no salga inflado (ver `docs/SOLVER-SPEC.md`, sección 10). Los modos fijan el número de celdas; el vóxel sale del tamaño del túnel.

| Modo | Celdas | VRAM | Tiempo (RTX 4070 SUPER, CUDA) | Para qué |
|---|---|---|---|---|
| Rápido | 3 M | 0,5 GB | ~30 s | Ver el flujo y comparar formas |
| Estándar | 12 M | 1,8 GB | ~3 min | Cd y Cl comparables entre ejecuciones |
| Fino | 30 M | 4,5 GB | ~11 min | Mejor estela; GPUs de 6 GB o más |
| Ultra | 55 M | 8,2 GB | ~24 min | Lo más cerca de un túnel que llegaremos; solo GPUs de 12 GB |

Tiempos para un coche de 5,5 m (túnel de 14 × 10 × 2,5 m), con 6 tiempos de paso del flujo por el dominio y el rendimiento medido del motor CUDA (1500-2400 MLUPS). El tiempo crece más rápido que el número de celdas porque, al afinar el vóxel, también hacen falta más pasos.

**Límite real de memoria:** el tope de 2 GB por buffer de WebGPU no es el único. Windows limita la memoria de GPU que se puede comprometer y una asignación de varios GB puede fallar con `E_OUTOFMEMORY` aunque la GPU tenga memoria libre. La app debe sondear la asignación al elegir modo y bajar de resolución si falla.

Además:

- **Viento:** lento / real / extremo. Cada modo fija la viscosidad (τ₀ = 0,56 / 0,52 / 0,505) y con ella el Reynolds efectivo, que es el que cabe en la rejilla; la interfaz muestra ese Reynolds, no el de un objeto real.
- **Vista:** simple (todo por defecto) / experto (todos los parámetros).
- **Educativo:** glosario, explicaciones contextuales y recorridos guiados.

---

## 7. Hitos

Cada hito es autocontenido: un commit al terminar (convención ClaudeChan) y `docs/STATE.md` actualizado para poder retomarlo tras una pausa. Las sesiones son orientativas.

**Orden revisado (17 dic 2026).** El producto en CUDA es el camino principal. Orden de trabajo: M0 → M1 → M5 (motor CUDA y API) → M2 (visor) → M3 (importación) → M4 (modos) → M6 → M7 → M8. El solver del navegador (M1) se queda como preview rápido y no recibe más funciones hasta que CUDA esté a la par.

### M0 — Bootstrap (1 sesión)

- `git init` en `E:\airflow`.
- Instalar ClaudeChan (`workflow/`, skills, `/study`, hook, MCP).
- Corregir el hook de `SessionStart`: en este equipo el primer `bash` del PATH es el de WSL y no entiende rutas `E:/...`; apuntarlo a git-bash.
- Registrar el MCP `workflow` en `opencode.json` para que también esté disponible en OpenCode.
- Añadir la regla de bootstrap de ClaudeChan al `AGENTS.md` global de OpenCode (ya existe en `C:\Users\NICKE\.claude\CLAUDE.md`).
- Estructura del repo, Vite + React + TypeScript, `tools/build.py` y `tools/package.py`, puerto fijo.
- Documentos de `docs/`.
- **Prueba de toolchain CUDA:** compilar y ejecutar un kernel trivial con CMake + MSVC + nvcc.

**Hecho cuando:** la app vacía arranca en dev, el workflow responde, y el kernel trivial de CUDA corre en la GPU.

### M1 — Solver LBM en WebGPU + validación (4-6 sesiones)

- Kernel WGSL D3Q19 in-place con BGK + Smagorinsky.
- Geometría desde SDF, rebote con velocidad de pared, entrada/salida, suelo móvil.
- Fuerzas por intercambio de momento.
- `tools/validate.py` con los casos de referencia.
- Medición de velocidad (MLUPS) y de memoria real; ajuste de los presets.

**Hecho cuando:** los casos de referencia pasan las tolerancias de la sección 5 y hay medidas reales de rendimiento y memoria.
**Qué aprendes:** qué es LBM, número de Reynolds, viscosidad, Cd, condiciones de contorno.

### M2 — Visor WebGL2 (3-4 sesiones)

- Renderizador propio: cámara orbital, malla con color por vértice (presión), planos de corte, partículas de humo, ejes y HUD.
- Puente de snapshots WebGPU → WebGL2.
- Vista en vivo durante la simulación.

**Hecho cuando:** ves una esfera con el flujo desarrollándose en vivo, con presión y humo, a 10 fps o más en modo rápido.
**Qué aprendes:** presión, vorticidad, líneas de corriente.

### M3 — Importación y catálogo (3-4 sesiones)

- Parsers STL (binario y ASCII), OBJ y GLB.
- SDF en un worker: BVH, distancia exacta y número de enrollamiento para mallas no cerradas.
- Interfaz de subida: escala a tamaño real, orientación y dirección del viento.
- `tools/import_model.py`: limpieza, escala, SDF precalculado, miniatura y ficha.
- Catálogo con fichas de licencia y atribución; un modelo por categoría como mínimo.
- Lista de candidatos con login para que el usuario los descargue.

**Hecho cuando:** subes un STL propio, lo ves, lo simulas en modo rápido, y el catálogo tiene al menos un modelo por categoría con su licencia.
**Qué aprendes:** qué es un campo de distancias y por qué importa la resolución.

### M4 — Modos y educativo (3 sesiones)

- Presets de calidad con detección de límites de la GPU y estimación de tiempo y memoria.
- Viento lento/real/extremo; vista simple/experto.
- Modo educativo: glosario, explicaciones contextuales, recorridos guiados.
- Pausa, cancelar y reanudar; indicador de convergencia.

**Hecho cuando:** alguien que llega por primera vez pulsa simular en modo simple y entiende qué está viendo sin salir de la app.
**Qué aprendes:** capa límite y por qué cambia todo con el viento.

### M5 — Motor CUDA y API local (siguiente hito)

- `native/`: proyecto CMake con `lbm_cuda.exe` (C++17 + CUDA 13.2). Kernel D3Q19 con patrón AA, BGK, contornos de túnel y fuerza por intercambio de momento: traducción directa del kernel WGSL.
- Formato de caso propio (parámetros + material + SDF) y snapshots binarios. Herramientas en Python para generar casos.
- Validación con los mismos tres casos (Taylor-Green, cavidad, esfera) y prueba de resolución: esfera a D = 64.
- `backend/`: API local en Python (FastAPI) que lanza el ejecutable, expone progreso, fuerzas y snapshots, y sirve `web/dist`.
- Integración en la página: la validación y los resultados se ven también desde CUDA.

**Hecho cuando:** la esfera a D = 64 corre en CUDA, su Cd se compara con la referencia y con el solver del navegador, y la API devuelve un trabajo completo de punta a punta.
**Qué aprendes:** cómo se comunica un solver con un visor y cómo se mantiene la coherencia entre dos implementaciones.

### M6 — F1 de verdad (4 sesiones)

- Suelo móvil y ruedas giratorias.
- Desglose de fuerzas por piezas (alerón delantero, trasero, suelo, carrocería, ruedas).
- Balance aerodinámico delante/detrás.
- DRS: abrir y cerrar el alerón trasero.
- Validación con el cuerpo de Ahmed y con un F1 del catálogo frente a valores publicados (Cd ≈ 0,9-1,1; Cl ≈ −3 a −4).

**Hecho cuando:** un F1 da Cd y Cl en el rango publicado y el desglose por piezas es coherente.
**Qué aprendes:** efecto suelo, estela y balance aerodinámico.

### M7 — Comparador, barridos y nota (3 sesiones)

- Comparador A/B: dos ejecuciones o dos modelos lado a lado.
- Barridos paramétricos (por ejemplo, ángulo de alerón) con gráfica Cd/Cl.
- Nota aerodinámica y ranking con valores de referencia por categoría.
- Exportar informe (PNG, JSON, CSV).

**Hecho cuando:** comparas dos alerones y ves la curva Cd/Cl frente al ángulo.
**Qué aprendes:** qué es una curva polar y cómo leerla.

### M8 — Pulido y despliegue (3 sesiones)

- Pruebas en Chrome, Edge y Firefox, y en GPUs weaker (integradas).
- Mensajes de error claros y límites por dispositivo.
- Sitio estático (edición web) y guía de la edición local.
- README, atribuciones de modelos y guía de contribución.

**Hecho cuando:** la edición web corre en un portátil con GPU integrada en modo rápido, y la local en el PC del usuario.

---

## 8. Catálogo y licencias

**Regla:** solo CC0, CC-BY o dominio público. Cada ficha lleva autor, licencia, URL y atribución. Sin logotipos ni libreas de equipos.

| Categoría | Fuentes sin login | Fuentes con login (descarga el usuario) |
|---|---|---|
| Coches de F1 | Mint.gg (CC0, low-poly) | FetchCFD (F1 2022, CC-BY) |
| Coches de calle | Mint.gg (CC0), GitHub | Sketchfab |
| Aviones y alas | Smithsonian (CC0, Wright Flyer), NASA (dominio público) | Sketchfab |
| Motos, bicis y barcos | Mint.gg (CC0), Smithsonian | Sketchfab |
| Trenes | Smithsonian, NASA, GitHub | Sketchfab |
| Objetos y edificios | Smithsonian (CC0), NASA | Sketchfab |

Excluidos por licencia: modelos CC BY-NC-ND (sin derivados) y packs de pago.

**Limitación que conviene recordar:** los modelos low-poly sirven para ver el flujo; para Cd y Cl creíbles hacen falta modelos detallados, y aun así manda la resolución del modo.

---

## 9. Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Precisión a baja resolución | Números que no cuadran con la realidad | Validación desde el día 1 y etiqueta honesta en cada modo |
| Inestabilidad a Reynolds alto | El solver diverge | Smagorinsky + limitador de τ; si falla, colisión regularizada o MRT |
| Memoria del navegador | El modo fino no cabe en muchas GPUs, y Windows puede negar asignaciones de varios GB (`E_OUTOFMEMORY`) aunque haya memoria libre | Detección de límites, sondeo de la asignación con bajada automática de resolución, y el backend CUDA como plan B |
| Dos solvers que mantener (WGSL y CUDA) | Divergencia entre implementaciones | Una sola especificación, un solo script de validación, validación cruzada |
| Modelos no cerrados (STL con huecos) | Geometría mal voxelizada | Número de enrollamiento en vez de paridad de rayos |
| Piezas finas (alerones de 1 cm) | Desaparecen a 4 cm/vóxel | Engordado en el preprocesado; avisar en la interfaz |
| Licencias y marcas | Problemas legales | CC0/CC-BY/dominio público, atribución visible, sin libreas |
| Toolchain CUDA en Windows | El backend no compila | Prueba de toolchain en M0, antes de depender de él |
| Tiempo a rachas | Se pierde el contexto entre sesiones | Hitos autocontenidos y `docs/STATE.md` |

---

## 10. Cómo trabajamos

- Un commit por hito terminado.
- `docs/STATE.md`: qué está hecho, qué sigue y decisiones recientes, para retomar tras una pausa.
- `docs/APRENDIZAJE.md`: la física de cada hito explicada en llano.
- `docs/DECISIONES.md`: las decisiones de la entrevista con su porqué.
- Voz Claude-chan: envoltorio kawaii, contenido técnico exacto.
- Convenciones ClaudeChan: YAGNI (`ponytail`), filtro anti-slop de diseño (`impeccable`), respuestas cortas (`token-lazy`).

---

## 11. Entorno medido (16 dic 2026)

- **PC:** Windows, RTX 4070 SUPER (12 GB), driver 621.40, CUDA 13.2 (`E:\cuda\bin\nvcc.exe`), MSVC 2022 BuildTools, Node 22.14, Python 3.12.4, git 2.51, CMake, git-bash, WSL (Ubuntu), Chrome 158, Firefox 162.
- **WebGPU en esa GPU** (webgpureport.org): `maxBufferSize` 2 GB, `maxStorageBufferBindingSize` 2 GB, 16 storage buffers por shader, 65 535 workgroups por dimensión, texturas 3D de 2048, `float32-filterable`, `shader-f16`, `timestamp-query`. WebGPU disponible en Web Workers.
- **ClaudeChan:** `mcp` 1.28.1 ya instalado en Python. El instalador clona en `workflow/`, copia skills y `/study`, registra el hook y el MCP en Claude Code.
- **Alternativa nativa sin CUDA** (descartada por decisión del usuario): ejecutar el mismo kernel WGSL con Dawn desde Node (`webgpu` 0.6.2, `@kmamal/gpu` 0.2.1).

---

## 12. Arranque (M0)

Hecho el 16 dic 2026:

- `git init -b main` en `E:\airflow`.
- ClaudeChan instalado con git-bash: `curl -fsSL https://raw.githubusercontent.com/s7lver2/ClaudeChan/main/tools/install.sh | bash`.
- Hook `SessionStart` corregido en `.claude/settings.json`: usa `C:/PROGRA~1/Git/bin/bash.exe`, porque el primer `bash` del PATH es el de WSL.
- MCP `workflow` registrado en Claude Code (local) y en OpenCode (`opencode.json`, `protocol: legacy`).
- Regla de bootstrap en `AGENTS.md`. La memoria global ya la tenía `C:\Users\NICKE\.claude\CLAUDE.md`, que leen tanto Claude Code como OpenCode.

---

## 13. Referencias

- **Paisaje:** ya existen herramientas serias de túnel de viento digital (AeroSim con LES/LBM en GPU, AirShaper, SimScale). Lo que distingue a este proyecto: gratis, en el navegador, educativo y para cualquier objeto.
- **Método:** Lattice Boltzmann, D3Q19, patrón AA (Bailey et al., 2009). Smagorinsky LES sobre LBM.
- **Casos de referencia:** Ghia et al. 1982 (cavidad 2D), Clift et al. 1978 (esfera), Ahmed et al. 1984 (cuerpo de Ahmed). La referencia exacta de la cavidad 3D se fija en M1.
