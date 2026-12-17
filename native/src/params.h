// Parámetros del solver. Mismos campos y orden que en el kernel WGSL (48 bytes), más los dos
// del modelo de turbulencia, que el navegador no tiene.
#pragma once

namespace lbm {

struct Params {
  unsigned nx = 0, ny = 0, nz = 0;
  unsigned mode = 0;  // 0 = caja periódica, 1 = túnel de viento, 2 = cavidad con tapa móvil
  float tau = 0.56f;
  float uIn = 0.0f;  // velocidad de entrada (túnel) o de la tapa (cavidad), en unidades de malla
  float spongeCells = 0.0f;
  float spongeSigma = 0.0f;
  unsigned wallMode = 0;  // 0 = rebote simple, 1 = rebote interpolado con el campo de distancias
  float cs = 0.0f;        // constante de Smagorinsky (0 = BGK puro)
  float tauMax = 1.0f;    // límite superior de τ efectivo
  unsigned pad0 = 0;
  unsigned storage = 0;  // 0 = float32, 1 = half (poblaciones en __half guardando f_i - w_i)
};

// Factor de punto fijo para acumular la fuerza sobre el sólido. Con 1e-4 (lo que usa el solver del
// navegador, limitado por su acumulador i32) el truncamiento por hilo sesga el Cd ~1 % a la baja:
// cada celda de superficie aporta ±0,33 y el total es la diferencia entre la cara de barlovento y
// la de sotavento. Con 1e-7 el sesgo es despreciable y no hay riesgo de desbordar en 64 bits.
constexpr float FORCE_SCALE = 1.0e7f;

}  // namespace lbm
