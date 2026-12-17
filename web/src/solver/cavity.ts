import { CX, Q } from './lattice'
import { LbmSolver } from './solver'

/** Perfil de u en la línea central vertical de la cavidad, Re = 100 (Ghia et al., 1982). */
const GHIA_RE100: [number, number][] = [
  [1.0, 1.0],
  [0.9766, 0.84123],
  [0.9688, 0.78871],
  [0.9609, 0.73722],
  [0.9531, 0.68717],
  [0.8516, 0.23151],
  [0.7344, 0.00332],
  [0.6172, -0.13641],
  [0.5, -0.20581],
  [0.3828, -0.2109],
  [0.2656, -0.15662],
  [0.1484, -0.1015],
  [0.1016, -0.06434],
  [0.0703, -0.04775],
  [0.0625, -0.04192],
  [0.0547, -0.03717],
  [0.0, 0.0],
]

export interface CavityResult {
  ok: boolean
  re: number
  n: number
  /** Desviación máxima de u/U frente a Ghia en la línea central. */
  maxDev: number
  rmsDev: number
  steps: number
  /** Cambio máximo de u/U entre las dos últimas lecturas (indicador de estado estacionario). */
  drift: number
}

/**
 * Cavidad con tapa móvil, Re = 100, periódica en y: equivale a la cavidad 2D.
 * Compara u en la línea central vertical con Ghia et al. (1982).
 * Las paredes quedan a medio camino entre nodos, así que la altura en celdas es n.
 */
export async function runCavity(n = 128, u = 0.1, re = 100): Promise<CavityResult> {
  const ny = 1
  const N = n * ny * n
  const solver = await LbmSolver.create({ nx: n, ny, nz: n })
  solver.setTau(3 * ((u * n) / re) + 0.5)
  solver.setMode('cavity')
  solver.initUniform(0)
  solver.setInlet(u)

  // u/U en la línea central x = 0,5 (media de los dos nodos centrales) para cada z.
  const profile = (st: Float32Array): number[] => {
    const out = new Array<number>(n)
    for (let z = 0; z < n; z++) {
      let ux = 0
      for (const x of [n / 2 - 1, n / 2]) {
        const c = x + n * (0 + ny * z)
        let rho = 0
        let mx = 0
        for (let i = 0; i < Q; i++) {
          const v = st[i * N + c]
          rho += v
          mx += CX[i] * v
        }
        ux += mx / rho
      }
      out[z] = ux / 2 / u
    }
    return out
  }

  // Se avanza a trozos hasta que el perfil deja de cambiar.
  const chunk = 50000
  let steps = 0
  let prev = profile(await solver.readState())
  let drift = 1
  for (let k = 0; k < 8 && drift > 1e-3; k++) {
    solver.advance(chunk)
    steps += chunk
    const cur = profile(await solver.readState())
    drift = Math.max(...cur.map((v, i) => Math.abs(v - prev[i])))
    prev = cur
  }

  // Comparación: el nodo z está en (z + ½)/n; las paredes, en 0 y 1.
  let maxDev = 0
  let sumSq = 0
  for (const [yg, ug] of GHIA_RE100) {
    const jf = yg * n - 0.5
    let value: number
    if (jf <= -0.5) value = 0
    else if (jf >= n - 0.5) value = 1
    else {
      const j0 = Math.floor(jf)
      const t = jf - j0
      value = prev[j0] * (1 - t) + prev[j0 + 1] * t
    }
    const dev = Math.abs(value - ug)
    if (dev > maxDev) maxDev = dev
    sumSq += dev * dev
  }

  return {
    ok: maxDev < 0.03,
    re,
    n,
    maxDev,
    rmsDev: Math.sqrt(sumSq / GHIA_RE100.length),
    steps,
    drift,
  }
}
