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
- Se acumula en punto fijo (`i32` atómico) en un buffer de 4 enteros. Solo lo escriben las celdas de una lista precalculada de celdas de fluido adyacentes a sólido, para evitar contención.
- `Cd = F_x / (½ ρ U² A)`, `Cl = F_y / (½ ρ U² A)`, con `A` el área frontal proyectada de la máscara.
- **Desglose por piezas (M6):** cada celda de la lista lleva su id de pieza.

## 9. Snapshots y presión superficial

- Cada `N` pasos, un kernel aparte escribe `ρ` y `u` (opcionalmente reducidos por un factor `s ∈ {1, 2, 4}`) en un buffer de snapshot; la CPU lo lee con `mapAsync`.
- Formato `FieldSnapshot`: cabecera (dimensiones, vóxel, origen, paso, tiempo) + `Float32Array` de `ρ` + `Float32Array` de `u` (3 canales).
- **Presión por vértice:** en CPU, para cada vértice de la malla se muestrea `ρ` en `p + n·0,75 Δx` (celda de fluido más cercana) y se convierte a `Cp`. El visor colorea por vértice.

## 10. Validación

| Caso | Referencia | Tolerancia |
|---|---|---|
| Decaimiento de vórtices de Taylor-Green | Viscosidad teórica | ±2 % |
| Cavidad con tapa móvil, Re 100, 128² | Perfil de u de Ghia et al. 1982 en la línea central | Desviación máx de u/U < 0,03 |
| Esfera, Re 100 | Cd ≈ 1,09 | ±10 % con D = 24 (medido 7,7 %) |
| Esfera, Re 1000 | Cd ≈ 0,47 | ±15 % |
| Cubo, Re alto | Cd ≈ 1,05 | ±15 % |
| Cuerpo de Ahmed, 25° (M6) | Cd ≈ 0,298 | ±15 % |

`tools/validate.py` ejecuta los casos y compara. Sin tests unitarios.

La tolerancia de la esfera no es la del método: el error medido es 7,7 % con D = 24 y 6,8 % con D = 40. Domina el escalón (≈ 1,9/D) y queda un suelo de ~2 % que no es del kernel. Bajar del 5 % exige D ≥ 60, que no cabe en un navegador.

## 11. Presupuesto

| Modo | Vóxel | Celdas | Memoria | Tiempo (RTX 4070 SUPER) |
|---|---|---|---|---|
| Rápido | 4 cm | 0,8 M | ~130 MB | ~5 s |
| Estándar | 2 cm | 6,4 M | ~1,0 GB | ~1 min |
| Fino | 1,4 cm | 19 M | ~3,1 GB | 5-10 min |
| Ultra (CUDA) | ~1 cm | 50-55 M | ~9 GB | 45-90 min (estimado) |

Túnel de referencia: 10 × 3,2 × 1,6 m. Memoria: 152 B/celda (poblaciones) + 8 B/celda (material y SDF). Rendimiento medido en el navegador: ~2.000 MLUPS (10,4 ms/paso con 20,7 M de celdas).

**Límite real de memoria:** el tope de 2 GB por buffer de WebGPU no es el único. Windows limita la memoria de GPU que se puede comprometer y una asignación de varios GB puede fallar con `E_OUTOFMEMORY` aunque la GPU tenga memoria libre. La app debe sondear la asignación al elegir modo y bajar de resolución si falla.

## 12. Decisiones abiertas

- **Esquema in-place de un solo buffer** (Esoteric Twist / Pull): reduciría la memoria a la mitad. Solo si se verifica con una prueba de equivalencia contra el patrón AA. No bloquea M1.
- **Rebote interpolado como opción por defecto:** hoy solo mejora un 1-2 % a D = 12-24; falta caracterizar su estabilidad a Reynolds alto.
- **Función de pared** para el modo fino: mejora la precisión cerca del sólido a Reynolds alto.
- **`f16` para las poblaciones** (feature `shader-f16`): duplicaría la resolución en la misma memoria. No antes de validar el solver en `f32`.
