import { useEffect, useMemo, useRef, useState } from 'react'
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
import { isSymmetric, mirrorMaterial, mirrorSnapshot, plan as symPlan } from './symmetry'
import { cssGradient } from './viewer/colormaps'
import { MATERIAL_PRESETS, type SurfaceMaterial, materialOf } from './viewer/materials'
import { Viewer, type FieldKind, type RakeConfig, type SmokeMode } from './viewer/viewer'

type Phase = 'idle' | 'voxelizing' | 'running' | 'done' | 'error'
type Axis = 0 | 1 | 2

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

/** Gráfico de convergencia de Cd: ejes, marcas, línea y lectura al pasar el cursor. */
function CdChart({ rows, area }: { rows: ForceRow[]; area: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(280)
  const [hoverStep, setHoverStep] = useState<number | null>(null)

  const { series, mean } = useMemo(() => {
    const ref = 0.5 * U_LATTICE * U_LATTICE * area
    const out: { step: number; cd: number }[] = []
    let prev = 0
    for (const r of rows) {
      const every = r.step - prev
      prev = r.step
      if (every > 0) out.push({ step: r.step, cd: r.fx / every / ref })
    }
    const m = out.length ? out.reduce((a, s) => a + s.cd, 0) / out.length : 0
    return { series: out, mean: m }
  }, [rows, area])

  const hasChart = series.length >= 2
  useEffect(() => {
    if (!hasChart) return
    const el = box.current
    if (!el) return
    const measure = () => setWidth(Math.max(140, el.clientWidth))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasChart])

  if (!hasChart) return null

  const H = 110
  const padL = 36
  const padR = 8
  const padT = 10
  const padB = 20
  const x0 = series[0].step
  const x1 = series[series.length - 1].step
  const yMin = Math.min(...series.map((s) => s.cd))
  const yMax = Math.max(...series.map((s) => s.cd))
  const yPad = (yMax - yMin) * 0.15 || 0.05
  const sy0 = yMin - yPad
  const sy1 = yMax + yPad
  const sx = (x: number) => padL + ((x - x0) / (x1 - x0 || 1)) * (width - padL - padR)
  const sy = (y: number) => H - padB - ((y - sy0) / (sy1 - sy0 || 1)) * (H - padB - padT)
  const yMid = (sy0 + sy1) / 2
  const xMarks = [x0, (x0 + x1) / 2, x1]
  const yMarks = [sy1, yMid, sy0]
  const hover = hoverStep === null ? null : series.find((s) => s.step === hoverStep) ?? null

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    let best = series[0]
    let bestD = Infinity
    for (const s of series) {
      const d = Math.abs(sx(s.step) - x)
      if (d < bestD) {
        bestD = d
        best = s
      }
    }
    setHoverStep(best.step)
  }

  return (
    <div className="chart-wrap">
      <div className="chart-label">Convergencia de Cd por intervalo</div>
      <div className="chart" ref={box}>
        <svg
          width={width}
          height={H}
          viewBox={`0 0 ${width} ${H}`}
          role="img"
          aria-label={`Convergencia de Cd: media ${es(mean, 3)} en ${series.length} intervalos`}
          onPointerMove={onMove}
          onPointerLeave={() => setHoverStep(null)}
        >
          <defs>
            <clipPath id="plot">
              <rect x={padL} y={padT} width={width - padL - padR} height={H - padT - padB} />
            </clipPath>
          </defs>
          {yMarks.map((v, i) => (
            <line key={`h${i}`} x1={padL} x2={width - padR} y1={sy(v)} y2={sy(v)} className={i === 1 ? 'gridline' : 'axis'} />
          ))}
          {xMarks.map((v, i) => (
            <line key={`v${i}`} x1={sx(v)} x2={sx(v)} y1={padT} y2={H - padB} className={i === 1 ? 'gridline' : 'axis'} />
          ))}
          <polyline
            clipPath="url(#plot)"
            points={series.map((s) => `${sx(s.step)},${sy(s.cd)}`).join(' ')}
            className="line"
          />
          {hover && (
            <>
              <line x1={sx(hover.step)} x2={sx(hover.step)} y1={padT} y2={H - padB} className="hover" style={{ opacity: 1 }} />
              <circle cx={sx(hover.step)} cy={sy(hover.cd)} r="3" className="dot" style={{ opacity: 1 }} />
            </>
          )}
          {yMarks.map((v, i) => (
            <text key={`yl${i}`} x={padL - 6} y={sy(v)} textAnchor="end" dominantBaseline="middle">
              {es(v, 3)}
            </text>
          ))}
          {xMarks.map((v, i) => (
            <text key={`xl${i}`} x={sx(v)} y={H - 5} textAnchor="middle">
              {Math.round(v)}
            </text>
          ))}
        </svg>
        {hover && (
          <div
            className="tip"
            style={{
              left: `${Math.min(Math.max(sx(hover.step), 64), Math.max(64, width - 64))}px`,
              top: `${sy(hover.cd)}px`,
              opacity: 1,
            }}
          >
            paso {hover.step} · Cd {es(hover.cd, 3)}
          </div>
        )}
      </div>
      <p className="result-note">
        Media sobre {series.length} intervalos: Cd {es(mean, 3)}
      </p>
    </div>
  )
}

/** Panel plegable. `details`/`summary` es nativo, accesible por teclado y no anima bajo reduced motion. */
function Collapsible({ title, open = false, id, children }: { title: string; open?: boolean; id?: string; children: React.ReactNode }) {
  return (
    <details open={open} className="collapsible" id={id}>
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
  /** Generación de la simulación en curso: invalida respuestas de una ejecución cancelada. */
  const runToken = useRef(0)
  const voxelAbort = useRef<AbortController | null>(null)
  const [glError, setGlError] = useState('')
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
    const cv = canvas.current
    if (!cv) return
    let v: Viewer
    try {
      v = new Viewer(cv)
    } catch (e) {
      // Sin WebGL2 o con un shader que no compila: aviso en el lienzo en vez de tumbar la app.
      setGlError(e instanceof Error ? e.message : String(e))
      return
    }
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
    if (!setup || !symmetry) { setSymmetric(null); return }
    const sym = isSymmetric(setup.placed, setup.plan.grid)
    setSymmetric(sym)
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

  /** Al terminar, el rail se desplaza hasta el gráfico de convergencia. */
  useEffect(() => {
    if (phase !== 'done') return
    const el = document.getElementById('resultado')
    if (!el) return
    const quiet = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ block: 'nearest', behavior: quiet ? 'auto' : 'smooth' })
  }, [phase])

  useEffect(() => {
    if (phase !== 'running' || !job) return
    let alive = true
    let snapping = false
    const apply = (snap: Snapshot) => {
      // Rejilla completa derivada del trabajo en curso, no del plan actual de la UI: si cambia la
      // calidad, el campo se sigue pintando con la rejilla con la que se simuló.
      const grid = job.sym ? { ...job.grid, ny: job.grid.ny * 2 } : job.grid
      let s = snap
      let mat = job.material
      if (job.sym) {
        // job.grid es la media rejilla con la que se voxelizó; el visor espera la completa.
        s = mirrorSnapshot(snap)
        mat = mirrorMaterial(job.material, job.grid)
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
          const rows = await api.forces(job.id)
          if (!alive) return
          setRows(rows)
          try {
            const snap = await api.snapshot(job.id, 'final')
            if (alive) apply(snap)
          } catch {
            // Sin snapshot final: se queda con el último en vivo.
          }
          if (alive) setPhase('done')
          return
        }
        if (!snapping && st.step >= job.every) {
          snapping = true
          try {
            const snap = await api.snapshot(job.id, 'live')
            if (alive) apply(snap)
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
    runToken.current++
    voxelAbort.current?.abort()
    voxelAbort.current = null
    const id = job && phase === 'running' ? job.id : null
    setJob(null)
    setStatus(null)
    setRows([])
    setProgress(0)
    setPhase('idle')
    if (id) {
      try {
        await api.cancel(id)
      } catch {
        // El trabajo pudo terminar o el backend no responde: la UI vuelve a idle igualmente.
      }
    }
  }

  async function pick(id: string) {
    const entry = catalog.find((e) => e.id === id)
    if (!entry) return
    await stop()
    setError('')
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
    const token = ++runToken.current
    voxelAbort.current?.abort()
    const abort = new AbortController()
    voxelAbort.current = abort
    setError('')
    setJob(null)
    setRows([])
    setStatus(null)
    setProgress(0)
    setPhase('voxelizing')
    try {
      const p = setup.plan
      // Con simetría, la mitad voxelizada ya da la fuerza de esa mitad y `frontal` es su área frontal
      // (la mitad de la completa): Cd = F_mitad / (q · A_mitad) coincide con el del cuerpo entero.
      // No se dobla el área: eso daría la mitad de Cd (comprobado: 0,50 frente a 1,04).
      const grid = p.halfGrid ?? p.grid
      const voxels = await voxelizeInWorker(setup.placed, grid, setProgress, abort.signal)
      if (token !== runToken.current) return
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
      if (token !== runToken.current) {
        // Cancelaron mientras se creaba el trabajo: no se deja huérfano en el motor.
        api.cancel(id).catch(() => {})
        return
      }
      setJob({ id, grid, material: voxels.material, area: frontal, every: p.every, sym: Boolean(p.halfGrid) })
      setPhase('running')
    } catch (e) {
      if (token !== runToken.current) return
      if (e instanceof Error && e.name === 'AbortError') return
      setPhase('error')
      setError(memHint(e instanceof Error ? e.message : String(e)))
    } finally {
      if (voxelAbort.current === abort) voxelAbort.current = null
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
    const el = canvas.current
    if (!el) return
    const req = document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen()
    req.catch(() => {})
  }

  return (
    <div className={`app phase-${phase}`}>
      <header>
        <div className="brand-block">
          <span className="brand">Sotavento</span>
          <span className="brand-tag">túnel de viento · LBM</span>
        </div>
        <span className="meta">
          <i
            className={`dot${phase === 'running' ? ' on' : phase === 'done' ? ' done' : phase === 'error' ? ' err' : ''}`}
            aria-hidden="true"
          />
          <span className="meta-text">{gpu || 'motor local no disponible'}</span>
          {vramFree !== null && vramTotal !== null && (
            <span className="meta-vram">
              · {es(vramFree / 2 ** 30, 1)} GB libre de {es(vramTotal / 2 ** 30, 1)} GB
            </span>
          )}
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
            <input type="file" className="sr-only" accept=".stl,.obj,.glb" onChange={(e) => void onFile(e)} />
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
                  disabled={busy}
                  onChange={(e) => setSource({ ...source, length: Math.max(0.01, Number(e.target.value)) })}
                />
              </label>
              <label>
                Arriba
                <select value={source.up} disabled={busy} onChange={(e) => setSource({ ...source, up: Number(e.target.value) as Axis })}>
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </label>
              <label>
                Nariz
                <select value={source.nose} disabled={busy} onChange={(e) => setSource({ ...source, nose: Number(e.target.value) as Axis })}>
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
              <p className="note">
                {entry.author} · {entry.license}
              </p>
              <a
                href={entry.source}
                target="_blank"
                rel="noopener noreferrer"
                className="source-link"
              >
                Ver fuente original ↗
              </a>
            </div>
          )}
        </Collapsible>

        <Collapsible title="Calidad" open>
          <div className="seg">
            {(Object.keys(QUALITY) as Quality[]).map((q) => {
              const cabe = setup?.size ? plan(setup.size, q, symmetry).gigabytes * 2 ** 30 <= (vramFree ?? Infinity) : true
              const sobre = !cabe && setup?.size ? `No cabe en la memoria libre de GPU (${es(plan(setup.size, q, symmetry).gigabytes, 1)} GB)` : undefined
              return (
                <button
                  key={q}
                  aria-pressed={quality === q}
                  disabled={!cabe || busy}
                  onClick={() => setQuality(q)}
                  title={sobre}
                >
                  {QUALITY[q].label}
                </button>
              )
            })}
          </div>
          {setup && (Object.keys(QUALITY) as Quality[]).some((q) => plan(setup.size, q, symmetry).gigabytes * 2 ** 30 > (vramFree ?? Infinity)) && (
            <p className="note">Los modos atenuados no caben en la VRAM libre de la GPU.</p>
          )}
          <label className="row check-row">
            <input
              type="checkbox"
              checked={symmetry && symmetric !== false}
              onChange={() => setSymmetry(!symmetry)}
              disabled={symmetric === false || busy}
            />
            <span>
              Simetría del modelo <span className="hint">· mitad de tiempo y memoria</span>
              {symmetric === false && <span className="hint"> · no disponible para este modelo</span>}
            </span>
          </label>
          <div className="choice-list" role="radiogroup" aria-labelledby="storage-label">
            <span className="field-label" id="storage-label">Precisión numérica</span>
            <label>
              <input type="radio" name="storage" value={0} checked={storage === 0} onChange={() => setStorage(0)} />
              <span>
                float32 <span className="hint">· VRAM completa · error Cd ≤ 8,7 %</span>
              </span>
            </label>
            <label>
              <input type="radio" name="storage" value={1} checked={storage === 1} onChange={() => setStorage(1)} />
              <span>
                half <span className="hint">· mitad de VRAM · Cd ~4–5 % más alto</span>
              </span>
            </label>
          </div>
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

        <Collapsible title="Viento" open>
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

        <Collapsible title="Vista" open>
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
          <div className="actions">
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
            <label className="mat-toggle">
              <input
                type="checkbox"
                checked={surfaceMode === 'material'}
                onChange={() => setSurfaceMode(surfaceMode === 'pressure' ? 'material' : 'pressure')}
              />
              <span>Pintar con materiales <span className="hint">· si no, colormap de presión</span></span>
            </label>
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
          {!setup && !error && <p className="note">Elige un modelo para poder simular.</p>}
          {(phase === 'running' || phase === 'voxelizing') && (
            <button
              className="ghost"
              onClick={() => void stop()}
              aria-label={phase === 'voxelizing' ? 'Cancelar la voxelización en curso' : 'Cancelar la simulación en curso'}
            >
              Cancelar
            </button>
          )}
          {phase === 'voxelizing' && (
            <div className="bar-wrap">
              <div
                className="bar"
                role="progressbar"
                aria-label="Progreso de voxelización"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress * 100)}
              >
                <div className="bar-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              <p className="bar-label">Voxelizando… {Math.round(progress * 100)} %</p>
            </div>
          )}
          {status && phase !== 'idle' && (
            <div className="bar-wrap">
              <div
                className="bar"
                role="progressbar"
                aria-label="Progreso de la simulación"
                aria-valuemin={0}
                aria-valuemax={Math.max(1, status.steps)}
                aria-valuenow={status.step}
              >
                <div className="bar-fill" style={{ width: `${(100 * status.step) / Math.max(1, status.steps)}%` }} />
              </div>
              <p className="bar-label">Paso {status.step} de {status.steps} · {Math.round(status.mlups)} MLUPS · ETA: {eta ? formatDuration(eta) : '—'}</p>
            </div>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </section>

        {result && job && (
          <Collapsible title="Resultado" open id="resultado">
            <CdChart rows={rows} area={job.area} />
            {cv && (
              <p className="result-note">
                Convergencia: {cv.stable ? 'estable' : 'estabilizándose'} · Cd {es(cv.cd, 3)} · variación ±{es(cv.variation, 3)} en los últimos intervalos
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
        {!source && !glError && (
          <div className="empty">
            <p className="empty-title">Elige un modelo</p>
            <p className="empty-note">Del catálogo o sube un STL, OBJ o GLB en el panel «Modelo».</p>
          </div>
        )}
        {glError && (
          <div className="empty" role="alert">
            <p className="empty-title">Visor no disponible</p>
            <p className="empty-note">{glError}</p>
          </div>
        )}
        {result && (
          <div className="hud">
            <div className="metric">
              <span className="k">Cd</span>
              <span className="v">{Number.isFinite(result.cd) ? es(result.cd, 3) : '—'}</span>
            </div>
            <div className="metric">
              <span className="k">Cl</span>
              <span className="v">{Number.isFinite(result.cl) ? es(result.cl, 3) : '—'}</span>
            </div>
          </div>
        )}
        {slice !== null && result && (
          <div className="legend">
            <div className="legend-title">{field === 'pressure' ? 'Presión (Cp)' : field === 'speed' ? 'Velocidad (u/u_in)' : 'Vorticidad |∇×u|'}</div>
            <div className="ramp" style={{ background: cssGradient(field) }} />
            <div className="marks">
              {[RANGE[field][0], (RANGE[field][0] + RANGE[field][1]) / 2, RANGE[field][1]].map((v, i) => (
                <i key={i} style={{ left: `${((v - RANGE[field][0]) / (RANGE[field][1] - RANGE[field][0])) * 100}%` }} />
              ))}
            </div>
            <div className="ends">
              <span>{es(RANGE[field][0], 2)}</span>
              <span>{es(RANGE[field][1], 2)}</span>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
