import { CX, Q, feq } from './lattice'
import { LbmSolver } from './solver'

export interface TaylorGreenResult {
  ok: boolean
  nuTarget: number
  nuMeasured: number
  relError: number
  steps: number
  msPerStep: number
  mlups: number
}

/**
 * Decaimiento de vórtices de Taylor-Green en una caja periódica.
 * Con u = (sin kx·cos ky·cos kz, −cos kx·sin ky·cos kz, 0) se cumple ∇²u = −3k²u,
 * así que la amplitud decae como exp(-3 ν k² t): se mide ν y se compara con (τ - ½)/3.
 */
export async function runTaylorGreen(
  n = 64,
  nu = 0.05,
  u0 = 0.02,
  every = 100,
  samples = 30,
): Promise<TaylorGreenResult> {
  const solver = await LbmSolver.create({ nx: n, ny: n, nz: n })
  solver.setTau(3 * nu + 0.5)

  const N = n * n * n
  const k = (2 * Math.PI) / n
  const f = new Float32Array(N * Q)
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const c = x + n * (y + n * z)
        const ux = u0 * Math.sin(k * x) * Math.cos(k * y) * Math.cos(k * z)
        const uy = -u0 * Math.cos(k * x) * Math.sin(k * y) * Math.cos(k * z)
        for (let i = 0; i < Q; i++) f[i * N + c] = feq(i, 1, ux, uy, 0)
      }
    }
  }
  solver.setState(f)

  // Amplitud del modo: proyección de u_x sobre sin(kx)·cos(ky)·cos(kz).
  const amplitude = (st: Float32Array): number => {
    let num = 0
    let den = 0
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const c = x + n * (y + n * z)
          let rho = 0
          let mx = 0
          for (let i = 0; i < Q; i++) {
            const v = st[i * N + c]
            rho += v
            mx += CX[i] * v
          }
          const basis = Math.sin(k * x) * Math.cos(k * y) * Math.cos(k * z)
          num += (mx / rho) * basis
          den += basis * basis
        }
      }
    }
    return num / den
  }

  const ts: number[] = []
  const ys: number[] = []
  let a0 = 0
  let stepMs = 0
  for (let s = 0; s <= samples; s++) {
    const a = amplitude(await solver.readState())
    if (s === 0) a0 = a
    else {
      ts.push(s * every)
      ys.push(Math.log(a / a0))
    }
    if (s < samples) {
      const t0 = performance.now()
      solver.advance(every)
      await solver.waitIdle()
      stepMs += performance.now() - t0
    }
  }

  // Regresión lineal de ln(a/a0) frente a t: la pendiente es -3 ν k².
  const tm = ts.reduce((p, c) => p + c, 0) / ts.length
  const ym = ys.reduce((p, c) => p + c, 0) / ys.length
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < ts.length; i++) {
    sxy += (ts[i] - tm) * (ys[i] - ym)
    sxx += (ts[i] - tm) * (ts[i] - tm)
  }
  const slope = sxy / sxx
  const nuMeasured = -slope / (3 * k * k)
  const relError = Math.abs(nuMeasured - nu) / nu
  const msPerStep = stepMs / (samples * every)

  return {
    ok: relError < 0.02,
    nuTarget: nu,
    nuMeasured,
    relError,
    steps: samples * every,
    msPerStep,
    mlups: N / msPerStep / 1000,
  }
}
