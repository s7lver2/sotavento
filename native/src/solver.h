// Solver LBM en CUDA. Patrón AA: cada paso lee de un buffer y escribe en el otro.
#pragma once

#include <string>
#include <vector>

#include "params.h"

namespace lbm {

// Nombre de la GPU activa (cadena vacía si no hay ninguna).
std::string deviceName();

// Parte de la fuerza sobre el sólido que no depende del flujo (presión ambiente). Se resta de la
// fuerza medida: para un sólido cerrado es cero, pero si está cortado por el suelo o es una malla
// abierta, no. Ver force.cpp.
void staticForce(const Params& p, const std::vector<unsigned char>& mat, double out[3]);

class LbmCuda {
 public:
  // mat: N bytes (0 = fluido, distinto de 0 = sólido). sdf: N floats, o nullptr.
  // Lanza std::runtime_error si falta memoria de GPU o si los tamaños no cuadran.
  LbmCuda(const Params& p, const std::vector<unsigned char>& mat, const std::vector<float>* sdf);
  ~LbmCuda();
  LbmCuda(const LbmCuda&) = delete;
  LbmCuda& operator=(const LbmCuda&) = delete;

  // Estado inicial: todo el dominio en equilibrio con velocidad (u, 0, 0). No cambia la velocidad
  // de entrada del caso.
  void initUniform(float u);
  // Estado inicial completo, con disposición q·N + celda.
  void setState(const std::vector<float>& f);
  // Avanza n pasos. No espera a la GPU: la sincronización ocurre en readForces o readMacro.
  void advance(int n);
  // Suma de la fuerza sobre el sólido desde la última lectura (unidades de malla). La pone a cero.
  void readForces(float out[3]);
  // Macro-campos tomando 1 de cada s celdas por eje. out: rho, ux, uy, uz (Nc floats cada uno).
  void readMacro(int s, std::vector<float>& out, unsigned dims[3]);

  const Params& params() const { return p_; }

 private:
  Params p_;
  float* a_ = nullptr;
  float* b_ = nullptr;
  unsigned char* mat_ = nullptr;
  float* sdf_ = nullptr;
  unsigned long long* force_ = nullptr;
  float* macro_ = nullptr;
  size_t macroBytes_ = 0;
  bool even_ = true;
};

}  // namespace lbm
