// Campos del último snapshot, empaquetados para subirlos a una textura 3D y para muestrearlos en CPU.

import type { Snapshot } from '../api/client'
import type { Grid } from '../import/types'
import { clamp } from './math'
import type { FieldKind } from './types'

/** Celdas de fluido que se miran al ajustar la escala de color a los datos. */
const CELLS_SAMPLED = 250_000
/** Pasadas de dilatación: cubren lo que alcanza la interpolación junto a la pared. */
const DILATE_PASSES = 3

/**
 * Campos de un snapshot. La celda (i, j, k) está en ((i + ½)·s·v, (j + ½)·s·v, (k + ½)·s·v), con
 * s = ceil(nx_rejilla / nx_snapshot) y v el vóxel de la rejilla; el índice es x + nx·(y + ny·z).
 */
export class Field {
  readonly nx: number
  readonly ny: number
  readonly nz: number
  /** Factor de reducción del snapshot. */
  readonly s: number
  /** Tamaño de celda del snapshot en metros (s · vóxel). */
  readonly cell: number
  /** Velocidad de entrada en unidades de malla. */
  readonly u: number
  readonly grid: Grid
  /** Máscara a resolución completa: 0 = fluido. */
  readonly material: Uint8Array
  /** ρ, ux, uy, uz por celda (índice 4·c). */
  readonly data: Float32Array
  /** 0 = fluido, 1 = sólido sin datos, 2 = sólido rellenado con la media de sus vecinas fluidas. */
  readonly state: Uint8Array
  private readonly idx = new Int32Array(8)
  private readonly w = new Float64Array(8)

  /** `reuse` es un búfer de un snapshot anterior del mismo tamaño: se recicla. */
  constructor(snapshot: Snapshot, ctx: { grid: Grid; material: Uint8Array; u: number }, reuse?: Float32Array) {
    const { nx, ny, nz, rho, ux, uy, uz } = snapshot
    const { grid, material } = ctx
    const n = nx * ny * nz
    if (rho.length !== n || ux.length !== n || uy.length !== n || uz.length !== n) {
      throw new Error('visor: el snapshot no cuadra con sus dimensiones')
    }
    if (material.length !== grid.nx * grid.ny * grid.nz) {
      throw new Error('visor: la máscara no cuadra con la rejilla')
    }
    this.nx = nx
    this.ny = ny
    this.nz = nz
    this.s = Math.max(1, Math.ceil(grid.nx / nx))
    this.cell = this.s * grid.voxel
    this.u = ctx.u
    this.grid = grid
    this.material = material

    const data = (this.data = reuse && reuse.length === 4 * n ? reuse : new Float32Array(4 * n))
    for (let c = 0, o = 0; c < n; c++, o += 4) {
      data[o] = rho[c]
      data[o + 1] = ux[c]
      data[o + 2] = uy[c]
      data[o + 3] = uz[c]
    }

    // El motor muestrea la celda (i·s, j·s, k·s) de la rejilla y deja las sólidas en su estado inicial.
    const state = (this.state = new Uint8Array(n))
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (material[i * this.s + grid.nx * (j * this.s + grid.ny * k * this.s)] !== 0) {
            state[i + nx * (j + ny * k)] = 1
          }
        }
      }
    }
    this.dilate()
  }

  /**
   * Las celdas sólidas del snapshot guardan el estado inicial (ρ = 1, u = u_in). Se rellenan con la
   * media de sus vecinas fluidas para que ni el filtrado lineal de la textura ni la interpolación
   * trilineal mezclen esos valores con los del fluido que toca la pared.
   */
  private dilate(): void {
    const { nx, ny, nz, data, state } = this
    const layer = nx * ny
    let todo: number[] = []
    for (let c = 0; c < state.length; c++) if (state[c] === 1) todo.push(c)
    for (let pass = 0; pass < DILATE_PASSES && todo.length > 0; pass++) {
      const left: number[] = []
      for (const c of todo) {
        const i = c % nx
        const j = ((c / nx) | 0) % ny
        const k = (c / layer) | 0
        const near = [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1, k > 0 ? c - layer : -1, k < nz - 1 ? c + layer : -1]
        let n = 0
        let rho = 0
        let ux = 0
        let uy = 0
        let uz = 0
        for (const b of near) {
          if (b < 0 || state[b] === 1) continue
          n++
          rho += data[4 * b]
          ux += data[4 * b + 1]
          uy += data[4 * b + 2]
          uz += data[4 * b + 3]
        }
        if (n === 0) {
          left.push(c)
          continue
        }
        data[4 * c] = rho / n
        data[4 * c + 1] = ux / n
        data[4 * c + 2] = uy / n
        data[4 * c + 3] = uz / n
        state[c] = 2
      }
      todo = left
    }
  }

  /** Índices y pesos de las ocho celdas que rodean a un punto del mundo. */
  private locate(x: number, y: number, z: number): void {
    const { nx, ny, nz, cell, idx, w } = this
    const gx = clamp(x / cell - 0.5, 0, nx - 1)
    const gy = clamp(y / cell - 0.5, 0, ny - 1)
    const gz = clamp(z / cell - 0.5, 0, nz - 1)
    const x0 = Math.floor(gx)
    const y0 = Math.floor(gy)
    const z0 = Math.floor(gz)
    const x1 = Math.min(x0 + 1, nx - 1)
    const y1 = Math.min(y0 + 1, ny - 1)
    const z1 = Math.min(z0 + 1, nz - 1)
    const fx = gx - x0
    const fy = gy - y0
    const fz = gz - z0
    const a = y0 * nx + z0 * nx * ny
    const b = y1 * nx + z0 * nx * ny
    const c = y0 * nx + z1 * nx * ny
    const d = y1 * nx + z1 * nx * ny
    idx[0] = a + x0
    idx[1] = a + x1
    idx[2] = b + x0
    idx[3] = b + x1
    idx[4] = c + x0
    idx[5] = c + x1
    idx[6] = d + x0
    idx[7] = d + x1
    const gx1 = 1 - fx
    const gy1 = 1 - fy
    const gz1 = 1 - fz
    w[0] = gx1 * gy1 * gz1
    w[1] = fx * gy1 * gz1
    w[2] = gx1 * fy * gz1
    w[3] = fx * fy * gz1
    w[4] = gx1 * gy1 * fz
    w[5] = fx * gy1 * fz
    w[6] = gx1 * fy * fz
    w[7] = fx * fy * fz
  }

  /** Densidad interpolada trilinealmente en un punto del mundo. */
  rhoAt(x: number, y: number, z: number): number {
    this.locate(x, y, z)
    let rho = 0
    for (let a = 0; a < 8; a++) rho += this.data[4 * this.idx[a]] * this.w[a]
    return rho
  }

  /** Velocidad interpolada trilinealmente en un punto del mundo, escrita en out[o..o+2]. */
  velocityAt(x: number, y: number, z: number, out: Float32Array, o: number): void {
    this.locate(x, y, z)
    let ux = 0
    let uy = 0
    let uz = 0
    for (let a = 0; a < 8; a++) {
      const b = 4 * this.idx[a]
      const w = this.w[a]
      ux += this.data[b + 1] * w
      uy += this.data[b + 2] * w
      uz += this.data[b + 3] * w
    }
    out[o] = ux
    out[o + 1] = uy
    out[o + 2] = uz
  }

  /** ¿El punto del mundo cae en una celda de sólido de la rejilla? */
  solidAt(x: number, y: number, z: number): boolean {
    const { grid, material } = this
    const i = Math.floor(x / grid.voxel)
    const j = Math.floor(y / grid.voxel)
    const k = Math.floor(z / grid.voxel)
    if (i < 0 || j < 0 || k < 0 || i >= grid.nx || j >= grid.ny || k >= grid.nz) return false
    return material[i + grid.nx * (j + grid.ny * k)] !== 0
  }

  /**
   * Rango de la escala de color ajustado a los datos: [0, máximo] para velocidad y vorticidad y
   * simétrico para la presión. Se mira un subconjunto regular de celdas de fluido (como mucho
   * unas 250 000), con las mismas diferencias centradas que usa el shader del plano de corte.
   */
  autoRange(kind: FieldKind): { min: number; max: number } {
    const { nx, ny, nz, data, state } = this
    const stride = Math.max(1, Math.ceil(Math.cbrt((nx * ny * nz) / CELLS_SAMPLED)))
    const o = stride >> 1
    const layer = nx * ny
    const u = Math.max(this.u, 1e-6)
    let max = 0
    for (let k = o; k < nz; k += stride) {
      for (let j = o; j < ny; j += stride) {
        for (let i = o; i < nx; i += stride) {
          const c = i + nx * j + layer * k
          if (state[c] !== 0) continue
          const b = 4 * c
          let v: number
          if (kind === 'pressure') {
            v = Math.abs(data[b] - 1) / (1.5 * u * u)
          } else if (kind === 'speed') {
            v = Math.sqrt(data[b + 1] ** 2 + data[b + 2] ** 2 + data[b + 3] ** 2) / u
          } else {
            const xm = i > 0 ? b - 4 : b
            const xp = i < nx - 1 ? b + 4 : b
            const ym = j > 0 ? b - 4 * nx : b
            const yp = j < ny - 1 ? b + 4 * nx : b
            const zm = k > 0 ? b - 4 * layer : b
            const zp = k < nz - 1 ? b + 4 * layer : b
            const cx = 0.5 * (data[yp + 3] - data[ym + 3] - data[zp + 2] + data[zm + 2])
            const cy = 0.5 * (data[zp + 1] - data[zm + 1] - data[xp + 3] + data[xm + 3])
            const cz = 0.5 * (data[xp + 2] - data[xm + 2] - data[yp + 1] + data[ym + 1])
            v = Math.sqrt(cx * cx + cy * cy + cz * cz)
          }
          if (v > max) max = v
        }
      }
    }
    if (!(max > 0)) max = 1
    return kind === 'pressure' ? { min: -max, max } : { min: 0, max }
  }
}
