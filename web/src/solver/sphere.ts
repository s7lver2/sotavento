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
  /** Cd extrapolado a t → ∞; media simple si el flujo no es estacionario. */
  cd: number
  /** Media simple de Cd en la ventana de promedio. */
  cdMean: number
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
 * Tolerancia por número de Reynolds. Con D = 24-40 y rebote simple pesan el error de escalón
 * (≈ 1,9/D) y el transitorio viscoso del arranque (≈ a/(2√(πνt))).
 */
export const CD_TOLERANCE: Record<number, number> = { 10: 0.1, 100: 0.1, 1000: 0.15 }

/** Ajuste por mínimos cuadrados de y = a + b·x. */
function linearFit(x: number[], y: number[]): { a: number; b: number } {
  const n = x.length
  const xm = x.reduce((p, c) => p + c, 0) / n
  const ym = y.reduce((p, c) => p + c, 0) / n
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - xm) * (y[i] - ym)
    sxx += (x[i] - xm) * (x[i] - xm)
  }
  const b = sxy / sxx
  return { a: ym - b * xm, b }
}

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
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z)
        const dx = x + 0.5 - cx
        const dy = y + 0.5 - cy
        const dz = z + 0.5 - cz
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) - r
        sdf[c] = dist
        if (dist < 0) mat[c] = 1
      }
    }
  }
  solver.setMaterial(mat)
  solver.setSdf(sdf)
  solver.setWall(o.wall ?? 'bounce')
  solver.initUniform(u)

  const every = 100
  const steps = Math.round((flowThroughs * nx) / u / every) * every
  const warm = warmup * steps
  const ref = 0.5 * u * u * Math.PI * r * r
  const ts: number[] = []
  const cds: number[] = []
  let stepMs = 0
  for (let s = 0; s < steps; s += every) {
    const t0 = performance.now()
    solver.advance(every)
    await solver.waitIdle()
    stepMs += performance.now() - t0
    // Se lee en cada tanda para no desbordar el acumulador; solo se guarda tras el transitorio.
    // readForces devuelve la suma de la tanda, así que se divide entre sus pasos.
    const [fx] = await solver.readForces()
    if (s + every > warm) {
      ts.push(s + every / 2)
      cds.push(fx / every / ref)
    }
  }

  const cdMean = cds.reduce((p, c) => p + c, 0) / cds.length
  // El arranque deja un transitorio viscoso que decae como 1/√t: se ajusta Cd = Cd∞ + c/√t.
  // Solo vale si el flujo es estacionario (Re ≤ 100) y si Cd baja con el tiempo (c > 0).
  let cd = cdMean
  if (re <= 100) {
    const fit = linearFit(ts.map((t) => 1 / Math.sqrt(t)), cds)
    if (fit.b > 0) cd = fit.a
  }

  const cdRef = CD_SPHERE[re] ?? NaN
  const relError = Math.abs(cd - cdRef) / cdRef
  const msPerStep = stepMs / steps
  return {
    ok: relError < (CD_TOLERANCE[re] ?? 0.1),
    cd,
    cdMean,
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
