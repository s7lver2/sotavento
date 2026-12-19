// Simetría de plano: túnel [0, L] × [0, W] × [0, H], modelo centrado en y = W/2.
// Con simetría se simula la mitad (y ∈ [0, W/2]) y se refleja el resultado.
// El plano de simetría cae en una cara de celda para que la reflexión sea exacta.
import type { Grid, Mesh } from './import/types'
import { plan as basePlan } from './sim'

export interface HalfGrid {
  nx: number
  ny: number // ny de la rejilla completa / 2
  nz: number
  voxel: number
}

export interface SymPlan {
  grid: Grid
  halfGrid: HalfGrid | null
  tunnel: { length: number; width: number; height: number }
  clearance: number
  cells: number
  steps: number
  every: number
  downsample: number
  seconds: number
  gigabytes: number
}

/** Plan con simetría: grid completa (visor/colocación), halfGrid (simulación) y estimaciones de la media rejilla. */
export function plan(size: { l: number; w: number; h: number }, quality: string, symmetry: boolean): SymPlan {
  // `symmetry` fuerza ny par: el plano de simetría tiene que caer en una cara de celda.
  const base = basePlan(size, quality as any, symmetry)
  const grid = base.grid
  if (!symmetry || grid.ny % 2 !== 0) {
    return { ...base, halfGrid: null }
  }
  const half: HalfGrid = { nx: grid.nx, ny: grid.ny / 2, nz: grid.nz, voxel: grid.voxel }
  const halfCells = half.nx * half.ny * half.nz
  return {
    ...base,
    halfGrid: half,
    cells: halfCells,
    seconds: base.seconds / 2,
    gigabytes: base.gigabytes / 2,
  }
}

/** Comprobación barata de simetría: voxeliza en una rejilla gruesa (≈ 1,5 M celdas) y compara mitades. */
export function isSymmetric(mesh: Mesh, grid: Grid): boolean {
  const target = 1.5e6
  const L = grid.nx * grid.voxel
  const W = grid.ny * grid.voxel
  const H = grid.nz * grid.voxel
  // La rejilla gruesa comparte el centro en y = W/2 con el túnel (ny par y ancho exacto W):
  // si no, la comparación espejo desplaza media celda y da falso negativo.
  let ny = Math.max(2, Math.ceil(W / Math.cbrt((L * W * H) / target)))
  if (ny % 2 !== 0) ny++
  const voxel = W / ny
  const coarse: Grid = {
    nx: Math.max(2, Math.ceil(L / voxel)),
    ny,
    nz: Math.max(2, Math.ceil(H / voxel)),
    voxel,
  }
  const vox = voxelize(mesh, coarse)
  const { nx, nz } = coarse
  const mid = ny / 2
  let solid = 0
  let mismatch = 0
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      for (let y = 0; y < mid; y++) {
        const a = vox[x + nx * (y + ny * z)]
        const b = vox[x + nx * ((ny - 1 - y) + ny * z)]
        if (a || b) {
          solid++
          if (a !== b) mismatch++
        }
      }
    }
  }
  return solid === 0 || mismatch / solid < 0.005
}

/** Voxeliza una malla colocada (puede ser una copia trasladada) en una rejilla gruesa. */
function voxelize(mesh: Mesh, grid: Grid): Uint8Array {
  const { nx, ny, nz, voxel } = grid
  const material = new Uint8Array(nx * ny * nz)
  const { min, max } = bounds(mesh)
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const i0 = mesh.indices[t] * 3
    const i1 = mesh.indices[t + 1] * 3
    const i2 = mesh.indices[t + 2] * 3
    const loX = clamp(Math.floor(Math.min(mesh.positions[i0], mesh.positions[i1], mesh.positions[i2]) / voxel), 0, nx - 1)
    const hiX = clamp(Math.floor(Math.max(mesh.positions[i0], mesh.positions[i1], mesh.positions[i2]) / voxel), 0, nx - 1)
    const loY = clamp(Math.floor(Math.min(mesh.positions[i0 + 1], mesh.positions[i1 + 1], mesh.positions[i2 + 1]) / voxel), 0, ny - 1)
    const hiY = clamp(Math.floor(Math.max(mesh.positions[i0 + 1], mesh.positions[i1 + 1], mesh.positions[i2 + 1]) / voxel), 0, ny - 1)
    const loZ = clamp(Math.floor(Math.min(mesh.positions[i0 + 2], mesh.positions[i1 + 2], mesh.positions[i2 + 2]) / voxel), 0, nz - 1)
    const hiZ = clamp(Math.floor(Math.max(mesh.positions[i0 + 2], mesh.positions[i1 + 2], mesh.positions[i2 + 2]) / voxel), 0, nz - 1)
    for (let z = loZ; z <= hiZ; z++) {
      const zy = z * ny
      for (let y = loY; y <= hiY; y++) {
        const base = y + zy
        for (let x = loX; x <= hiX; x++) {
          material[x + nx * base] = 1
        }
      }
    }
  }
  return material
}

function bounds(mesh: Mesh): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const p = mesh.positions
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k]
      if (p[i + k] > max[k]) max[k] = p[i + k]
    }
  }
  return { min, max }
}

export type SnapshotLike = {
  nx: number; ny: number; nz: number; step: number
  rho: Float32Array; ux: Float32Array; uy: Float32Array; uz: Float32Array
}

/** Snapshot completo reflejando el eje y: ny se duplica. uy cambia de signo. */
export function mirrorSnapshot(snapshot: SnapshotLike): SnapshotLike {
  const { nx, ny, nz, step } = snapshot
  const n = nx * ny * nz
  const rho = new Float32Array(2 * n)
  const ux = new Float32Array(2 * n)
  const uy = new Float32Array(2 * n)
  const uz = new Float32Array(2 * n)
  for (let z = 0; z < nz; z++) {
    // Lectura en la rejilla media (ny) y escritura en la completa (2·ny): índices distintos.
    const inZ = ny * z
    const outZ = 2 * ny * z
    for (let y = 0; y < ny; y++) {
      const src = y + inZ
      const dst = y + outZ
      const mir = (2 * ny - 1 - y) + outZ
      for (let x = 0; x < nx; x++) {
        const s = x + nx * src
        const d = x + nx * dst
        const e = x + nx * mir
        rho[d] = snapshot.rho[s]
        ux[d] = snapshot.ux[s]
        uy[d] = snapshot.uy[s]
        uz[d] = snapshot.uz[s]
        rho[e] = snapshot.rho[s]
        ux[e] = snapshot.ux[s]
        uy[e] = -snapshot.uy[s]
        uz[e] = snapshot.uz[s]
      }
    }
  }
  return { nx, ny: 2 * ny, nz, step, rho, ux, uy, uz }
}

/** Máscara del visor (0 fluido, 1 sólido) reflejada: ny se duplica. */
export function mirrorMaterial(material: Uint8Array, grid: Grid): Uint8Array {
  const { nx, ny, nz } = grid
  const n = nx * ny * nz
  const out = new Uint8Array(2 * n)
  for (let z = 0; z < nz; z++) {
    const inZ = ny * z
    const outZ = 2 * ny * z
    for (let y = 0; y < ny; y++) {
      const src = y + inZ
      const dst = y + outZ
      const mir = (2 * ny - 1 - y) + outZ
      for (let x = 0; x < nx; x++) {
        const v = material[x + nx * src]
        out[x + nx * dst] = v
        out[x + nx * mir] = v
      }
    }
  }
  return out
}
