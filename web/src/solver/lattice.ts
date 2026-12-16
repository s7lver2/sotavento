// Red D3Q19: direcciones, pesos y opuestos. Única fuente para el kernel WGSL y para la CPU.

export const Q = 19

export const CX = [0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0]
export const CY = [0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1]
export const CZ = [0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1]
export const OPP = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17]
export const W = [
  1 / 3,
  1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 18,
  1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36,
]

/** Población de equilibrio en unidades de malla. */
export function feq(i: number, rho: number, ux: number, uy: number, uz: number): number {
  const cu = CX[i] * ux + CY[i] * uy + CZ[i] * uz
  const u2 = 1.5 * (ux * ux + uy * uy + uz * uz)
  return W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - u2)
}

const index = (cx: number, cy: number, cz: number): number =>
  CX.findIndex((_, i) => CX[i] === cx && CY[i] === cy && CZ[i] === cz)

// Reflexión especular: índice de la dirección con la componente y (o z) invertida.
export const MIRROR_Y = CX.map((cx, i) => index(cx, -CY[i], CZ[i]))
export const MIRROR_Z = CX.map((cx, i) => index(cx, CY[i], -CZ[i]))
