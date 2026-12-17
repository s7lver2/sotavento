// Red D3Q19: direcciones, pesos y opuestos. Misma fuente para el kernel CUDA y para la CPU.
#pragma once

#ifdef __CUDACC__
#define LBM_DEVICE __device__
#else
#define LBM_DEVICE
#endif

namespace lbm {

constexpr int Q = 19;

// Para i >= 1, la dirección opuesta es i ^ 1.
LBM_DEVICE static const int CX[Q] = {0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0};
LBM_DEVICE static const int CY[Q] = {0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1};
LBM_DEVICE static const int CZ[Q] = {0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1};
LBM_DEVICE static const int OPP[Q] = {0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17};
LBM_DEVICE static const float W[Q] = {
    1.0f / 3.0f,
    1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 18.0f, 1.0f / 18.0f,
    1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f,
    1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f, 1.0f / 36.0f,
};

// Reflexión especular: índice de la dirección con la componente y (o z) invertida.
LBM_DEVICE static const int MIRROR_Y[Q] = {0, 1, 2, 4, 3, 5, 6, 9, 10, 7, 8, 11, 12, 13, 14, 18, 17, 16, 15};
LBM_DEVICE static const int MIRROR_Z[Q] = {0, 1, 2, 3, 4, 6, 5, 7, 8, 9, 10, 13, 14, 11, 12, 17, 18, 15, 16};

}  // namespace lbm
