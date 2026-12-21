# Decisiones

Una fila por decisión: qué se decidió y por qué. Las nuevas se añaden arriba.

## 19 dic 2026 — M8 (pulido, visor y UI)

| Decisión | Por qué |
|---|---|
| Fuera el bloque de «ruedas primitivas» de `viewer.ts` | Era un placeholder roto: `new Mat4()` sobre un alias de tipo (`TypeError: Mat4 is not a constructor`), `_meshBounds` inexistente y `mesh.positions` tratado como array cuando es un `WebGLBuffer`. Cualquier modelo seleccionado tumbaba el render loop. Las ruedas reales, si vuelven, serán geometría de la malla |
| Quitar el `gl.disable(gl.BLEND); gl.depthMask(true)` que iba tras el suelo | Dejaba sin mezcla a aristas, humo y plano de corte, que se dibujan después en el pase translúcido |
| El suelo móvil es un desplazamiento de rejilla (`uFloorShift`), no una rotación | Rotar `vPos` giraba también el rectángulo de la placa y la sombra de contacto, y sacaba la sombra de debajo del modelo. Desplazar solo la rejilla en +x imita una cinta transportadora real; rectángulo y sombra quedan fijos. Con `prefers-reduced-motion` no avanza |
| Motor en float32; half (FP16) descartado | No cumple la regla de que el error de Cd no empeore más de un 1 % respecto a float32 |
| Túnel y rejilla más claros | Con los valores anteriores el entorno casi no se leía en el fondo oscuro; se suben paredes, bordes, tiras de luz (más anchas) y la rejilla del suelo sin competir con el modelo |
| `CdChart` reescrito: hooks siempre arriba, `ResizeObserver` y puntero por `clientX` | Antes devolvía `null` antes de `useState`/`useCallback` (viola las reglas de hooks con resultados) y el hover pasaba píxeles a coordenadas 0-100, así que siempre marcaba el último intervalo. Se elimina la `Sparkline` duplicada |
| Acordeones plegados por defecto salvo Modelo, Calidad, Viento y Vista; Resultado se abre y se desplaza a la vista al terminar | El rail medía varias pantallas y enterraba la acción y el resultado; ahora lo secundario (Material, Qué estás viendo) estorba menos |
| Leyenda del colormap solo cuando hay resultado y plano activo | Antes aparecía en el estado vacío, sin campo que explicar |
| Contraste y foco: tokens OKLCH ajustados, `color-scheme: dark`, foco de 2 px | `--faint` daba 2,07:1 sobre el fondo y se usaba como texto; `--line` a 1,16:1 hacía invisibles los marcos; el foco de 1 px no se veía |
| Controles nativos estilizados, sin sustituirlos | Checkbox Simetría y toggle de material pasan a `<label>` (clic en el texto), radios de precisión en columna, sliders con pulgar cuadrado, estados `:disabled` visibles en `.seg`, `role=progressbar`/`role=alert`. Mantener `<select>`, radios e input de archivo conserva teclado y móvil |
| Simetría: no desplazar la malla y no doblar el área frontal | `shiftY(-W/2)` metía media pieza en la pared `y = 0`; la mitad correcta ya cae en `y ∈ [0, W/2]` con el plano en `y = W/2`. Y la fuerza que devuelve el motor es la de la mitad: con `A` completa el Cd salía a la mitad (0,50 frente a 1,04); usando `A_mitad` sale 1,007 frente a 1,035 |
| `mirrorSnapshot`/`mirrorMaterial`: stride de lectura media, de escritura completa | Escribían el original y el espejo con el índice de la rejilla media; en `z ≥ 1` se pisaban las losas. Separar `inZ`/`outZ` y espejar `uy` con signo negativo |
| `isSymmetric` en rejilla gruesa con `ny` par y ancho `W` | La rejilla gruesa anterior no compartía el centro `W/2` con el túnel y desplazaba media celda, dando falso negativo (F1 no ofrecía simetría) |
| Token de generación, `AbortController` y `apply` con la rejilla del trabajo | Cancelar mientras se voxeliza o cambiar de modelo podía crear un trabajo del modelo viejo y pintar su snapshot sobre el nuevo. El token invalida respuestas tardías; el worker se termina al abortar; la rejilla del campo sale de `job`, no del plan actual de la UI |
| Controles de plan deshabilitados mientras `busy` | Cambiar calidad, simetría o largo durante la voxelización desincroniza `setup.plan` del trabajo en curso; con `disabled` el plan queda congelado hasta terminar o cancelar |
| Fallo de WebGL2 capturado y mostrado en el lienzo | Antes un navegador sin WebGL2 o un shader roto desmontaba la app entera con un error no capturado; ahora se muestra un aviso en el visor |
| Validaciones de longitud en cliente (`parseSnapshot`, `parseMeshBin`, `api.cancel`) | Un snapshot servido a medias o un `.bin` truncado lanzaban `RangeError`; `cancel` sin comprobar `r.ok` dejaba un trabajo vivo y la UI en idle |

## 17 dic 2026 — M6 (precisión, memoria y entorno)

| Decisión | Por qué |
|---|---|
| Colisión BGK regularizada: descartada | Medida en los cinco casos con el motor recompilado: empata con BGK en Taylor-Green (0,63 % frente a 0,72 %), cavidad y esfera a Re 100, empeora la esfera a Re 1000 (24,2 % frente a 14,5 % de error en Cd) y da números idénticos en un coche. Además es ~40 % más lenta. El error a Reynolds alto no está en la colisión, sino en la resolución (escalón ≈ 1,1/D) y el bloqueo del túnel |
| Sin decimado de mallas | La voxelización no depende del número de triángulos: el X-57 (1 369 522 triángulos) tarda 31 s en una rejilla de 12 M de celdas y el Wright Flyer (149 999) tarda 52 s. La malla se usa entera para el visor y para el solver; el decimador que se había empezado se borró |
| Subida del caso en crudo (`PUT` por adjunto), sin base64 ni JSON | Un caso de 50 M de celdas son ~220 MB entre material y campo de distancias: en base64 dentro de un JSON la memoria del navegador se dispara. El servidor escribe a disco en streaming |
| Memoria de GPU en `/api/health` con `nvidia-smi` | La interfaz puede avisar de que un modo no cabe antes de lanzar el motor, sin tocar el motor |
| Los trabajos terminados pierden sus adjuntos y solo se guardan los 3 últimos | Cada trabajo de ultra ocupa cientos de MB en disco; se conservan `case.txt`, el registro y los snapshots |
| Entorno de túnel de viento procedural en el visor | Tobera de contracción con rectificador, cinta móvil y plataforma bajo el modelo, difusor con ventilador que gira, tiras de luz y escala. Se dibuja en el pase translúcido, con paredes casi transparentes, para que nunca tape al modelo ni al humo |
| El suelo se escribe premultiplicado por alfa | Con la mezcla `ONE, ONE_MINUS_SRC_ALPHA` y el color sin premultiplicar, el suelo entero se sumaba al fondo: la placa oscura se volvía gris. Las líneas vuelven a ser lo único que se añade |
| `tools/shot.mjs`: capturas y pasos de JavaScript con Chrome headless por CDP | El navegador integrado dejó de estar disponible y `--screenshot` se cuelga en páginas que renderizan en bucle. Sirve para verificar el visor sin dependencias |

## 17 dic 2026 — M5 (motor CUDA y API local)

| Decisión | Por qué |
|---|---|
| Fuerza acumulada con escala 1e-7 en CUDA | Con 1e-4 (la del navegador, limitada por su acumulador `i32`) el truncamiento por hilo sesga el Cd ~0,9 % a la baja: la misma ejecución da 1,174 con 1e-4, 1,184 con 1e-5 y 1,185 con 1e-7 |
| API sobre Starlette, no FastAPI | El FastAPI instalado (0.111.0) es incompatible con el Starlette instalado (1.3.1): `FastAPI()` revienta con `Router.__init__() got an unexpected keyword argument 'on_startup'`. Starlette es la capa de debajo y ya estaba instalado |
| `status.json` y las salidas viven en `<trabajo>/out/` | Es el directorio `--out` que recibe el motor; la API no mueve ficheros |
| El 409 se decide por el proceso vivo, no por `status.json` | Si el motor muere sin escribir `failed`, un `status.json` en `running` bloquearía todos los trabajos nuevos |
| Los snapshots se escriben en el sitio, sin fichero temporal | Un renombrado falla en Windows si el lector tiene el fichero abierto. El lector valida el tamaño y reintenta |
| El nombre de la GPU lo pide la API al motor (`--gpu`) una vez | Así `/api/health` informa de la GPU sin que nadie tenga que mantener `backend/gpu.txt` |
| El motor CUDA no se toca desde el navegador | El solver WGSL queda como preview; el producto en CUDA es el camino principal |
| Smagorinsky opcional en el motor CUDA (`smagorinsky_cs`) | A los Reynolds de un coche (10⁵-10⁷) el BGK puro no es estable: τ₀ cae a 0,5. Sin LES no hay modo de viento real |
| Túnel del producto: 2,2 × largo, 5 × ancho, 2,5 × alto | El bloqueo infla el Cd, y con cuerpos romos y estela grande (un coche) mucho más que con una esfera. Medido con la esfera a D = 32: 1,179 con 6 D de ancho, 1,170 con 10 D y 1,170 con 14 D. El túnel de 10 × 3,2 × 1,6 m que se había supuesto daba un bloqueo del 55 % para un coche |
| Modos por número de celdas (3 / 12 / 30 / 55 M), no por vóxel fijo | El vóxel que cabe depende del tamaño del modelo: un rascacielos y un cono no pueden usar el mismo |
| Paquetes de M2 (visor) y M3 (importación) en subagentes de NVIDIA, con Nemotron 3.5 Super | Lo pidió el usuario el 17 dic 2026. Cada subagente lleva su paquete de principio a fin (revisar, terminar, validar, informar) y la integración y los commits siguen aquí |
| El motor resta el término estático de la fuerza (presión ambiente) | Con un sólido cortado por el suelo, como un coche, la suma de enlaces incluye el empuje de la presión ambiente sobre la superficie que falta: salía un Cl de −80 en vez de un valor de orden 1. Para un sólido cerrado el término es exactamente cero, así que la validación no cambia |
| Viento por τ₀ (0,56 / 0,52 / 0,505), no por Reynolds objetivo | El Reynolds que se puede simular lo limita la rejilla: con τ₀ = 0,5005 el campo de presiones se llena de ruido (ρ entre 0,83 y 1,17 con un coche a 6 cm de vóxel). Cada modo fija τ₀ y la interfaz muestra el Reynolds efectivo |
| Nariz del modelo a 0,8 × su largo de la entrada | Con la esfera a D = 32, el Cd baja de 1,179 a 1,150 al pasar el centro de 2,5 D a 6 D de la entrada |

## 17 dic 2026 — prioridad CUDA

| Decisión | Por qué |
|---|---|
| El producto en CUDA pasa a ser el camino principal | El navegador tiene techo de memoria (D=40 ya roza el límite y en headless falló con `E_OUTOFMEMORY`) y el error de escalón solo baja con resolución |
| El solver del navegador se queda como preview, sin más funciones | Ya está validado con tres casos y cubre rápido y estándar para quien no tenga CUDA |
| API local en Python con uvicorn | Ya está instalado; menos código que un servidor a mano. Se descartó FastAPI por incompatibilidad de versiones (ver M5) |

## 17 dic 2026 — M1 (reducción de error)

| Decisión | Por qué |
|---|---|
| Cavidad 2D con `y` periódico, no deslizamiento libre | Con una sola capa y deslizamiento libre, las poblaciones transversales del D3Q19 no viajan en el plano y el modelo no equivale a D2Q9 |
| Shader de inicialización aparte, con las 19 poblaciones desplegadas | Dentro del kernel principal, el bucle que indexaba arrays constantes con retorno temprano escribía el mismo valor en las 19 poblaciones |
| Código D2Q9 de referencia en Node para validar la cavidad | Permitió aislar dos fallos del modo cavidad (la rama periódica usaba `x` y `z` del nodo actual en vez de la celda origen) que ninguna prueba del propio solver detectaba |
| Extrapolación `Cd = Cd∞ + c/√t` en la esfera | Implementada (opción B). A D = 24 el Cd ya es plano en la ventana de promedio, así que no cambia el resultado; se mantiene por si aparece a resoluciones mayores |
| Tolerancia de la esfera a ±10 % con D = 24 | Medido 7,7 %: es error de escalón (≈ 1,9/D). ±5 % exigiría D ≥ 40 |
| Subir la esfera a D = 40 no compensa en el navegador | 6,8 % frente a 7,7 % con D = 24, a cambio de 3,3 GB de GPU y ~4 min por ejecución. La resolución no arregla el escalón: hace falta mejor tratamiento de pared o el modo ultra en CUDA |

## 16 dic 2026 — M1

| Decisión | Por qué |
|---|---|
| Rebote simple por defecto; rebote interpolado como experimental | El simple es robusto. El interpolado (con el equilibrio en el muro) solo mejora un 1-2 % a D = 12-24 y hay que caracterizar su estabilidad a Reynolds alto |
| Tolerancia de la esfera a ±10 % con D = 24 | Medido 7,7 %: escalón (≈ 1,9/D) más transitorio viscoso del arranque (≈ a/(2√(πνt))). ±5 % exigiría D ≥ 40 y muchos más pasos |
| `tools/validate.py` con Chrome headless por CDP (Node, sin dependencias) | Validación obligatoria antes de cada commit, sin depender del servidor de dev |

## 16 dic 2026 — M0

| Decisión | Por qué |
|---|---|
| Skills del workflow fuera de git | Las regenera el instalador del workflow; son 4,8 MB de contenido de terceros |
| Puerto de dev 5173 y backend local 8787 | Puertos fijos, según convención |
| Implementación con mis propios subagentes, sin Hermes | El usuario lo pidió expresamente el 16 dic 2026 |
| Patrón AA (dos buffers) en vez de streaming in-place | Libre de carreras por construcción. El límite de WebGPU es de 2 GB por buffer, así que no reduce la resolución máxima alcanzable |
| `native/smoke` compila con `CMAKE_CUDA_ARCHITECTURES native` | Binario solo para esta GPU; es una prueba de toolchain, no un entregable |
| Vite 8 + React 19 + TypeScript 7 | Lo que instala `npm install` hoy; sin fijar versiones antiguas |

## 16 dic 2026 — entrevista inicial

| Decisión | Por qué |
|---|---|
| Propósito: aprender y disfrutar | Lo visual y lo interactivo mandan; modo educativo |
| Navegador + backend local en CUDA | Los usuarios lo abren en sus PCs; CUDA da la resolución que el navegador no alcanza |
| CUDA desde el principio, sin paso intermedio por Dawn | Elección del usuario |
| React + WebGL2 propio, sin Three.js | Elección del usuario; menos peso y control total del render |
| WebGPU para calcular, WebGL2 para dibujar | El visor funciona en cualquier equipo; los datos viajan como snapshots |
| Lattice Boltzmann D3Q19 in-place | Método explícito y local, ideal para GPU; geometría voxelizada |
| Validación física obligatoria, sin tests unitarios | Un simulador sin validar da números falsos; convención del proyecto de no gastar en tests |
| Catálogo solo con CC0, CC-BY o dominio público | Evitar problemas legales; sin logotipos ni libreas |
| Nombre: Sotavento | Elegido entre cuatro candidatos con dominio libre |
| Tiempo a rachas | Hitos autocontenidos y `docs/STATE.md` |
| Voz: tono kawaii | Elección del usuario |
| Rotación del viento girando la malla (guiñada) | El viento sigue en +x y el solver CUDA no se toca; `web/src/rotate.ts` gira el modelo sobre el centro de su caja x-y. La simetría de plano solo se permite con 0° o 180° |
| Simetría activable en cualquier modelo | Antes `isSymmetric` bloqueaba 36 de 37 modelos (umbral 0,005) y un `useEffect` revertía la casilla; ahora el umbral es 0,01, la casilla siempre se puede marcar (avisa si el modelo es asimétrico) y la elección manual del usuario se respeta al cambiar calidad o ángulo |
| Interfaz solo en inglés y sin textos largos | Petición del usuario: se eliminan las notas educativas, el glosario y las ayudas extensas, y se traducen etiquetas, errores, categorías y nombres de materiales |
| Peine de humo con columnas y rayos ajustables | El usuario quiere más rayos por columna: se añaden deslizadores para columnas (1–15) y líneas por columna (1–128), con 48 000 partículas y hasta 1920 toberas; la separación se estrecha con más de 7 columnas para no salirse del túnel |

## 21 dic 2026 — paquete de demo para MiniMax M4

| Decisión | Por qué |
|---|---|
| `tools/package.py` con lista blanca y verificación de marcas | El paquete no debe arrastrar configuración local, builds, jobs, originales del catálogo ni textos internos; si aparece una marca ajena o una ruta personal, el empaquetado se cancela |
| Marca «Technical demo for MiniMax M4» en cabecera, título, README y nombre del zip | El entregable debe presentarse como demo técnica para MiniMax M4 desde el primer vistazo, también en móvil (versión corta) |
| Catálogo con autor `Mint` y sin notas de generación | Las fichas de modelos no deben dejar rastro de otras herramientas; la licencia CC0 y la fuente siguen en cada JSON |
| Documentos internos fuera del paquete y sin marcas ajenas en el repo | El paquete solo incluye las notas técnicas útiles; la configuración local del editor deja de versionarse pero sigue en disco |
| Capturas propias en `docs/assets/` y decoración del README con APIs externas | El usuario pidió usar servicios externos para banners animados, ticker y badges en lugar de construir una API de control del proyecto o mantener SVG propios; las capturas reales van versionadas junto al README |
| README sin afirmar que la app simula por WebGPU | La ruta interactiva es la API local + `lbm_cuda.exe`; el solver WGSL de `web/src/solver/` solo se usa en `validate.html` / `tools/validate.py`. El paquete no incluye el ejecutable, así que Simulate devuelve 503 hasta compilarlo |
| Snapshots escritos de forma atómica y leídos en memoria | Evita `Content-Length` falso y `PermissionError` al servir `live.bin` mientras el motor lo reemplaza; el backend reintenta y responde 503 si no puede |

## 21 dic 2026 — identidad visual del README

| Decisión | Por qué |
|---|---|
| Banner, pie y logos propios en SVG animado dentro de `docs/assets/` en lugar de capsule-render y readme-typing-svg | El usuario pidió mejor estética, logo propio y banner animado; el SVG propio da control total de la animación (flujo, brillo, cursor) y de la marca sin depender de servicios externos para la cabecera. shields.io y skillicons.dev siguen para badges e iconos |
| Marca: baldosa oscura redondeada, «S» con degradado cobre→hueso y punto de partida cobre | Coincide con la paleta de la app (fondo casi negro verdoso, hueso y cobre); el punto representa la partícula que inicia la estela y la «S» la estela misma |
| Tipografía convertida a trazados con fontTools (Bahnschrift y Cascadia Mono) | GitHub sirve los SVG como imagen y no carga fuentes externas; los trazados garantizan el mismo aspecto en cualquier navegador y tema |
| Animación con CSS (`@media (prefers-reduced-motion: no-preference)`) y partículas SMIL | Se reproduce en `<img>` sin scripts; con movimiento reducido se queda en un fotograma fijo. El texto sigue siendo legible en el SVG (títulos y descripciones accesibles) |
| `.svg` incluido en `TEXT_EXT` de `tools/package.py` | Los nuevos SVG se empaquetan y pasan la misma revisión de marcas ajenas y rutas personales que el resto de textos |
| Favicon de `web/index.html` con la nueva marca y `web/dist` recompilado | Mantiene coherencia entre pestaña, README y cabecera de la app; el paquete lleva el bundle actualizado |
