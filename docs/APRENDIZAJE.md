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
- **Esfera a Re 100** con 24 celdas de diámetro da un Cd un 7,7 % alto. No es un error del kernel: es la resolución. La superficie curva se ve como escalones, y eso añade resistencia. El error baja como `1/D` (con 12 celdas: 15 %; con 24: 7,7 %).
- **El arranque importa.** Empezar con el aire ya en movimiento deja un transitorio viscoso que decae muy despacio, como `1/√t`. Por eso la fuerza sigue bajando durante miles de pasos.
- **Pared:** el rebote simple es robusto. El rebote interpolado (que usa el campo de distancias para colocar la pared entre vóxeles) solo mejora un 1-2 % a estas resoluciones.

### Cómo se mide la fuerza

**Intercambio de momento:** cada población que rebota en el sólido le cambia el momento; sumando todos los enlaces se obtiene la fuerza. No hace falta integrar presiones.

### Para el producto

A 2 cm por vóxel, un alerón de 1 cm se pierde, y las piezas curvas se ven como escalones. El preprocesado engorda lo fino y la interfaz debe avisar. La etiqueta de precisión de cada modo es obligatoria.
