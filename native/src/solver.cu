// Kernel D3Q19 (patrón AA, BGK) y clase LbmCuda.
// Traducción directa de web/src/solver/kernel.ts: mismas condiciones de contorno, misma
// disposición SoA (q·N + celda) y misma acumulación de fuerza en punto fijo.
#include "solver.h"

#include <cuda_runtime.h>
#include <cuda_fp16.h>

#include <stdexcept>
#include <string>

#include "lattice.h"

namespace lbm {
namespace {

void check(cudaError_t e, const char* what) {
  if (e != cudaSuccess) throw std::runtime_error(std::string(what) + ": " + cudaGetErrorString(e));
}

// Pesos D3Q19 legibles desde el host (W es __device__ y no se puede leer en setState).
constexpr float kW[Q] = {1.0f / 3.0f, 1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 18.0f,
                         1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f,
                         1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f,
                         1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f};

// Almacenamiento de poblaciones: float32 tal cual, o __half guardando f_i - w_i (la aritmética se
// hace siempre en float32; al leer se suma w_i, al escribir se resta w_i).
template <bool Half>
struct Storage;

template <>
struct Storage<false> {
  using T = float;
  __device__ __forceinline__ static float load(const T* base, size_t idx, int /*q*/) {
    return base[idx];
  }
  __device__ __forceinline__ static void store(T* base, size_t idx, float v, int /*q*/) {
    base[idx] = v;
  }
  __device__ __forceinline__ static float sdf(const T* base, size_t idx) { return base[idx]; }
};

template <>
struct Storage<true> {
  using T = __half;
  __device__ __forceinline__ static float load(const T* base, size_t idx, int q) {
    return __half2float(base[idx]) + W[q];
  }
  __device__ __forceinline__ static void store(T* base, size_t idx, float v, int q) {
    base[idx] = __float2half(v - W[q]);
  }
  __device__ __forceinline__ static float sdf(const T* base, size_t idx) { return __half2float(base[idx]); }
};

// Hilos en x contiguos: la lectura de fIn es coalescente.
const dim3 kBlock(32, 4, 2);

dim3 gridFor(unsigned nx, unsigned ny, unsigned nz) {
  return dim3((nx + kBlock.x - 1) / kBlock.x, (ny + kBlock.y - 1) / kBlock.y, (nz + kBlock.z - 1) / kBlock.z);
}

}  // namespace

// Equilibrio con velocidad (u, 0, 0) en todas las celdas.
template <bool Half>
__global__ void initKernel(Params P, typename Storage<Half>::T* __restrict__ fOut, float u) {
  const unsigned x = blockIdx.x * blockDim.x + threadIdx.x;
  const unsigned y = blockIdx.y * blockDim.y + threadIdx.y;
  const unsigned z = blockIdx.z * blockDim.z + threadIdx.z;
  if (x >= P.nx || y >= P.ny || z >= P.nz) return;
  const size_t N = (size_t)P.nx * P.ny * P.nz;
  const size_t n = (size_t)x + (size_t)P.nx * (y + (size_t)P.ny * z);
  const float u2 = 1.5f * u * u;
#pragma unroll
  for (int i = 0; i < Q; i++) {
    const float cu = CX[i] * u;
    const float val = W[i] * (1.0f + 3.0f * cu + 4.5f * cu * cu - u2);
    Storage<Half>::store(fOut, i * N + n, val, i);
  }
}

// Un paso: pull + colisión BGK.
// mode = 0: caja periódica. mode = 1: túnel de viento (flujo en +x). mode = 2: cavidad con tapa
// móvil en +x (z = nz), paredes fijas en x y en el suelo, y periódico.
// wallMode = 0: rebote simple. wallMode = 1: rebote interpolado con el campo de distancias.
template <bool Half>
__global__ void stepKernel(Params P, const typename Storage<Half>::T* __restrict__ fIn,
                           typename Storage<Half>::T* __restrict__ fOut,
                           const unsigned char* __restrict__ mat,
                           const typename Storage<Half>::T* __restrict__ sdf,
                           unsigned long long* __restrict__ force) {
  __shared__ unsigned long long wgForce[3];
  const unsigned tid = threadIdx.x + blockDim.x * (threadIdx.y + blockDim.y * threadIdx.z);
  if (tid == 0) {
    wgForce[0] = 0;
    wgForce[1] = 0;
    wgForce[2] = 0;
  }
  __syncthreads();

  const int nx = (int)P.nx;
  const int ny = (int)P.ny;
  const int nz = (int)P.nz;
  const size_t N = (size_t)P.nx * P.ny * P.nz;
  const int x = (int)(blockIdx.x * blockDim.x + threadIdx.x);
  const int y = (int)(blockIdx.y * blockDim.y + threadIdx.y);
  const int z = (int)(blockIdx.z * blockDim.z + threadIdx.z);
  const bool inRange = x < nx && y < ny && z < nz;
  const size_t n = (size_t)x + (size_t)nx * (y + (size_t)ny * z);

  float fx = 0.0f;
  float fy = 0.0f;
  float fz = 0.0f;
  float rhoWall = -1.0f;

  // Las celdas sólidas no se procesan: nadie lee sus poblaciones y no deben sumar fuerza.
  if (inRange && mat[n] == 0) {
    // Pull: cada población viene de x - c_i, con el contorno resuelto al pedirla.
    float f[Q];
    float rho = 0.0f;
    float mx = 0.0f;
    float my = 0.0f;
    float mz = 0.0f;
#pragma unroll
    for (int i = 0; i < Q; i++) {
      const int sx = x - CX[i];
      const int sy = y - CY[i];
      const int sz = z - CZ[i];
      const bool outY = sy < 0 || sy >= ny;
      const bool outZ = sz < 0 || sz >= nz;
      float v = 0.0f;
      bool handled = false;
      if (P.mode == 0) {
        const int px = (sx + nx) % nx;
        const int py = (sy + ny) % ny;
        const int pz = (sz + nz) % nz;
        v = Storage<Half>::load(fIn, i * N + (size_t)(px + nx * (py + ny * pz)), i);
        handled = true;
      } else if (P.mode == 1) {
        if (sx < 0) {
          // Entrada: equilibrio del flujo libre.
          const float cu = CX[i] * P.uIn;
          v = W[i] * (1.0f + 3.0f * cu + 4.5f * cu * cu - 1.5f * P.uIn * P.uIn);
          handled = true;
        } else if (sx >= nx) {
          // Salida: gradiente nulo.
          v = Storage<Half>::load(fIn, i * N + n, i);
          handled = true;
        } else if (outY || outZ) {
          // Laterales, techo y suelo: deslizamiento libre (reflexión especular).
          int m = i;
          if (outY) m = MIRROR_Y[m];
          if (outZ) m = MIRROR_Z[m];
          v = Storage<Half>::load(fIn, m * N + n, m);
          handled = true;
        }
      } else {
        if (sz >= nz) {
          // Tapa móvil: rebote con velocidad de pared (con ρ de pared ≈ 1). Las diagonales de las
          // esquinas superiores también van por aquí: si una se trata como pared fija, la corrección
          // de la otra no se compensa y aparece una fuente/sumidero de masa en cada esquina.
          v = Storage<Half>::load(fIn, OPP[i] * N + n, OPP[i]) + 6.0f * W[i] * CX[i] * P.uIn;
          handled = true;
        } else if (sx < 0 || sx >= nx || sz < 0) {
          // Paredes fijas.
          v = Storage<Half>::load(fIn, OPP[i] * N + n, OPP[i]);
          handled = true;
        } else if (outY) {
          // Laterales periódicos: la cavidad es 2D en el plano x-z. La fuente es (sx, sy, sz) con sy envuelto.
          const int py = (sy + ny) % ny;
          v = Storage<Half>::load(fIn, i * N + (size_t)(sx + nx * (py + ny * sz)), i);
          handled = true;
        }
      }
      if (!handled) {
        const size_t s = (size_t)sx + (size_t)nx * (sy + (size_t)ny * sz);
        if (mat[s] != 0) {
          // Sólido. La fuerza sobre el sólido es -(f_i + f_opp(i)) c_i.
          const float fb = Storage<Half>::load(fIn, OPP[i] * N + n, OPP[i]);
          v = fb;
          if (P.wallMode == 1) {
            // Rebote interpolado. El muro está a δ del nodo fluido, δ = sdf(x) / (sdf(x) - sdf(x - c_i)).
            // δ ≤ ½: la población que llega a x en t+1 estaba en t entre x y x + c_i.
            // δ > ½: estaba entre x y el muro; en el muro vale el equilibrio con velocidad de pared nula.
            const float delta = Storage<Half>::sdf(sdf, n) / (Storage<Half>::sdf(sdf, n) - Storage<Half>::sdf(sdf, s));
            if (delta <= 0.5f) {
              const int qx = x + CX[i];
              const int qy = y + CY[i];
              const int qz = z + CZ[i];
              if (qx >= 0 && qx < nx && qy >= 0 && qy < ny && qz >= 0 && qz < nz) {
                const size_t q = (size_t)qx + (size_t)nx * (qy + (size_t)ny * qz);
                if (mat[q] == 0) v = 2.0f * delta * fb + (1.0f - 2.0f * delta) * Storage<Half>::load(fIn, OPP[i] * N + q, OPP[i]);
              }
            } else {
              if (rhoWall < 0.0f) {
                rhoWall = 0.0f;
#pragma unroll
                for (int j = 0; j < Q; j++) rhoWall += Storage<Half>::load(fIn, j * N + n, j);
              }
              const float w = (2.0f * delta - 1.0f) / delta;
              v = (1.0f - w) * fb + w * W[i] * rhoWall;
            }
          }
          const float p = v + fb;
          fx -= p * CX[i];
          fy -= p * CY[i];
          fz -= p * CZ[i];
        } else {
          v = Storage<Half>::load(fIn, i * N + s, i);
        }
      }
      f[i] = v;
      rho += v;
      mx += CX[i] * v;
      my += CY[i] * v;
      mz += CZ[i] * v;
    }

    // Colisión BGK. Con Smagorinsky (cs > 0), τ efectivo sale del tensor de no equilibrio:
    // τ = ½ (τ₀ + sqrt(τ₀² + 18 C_s² |Π| / ρ)), limitado a [0,5005, τ_máx].
    const float ux = mx / rho;
    const float uy = my / rho;
    const float uz = mz / rho;
    const float u2 = 1.5f * (ux * ux + uy * uy + uz * uz);
    float omega = 1.0f / P.tau;
    if (P.cs > 0.0f) {
      float pxx = 0.0f, pyy = 0.0f, pzz = 0.0f, pxy = 0.0f, pxz = 0.0f, pyz = 0.0f;
#pragma unroll
      for (int i = 0; i < Q; i++) {
        const float cu = CX[i] * ux + CY[i] * uy + CZ[i] * uz;
        const float fneq = f[i] - W[i] * rho * (1.0f + 3.0f * cu + 4.5f * cu * cu - u2);
        pxx += CX[i] * CX[i] * fneq;
        pyy += CY[i] * CY[i] * fneq;
        pzz += CZ[i] * CZ[i] * fneq;
        pxy += CX[i] * CY[i] * fneq;
        pxz += CX[i] * CZ[i] * fneq;
        pyz += CY[i] * CZ[i] * fneq;
      }
      const float piMag =
          sqrtf(2.0f * (pxx * pxx + pyy * pyy + pzz * pzz + 2.0f * (pxy * pxy + pxz * pxz + pyz * pyz)));
      const float tauEff = fminf(fmaxf(0.5f * (P.tau + sqrtf(P.tau * P.tau + 18.0f * P.cs * P.cs * piMag / rho)),
                                    0.5005f),
                                P.tauMax);
      omega = 1.0f / tauEff;
    }

    // Zona de amortiguación antes de la salida: relaja hacia el flujo libre.
    float sigma = 0.0f;
    const int s0 = nx - (int)P.spongeCells;
    if (P.mode == 1 && P.spongeCells > 0.0f && x >= s0) {
      const float t = (float)(x - s0) / P.spongeCells;
      sigma = P.spongeSigma * t * t;
    }

#pragma unroll
    for (int i = 0; i < Q; i++) {
      const float cu = CX[i] * ux + CY[i] * uy + CZ[i] * uz;
      const float feq = W[i] * rho * (1.0f + 3.0f * cu + 4.5f * cu * cu - u2);
      float out = f[i] - omega * (f[i] - feq);
      if (sigma > 0.0f) {
        const float cu0 = CX[i] * P.uIn;
        const float feq0 = W[i] * (1.0f + 3.0f * cu0 + 4.5f * cu0 * cu0 - 1.5f * P.uIn * P.uIn);
        out = out + sigma * (feq0 - out);
      }
      Storage<Half>::store(fOut, i * N + n, out, i);
    }
  }

  // Fuerza: reducción dentro del bloque y un solo atómico global por bloque.
  if (fx != 0.0f || fy != 0.0f || fz != 0.0f) {
    atomicAdd(&wgForce[0], (unsigned long long)(long long)(fx * FORCE_SCALE));
    atomicAdd(&wgForce[1], (unsigned long long)(long long)(fy * FORCE_SCALE));
    atomicAdd(&wgForce[2], (unsigned long long)(long long)(fz * FORCE_SCALE));
  }
  __syncthreads();
  if (tid == 0) {
    if (wgForce[0] != 0) atomicAdd(force + 0, wgForce[0]);
    if (wgForce[1] != 0) atomicAdd(force + 1, wgForce[1]);
    if (wgForce[2] != 0) atomicAdd(force + 2, wgForce[2]);
  }
}

// Macro-campos (ρ, u) de 1 de cada s celdas por eje. Las celdas sólidas conservan el estado
// inicial: el consumidor del snapshot debe enmascararlas con el material.
template <bool Half>
__global__ void macroKernel(Params P, const typename Storage<Half>::T* __restrict__ f, float* __restrict__ out,
                            unsigned s, unsigned mx, unsigned my, unsigned mz) {
  const unsigned i = blockIdx.x * blockDim.x + threadIdx.x;
  const unsigned j = blockIdx.y * blockDim.y + threadIdx.y;
  const unsigned k = blockIdx.z * blockDim.z + threadIdx.z;
  if (i >= mx || j >= my || k >= mz) return;
  const size_t N = (size_t)P.nx * P.ny * P.nz;
  const size_t n = (size_t)(i * s) + (size_t)P.nx * ((size_t)(j * s) + (size_t)P.ny * (k * s));
  float rho = 0.0f;
  float ux = 0.0f;
  float uy = 0.0f;
  float uz = 0.0f;
#pragma unroll
  for (int q = 0; q < Q; q++) {
    const float v = Storage<Half>::load(f, q * N + n, q);
    rho += v;
    ux += CX[q] * v;
    uy += CY[q] * v;
    uz += CZ[q] * v;
  }
  const size_t Nc = (size_t)mx * my * mz;
  const size_t m = (size_t)i + (size_t)mx * (j + (size_t)my * k);
  out[m] = rho;
  out[Nc + m] = ux / rho;
  out[2 * Nc + m] = uy / rho;
  out[3 * Nc + m] = uz / rho;
}

LbmCuda::LbmCuda(const Params& p, const std::vector<unsigned char>& mat, const std::vector<float>* sdf)
    : p_(p) {
  const size_t N = (size_t)p.nx * p.ny * p.nz;
  if (p.nx == 0 || p.ny == 0 || p.nz == 0) throw std::runtime_error("rejilla vacía");
  if (mat.size() != N) throw std::runtime_error("material: tamaño incorrecto");
  if (sdf && sdf->size() != N) throw std::runtime_error("sdf: tamaño incorrecto");
  if (p.wallMode == 1 && !sdf) throw std::runtime_error("wall_mode 1 necesita sdf");

  const bool half = p_.storage == 1;
  const size_t popElem = half ? sizeof(__half) : sizeof(float);
  const size_t sdfElem = half ? sizeof(__half) : sizeof(float);
  size_t freeBytes = 0;
  size_t totalBytes = 0;
  check(cudaMemGetInfo(&freeBytes, &totalBytes), "cudaMemGetInfo");
  const size_t popBytes = 2 * N * Q * popElem;
  const size_t need = popBytes + N + (sdf ? N * sdfElem : 0) + (size_t)(1 << 20);
  if (need > freeBytes) {
    throw std::runtime_error("memoria de GPU insuficiente: se necesitan " + std::to_string(need >> 20) +
                             " MiB y hay " + std::to_string(freeBytes >> 20) + " MiB libres");
  }

  check(cudaMalloc(&a_, N * Q * popElem), "cudaMalloc (poblaciones)");
  check(cudaMalloc(&b_, N * Q * popElem), "cudaMalloc (poblaciones)");
  check(cudaMalloc(&mat_, N), "cudaMalloc (material)");
  if (sdf) check(cudaMalloc(&sdf_, N * sdfElem), "cudaMalloc (sdf)");
  check(cudaMalloc(&force_, 3 * sizeof(unsigned long long)), "cudaMalloc (fuerza)");
  check(cudaMemcpy(mat_, mat.data(), N, cudaMemcpyHostToDevice), "cudaMemcpy (material)");
  if (sdf) check(cudaMemcpy(sdf_, sdf->data(), N * sdfElem, cudaMemcpyHostToDevice), "cudaMemcpy (sdf)");
  check(cudaMemset(force_, 0, 3 * sizeof(unsigned long long)), "cudaMemset (fuerza)");
}

LbmCuda::~LbmCuda() {
  cudaFree(a_);
  cudaFree(b_);
  cudaFree(mat_);
  cudaFree(sdf_);
  cudaFree(force_);
  cudaFree(macro_);
}

void LbmCuda::initUniform(float u) {
  float* dst = even_ ? a_ : b_;
  if (p_.storage == 1) {
    initKernel<true><<<gridFor(p_.nx, p_.ny, p_.nz), kBlock>>>(p_, reinterpret_cast<__half*>(dst), u);
  } else {
    initKernel<false><<<gridFor(p_.nx, p_.ny, p_.nz), kBlock>>>(p_, dst, u);
  }
  check(cudaGetLastError(), "initKernel");
}

void LbmCuda::setState(const std::vector<float>& f) {
  const size_t N = (size_t)p_.nx * p_.ny * p_.nz;
  if (f.size() != N * Q) throw std::runtime_error("init: tamaño incorrecto");
  float* dst = even_ ? a_ : b_;
  if (p_.storage == 1) {
    const size_t nq = N * Q;
    std::vector<__half> h(nq);
    for (size_t idx = 0; idx < nq; ++idx) {
      const int q = (int)(idx % Q);
      h[idx] = __float2half(f[idx] - kW[q]);
    }
    check(cudaMemcpy(dst, h.data(), nq * sizeof(__half), cudaMemcpyHostToDevice), "cudaMemcpy (init)");
  } else {
    check(cudaMemcpy(dst, f.data(), N * Q * sizeof(float), cudaMemcpyHostToDevice),
          "cudaMemcpy (init)");
  }
}

void LbmCuda::advance(int n) {
  const dim3 grid = gridFor(p_.nx, p_.ny, p_.nz);
  const bool half = p_.storage == 1;
  for (int i = 0; i < n; i++) {
    float* src = even_ ? a_ : b_;
    float* dst = even_ ? b_ : a_;
    if (half) {
      stepKernel<true><<<grid, kBlock>>>(p_, reinterpret_cast<const __half*>(src),
                                         reinterpret_cast<__half*>(dst), mat_,
                                         reinterpret_cast<const __half*>(sdf_), force_);
    } else {
      stepKernel<false><<<grid, kBlock>>>(p_, src, dst, mat_, sdf_, force_);
    }
    even_ = !even_;
  }
  check(cudaGetLastError(), "stepKernel");
}

void LbmCuda::readForces(float out[3]) {
  unsigned long long raw[3] = {0, 0, 0};
  check(cudaMemcpy(raw, force_, sizeof(raw), cudaMemcpyDeviceToHost), "cudaMemcpy (fuerza)");
  check(cudaMemset(force_, 0, sizeof(raw)), "cudaMemset (fuerza)");
  for (int i = 0; i < 3; i++) out[i] = (float)(long long)raw[i] / FORCE_SCALE;
}

void LbmCuda::readMacro(int s, std::vector<float>& out, unsigned dims[3]) {
  if (s < 1) s = 1;
  dims[0] = (p_.nx + s - 1) / s;
  dims[1] = (p_.ny + s - 1) / s;
  dims[2] = (p_.nz + s - 1) / s;
  const size_t nc = (size_t)dims[0] * dims[1] * dims[2];
  const size_t bytes = 4 * nc * sizeof(float);
  if (macroBytes_ < bytes) {
    if (macro_) check(cudaFree(macro_), "cudaFree (macro)");
    check(cudaMalloc(&macro_, bytes), "cudaMalloc (macro)");
    macroBytes_ = bytes;
  }
  if (p_.storage == 1) {
    macroKernel<true><<<gridFor(dims[0], dims[1], dims[2]), kBlock>>>(
        p_, reinterpret_cast<const __half*>(even_ ? a_ : b_), macro_, (unsigned)s, dims[0], dims[1], dims[2]);
  } else {
    macroKernel<false><<<gridFor(dims[0], dims[1], dims[2]), kBlock>>>(
        p_, even_ ? a_ : b_, macro_, (unsigned)s, dims[0], dims[1], dims[2]);
  }
  check(cudaGetLastError(), "macroKernel");
  out.resize(4 * nc);
  check(cudaMemcpy(out.data(), macro_, bytes, cudaMemcpyDeviceToHost), "cudaMemcpy (macro)");
}

std::string deviceName() {
  int dev = 0;
  if (cudaGetDevice(&dev) != cudaSuccess) return "";
  cudaDeviceProp prop{};
  if (cudaGetDeviceProperties(&prop, dev) != cudaSuccess) return "";
  return prop.name;
}

}  // namespace lbm
