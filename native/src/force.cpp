// Fuerza estática de la presión ambiente sobre el sólido. Es la parte de la suma de enlaces que no
// depende del flujo: Σ −2 w_i c_i con ρ = 1. Para un sólido cerrado vale exactamente cero (es la
// divergencia discreta de un campo constante), pero si el sólido está cortado por el suelo o por
// las paredes del túnel, o si la malla es abierta, no se cancela: contaminaría el Cd y, sobre todo,
// el Cl. El motor la resta de la fuerza medida.
#include <algorithm>
#include <cstddef>
#include <vector>

#include "lattice.h"
#include "params.h"

namespace lbm {

void staticForce(const Params& p, const std::vector<unsigned char>& mat, double out[3]) {
  out[0] = out[1] = out[2] = 0.0;
  const int nx = static_cast<int>(p.nx);
  const int ny = static_cast<int>(p.ny);
  const int nz = static_cast<int>(p.nz);
  const size_t N = static_cast<size_t>(nx) * ny * nz;
  if (mat.size() != N) return;

  // Caja envolvente del sólido con un margen de una celda: solo ahí hay enlaces de rebote.
  int x0 = nx, x1 = -1, y0 = ny, y1 = -1, z0 = nz, z1 = -1;
  for (int z = 0; z < nz; z++) {
    for (int y = 0; y < ny; y++) {
      const unsigned char* row = mat.data() + static_cast<size_t>(nx) * (y + static_cast<size_t>(ny) * z);
      for (int x = 0; x < nx; x++) {
        if (row[x] == 0) continue;
        x0 = std::min(x0, x);
        x1 = std::max(x1, x);
        y0 = std::min(y0, y);
        y1 = std::max(y1, y);
        z0 = std::min(z0, z);
        z1 = std::max(z1, z);
      }
    }
  }
  if (x1 < 0) return;
  x0 = std::max(0, x0 - 1);
  y0 = std::max(0, y0 - 1);
  z0 = std::max(0, z0 - 1);
  x1 = std::min(nx - 1, x1 + 1);
  y1 = std::min(ny - 1, y1 + 1);
  z1 = std::min(nz - 1, z1 + 1);

  for (int z = z0; z <= z1; z++) {
    for (int y = y0; y <= y1; y++) {
      for (int x = x0; x <= x1; x++) {
        if (mat[static_cast<size_t>(x) + static_cast<size_t>(nx) * (y + static_cast<size_t>(ny) * z)] != 0) continue;
        for (int i = 1; i < Q; i++) {
          int sx = x - CX[i];
          int sy = y - CY[i];
          int sz = z - CZ[i];
          // Mismas reglas de contorno que el kernel: los enlaces que resuelven las fronteras no cuentan.
          if (p.mode == 0) {
            sx = (sx + nx) % nx;
            sy = (sy + ny) % ny;
            sz = (sz + nz) % nz;
          } else if (p.mode == 1) {
            if (sx < 0 || sx >= nx || sy < 0 || sy >= ny || sz < 0 || sz >= nz) continue;
          } else {
            if (sz >= nz || sx < 0 || sx >= nx || sz < 0) continue;
            if (sy < 0 || sy >= ny) sy = (sy + ny) % ny;
          }
          if (mat[static_cast<size_t>(sx) + static_cast<size_t>(nx) * (sy + static_cast<size_t>(ny) * sz)] == 0) continue;
          const double w = 2.0 * W[OPP[i]];
          out[0] -= w * CX[i];
          out[1] -= w * CY[i];
          out[2] -= w * CZ[i];
        }
      }
    }
  }
}

}  // namespace lbm
