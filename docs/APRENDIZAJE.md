# Aprendizaje

La física de cada hito, explicada en llano. Se escribe al terminar cada hito.

## M1 — El solver

### Qué es Lattice Boltzmann

En lugar de resolver las ecuaciones de Navier-Stokes, se simula el movimiento de millones de «partículas de fluido» en una rejilla (vóxeles). Cada partícula solo mira a sus vecinas, así que la GPU lo hace en paralelo sin esfuerzo. De la densidad y la velocidad de esas partículas salen la presión y las fuerzas.

### Número de Reynolds

`Re = U·L/ν`: velocidad × tamaño / viscosidad. Es el número que dice si un flujo es laminar (bajo) o turbulento (alto). Un coche a 180 km/h está en Re ≈ 10⁷.

### Cd y Cl

- **Cd** (resistencia): `F_x / (½ρU²A)`. Mide cuánto frena el aire al objeto.
- **Cl** (carga): `F_y / (½ρU²A)`. En un coche de carreras es negativo (carga hacia abajo).
- **A** es el área frontal. Por eso dos objetos con el mismo Cd no tienen por qué frenar lo mismo.

### Qué se ha aprendido validando

- **Taylor-Green** comprueba la viscosidad del método: sale un 0,58 % de error.
- **Cavidad con tapa móvil** (paredes alineadas con la rejilla): el perfil de velocidades sale a 0,015 del de Ghia. Es el caso que demuestra que el rebote en paredes planas y la tapa móvil están bien.
- **Esfera a Re 100**: el Cd sale un 7,7 % alto con 24 celdas de diámetro y un 6,8 % con 40. No es un error del kernel: es la resolución. La superficie curva se ve como escalones y eso añade resistencia. El error baja como `1/D`, pero despacio: para bajar del 5 % harían falta 60 celdas o más, que no caben en un navegador. (Esas cifras son del navegador, cuya medida de fuerza tiene un sesgo de ~0,9 % a la baja; ver M5.)
- **Pared:** el rebote simple es robusto. El rebote interpolado (que usa el campo de distancias para colocar la pared entre vóxeles) solo mejora un 1-2 % a estas resoluciones.

### Cómo se mide la fuerza

**Intercambio de momento:** cada población que rebota en el sólido le cambia el momento; sumando todos los enlaces se obtiene la fuerza. No hace falta integrar presiones.

### Una lección de método

La cavidad no cuadraba con la referencia y el solver parecía bien: la viscosidad salía perfecta. La causa era que, con una sola capa y paredes de deslizamiento libre, el modelo 3D deja de equivaler al 2D. Lo detectó un código de referencia D2Q9 de 100 líneas, escrito aparte. **Cuando un caso de validación no cuadra, escribe una referencia independiente antes de tocar el solver.**

### Para el producto

A 2 cm por vóxel, un alerón de 1 cm se pierde, y las piezas curvas se ven como escalones. El preprocesado engorda lo fino y la interfaz debe avisar. La etiqueta de precisión de cada modo es obligatoria.

## M5 — El motor en CUDA

### Dos implementaciones, un mismo número

El kernel en CUDA es una traducción línea a línea del WGSL, y los tres casos de validación pasaban en los dos. Pero la esfera daba 1,174 en el navegador y 1,184 en CUDA. La tentación era culpar a uno de los dos kernels. La causa estaba en la **medida**, no en la física.

La fuerza se acumula en punto fijo. El navegador trunca cada contribución a 1e-4 (su acumulador es un entero de 32 bits y no puede permitirse más). Cada celda de superficie aporta ±0,33, y la fuerza total es la diferencia entre la cara de barlovento y la de sotavento: los truncamientos no se cancelan y queda un sesgo de ~0,9 % a la baja. Con la escala del navegador, CUDA reproduce el 1,174 exacto; con 1e-7 da 1,185.

**Lección:** cuando dos implementaciones del mismo algoritmo no coinciden, mide primero la precisión de lo que estás midiendo. Un 1 % de diferencia no era ruido de coma flotante ni un fallo del kernel: era el instrumento.

### Por qué el motor va en CUDA

El navegador tiene un tope que no es de la GPU sino de Windows: una asignación de varios GB puede fallar con `E_OUTOFMEMORY` aunque haya memoria libre. En CUDA el límite es la VRAM. Y el error de escalón solo baja con resolución, así que la resolución es lo que hay que comprar.

### Cómo se habla con el motor

El motor es un ejecutable que no sabe nada de la web: lee un fichero de caso, escribe `status.json`, `forces.csv` y snapshots binarios, y va dejando líneas de progreso por la salida estándar. La API local solo guarda ficheros y los sirve. Así el visor puede tratar igual lo que viene del navegador y lo que viene de CUDA.

Dos detalles que cuestan un disgusto si se ignoran:

- **Un fichero que se reescribe se puede leer a medias.** El snapshot en vivo se sobrescribe cada intervalo; quien lo lea tiene que comprobar que el tamaño cuadra con la cabecera y reintentar.
- **«Ocupado» se decide por el proceso, no por el fichero de estado.** Si el motor muere sin avisar, su `status.json` se queda en `running` para siempre y bloquearía todos los trabajos nuevos.

### El bloqueo del túnel

Un túnel de viento no es un espacio infinito: las paredes empujan el aire y, cuanto más tapa el modelo a la sección, más se acelera el flujo a su alrededor y más resistencia se mide. Con la esfera a D = 32, pasar de un túnel de 6 D a uno de 10 D de ancho baja el Cd de 1,179 a 1,170, y con 14 D ya no baja más. Con una esfera el efecto es pequeño; con un coche, que es un cuerpo romo con una estela grande, el efecto es mayor y no lo hemos medido.

El túnel que se había supuesto para el producto (3,2 × 1,6 m para un coche de 2 m de ancho) daba un bloqueo del 55 %, así que ahora se dimensiona holgado a partir del modelo: 5 × su ancho y 2,5 × su alto. Y por eso el 8 % de error de la esfera a D = 24 no es todo escalón.

### El Reynolds que cabe en la rejilla

El número de Reynolds es velocidad × tamaño / viscosidad. En la simulación la viscosidad es la del fluido en la rejilla, y no se puede bajar tanto como se quiera: con el tiempo de relajación en 0,5 el método se vuelve inestable y el campo de presiones se llena de ruido. Medido con un coche a 6 cm de vóxel: con τ₀ = 0,5005 la densidad va de 0,83 a 1,17 (ruido); con τ₀ = 0,505, de 0,97 a 1,03 (sana). Eso limita el Reynolds a unos 5 500 con esa rejilla, cuando un coche real va a 3×10⁶.

No es un fallo que se pueda tapar: la capa límite de un coche a velocidad real mide milímetros y el vóxel mide centímetros. Por eso los modos de viento fijan la viscosidad (τ₀) y la interfaz enseña el Reynolds efectivo. Los números sirven para comparar formas, no como valor absoluto.

### La fuerza sobre un sólido apoyado en el suelo

La fuerza se mide sumando el momento que intercambia cada población que rebota en el sólido. Si el sólido está cerrado, la presión ambiente empuja por igual por todas partes y se cancela. Si está apoyado en el suelo, la parte de abajo no existe (la sustituye el suelo) y el empuje de la presión ambiente sobre el techo no tiene con qué compensarse: salía un Cl de −80 en lugar de un valor de orden 1. El motor resta ese término estático, que para un sólido cerrado vale exactamente cero.

## M8 — Simetría de plano y visor

### Simetría: media rejilla, no media malla

Un coche simétrico respecto a su plano longitudinal se puede simular solo con su mitad: el plano de simetría se comporta como una pared de deslizamiento libre, que es justo lo que el modo túnel ya pone en sus paredes laterales. La rejilla completa es `[0, L] × [0, W] × [0, H]`; la media es `y ∈ [0, W/2]` y contiene la mitad inferior del modelo (el plano cae en `y = W/2`). Desplazar la malla para «centrarla» en la mitad equivocada la pega a la pared `y = 0`.

El área frontal y la fuerza se calculan las dos sobre la mitad: la fuerza que mide el motor es la del sólido contenido en el dominio, y el área frontal voxelizada también. En `Cd = F / (½ρU² A)` los dos factores son la mitad del total, así que el cociente es el mismo que el del cuerpo entero. Doblar solo el área da la mitad de Cd; doblar solo la fuerza, el doble.

Con la malla y la fuerza bien normalizadas, F1 Kenney en modo rápido da Cd 1,007 con simetría frente a 1,035 en rejilla completa (2,7 % de diferencia; Cl 0,715 frente a 0,725). La diferencia restante es la asimetría del escalón numérico y del propio coche (cascos de ruedas), no un fallo de la simetría.

### Espejar un campo de medias

Las funciones que reconstruyen la rejilla completa leen la mitad y escriben la completa. Los dos layouts tienen anchuras de fila distintas (`ny` frente a `2·ny`): hay que separar el índice de lectura del de escritura. Si se usa el mismo stride, el espejo cae en la losa equivocada en cuanto hay más de una capa en `z`; la capa `z = 0` sale bien por casualidad y el fallo queda mudo.

### Lo que enseña el visor

Un pase de render que no restaura el estado: si tras el suelo se desactiva `BLEND` y se fuerza `depthMask(true)`, las aristas, el humo y el plano de corte salen opacos o desaparecen, aunque el shader del suelo esté bien. El estado de WebGL es compartido por toda la escena; cada pase tiene que dejar el estado como lo encontró.

Y un placeholder roto en el bucle de render tumba la aplicación entera al abrir cualquier modelo, no solo la rueda que faltaba. Primer reflejo: reproducir sin modelo y con modelo, mirar la consola y aislar el bloque; el fallo estaba en una primitiva que ni siquiera estaba conectada a los datos de la malla.
