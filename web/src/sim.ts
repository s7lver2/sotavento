// Dimensionado del túnel, presets de calidad y estimaciones de tiempo y memoria.
import type { Grid, Mesh } from './import/types'

/** Celdas por modo de calidad. El vóxel sale del tamaño del túnel, que depende del modelo.
 *  La precisión de Cd está validada con una esfera a Re 100; a más Reynolds el error crece.
 */
export const QUALITY = {
  rapido: { label: 'Rápido', cells: 3e6, precision: '±20 %' },
  estandar: { label: 'Estándar', cells: 12e6, precision: '±15 %' },
  fino: { label: 'Fino', cells: 30e6, precision: '±10 %' },
  ultra: { label: 'Ultra', cells: 55e6, precision: '±8 %' },
} as const
export type Quality = keyof typeof QUALITY

/**
 * Modos de viento. El Reynolds que se puede simular lo limita la rejilla: con τ₀ = 0,5 el BGK no es
 * estable y el campo de presiones se llena de ruido (medido con un coche a 6 cm de vóxel: ρ entre
 * 0,83 y 1,17 con τ₀ = 0,5005; entre 0,97 y 1,03 con τ₀ = 0,505). Cada modo fija τ₀, y con él el
 * Reynolds efectivo: Re = u·L/ν, con ν = (τ₀ − ½)/3 y L la longitud del modelo en celdas.
 *
 * `cs` es la constante de Smagorinsky. Cuanto más cerca de la inestabilidad (τ₀ bajo), más
 * viscosidad de subrejilla hace falta; y a Reynolds bajo, menos: con la esfera a Re 1000 y D = 32,
 * C_s = 0,12 da un 18,8 % de error y C_s = 0,08 un 14,1 %.
 */
export const WIND = {
  lento: { label: 'Lento', tau: 0.56, cs: 0.08 },
  real: { label: 'Real', tau: 0.52, cs: 0.1 },
  extremo: { label: 'Extremo', tau: 0.505, cs: 0.14 },
} as const
export type Wind = keyof typeof WIND

/** Reynolds efectivo de un caso: u·L/ν en unidades de malla. */
export function reynolds(tau: number, lengthCells: number): number {
  return (U_LATTICE * lengthCells) / ((tau - 0.5) / 3)
}

/** Velocidad de entrada en unidades de malla (Mach ≈ 0,17). */
export const U_LATTICE = 0.1

/** Tiempos de paso del flujo por el dominio que se simulan. Con 6, el flujo ya es estacionario
 *  en la ventana de promedio (medido en la esfera a D = 64: la fuerza es plana desde el 45 %). */
const FLOW_THROUGHS = 6
/** Rendimiento medido del motor CUDA (RTX 4070 SUPER), en celdas por segundo. */
const CELLS_PER_SECOND = 1.7e9
/** Memoria de GPU por celda: 152 B de poblaciones, material y algo de contexto. */
const BYTES_PER_CELL = 160
/** Celdas de snapshot en vivo que se descargan por segundo. */
const SNAPSHOT_CELLS = 1.5e6

export interface Size {
  l: number
  w: number
  h: number
}

export function bounds(mesh: Mesh): { min: [number, number, number]; max: [number, number, number] } {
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

export function sizeOf(mesh: Mesh): Size {
  const { min, max } = bounds(mesh)
  return { l: max[0] - min[0], w: max[1] - min[1], h: max[2] - min[2] }
}

/**
 * Túnel a partir del modelo. El ancho y el alto se calculan para que el bloqueo sea pequeño
 * (≈ 6 % con un coche): con un túnel estrecho el Cd sale inflado (ver docs/SOLVER-SPEC.md).
 * La nariz se separa 0,8 × el largo de la entrada: más cerca, la perturbación del flujo en la
 * entrada inflate el Cd (medido con la esfera a D = 32: 1,179 con el centro a 2,5 D y 1,150 a 6 D).
 */
export function tunnelFor(size: Size): { length: number; width: number; height: number; clearance: number } {
  return { length: 2.5 * size.l, width: 5 * size.w, height: 2.5 * size.h, clearance: 0.8 * size.l }
}

/** Rejilla de la mitad del túnel (simulación con simetría en y). */
export interface HalfGrid {
  nx: number
  ny: number // ny de la rejilla completa / 2
  nz: number
  voxel: number
}

export interface Plan {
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

export function plan(size: Size, quality: Quality, symmetry = false): Plan {
  const tunnel = tunnelFor(size)
  const voxel = niceVoxel(Math.cbrt((tunnel.length * tunnel.width * tunnel.height) / QUALITY[quality].cells))
  let ny = Math.ceil(tunnel.width / voxel)
  if (symmetry) ny = 2 * Math.ceil(ny / 2) // par: el plano de simetría cae en una cara de celda
  const width = ny * voxel
  const grid: Grid = {
    nx: Math.ceil(tunnel.length / voxel),
    ny,
    nz: Math.ceil(tunnel.height / voxel),
    voxel,
  }
  const half = symmetry ? { nx: grid.nx, ny: grid.ny / 2, nz: grid.nz, voxel } : null
  const cells = half ? grid.nx * half.ny * grid.nz : grid.nx * grid.ny * grid.nz
  const steps = Math.round((FLOW_THROUGHS * grid.nx) / U_LATTICE / 100) * 100
  return {
    grid,
    halfGrid: half,
    tunnel: { ...tunnel, width },
    clearance: tunnel.clearance,
    cells,
    steps,
    every: Math.max(100, Math.round(steps / 50 / 100) * 100),
    downsample: Math.max(1, Math.ceil(Math.cbrt(cells / SNAPSHOT_CELLS))),
    seconds: (steps * cells) / CELLS_PER_SECOND,
    gigabytes: (cells * BYTES_PER_CELL) / 2 ** 30,
  }
}

/** Redondea hacia arriba a un vóxel de los que se leen bien en una tabla. */
function niceVoxel(v: number): number {
  const nice = [0.005, 0.0075, 0.01, 0.015, 0.02, 0.025, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2]
  return nice.find((n) => n >= v) ?? v
}

export function formatDuration(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`
  return `${Math.round(seconds / 60)} min`
}
