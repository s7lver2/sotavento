# Especificación del solver (M1)

Documento de diseño del núcleo de simulación. Las dos implementaciones (WGSL en el navegador y CUDA en `native/`) siguen esta misma especificación.

## 1. Alcance

Simulación de flujo incompresible alrededor de un sólido immersed en un túnel de viento, mediante Lattice Boltzmann 3D (D3Q19) con modelo de turbulencia LES.

## 2. Red

D3Q19. `c_s² = 1/3`. Para `i ≥ 1`, la dirección opuesta es `opp(i) = i XOR 1`.

| i | c_i | w_i |
|---|---|---|
| 0 | (0, 0, 0) | 1/3 |
| 1, 2 | (±1, 0, 0) | 1/18 |
| 3, 4 | (0, ±1, 0) | 1/18 |
| 5, 6 | (0, 0, ±1) | 1/18 |
| 7, 8 | (±1, ±1, 0) | 1/36 |
| 9, 10 | (±1, ∓1, 0) | 1/36 |
| 11, 12 | (±1, 0, ±1) | 1/36 |
| 13, 14 | (±1, 0, ∓1) | 1/36 |
| 15, 16 | (0, ±1, ±1) | 1/36 |
| 17, 18 | (0, ±1, ∓1) | 1/36 |

Equilibrio:

```
f_i^eq(ρ, u) = w_i ρ (1 + 3 (c_i·u) + 9/2 (c_i·u)² − 3/2 |u|²)
```

## 3. Almacenamiento y streaming

**Patrón AA (dos buffers).** Cada paso lee de un buffer y escribe en el otro; el siguiente invierte los papeles. Es libre de carreras por construcción y no necesita esquemas in-place de un solo buffer.

- Dos buffers de `N = nx·ny·nz` celdas × 19 `f32`.
- Disposición SoA: `índice(q, x) = q·N + x`, con `x = ix + nx·(iy + ny·iz)`. Hilos vecinos acceden a direcciones contiguas.
- Paso: para cada celda `x`, `f_i^in = A[i](x − c_i)` (pull), se colisiona y se escribe `B[i](x) = f_i^*`.
- Memoria: 152 B/celda. Con el límite de 2 GB por buffer de WebGPU, caben hasta ~28 M de celdas por buffer.

## 4. Colisión

BGK con viscosidad efectiva de Smagorinsky (LES):

```
ρ = Σ f_i            ρu = Σ c_i f_i
f_i^* = f_i − (f_i − f_i^eq) / τ
```

```
Π_αβ = Σ_i c_iα c_iβ (f_i − f_i^eq)
|Π|  = sqrt(2 (Π_xx² + Π_yy² + Π_zz² + 2Π_xy² + 2Π_xz² + 2Π_yz²))
τ    = ½ (τ₀ + sqrt(τ₀² + 18 C_s² |Π| / ρ)),   τ₀ = 3ν + ½
```

- `C_s ≈ 0,1–0,12` (ajustable).
- Limitador: `τ ∈ [τ_mín, τ_máx]` con `τ_mín = 0,5005` y `τ_máx ≈ 1,0` (ajustable).
- Si la estabilidad lo exige, sustituir por colisión regularizada o MRT. Se registra en `docs/DECISIONES.md`.

## 5. Geometría

- El modelo se da como campo de distancias (SDF) en su propia rejilla. Se muestrea con interpolación trilineal en los centros de celda; es sólido si `sdf < 0`.
- Un byte por celda con el material: `0` fluido, `1` sólido estático, `2` suelo móvil, `3` rueda.
- **Pared:** rebote simple (por defecto). Rebote interpolado con el SDF (experimental, `wallMode = 1`): con δ ≤ ½ interpola entre los dos nodos fluidos; con δ > ½ usa el equilibrio en el muro.
- **Piezas finas:** el preprocesado engorda lo que sea más fino que ~1,5 vóxeles. La interfaz avisa cuando el modelo tiene piezas por debajo del vóxel.

## 6. Condiciones de contorno

Todas se resuelven dentro del pull, al pedir `f_i^in` a la celda origen `x − c_i`.

| Frontera | Tratamiento |
|---|---|
| Entrada (x = 0) | Equilibrio con `ρ = 1`, `u = (U, 0, 0)` |
| Salida (x = nx − 1) | Gradiente cero (copia de la última celda interior) + zona de amortiguación de 10-20 celdas que relaja hacia el equilibrio del flujo libre |
| Laterales, techo y suelo | Deslizamiento libre por reflexión especular (M6: el suelo pasará a rebote con velocidad de pared) |
| Ruedas (M6) | Rebote con `u_w = ω × (p − eje)`, con `p = x − ½ c_i`; ejes en uniformes |
| Sólido estático | Rebote simple (por defecto); interpolado experimental |

**Modo cavidad (`mode = 2`):** paredes fijas en `x` y en el suelo, tapa móvil en `+x` (`z = nz`) con rebote de velocidad de pared, y periódico en `y`. Con `ny = 1` equivale exactamente a D2Q9. No vale usar deslizamiento libre en `y` con una sola capa: las poblaciones transversales no viajarían en el plano y el modelo dejaría de ser D2Q9.

Rebote con pared móvil, con `i` apuntando del muro al fluido:

```
f_i^in = f_opp(i)(x) + 6 w_i ρ_w (c_i · u_w)
```

## 7. Unidades

- `U_l = 0,1` (unidades de malla); número de Mach `U_l·√3 ≈ 0,17`.
- `ν_l = U_l · L_l / Re`, con `L_l = L / Δx` (longitud característica en celdas).
- Tiempo: `Δt = Δx · U_l / U_phys`.
- Fuerza: `F = F_l · ρ_phys · (U_phys / U_l)² · Δx²`.
- Presión: `p_l = (ρ − 1)/3`; `Cp = (ρ − 1) / (1,5 U_l²)`.

## 8. Fuerzas y coeficientes

- **Intercambio de momento:** por cada enlace de rebote, la fuerza sobre el sólido es `−(f_i^in + f_opp(i)) c_i`.
- **Término estático:** esa suma incluye la presión ambiente (ρ = 1): `Σ −2 w_i c_i`. Para un sólido cerrado vale exactamente cero, pero si el sólido está cortado por el suelo o las paredes del túnel, o si la malla es abierta, no se cancela: con un coche apoyado en el suelo salía un Cl de −80 en vez de un valor de orden 1. El motor lo calcula al arrancar (`native/src/force.cpp`) y lo resta de la fuerza medida.
- Se acumula en punto fijo y se lee cada intervalo. En CUDA, con acumulador de 64 bits y escala 1e-7, el sesgo es despreciable. En el navegador, con `i32` y escala 1e-4, el truncamiento por hilo sesga el Cd ~0,9 % a la baja: cada celda de superficie aporta ±0,33 y la fuerza total es la diferencia entre barlovento y sotavento, así que los truncamientos no se cancelan (medido: 1,174 con 1e-4 frente a 1,185 con 1e-7 en la misma ejecución).
- `Cd = F_x / (½ ρ U² A)`, `Cl = F_y / (½ ρ U² A)`, con `A` el área frontal proyectada de la máscara.
- **Desglose por piezas (M6):** cada celda de la lista lleva su id de pieza.

## 9. Snapshots y presión superficial

- Cada `N` pasos, un kernel aparte escribe `ρ` y `u` (opcionalmente reducidos por un factor `s ∈ {1, 2, 4}`) en un buffer de snapshot; la CPU lo lee con `mapAsync`.
- Formato `FieldSnapshot`: cabecera (dimensiones, vóxel, origen, paso, tiempo) + `Float32Array` de `ρ` + `Float32Array` de `u` (3 canales).
- **Presión por vértice:** en CPU, para cada vértice de la malla se muestrea `ρ` en `p + n·0,75 Δx` (celda de fluido más cercana) y se convierte a `Cp`. El visor colorea por vértice.

### Formato de snapshot del motor CUDA (`live.bin`, `final.bin`)

Little-endian. Cabecera de 24 bytes: magic `STVN` (4 bytes), versión `u32` = 1, `nx`, `ny`, `nz` y `step` (`u32`). Después, cuatro arrays `float32` de `nx·ny·nz`: `rho`, `ux`, `uy`, `uz`, con índice `x + nx·(y + ny·z)`.

`live.bin` se sobrescribe en cada intervalo y `final.bin` se escribe al terminar; ambos usan el factor `live_downsample` del caso (1 = resolución completa). Las celdas sólidas conservan el estado inicial: el visor las enmascara con el material.

**Escritura atómica:** el motor escribe cada snapshot en `<nombre>.tmp`, comprueba que el cierre fue correcto y lo renombra sobre `live.bin` / `final.bin`; si Windows mantiene el destino abierto un instante, reintenta el renombrado hasta ~5 s. La API lee el fichero entero en memoria y reintenta el bloqueo (50 intentos cada 10 ms); si no puede, responde 503, nunca un `Content-Length` falso.

## 10. Validación

| Caso | Referencia | Tolerancia | WGSL (navegador) | CUDA |
|---|---|---|---|---|
| Decaimiento de vórtices de Taylor-Green, 64³ | Viscosidad teórica | ±2 % | 0,58 % | 0,72 % |
| Cavidad con tapa móvil, Re 100, 128² | Ghia et al. 1982, línea central | u/U < 0,03 | 0,0146 | 0,0147 |
| Esfera, Re 100, D = 24 | Cd ≈ 1,09 | ±10 % | 7,7 %* | 8,7 % |
| Esfera, Re 100, D = 64 (túnel de 4,5 D) | Cd ≈ 1,09 | ±10 % | no cabe | 8,5 % |
| Esfera, Re 1000 | Cd ≈ 0,47 | ±15 % | — | 14,1 % con D = 32 y C_s = 0,08; 18,8 % con C_s = 0,12 |
| Cubo, Re alto | Cd ≈ 1,05 | ±15 % | — | pendiente |
| Cuerpo de Ahmed, 25° (M6) | Cd ≈ 0,298 | ±15 % | — | pendiente |

`*` El navegador acumula la fuerza con escala 1e-4 y su Cd sale ~0,9 % bajo (sección 8). En Taylor-Green, el 0,72 % de CUDA es una estimación de dos puntos (amplitud inicial y final) y el 0,58 % del navegador una regresión de 30 muestras: la diferencia es del estimador, no del solver.

`python tools/validate.py` (navegador) y `python tools/validate_cuda.py` (motor CUDA) ejecutan los casos y comparan. Sin tests unitarios.

### De dónde sale el error de la esfera

Con el túnel de 9D × 6D × 6D, el Cd medido en CUDA sigue `Cd ≈ 1,14 + 1,1/D`:

| D (celdas) | 24 | 32 | 40 | 48 |
|---|---|---|---|---|
| Cd | 1,185 | 1,179 | 1,168 | 1,162 |
| Error | 8,7 % | 8,1 % | 7,2 % | 6,6 % |
| MLUPS | 1774 | 1512 | 1568 | 2428 |

- **Escalón** (`1,1/D`): la superficie curva se ve como escalones. Aporta 4,6 % a D = 24 y 2,3 % a D = 48.
- **Bloqueo:** con D = 32, el túnel de 6 D de ancho da 1,179; con 10 D, 1,170; con 14 D, 1,170. El efecto es pequeño con una esfera y se satura.
- **Entrada demasiado cerca:** con el centro de la esfera a 6 D de la entrada en vez de a 2,5 D, el Cd baja de 1,179 a 1,150. El producto separa la nariz 0,8 × el largo del modelo.
- **Resto** (≈ 2 % a D = 32): no es del kernel. Se han descartado la salida (con el túnel de 14 D de largo sale 1,178) y la compresibilidad (con u = 0,05, Mach 0,087 en vez de 0,17, sale 1,182).

Bajar del 5 % exige D ≥ 60 y un túnel ancho: no cabe en un navegador, pero sí en CUDA.

### A Reynolds alto

La esfera a Re 1000 da Cd 0,576 con D = 24 (22,5 %) y 0,558 con D = 32 y C_s = 0,12 (18,8 %); con C_s = 0,08 baja a 0,536 (14,1 %), ya dentro de la tolerancia. La capa límite mide ~D/√Re, o sea menos de una celda con D = 24-32, y Smagorinsky añade viscosidad donde no se resuelve: cuanto mayor es C_s, más se aleja el Cd. El error baja con la resolución y con C_s, pero despacio.

**Consecuencia para el producto:** el Reynolds que se puede simular lo limita la rejilla (ver `docs/APRENDIZAJE.md`). Los modos de viento fijan τ₀ y la interfaz muestra el Reynolds efectivo; los números sirven para comparar formas y ejecuciones, no como valor absoluto.

## 11. Presupuesto

El túnel se dimensiona a partir del modelo: 2,2 × su largo, 5 × su ancho y 2,5 × su alto, con la nariz a 0,5 × su largo de la entrada. Los modos fijan el número de celdas y el vóxel sale del tamaño del túnel.

| Modo | Celdas | VRAM | Tiempo (RTX 4070 SUPER, CUDA) |
|---|---|---|---|
| Rápido | 3 M | 0,5 GB | ~30 s |
| Estándar | 12 M | 1,8 GB | ~3 min |
| Fino | 30 M | 4,5 GB | ~11 min |
| Ultra | 55 M | 8,2 GB | ~24 min |

Tiempos para un coche de 5,5 m con 6 tiempos de paso del flujo por el dominio. Memoria: 152 B/celda (poblaciones) + 5 B/celda (material y SDF). Rendimiento medido del motor CUDA: 1500-2400 MLUPS (37 M de celdas con 6,2 GB de VRAM en 10 min). El solver del navegador da ~2000 MLUPS, pero el tope de memoria de Windows no le deja pasar de unos 20 M de celdas.

**Límite real de memoria:** el tope de 2 GB por buffer de WebGPU no es el único. Windows limita la memoria de GPU que se puede comprometer y una asignación de varios GB puede fallar con `E_OUTOFMEMORY` aunque la GPU tenga memoria libre. La app debe sondear la asignación al elegir modo y bajar de resolución si falla.

## 12. Decisiones abiertas

- **Esquema in-place de un solo buffer** (Esoteric Twist / Pull): reduciría la memoria a la mitad. Solo si se verifica con una prueba de equivalencia contra el patrón AA. No bloquea M1.
- **Rebote interpolado como opción por defecto:** hoy solo mejora un 1-2 % a D = 12-24; falta caracterizar su estabilidad a Reynolds alto.
- **Función de pared** para el modo fino: mejora la precisión cerca del sólido a Reynolds alto.
- **`f16` para las poblaciones** (feature `shader-f16`): duplicaría la resolución en la misma memoria. No antes de validar el solver en `f32`.
