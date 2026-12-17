import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  buildCase,
  coefficients,
  type ForceRow,
  type JobStatus,
  type Snapshot,
} from './api/client'
import { loadCatalog, loadModel, type CatalogEntry } from './catalog'
import { voxelizeInWorker } from './import'
import { parseGlb, parseObj, parseStl } from './import/parsers'
import { place } from './import/place'
import type { Grid, Mesh } from './import/types'
import { splitParts } from './parts'
import {
  bounds,
  formatDuration,
  plan,
  QUALITY,
  reynolds,
  sizeOf,
  U_LATTICE,
  WIND,
  type Plan,
  type Quality,
  type Wind,
} from './sim'
import { isSymmetric, mirrorMaterial, mirrorSnapshot, plan as symPlan, shiftY } from './symmetry'
import { cssGradient } from './viewer/colormaps'
import { MATERIAL_PRESETS, type SurfaceMaterial, materialOf } from './viewer/materials'
import { Viewer, type FieldKind, type RakeConfig, type SmokeMode } from './viewer/viewer'

type Phase = 'idle' | 'voxelizing' | 'running' | 'done' | 'error'
type Axis = 0 | 1 | 2

interface Comparison {
  jobA: Job | null
  jobB: Job | null
  cdA: number | null
  cdB: number | null
  cdDiff: number | null
  note: string
}

interface Source {
  name: string
  mesh: Mesh
  length: number
  up: Axis
  nose: Axis
  catalog: boolean
}

interface Job {
  id: string
  grid: Grid
  material: Uint8Array
  area: number
  every: number
  sym: boolean
}

const AXES = ['x', 'y', 'z'] as const
const FIELDS: [FieldKind, string][] = [
  ['speed', 'Velocidad'],
  ['pressure', 'Presión'],
  ['vorticity', 'Vorticidad'],
]
const SMOKES: [SmokeMode, string][] = [
  ['rake', 'Peine'],
  ['volume', 'Volumen'],
  ['off', 'No'],
]
const RANGE: Record<FieldKind, [number, number]> = {
  speed: [0, 1.2],
  pressure: [-1.5, 1.5],
  vorticity: [0, 0.05],
}
const FIELD_NOTE: Record<FieldKind, string> = {
  speed: 'El plano muestra la velocidad: la estela oscura detrás del modelo es la zona donde el aire pierde velocidad.',
  pressure: 'La presión sube donde el aire se frena (rojo, en la cara que mira al viento) y baja donde se acelera (azul, en los bordes y la estela).',
  vorticity: 'La vorticidad marca el giro del aire: bordes de la estela y zonas de separación.',
}

/** Materiales por pieza de cada modelo, guardados en memoria y recuperados al volver a elegirlo. */
const MATERIALS_BY_MODEL = new Map<string, Map<number, SurfaceMaterial>>()

const es = (n: number, digits: number): string => n.toFixed(digits).replace('.', ',')

/** Longitud en metros, en centímetros o en milímetros, según el tamaño. */
const fmtLen = (m: number): string =>
  m >= 1 ? `${es(m, 1)} m` : m >= 0.01 ? `${Math.round(m * 100)} cm` : `${Math.max(1, Math.round(m * 1000))} mm`

function translate(mesh: Mesh, p: Plan): Mesh {
  const { min, max } = bounds(mesh)
  const dx = p.clearance - min[0]
  const dy = p.tunnel.width / 2 - (min[1] + max[1]) / 2
  const dz = -min[2]
  const positions = new Float32Array(mesh.positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = mesh.positions[i] + dx
    positions[i + 1] = mesh.positions[i + 1] + dy
    positions[i + 2] = mesh.positions[i + 2] + dz
  }
  return { positions, indices: mesh.indices }
}

function Sparkline({ rows, area }: { rows: ForceRow[]; area: number }) {
  const pts: [number, number][] = []
  let prev = 0
  for (const r of rows) {
    const every = r.step - prev
    prev = r.step
    if (every > 0) pts.push([r.step, r.fx / every / (0.5 * U_LATTICE * U_LATTICE * area)])
  }
  if (pts.length < 2) return null
  const xs = pts.map((q) => q[0])
  const ys = pts.map((q) => q[1])
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys)
  const sx = (x: number) => ((x - x0) / (x1 - x0 || 1)) * 280
  const sy = (y: number) => 60 - ((y - y0) / (y1 - y0 || 1)) * 56
  return (
    <>
      <svg viewBox="0 0 280 64" preserveAspectRatio="none" role="img" aria-label="Cd por intervalo de la simulación">
        <polyline
          points={pts.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')}
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <p className="note">
        Cd por intervalo, de {y0.toFixed(3)} a {y1.toFixed(3)}
      </p>
    </>
  )
}

/** Gráfico de convergencia de Cd: ejes, marcas, línea y lectura al pasar el cursor. */
function CdChart({ rows, area }: { rows: ForceRow[]; area: number }) {
  if (rows.length < 2) return null
  const ref = 0.5 * U_LATTICE * U_LATTICE * area
  const series: { step: number; cd: number }[] = []
  let prev = 0
  let sum = 0
  let count = 0
  for (const r of rows) {
    const every = r.step - prev
    prev = r.step
    if (every > 0) {
      const cd = r.fx / every / ref
      series.push({ step: r.step, cd })
      sum += cd
      count++
    }
  }
  const xs = series.map((s) => s.step)
  const ys = series.map((s) => s.cd)
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys)
  const pad = (y1 - y0) * 0.15 || 0.05
  const sy0 = y0 - pad
  const sy1 = y1 + pad
  const sx = (x: number) => ((x - x0) / (x1 - x0 || 1)) * 100
  const sy = (y: number) => 100 - ((y - sy0) / (sy1 - sy0 || 1)) * 100
  const mean = count ? sum / count : 0
  const [hover, setHover] = useState<{ step: number; cd: number } | null>(null)

  const nearest = useCallback(
    (x: number) => {
      let best: { step: number; cd: number } | null = null
      let bestD = Infinity
      for (const s of series) {
        const d = Math.abs(sx(s.step) - x)
        if (d < bestD) {
          bestD = d
          best = s
        }
      }
      return best
    },
    [series, sx]
  )

  const marks = [x0, (x0 + x1) / 2, x1].map((v) => Math.round(v))
  const yMarks = [sy0, (sy0 + sy1) / 2, sy1].map((v) => Number(v.toFixed(3)))

  return (
    <div className="chart-wrap">
      <div className="chart-label">Convergencia de Cd por intervalo</div>
      <div className="chart" onMouseMove={(e) => setHover(nearest(e.currentTarget.getBoundingClientRect().left + e.nativeEvent.offsetX))} onMouseLeave={() => setHover(null)}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <defs>
            <clipPath id="plot">
              <rect x="6" y="6" width="88" height="84" />
            </clipPath>
          </defs>
          {/* grid */}
          {[6, 50, 94].forEach === undefined && null}
          <line x1="6" x2="94" y1={sy(sy0)} y2={sy(sy0)} className="axis" />
          <line x1="6" x2="94" y1={sy((sy0 + sy1) / 2)} y2={sy((sy0 + sy1) / 2)} className="gridline" />
          <line x1="6" x2="94" y1={sy(sy1)} y2={sy(sy1)} className="axis" />
          <line x1={sx(x0)} y1="6" x2={sx(x0)} y2="90" className="axis" />
          <line x1={sx((x0 + x1) / 2)} y1="6" x2={sx((x0 + x1) / 2)} y2="90" className="gridline" />
          <line x1={sx(x1)} y1="6" x2={sx(x1)} y2="90" className="axis" />
          {/* line */}
          <polyline
            points={series.map((s) => `${sx(s.step)},${sy(s.cd)}`).join(' ')}
            className="line"
          />
          {/* hover */}
          {hover && (
            <>
              <line x1={sx(hover.step)} y1="6" x2={sx(hover.step)} y2="90" className="hover" />
              <circle cx={sx(hover.step)} cy={sy(hover.cd)} r="2.6" className="dot" />
              <line x1={sx(hover.step)} y1={sy(hover.cd)} x2={sx(hover.step)} y2={sy(hover.cd)} stroke={hover.cd > mean ? 'var(--ok)' : 'var(--live)'} strokeWidth="1.5" strokeDasharray="2 2" fill="none" vectorEffect="non-scaling-stroke" />
            </>
          )}
          {/* axis labels */}
          <text x={6} y={sy(sy0) + 3} textAnchor="start">{yMarks[0].toFixed(3)}</text>
          <text x={6} y={sy((sy0 + sy1) / 2) + 3} textAnchor="start">{yMarks[1].toFixed(3)}</text>
          <text x={6} y={sy(sy1) + 3} textAnchor="start">{yMarks[2].toFixed(3)}</text>
          <text x={sx(x0)} y="97" textAnchor="middle">{marks[0]}</text>
          <text x={sx((x0 + x1) / 2)} y="97" textAnchor="middle">{marks[1]}</text>
          <text x={sx(x1)} y="97" textAnchor="middle">{marks[2]}</text>
        </svg>
        {hover && (
          <div className="tip" style={{ left: `${sx(hover.step)}%`, top: `${sy(hover.cd)}%` }}>
            paso {hover.step} · Cd {hover.cd.toFixed(3)}{hover.cd > mean ? ' · sobre la media' : hover.cd < mean ? ' · bajo la media' : ''}
          </div>
        )}
      </div>
      <p className="result-note">
        Media sobre {count} intervalos: Cd {mean.toFixed(3)}
      </p>
    </div>
  )
}

/** Panel plegable. `details`/`summary` es nativo, accesible por teclado y no anima bajo reduced motion. */
function Collapsible({ title, open = true, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details open={open} className="collapsible">
      <summary className="collapsible-summary">
        <h2>{title}</h2>
      </summary>
      <div className="collapsible-body">{children}</div>
    </details>
  )
}

/** Variación de Cd entre los últimos intervalos: indica si la simulación ha convergido. */
function convergence(rows: ForceRow[], area: number): { cd: number; variation: number; stable: boolean } | null {
  if (rows.length < 2) return null
  const ref = 0.5 * U_LATTICE * U_LATTICE * area
  let prev = 0
  const cds: number[] = []
  for (const r of rows) {
    const every = r.step - prev
    prev = r.step
    if (every > 0) cds.push(r.fx / every / ref)
  }
  if (cds.length < 2) return null
  const last = cds.slice(-6)
  const mean = last.reduce((a, b) => a + b, 0) / last.length
  const variation = Math.max(...last) - Math.min(...last)
  return { cd: mean, variation, stable: variation < 0.01 }
}

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const viewer = useRef<Viewer | null>(null)
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [entryId, setEntryId] = useState('')
  const [source, setSource] = useState<Source | null>(null)
  const [quality, setQuality] = useState<Quality>('rapido')
  const [wind, setWind] = useState<Wind>('real')
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState<JobStatus | null>(null)
  const [rows, setRows] = useState<ForceRow[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [error, setError] = useState('')
  const [gpu, setGpu] = useState('')
  const [vramFree, setVramFree] = useState<number | null>(null)
  const [vramTotal, setVramTotal] = useState<number | null>(null)
  const [symmetry, setSymmetry] = useState(true)
  const [symmetric, setSymmetric] = useState<boolean | null>(null)
  const [storage, setStorage] = useState<0 | 1>(0)
  const [comparison, setComparison] = useState<Comparison>({
    jobA: null,
    jobB: null,
    cdA: null,
    cdB: null,
    cdDiff: null,
    note: ''
  })
  const [field, setField] = useState<FieldKind>('speed')
  const [slice, setSlice] = useState<number | null>(0.5)
  const [sliceAxis, setSliceAxis] = useState<0 | 1 | 2>(1)
  const [smoke, setSmoke] = useState<SmokeMode>('rake')
  const [rakes, setRakes] = useState<RakeConfig>({ columns: 1, offset: 0.5, height: 1 })
  const [surfaceMode, setSurfaceMode] = useState<'pressure' | 'material'>('pressure')
  /** Materiales por id de pieza del modelo actual, guardados en memoria y recuperados al volver a elegirlo. */
  const [matByPart, setMatByPart] = useState<Map<number, SurfaceMaterial>>(new Map())

  /** Material activo de una pieza (preset por defecto si no se ha tocado). */
  function materialFor(partId: number): SurfaceMaterial {
    return matByPart.get(partId) ?? materialOf(MATERIAL_PRESETS[0].id)
  }

  useEffect(() => {
    api.health().then((h) => {
      setGpu(h.gpu)
      if (h.vramFree !== undefined && h.vramTotal !== undefined) {
        setVramFree(h.vramFree)
        setVramTotal(h.vramTotal)
      }
    }).catch(() => setGpu(''))
    loadCatalog().then(setCatalog).catch(() => setCatalog([]))
  }, [])

  useEffect(() => {
    const v = new Viewer(canvas.current!)
    viewer.current = v
    let raf = 0
    let last = performance.now()
    const loop = (t: number) => {
      v.render(Math.min(0.1, (t - last) / 1000))
      last = t
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    const onResize = () => v.resize()
    window.addEventListener('resize', onResize)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      v.dispose()
      viewer.current = null
    }
  }, [])

  const setup = useMemo(() => {
    if (!source) return null
    const base = { length: source.length, upAxis: source.up, noseAxis: source.nose }
    const far = { length: 100 * source.length, width: 100 * source.length, height: 100 * source.length }
    const oriented = source.catalog ? source.mesh : place(source.mesh, { ...base, tunnel: far, inletClearance: 0 })
    const size = sizeOf(oriented)
    const p = symPlan(size, quality, symmetry)
    const placed = source.catalog ? translate(oriented, p) : place(source.mesh, { ...base, tunnel: p.tunnel, inletClearance: p.clearance })
    return { placed, size, plan: p }
  }, [source, quality, symmetry])

  useEffect(() => {
    if (!setup || !symmetry) { setSymmetric(null); setSymNote(''); return }
    const sym = isSymmetric(setup.placed, setup.plan.grid)
    setSymmetric(sym)
    setSymNote(sym ? 'el modelo es simétrico' : 'este modelo no lo es: se simula entero')
    if (!sym) setSymmetry(false)
  }, [setup, symmetry])

  /** Piezas conexas del modelo, memoizadas. */
  const parts = useMemo(() => (source ? splitParts(source.mesh) : { ids: new Uint16Array(0), count: 0 }), [source])
  /** Un material por id de pieza, en el orden que espera el visor (indexado por id de pieza). */
  const materialsArray = useMemo<SurfaceMaterial[]>(() => {
    const out: SurfaceMaterial[] = []
    for (let i = 0; i < parts.count; i++) out.push(materialFor(i))
    return out
  }, [parts.count, matByPart])

  useEffect(() => {
    if (!setup || !viewer.current) return
    viewer.current.setTunnel(setup.plan.tunnel)
    viewer.current.setMesh(setup.placed, parts.ids, materialsArray)
    viewer.current.setSurfaceMode(surfaceMode)
  }, [setup, parts, materialsArray, surfaceMode])

  useEffect(() => {
    viewer.current?.setSlice(slice === null ? null : field, AXES[sliceAxis], slice ?? 0.5, true)
    viewer.current?.setRange(field, RANGE[field][0], RANGE[field][1])
  }, [field, slice, sliceAxis])

  useEffect(() => {
    viewer.current?.setSmoke(smoke, rakes)
  }, [smoke, rakes])

  useEffect(() => {
    if (phase !== 'running' || !job) return
    let alive = true
    let snapping = false
    const apply = (snap: Snapshot) => {
      let s = snap
      let mat = job.material
      let grid = setup!.plan.grid
      if (job.sym) {
        s = mirrorSnapshot(snap)
        mat = mirrorMaterial(job.material, setup!.plan.grid)
        grid = setup!.plan.grid
      }
      viewer.current?.setField(s, { grid, material: mat, u: U_LATTICE })
    }
    const tick = async () => {
      try {
        const st = await api.status(job.id)
        if (!alive) return
        setStatus(st)
        if (st.state === 'failed') {
          setPhase('error')
          setError(st.error || 'la simulación falló')
          return
        }
        if (st.state === 'done') {
          setRows(await api.forces(job.id))
          try {
            apply(await api.snapshot(job.id, 'final'))
          } catch {
            // Sin snapshot final: se queda con el último en vivo.
          }
          if (alive) setPhase('done')
          return
        }
        if (!snapping && st.step >= job.every) {
          snapping = true
          try {
            apply(await api.snapshot(job.id, 'live'))
          } catch {
            // El motor lo está reescribiendo: se reintenta en el siguiente ciclo.
          } finally {
            snapping = false
          }
        }
      } catch {
        // Sin respuesta de la API: se reintenta.
      }
    }
    const forces = async () => {
      try {
        const r = await api.forces(job.id)
        if (alive) setRows(r)
      } catch {
        // Igual que arriba.
      }
    }
    void tick()
    const t1 = setInterval(tick, 700)
    const t2 = setInterval(forces, 2500)
    return () => {
      alive = false
      clearInterval(t1)
      clearInterval(t2)
    }
  }, [phase, job])

  async function stop() {
    if (job && phase === 'running') await api.cancel(job.id)
    setStatus(null)
    setRows([])
    setPhase('idle')
  }

  async function pick(id: string) {
    await stop()
    setError('')
    const entry = catalog.find((e) => e.id === id)
    if (!entry) return
    try {
      setSource({ name: entry.name, mesh: await loadModel(entry), length: entry.length, up: 2, nose: 0, catalog: true })
      setEntryId(id)
      setMatByPart(MATERIALS_BY_MODEL.get(id) ?? new Map())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    await stop()
    setError('')
    try {
      const ext = file.name.split('.')?.pop()?.toLowerCase()
      let mesh: Mesh
      if (ext === 'stl') mesh = parseStl(await file.arrayBuffer())
      else if (ext === 'obj') mesh = parseObj(await file.text())
      else if (ext === 'glb') mesh = await parseGlb(await file.arrayBuffer())
      else throw new Error('Formato no admitido: usa STL, OBJ o GLB.')
      const d = sizeOf(mesh)
      // Muchos STL vienen en milímetros: si la pieza mide más de 50 unidades, se asume que son mm.
      // El largo es editable después en el rail.
      const longest = Math.max(d.l, d.w, d.h)
      const meters = longest > 50 ? longest / 1000 : longest
      setSource({ name: file.name, mesh, length: Number(meters.toFixed(3)) || 1, up: 1, nose: 2, catalog: false })
      setEntryId('')
      setMatByPart(new Map())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function simulate() {
    if (!setup) return
    setError('')
    setRows([])
    setStatus(null)
    setProgress(0)
    setPhase('voxelizing')
    try {
      const p = setup.plan
      const sym = Boolean(p.halfGrid)
      const grid = p.halfGrid ?? p.grid
      let mesh = setup.placed
      if (sym) mesh = shiftY(mesh, -p.tunnel.width / 2)
      const voxels = await voxelizeInWorker(mesh, grid, setProgress)
      const frontal = voxels.frontalArea / (grid.voxel * grid.voxel)
      const { text, files } = buildCase({
        grid,
        material: voxels.material,
        sdf: voxels.sdf,
        u: U_LATTICE,
        tau: WIND[wind].tau,
        cs: WIND[wind].cs,
        lengthMeters: setup.size.l,
        wall: 'bounce',
        steps: p.steps,
        every: p.every,
        downsample: p.downsample,
        storage,
      })
      const id = await api.createJob(text, files)
      setJob({ id, grid, material: voxels.material, area: sym ? frontal * 2 : frontal, every: p.every, sym })
      setPhase('running')
    } catch (e) {
      setPhase('error')
      setError(memHint(e instanceof Error ? e.message : String(e)))
    }
  }

  /** Pista cuando el motor falla por memoria de GPU. */
  function memHint(msg: string): string {
    const m = msg.toLowerCase()
    const isMem = /mem|vram|cuda|out of memory|no cabe|insuficiente|falló/.test(m)
    if (!isMem) return msg
    const order: Quality[] = ['rapido', 'estandar', 'fino', 'ultra']
    const i = order.indexOf(quality)
    const bajo = i > 0 ? QUALITY[order[i - 1]].label : QUALITY.rapido.label
    return `${msg}\n\nPrueba el modo "${bajo}" o activa la simetría del modelo para reducir a la mitad el tiempo y la memoria de GPU.`
  }

  const result = job && rows.length ? coefficients(rows, U_LATTICE, job.area) : null
  const cv = useMemo(() => convergence(rows, job ? job.area : 0), [rows, job])
  const busy = phase === 'voxelizing' || phase === 'running'
  const p = setup?.plan
  const re = setup ? Math.round(reynolds(WIND[wind].tau, setup.size.l / setup.plan.grid.voxel)) : null
  const entry = useMemo(() => catalog.find((e) => e.id === entryId), [catalog, entryId])
  const grouped = useMemo(() => {
    const map = new Map<string, CatalogEntry[]>()
    for (const e of catalog) {
      const list = map.get(e.category) ?? []
      list.push(e)
      map.set(e.category, list)
    }
    return Array.from(map.entries()).map(([category, entries]) => ({ category, entries }))
  }, [catalog])

  /** ETA en segundos: rendimiento live si hay mlups, si no el plan estimado. */
  const eta =
    p && status && status.steps > status.step
      ? status.mlups > 0
        ? ((status.steps - status.step) * p.cells) / (status.mlups * 1e6)
        : p.seconds * (1 - status.step / status.steps)
      : null

  function reframe() {
    if (setup && viewer.current) viewer.current.setTunnel(setup.plan.tunnel)
  }

  function toggleFullscreen() {
    if (!canvas.current) return
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else {
      void canvas.current.requestFullscreen()
    }
  }

  return (
    <div className={`app phase-${phase}`}>
      <header>
        <span className="brand">Sotavento</span>
        <span className="meta">
          <i className={phase === 'running' ? 'dot on' : 'dot'} aria-hidden="true" />
          {gpu || 'motor local no disponible'}
          {vramFree !== null && vramTotal !== null ? ` · ${es(vramFree / 2 ** 30, 1)} GB libre de ${es(vramTotal / 2 ** 30, 1)} GB` : ''}
        </span>
      </header>

      <aside className="rail">
        <Collapsible title="Modelo" open>
          <select
            value={source?.catalog ? entryId : source ? '__upload' : ''}
            onChange={(e) => void pick(e.target.value)}
            aria-label="Modelo del catálogo"
          >
            <option value="">Catálogo…</option>
            {source && !source.catalog && <option value="__upload">Subido · {source.name}</option>}
            {grouped.map(({ category, entries }) => (
              <optgroup key={category} label={category}>
                {entries.map((e) => (
                  <option key={e.id} value={e.id}>{e.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <label className="link">
            Subir STL, OBJ o GLB
            <input type="file" accept=".stl,.obj,.glb" onChange={(e) => void onFile(e)} hidden />
          </label>
          {source && !source.catalog && (
            <div className="grid3">
              <label>
                Largo (m)
                <input
                  type="number"
                  min={0.01}
                  step={0.1}
                  value={source.length}
                  onChange={(e) => setSource({ ...source, length: Math.max(0.01, Number(e.target.value)) })}
                />
              </label>
              <label>
                Arriba
                <select value={source.up} onChange={(e) => setSource({ ...source, up: Number(e.target.value) as Axis })}>
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </label>
              <label>
                Nariz
                <select value={source.nose} onChange={(e) => setSource({ ...source, nose: Number(e.target.value) as Axis })}>
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {p && (
            <p className="note">
              Túnel {fmtLen(p.tunnel.length)} × {fmtLen(p.tunnel.width)} × {fmtLen(p.tunnel.height)}
            </p>
          )}
          {entry && source?.catalog && (
            <div className="attribution">
              <p className="note">Autor: {entry.author}</p>
              <p className="note">Licencia: {entry.license}</p>
              <a
                href={entry.source}
                target="_blank"
                rel="noopener noreferrer"
                className="source-link"
                aria-label="Ver la fuente del modelo {entry.name}"
              >
                Fuente: {entry.source}
              </a>
            </div>
          )}
        </Collapsible>

        <Collapsible title="Calidad">
          <div className="seg">
            {(Object.keys(QUALITY) as Quality[]).map((q) => {
              const cabe = setup?.size ? plan(setup.size, q, symmetry).gigabytes * 2 ** 30 <= (vramFree ?? Infinity) : true
              const sobre = !cabe && setup?.size ? `No cabe en la memoria libre de GPU (${es(plan(setup.size, q, symmetry).gigabytes, 1)} GB)` : undefined
              return (
                <button
                  key={q}
                  aria-pressed={quality === q}
                  disabled={!cabe}
                  onClick={() => setQuality(q)}
                  title={sobre}
                >
                  {QUALITY[q].label}
                </button>
              )
            })}
          </div>
          <div className="row">
            <input
              type="checkbox"
              checked={symmetry && symmetric !== false}
              onChange={() => setSymmetry(!symmetry)}
              disabled={symmetric === false}
            />
            <label>
              Simetría del modelo (la mitad de tiempo y memoria)
              {symmetric === false ? ' · no disponible para este modelo' : ''}
            </label>
          </div>
          <div className="row">
            <label>
              <input
                type="radio"
                value={0}
                checked={storage === 0}
                onChange={() => setStorage(0)}
              /> {' '}
              float32 (VRAM completa, Cd error ≤ 8.7 %)
            </label>
            <label>
              <input
                type="radio"
                value={1}
                checked={storage === 1}
                onChange={() => setStorage(1)}
              /> {' '}
              half (mitad VRAM, ~4-5% Cd más alto)
            </label>
          </div>
          {symNote && <p className="help">{symNote}</p>}
          {p && (
            <p className="note">
              Vóxel {Math.round(p.grid.voxel * 1000)} mm ·{' '}
              {p.cells >= 1e6 ? `${es(p.cells / 1e6, 1)} M` : `${Math.round(p.cells / 1000)} k`} celdas · precisión Cd {QUALITY[quality].precision}
              <br />
              {p.gigabytes >= 0.1 ? `${es(p.gigabytes, 1)} GB` : `${Math.max(1, Math.round(p.gigabytes * 1024))} MB`} · ≈{' '}
              {p.seconds < 1 ? '< 1 s' : formatDuration(p.seconds)}
              {vramFree !== null && p.gigabytes * 2 ** 30 > vramFree
                ? ` · no cabe en la memoria libre (${es(vramFree / 2 ** 30, 1)} GB)`
                : ''}
            </p>
          )}
        </Collapsible>

        <Collapsible title="Viento">
          <div className="seg">
            {(Object.keys(WIND) as Wind[]).map((w) => (
              <button key={w} aria-pressed={wind === w} onClick={() => setWind(w)}>
                {WIND[w].label}
              </button>
            ))}
          </div>
          <p className="note">
            Re {re ?? '—'} · el de un objeto real sería 10⁶ o más: la rejilla no da para tanto
          </p>
        </Collapsible>

        <Collapsible title="Vista">
          <div className="seg">
            {FIELDS.map(([k, label]) => (
              <button key={k} aria-pressed={field === k} onClick={() => setField(k)}>
                {label}
              </button>
            ))}
          </div>
          <div className="seg">
            {SMOKES.map(([k, label]) => (
              <button key={k} aria-pressed={smoke === k} onClick={() => setSmoke(k)}>
                {label}
              </button>
            ))}
          </div>
          {smoke === 'rake' && (
            <>
              <div className="row">
                <span>Columnas de humo</span>
                <div className="seg columns">
                  {[1, 3, 5, 7].map((n) => (
                    <button
                      key={n}
                      aria-pressed={rakes.columns === n}
                      aria-label={`${n} ${n === 1 ? 'columna' : 'columnas'} de humo`}
                      onClick={() => setRakes({ ...rakes, columns: n })}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row">
                <span>Posición lateral</span>
                <input
                  type="range"
                  min={0.1}
                  max={0.9}
                  step={0.01}
                  value={rakes.offset}
                  onChange={(e) => setRakes({ ...rakes, offset: Number(e.target.value) })}
                  aria-label="Posición lateral de las columnas de humo"
                />
              </div>
              <div className="row">
                <span>Altura</span>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.01}
                  value={rakes.height}
                  onChange={(e) => setRakes({ ...rakes, height: Number(e.target.value) })}
                  aria-label="Altura de las columnas de humo"
                />
              </div>
            </>
          )}
          <div className="row">
            <span>Plano de corte</span>
            <button className="toggle" aria-pressed={slice !== null} aria-label="Mostrar el plano de corte" onClick={() => setSlice(slice === null ? 0.5 : null)} />
          </div>
          {slice !== null && (
            <>
              <div className="row">
                <span>Eje del corte</span>
                <select value={sliceAxis} onChange={(e) => setSliceAxis(Number(e.target.value) as 0 | 1 | 2)} aria-label="Eje del plano de corte">
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </div>
              <input type="range" min={0} max={1} step={0.01} value={slice} onChange={(e) => setSlice(Number(e.target.value))} aria-label="Posición del plano" />
            </>
          )}
          <div className="seg">
            <button className="ghost" onClick={reframe} aria-label="Encuadrar el modelo en el visor">
              Encuadrar
            </button>
            <button className="ghost" onClick={toggleFullscreen} aria-label="Pantalla completa">
              Pantalla completa
            </button>
          </div>
          <p className="help">{FIELD_NOTE[field]}</p>
        </Collapsible>

        {source && parts.count > 0 && (
          <Collapsible title="Material">
            <p className="help">
              Cada pieza conexa del modelo lleva su propio material; la pieza 1 es la más grande (en un
              coche, la carrocería). El visor pinta con el material cuando desactivas el modo presión.
              Los materiales se guardan con el modelo y se recuperan al volver a elegirlo.
            </p>
            <div className="mat-toggle">
              <input
                type="checkbox"
                checked={surfaceMode === 'material'}
                onChange={() => setSurfaceMode(surfaceMode === 'pressure' ? 'material' : 'pressure')}
              />
              <span>Color de la superficie: Material</span>
            </div>
            <div className="mat-list">
              {Array.from({ length: parts.count }, (_, i) => i).map((partId) => {
                const mat = materialFor(partId)
                const save = (next: SurfaceMaterial) => {
                  const copy = new Map(matByPart)
                  copy.set(partId, next)
                  setMatByPart(copy)
                  const key = source ? (source.catalog ? entryId : source.name) : ''
                  if (key) {
                    const m = new Map(MATERIALS_BY_MODEL.get(key) ?? [])
                    m.set(partId, next)
                    MATERIALS_BY_MODEL.set(key, m)
                  }
                }
                return (
                  <div key={partId} className="mat-item">
                    <span className="mat-name">
                      Pieza {partId + 1}
                      {partId === 0 && <span className="mat-hint"> · la mayor</span>}
                    </span>
                    <select
                      className="mat-select"
                      value={mat.id}
                      onChange={(e) => {
                        const next = MATERIAL_PRESETS.find((m) => m.id === e.target.value)
                        if (!next) return
                        save({ ...next })
                      }}
                      aria-label={`Material de la pieza ${partId + 1}`}
                    >
                      {MATERIAL_PRESETS.map((m) => (
                        <option key={m.id} value={m.id}>{m.name}</option>
                      ))}
                    </select>
                    <input
                      type="color"
                      className="mat-swatch"
                      value={mat.color}
                      onChange={(e) => {
                        save({ ...mat, color: e.target.value })
                      }}
                      aria-label={`Color de la pieza ${partId + 1}`}
                    />
                  </div>
                )
              })}
            </div>
            <p className="note">
              {parts.count} pieza{parts.count !== 1 ? 's' : ''} detectada{parts.count !== 1 ? 's' : ''} ·
              materiales guardados con el modelo
            </p>
          </Collapsible>
        )}

        <Collapsible title="Qué estás viendo">
          <p className="help">
            Velocidad: muestra a qué velocidad se mueve el aire en cada punto. La banda oscura que deja el
            modelo es la estela, aire que pierde velocidad por la fricción y la forma del cuerpo.
          </p>
          <p className="help">
            Presión: donde el aire choca contra el modelo se frena y sube (rojo en la cara al viento). Donde
            se acelera, en los bordes y la estela, baja (azul).
          </p>
          <p className="help">
            Vorticidad: mide el giro del aire. Aparece en los bordes de la estela y donde el flujo se separa
            del cuerpo, señal de turbulencia.
          </p>
          <p className="help">
            Humo: partículas que siguen el flujo para hacer visibles las líneas de corriente y la estela.
          </p>
          <p className="note">
            Glosario: Cd, coeficiente de resistencia (cuánto frena el aire al modelo). Cl, coeficiente de
            carga (fuerza vertical). Re, número de Reynolds (relación entre inercia y viscosidad). Estela,
            zona de aire turbulento y lento que deja el modelo al pasar.
          </p>
        </Collapsible>
        <section className="sticky">
          <h2>Simulación</h2>
          <button className="go" onClick={() => void simulate()} disabled={!setup || busy}>
            {phase === 'running' ? 'Simulando' : phase === 'voxelizing' ? 'Voxelizando' : 'Simular'}
          </button>
          {phase === 'running' && (
            <button className="ghost" onClick={() => void stop()} aria-label="Cancelar la simulación en curso">
              Cancelar
            </button>
          )}
          {phase === 'voxelizing' && (
            <div className="bar-wrap">
              <div className="bar">
                <div className="bar-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
                <div className="bar-life" style={{ width: `${Math.min(100, Math.round(progress * 100) + 8)}%` }} />
              </div>
              <p className="bar-label">Voxelizando… {Math.round(progress * 100)} %</p>
            </div>
          )}
          {status && phase !== 'idle' && (
            <div className="bar-wrap">
              <div className="bar">
                <div className="bar-fill" style={{ width: `${(100 * status.step) / Math.max(1, status.steps)}%` }} />
                <div className="bar-life" style={{ width: `${Math.min(100, Math.round((100 * status.step) / Math.max(1, status.steps))) + 8}%` }} />
              </div>
              <p className="bar-label">Paso {status.step} de {status.steps} · {Math.round(status.mlups)} MLUPS · ETA: {eta ? formatDuration(eta) : '—'}</p>
            </div>
          )}
          {error && <p className="error">{error}</p>}
        </section>

        {result && job && (
          <Collapsible title="Resultado" open>
            <Sparkline rows={rows} area={job.area} />
            <CdChart rows={rows} area={job.area} />
            {cv && (
              <p className="result-note">
                Convergencia: {cv.stable ? 'estable' : 'estabilizándose'} · Cd {cv.cd.toFixed(3)} · variación ±{cv.variation.toFixed(3)} en los últimos intervalos
              </p>
            )}
            <p className="result-note">{phase === 'done' ? 'Media del último tramo de la simulación.' : 'Media provisional: el flujo aún se está desarrollando.'}</p>
          </Collapsible>
        )}
      </aside>

      <main className="plate">
        <canvas ref={canvas} />
        {source && p && (
          <div className="caption">
            {source.name} · Re {re ?? '—'} · vóxel {Math.round(p.grid.voxel * 1000)} mm · modo{' '}
            {surfaceMode === 'pressure' ? 'presión' : 'material'}
          </div>
        )}
        {!source && <div className="empty">Elige un modelo</div>}
        {result && (
          <div className="hud">
            <div className="metric">
              <span className="k">Cd</span>
              <span className="v">{Number.isFinite(result.cd) ? result.cd.toFixed(3) : '—'}</span>
            </div>
            <div className="metric">
              <span className="k">Cl</span>
              <span className="v">{Number.isFinite(result.cl) ? result.cl.toFixed(3) : '—'}</span>
            </div>
          </div>
        )}
        {slice !== null && (
          <div className="legend">
            <div className="legend-title">{field === 'pressure' ? 'Presión (Cp)' : field === 'speed' ? 'Velocidad (u/u_in)' : 'Vorticidad |∇×u|'}</div>
            <div className="ramp" style={{ background: cssGradient(field) }} />
            <div className="marks">
              {[RANGE[field][0], (RANGE[field][0] + RANGE[field][1]) / 2, RANGE[field][1]].map((v, i) => (
                <i key={i} style={{ left: `${((v - RANGE[field][0]) / (RANGE[field][1] - RANGE[field][0])) * 100}%` }} />
              ))}
            </div>
            <div className="ends">
              <span>{RANGE[field][0].toFixed(2)}</span>
              <span>{RANGE[field][1].toFixed(2)}</span>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
