import { Q, feq } from './lattice'
import { LbmSolver, type WallMode } from './solver'

export interface SphereOptions {
  /** Diámetro en celdas. */
  diameter: number
  nx: number
  ny: number
  nz: number
  /** Velocidad de entrada en unidades de malla. */
  u: number
  re: number
  /** Tiempos de paso del flujo por el dominio que se simulan. */
  flowThroughs: number
  /** Fracción inicial de pasos que se descarta al promediar. */
  warmup: number
  /** Tratamiento de la pared: rebote simple o interpolado con el campo de distancias. */
  wall?: WallMode
}

export interface SphereResult {
  ok: boolean
  cd: number
  cdRef: number
  relError: number
  re: number
  diameter: number
  steps: number
  cells: number
  msPerStep: number
  mlups: number
}

/** Cd de la esfera según Clift et al. (1978). */
export const CD_SPHERE: Record<number, number> = { 10: 4.21, 100: 1.09, 1000: 0.47 }

/**
 * Tolerancia por número de Reynolds. No es la del método en sí: con D = 24 y rebote simple
 * pesan el error de escalón (≈ 1,9/D) y el transitorio viscoso del arranque (≈ a/(2√(πνt))).
 */
export const CD_TOLERANCE: Record<number, number> = { 10: 0.1, 100: 0.1, 1000: 0.15 }

/**
 * Esfera en flujo uniforme: mide Cd por intercambio de momento y lo compara con la referencia.
 * El contorno es un túnel con entrada de equilibrio, salida de gradiente nulo con amortiguación
 * y paredes laterales de deslizamiento libre.
 */
export async function runSphere(o: SphereOptions): Promise<SphereResult> {
  const { diameter: d, nx, ny, nz, u, re, flowThroughs, warmup } = o
  const N = nx * ny * nz
  const r = d / 2
  const cx = 2.5 * d + 1
  const cy = ny / 2
  const cz = nz / 2

  const solver = await LbmSolver.create({ nx, ny, nz })
  solver.setTau(3 * ((u * d) / re) + 0.5)
  solver.setMode('tunnel')
  solver.setInlet(u)
  solver.setSponge(10, 0.5)

  const mat = new Uint32Array(N)
  const sdf = new Float32Array(N)
  const f = new Float32Array(N * Q)
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z)
        const dx = x + 0.5 - cx
        const dy = y + 0.5 - cy
        const dz = z + 0.5 - cz
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) - r
        const solid = dist < 0
        sdf[c] = dist
        if (solid) mat[c] = 1
        for (let i = 0; i < Q; i++) f[i * N + c] = feq(i, 1, solid ? 0 : u, 0, 0)
      }
    }
  }
  solver.setMaterial(mat)
  solver.setSdf(sdf)
  solver.setWall(o.wall ?? 'bounce')
  solver.setState(f)

  const every = 100
  const steps = Math.round((flowThroughs * nx) / u / every) * every
  const warm = warmup * steps
  let sum = 0
  let count = 0
  let stepMs = 0
  for (let s = 0; s < steps; s += every) {
    const t0 = performance.now()
    solver.advance(every)
    await solver.waitIdle()
    stepMs += performance.now() - t0
    // Se lee en cada tanda para no desbordar el acumulador; solo se promedia tras el transitorio.
    // readForces devuelve la suma de la tanda, así que se divide entre sus pasos.
    const [fx] = await solver.readForces()
    if (s + every > warm) {
      sum += fx / every
      count++
    }
  }

  const area = Math.PI * r * r
  const cd = sum / count / (0.5 * u * u * area)
  const cdRef = CD_SPHERE[re] ?? NaN
  const relError = Math.abs(cd - cdRef) / cdRef
  const msPerStep = stepMs / steps
  return {
    ok: relError < (CD_TOLERANCE[re] ?? 0.1),
    cd,
    cdRef,
    relError,
    re,
    diameter: d,
    steps,
    cells: N,
    msPerStep,
    mlups: N / msPerStep / 1000,
  }
}
