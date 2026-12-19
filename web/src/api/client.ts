// Cliente de la API local (backend/server.py) y utilidades del caso de simulación.
import type { Grid } from '../import/types'

export interface JobStatus {
  id: string
  state: 'running' | 'done' | 'failed'
  step: number
  steps: number
  error: string
  mlups: number
}

/** Campos en la rejilla del snapshot. Índice x + nx·(y + ny·z). */
export interface Snapshot {
  nx: number
  ny: number
  nz: number
  step: number
  rho: Float32Array
  ux: Float32Array
  uy: Float32Array
  uz: Float32Array
}

/** Suma de fuerzas de un intervalo, en unidades de malla. */
export interface ForceRow {
  step: number
  fx: number
  fy: number
  fz: number
}

// La API y el catálogo se piden por rutas relativas: en producción las sirve el mismo servidor, y en
// desarrollo el proxy de Vite las reenvía al backend (127.0.0.1:8787).
const BASE = import.meta.env.VITE_API ?? ''

async function get(path: string): Promise<Response> {
  const r = await fetch(BASE + path)
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`)
  return r
}

export const api = {
  async health(): Promise<{ ok: boolean; engine: string; gpu: string; vramFree: number | null; vramTotal: number | null }> {
    return (await get('/api/health')).json()
  },

  /** Crea un trabajo (solo case.txt), sube cada adjunto en crudo y arranca el motor. Sin gzip ni base64. */
  async createJob(caseText: string, files: Record<string, Uint8Array>): Promise<string> {
    const r = await fetch(`${BASE}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ case: caseText }),
    })
    if (!r.ok) throw new Error(`POST /api/jobs: ${r.status} ${await r.text()}`)
    const job = (await r.json()).id
    for (const [name, data] of Object.entries(files)) {
      const fr = await fetch(`${BASE}/api/jobs/${job}/files/${name}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: data as unknown as BodyInit,
      })
      if (!fr.ok) throw new Error(`PUT /api/jobs/${job}/files/${name}: ${fr.status} ${await fr.text()}`)
    }
    const sr = await fetch(`${BASE}/api/jobs/${job}/start`, { method: 'POST' })
    if (!sr.ok) throw new Error(`POST /api/jobs/${job}/start: ${sr.status} ${await sr.text()}`)
    return job
  },

  async status(id: string): Promise<JobStatus> {
    return (await get(`/api/jobs/${id}`)).json()
  },

  async forces(id: string): Promise<ForceRow[]> {
    const text = await (await get(`/api/jobs/${id}/forces`)).text()
    // La última fila puede estar a medias mientras el motor escribe: se descarta.
    return text
      .split('\n')
      .slice(1)
      .filter((line) => line.split(',').length === 4)
      .map((line) => {
        const [step, fx, fy, fz] = line.split(',').map(Number)
        return { step, fx, fy, fz }
      })
  },

  async snapshots(id: string): Promise<{ live: boolean; final: boolean }> {
    return (await get(`/api/jobs/${id}/snapshots`)).json()
  },

  /** Lanza si el fichero está a medias (el motor lo está reescribiendo): el llamante reintenta. */
  async snapshot(id: string, name: 'live' | 'final'): Promise<Snapshot> {
    return parseSnapshot(await (await get(`/api/jobs/${id}/snapshots/${name}`)).arrayBuffer())
  },

  async cancel(id: string): Promise<void> {
    const r = await fetch(`${BASE}/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (!r.ok && r.status !== 404) throw new Error(`DELETE /api/jobs/${id}: ${r.status} ${await r.text()}`)
  },
}

export function parseSnapshot(buf: ArrayBuffer): Snapshot {
  if (buf.byteLength < 24) throw new Error(`snapshot no válido: ${buf.byteLength} bytes`)
  const head = new DataView(buf, 0, 24)
  const magic = String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3))
  const version = head.getUint32(4, true)
  const nx = head.getUint32(8, true)
  const ny = head.getUint32(12, true)
  const nz = head.getUint32(16, true)
  const step = head.getUint32(20, true)
  const n = nx * ny * nz
  if (magic !== 'STVN' || version !== 1 || buf.byteLength !== 24 + 16 * n || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`snapshot no válido: ${magic} v${version}, ${buf.byteLength} bytes para ${nx}x${ny}x${nz}`)
  }
  const all = new Float32Array(buf, 24, 4 * n)
  return { nx, ny, nz, step, rho: all.subarray(0, n), ux: all.subarray(n, 2 * n), uy: all.subarray(2 * n, 3 * n), uz: all.subarray(3 * n, 4 * n) }
}

export interface CaseInput {
  grid: Grid
  material: Uint8Array
  /** Solo se envía con pared interpolada. */
  sdf: Float32Array
  /** Velocidad de entrada en unidades de malla. */
  u: number
  /** Tiempo de relajación τ₀: fija la viscosidad y, con ella, el Reynolds efectivo. */
  tau: number
  /** Longitud característica del modelo en metros. */
  lengthMeters: number
  wall: 'bounce' | 'interpolated'
  /** Constante de Smagorinsky (0 = BGK puro). */
  cs: number
  steps: number
  every: number
  downsample: number
  /** Almacenamiento de poblaciones: 0=float32, 1=half (usa mitad de VRAM). */
  storage: 0 | 1
}

/** Texto del caso y adjuntos para la API, a partir de la rejilla y la voxelización del modelo. */
export function buildCase(o: CaseInput): { text: string; files: Record<string, Uint8Array> } {
  const cells = o.lengthMeters / o.grid.voxel
  const re = Math.round((o.u * cells) / ((o.tau - 0.5) / 3))
  const sponge = Math.max(10, Math.round(0.05 * o.grid.nx))
  const storage = o.storage === 1 ? 'storage half' : 'storage float32'
  const lines = [
    `# Sotavento: ${o.grid.nx} x ${o.grid.ny} x ${o.grid.nz}, voxel ${o.grid.voxel} m, Re ${re}`,
    `nx ${o.grid.nx}`,
    `ny ${o.grid.ny}`,
    `nz ${o.grid.nz}`,
    'mode tunnel',
    `tau ${o.tau}`,
    `u_in ${o.u}`,
    `sponge_cells ${sponge}`,
    'sponge_sigma 0.5',
    `wall_mode ${o.wall}`,
    ...(o.cs > 0 ? [`smagorinsky_cs ${o.cs}`, 'tau_max 1.0'] : []),
    `steps ${o.steps}`,
    `snapshot_every ${o.every}`,
    `live_downsample ${o.downsample}`,
    'material material.u8',
    ...(o.wall === 'interpolated' ? ['sdf sdf.f32'] : []),
    storage,
    'end',
  ]
  const files: Record<string, Uint8Array> = { 'material.u8': o.material }
  if (o.wall === 'interpolated') {
    files['sdf.f32'] = new Uint8Array(o.sdf.buffer, o.sdf.byteOffset, o.sdf.byteLength)
  }
  return { text: lines.join('\n') + '\n', files }
}

/**
 * Cd y Cl a partir de las fuerzas. El viento va en +x y la vertical es z, así que la resistencia
 * es fx y la carga es fz. Se promedia el último tramo (1 - warmup) de la simulación.
 */
export function coefficients(
  rows: ForceRow[],
  u: number,
  frontalAreaCells: number,
  warmup = 0.6,
): { cd: number; cl: number; samples: number } {
  const ref = 0.5 * u * u * frontalAreaCells
  const last = rows.length ? rows[rows.length - 1].step : 0
  let cd = 0
  let cl = 0
  let samples = 0
  let prev = 0
  for (const row of rows) {
    const every = row.step - prev
    prev = row.step
    if (row.step > warmup * last && every > 0) {
      cd += row.fx / every / ref
      cl += row.fz / every / ref
      samples++
    }
  }
  return { cd: samples ? cd / samples : NaN, cl: samples ? cl / samples : NaN, samples }
}


