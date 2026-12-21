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
import { yaw } from './rotate'
import { cssGradient } from './viewer/colormaps'
import { MATERIAL_PRESETS, type SurfaceMaterial, materialOf } from './viewer/materials'
import { MAX_RAKE_COLUMNS, MAX_RAKE_LINES, Viewer, type FieldKind, type RakeConfig, type SmokeMode } from './viewer/viewer'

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
  ['speed', 'Speed'],
  ['pressure', 'Pressure'],
  ['vorticity', 'Vorticity'],
]
const SMOKES: [SmokeMode, string][] = [
  ['rake', 'Rake'],
  ['volume', 'Volume'],
  ['off', 'Off'],
]
const RANGE: Record<FieldKind, [number, number]> = {
  speed: [0, 1.2],
  pressure: [-1.5, 1.5],
  vorticity: [0, 0.05],
}

/** Nombres de las categorías del catálogo, que llegan en español. */
const CATEGORY_LABELS: Record<string, string> = {
  'Aviones y alas': 'Planes & wings',
  'Motos, bicis y barcos': 'Bikes & boats',
  'Coches de calle': 'Road cars',
  'Objetos y edificios': 'Objects & buildings',
  'Coches de F1': 'F1 cars',
  'Naves y espacio': 'Spacecraft',
  Trenes: 'Trains',
}
const categoryLabel = (category: string): string => CATEGORY_LABELS[category] ?? category

/** Materiales por pieza de cada modelo, guardados en memoria y recuperados al volver a elegirlo. */
const MATERIALS_BY_MODEL = new Map<string, Map<number, SurfaceMaterial>>()

const es = (n: number, digits: number): string => n.toFixed(digits)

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
      <div className="chart-label">Cd convergence</div>
      <div className="chart" ref={box}>
        <svg
          width={width}
          height={H}
          viewBox={`0 0 ${width} ${H}`}
          role="img"
          aria-label={`Cd convergence: mean ${es(mean, 3)} over ${series.length} intervals`}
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
            step {hover.step} · Cd {es(hover.cd, 3)}
          </div>
        )}
      </div>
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
  const [windAngle, setWindAngle] = useState(0)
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
  /** Modelo para el que ya se fijó la simetría por defecto; evita revertir la elección del usuario. */
  const checkedSource = useRef<Source | null>(null)
  const [storage, setStorage] = useState<0 | 1>(0)
  const [field, setField] = useState<FieldKind>('speed')
  const [slice, setSlice] = useState<number | null>(0.5)
  const [sliceAxis, setSliceAxis] = useState<0 | 1 | 2>(1)
  const [smoke, setSmoke] = useState<SmokeMode>('rake')
  const [rakes, setRakes] = useState<RakeConfig>({ columns: 1, lines: 48, offset: 0.5, height: 1 })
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

  /** La simetría de plano solo vale con el modelo alineado o girado 180° respecto al viento. */
  const symmetryAllowed = windAngle % 180 === 0

  const oriented = useMemo(() => {
    if (!source) return null
    const base = { length: source.length, upAxis: source.up, noseAxis: source.nose }
    const far = { length: 100 * source.length, width: 100 * source.length, height: 100 * source.length }
    const mesh = source.catalog ? source.mesh : place(source.mesh, { ...base, tunnel: far, inletClearance: 0 })
    return windAngle === 0 ? mesh : yaw(mesh, windAngle)
  }, [source, windAngle])

  const setup = useMemo(() => {
    if (!oriented) return null
    const size = sizeOf(oriented)
    const p = symPlan(size, quality, symmetry && windAngle % 180 === 0)
    const placed = translate(oriented, p)
    return { placed, size, plan: p }
  }, [oriented, quality, symmetry, windAngle])

  useEffect(() => {
    if (!setup || !source || windAngle % 180 !== 0) {
      setSymmetric(null)
      return
    }
    const sym = isSymmetric(setup.placed, setup.plan.grid)
    setSymmetric(sym)
    // Solo se elige por defecto al cambiar de modelo; después manda la casilla del usuario.
    if (checkedSource.current !== source) {
      checkedSource.current = source
      setSymmetry(sym)
    }
  }, [setup, source, windAngle])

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
          setError(st.error || 'simulation failed')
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
      else throw new Error('Unsupported format: use STL, OBJ or GLB.')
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
    const isMem = /mem|vram|cuda|out of memory|no cabe|insuficiente|falló|failed/.test(m)
    if (!isMem) return msg
    const order: Quality[] = ['rapido', 'estandar', 'fino', 'ultra']
    const i = order.indexOf(quality)
    const lower = i > 0 ? QUALITY[order[i - 1]].label : QUALITY.rapido.label
    return `${msg}\n\nTry "${lower}" or enable model symmetry to halve GPU time and memory.`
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
          <span className="demo-tag">
            <span className="demo-long">Technical demo for MiniMax M4</span>
            <span className="demo-short">MiniMax M4 demo</span>
          </span>
        </div>
        <span className="meta">
          <i
            className={`dot${phase === 'running' ? ' on' : phase === 'done' ? ' done' : phase === 'error' ? ' err' : ''}`}
            aria-hidden="true"
          />
          <span className="meta-text">{gpu || 'engine offline'}</span>
          {vramFree !== null && vramTotal !== null && (
            <span className="meta-vram" title="Free / total VRAM">
              · {es(vramFree / 2 ** 30, 1)} / {es(vramTotal / 2 ** 30, 1)} GB
            </span>
          )}
        </span>
      </header>

      <aside className="rail">
        <Collapsible title="Model" open>
          <select
            value={source?.catalog ? entryId : source ? '__upload' : ''}
            onChange={(e) => void pick(e.target.value)}
            aria-label="Catalog model"
          >
            <option value="">Catalog…</option>
            {source && !source.catalog && <option value="__upload">Uploaded · {source.name}</option>}
            {grouped.map(({ category, entries }) => (
              <optgroup key={category} label={categoryLabel(category)}>
                {entries.map((e) => (
                  <option key={e.id} value={e.id}>{e.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <label className="link">
            Upload STL, OBJ or GLB
            <input type="file" className="sr-only" accept=".stl,.obj,.glb" onChange={(e) => void onFile(e)} />
          </label>
          {source && !source.catalog && (
            <div className="grid3">
              <label>
                Length (m)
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
                Up
                <select value={source.up} disabled={busy} onChange={(e) => setSource({ ...source, up: Number(e.target.value) as Axis })}>
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </label>
              <label>
                Nose
                <select value={source.nose} disabled={busy} onChange={(e) => setSource({ ...source, nose: Number(e.target.value) as Axis })}>
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </label>
            </div>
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
                Source ↗
              </a>
            </div>
          )}
        </Collapsible>

        <Collapsible title="Quality" open>
          <div className="seg">
            {(Object.keys(QUALITY) as Quality[]).map((q) => {
              const cabe = setup?.size ? plan(setup.size, q, symmetry && symmetryAllowed).gigabytes * 2 ** 30 <= (vramFree ?? Infinity) : true
              const sobre = !cabe && setup?.size ? `Doesn't fit free GPU memory (${es(plan(setup.size, q, symmetry && symmetryAllowed).gigabytes, 1)} GB)` : undefined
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
          <label className="row check-row">
            <input
              type="checkbox"
              checked={symmetry && symmetryAllowed}
              onChange={() => setSymmetry(!symmetry)}
              disabled={busy || !symmetryAllowed}
            />
            <span>
              Model symmetry
              {!symmetryAllowed && <span className="hint"> · 0°/180° only</span>}
              {symmetryAllowed && symmetric === false && <span className="hint"> · mirrors one half</span>}
            </span>
          </label>
          <div className="choice-list" role="radiogroup" aria-labelledby="storage-label">
            <span className="field-label" id="storage-label">Precision</span>
            <label>
              <input type="radio" name="storage" value={0} checked={storage === 0} onChange={() => setStorage(0)} />
              <span>
                float32 <span className="hint">· ±8.7 % Cd</span>
              </span>
            </label>
            <label>
              <input type="radio" name="storage" value={1} checked={storage === 1} onChange={() => setStorage(1)} />
              <span>
                half <span className="hint">· half VRAM · +4–5 % Cd</span>
              </span>
            </label>
          </div>
          {p && (
            <p className="note">
              {Math.round(p.grid.voxel * 1000)} mm voxel ·{' '}
              {p.cells >= 1e6 ? `${es(p.cells / 1e6, 1)} M` : `${Math.round(p.cells / 1000)} k`} cells ·{' '}
              {p.gigabytes >= 0.1 ? `${es(p.gigabytes, 1)} GB` : `${Math.max(1, Math.round(p.gigabytes * 1024))} MB`} · ≈{' '}
              {p.seconds < 1 ? '< 1 s' : formatDuration(p.seconds)}
            </p>
          )}
        </Collapsible>

        <Collapsible title="Wind" open>
          <div className="seg">
            {(Object.keys(WIND) as Wind[]).map((w) => (
              <button key={w} aria-pressed={wind === w} onClick={() => setWind(w)}>
                {WIND[w].label}
              </button>
            ))}
          </div>
          <div className="row">
            <span>Angle</span>
            <input
              type="range"
              min={-180}
              max={180}
              step={5}
              value={windAngle}
              onChange={(e) => setWindAngle(Number(e.target.value))}
              disabled={busy}
              aria-label="Wind angle in degrees"
            />
            <span className="angle-value">{windAngle > 0 ? `+${windAngle}°` : `${windAngle}°`}</span>
          </div>
        </Collapsible>

        <Collapsible title="View" open>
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
                <span>Columns</span>
                <input
                  type="range"
                  min={1}
                  max={MAX_RAKE_COLUMNS}
                  step={1}
                  value={rakes.columns}
                  onChange={(e) => setRakes({ ...rakes, columns: Number(e.target.value) })}
                  aria-label="Smoke columns"
                />
                <span className="angle-value">{rakes.columns}</span>
              </div>
              <div className="row">
                <span>Lines</span>
                <input
                  type="range"
                  min={1}
                  max={MAX_RAKE_LINES}
                  step={1}
                  value={rakes.lines}
                  onChange={(e) => setRakes({ ...rakes, lines: Number(e.target.value) })}
                  aria-label="Smoke lines per column"
                />
                <span className="angle-value">{rakes.lines}</span>
              </div>
              <div className="row">
                <span>Offset</span>
                <input
                  type="range"
                  min={0.1}
                  max={0.9}
                  step={0.01}
                  value={rakes.offset}
                  onChange={(e) => setRakes({ ...rakes, offset: Number(e.target.value) })}
                  aria-label="Smoke columns offset"
                />
              </div>
              <div className="row">
                <span>Height</span>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.01}
                  value={rakes.height}
                  onChange={(e) => setRakes({ ...rakes, height: Number(e.target.value) })}
                  aria-label="Smoke columns height"
                />
              </div>
            </>
          )}
          <div className="row">
            <span>Slice plane</span>
            <button className="toggle" aria-pressed={slice !== null} aria-label="Toggle slice plane" onClick={() => setSlice(slice === null ? 0.5 : null)} />
          </div>
          {slice !== null && (
            <>
              <div className="row">
                <span>Axis</span>
                <select value={sliceAxis} onChange={(e) => setSliceAxis(Number(e.target.value) as 0 | 1 | 2)} aria-label="Slice axis">
                  {AXES.map((a, i) => (
                    <option key={a} value={i}>{a}</option>
                  ))}
                </select>
              </div>
              <input type="range" min={0} max={1} step={0.01} value={slice} onChange={(e) => setSlice(Number(e.target.value))} aria-label="Slice position" />
            </>
          )}
          <div className="actions">
            <button className="ghost" onClick={reframe} aria-label="Frame model">
              Frame
            </button>
            <button className="ghost" onClick={toggleFullscreen} aria-label="Fullscreen">
              Fullscreen
            </button>
          </div>
        </Collapsible>

        {source && parts.count > 0 && (
          <Collapsible title="Material">
            <label className="mat-toggle">
              <input
                type="checkbox"
                checked={surfaceMode === 'material'}
                onChange={() => setSurfaceMode(surfaceMode === 'pressure' ? 'material' : 'pressure')}
              />
              <span>Paint with materials</span>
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
                    <span className="mat-name">Part {partId + 1}</span>
                    <select
                      className="mat-select"
                      value={mat.id}
                      onChange={(e) => {
                        const next = MATERIAL_PRESETS.find((m) => m.id === e.target.value)
                        if (!next) return
                        save({ ...next })
                      }}
                      aria-label={`Part ${partId + 1} material`}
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
                      aria-label={`Part ${partId + 1} color`}
                    />
                  </div>
                )
              })}
            </div>
          </Collapsible>
        )}

        <section className="sticky">
          <h2>Simulation</h2>
          <button className="go" onClick={() => void simulate()} disabled={!setup || busy}>
            {phase === 'running' ? 'Running' : phase === 'voxelizing' ? 'Voxelizing' : 'Simulate'}
          </button>
          {!setup && !error && <p className="note">Select a model to simulate.</p>}
          {busy && (
            <button
              className="ghost"
              onClick={() => void stop()}
              aria-label={phase === 'voxelizing' ? 'Cancel voxelization' : 'Cancel simulation'}
            >
              Cancel
            </button>
          )}
          {phase === 'voxelizing' && (
            <div className="bar-wrap">
              <div
                className="bar"
                role="progressbar"
                aria-label="Voxelization progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress * 100)}
              >
                <div className="bar-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              <p className="bar-label">Voxelizing… {Math.round(progress * 100)} %</p>
            </div>
          )}
          {status && (phase === 'running' || phase === 'voxelizing') && (
            <div className="bar-wrap">
              <div
                className="bar"
                role="progressbar"
                aria-label="Simulation progress"
                aria-valuemin={0}
                aria-valuemax={Math.max(1, status.steps)}
                aria-valuenow={status.step}
              >
                <div className="bar-fill" style={{ width: `${(100 * status.step) / Math.max(1, status.steps)}%` }} />
              </div>
              <p className="bar-label">Step {status.step} / {status.steps} · {Math.round(status.mlups)} MLUPS · ETA {eta ? formatDuration(eta) : '—'}</p>
            </div>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </section>

        {result && job && (
          <Collapsible title="Result" open id="resultado">
            <CdChart rows={rows} area={job.area} />
            {cv && (
              <p className="result-note">
                {cv.stable ? 'Stable' : 'Converging'} · Cd {es(cv.cd, 3)} ±{es(cv.variation, 3)}
              </p>
            )}
          </Collapsible>
        )}
      </aside>

      <main className="plate">
        <canvas ref={canvas} />
        {source && p && (
          <div className="caption">
            {source.name} · Re {re ?? '—'} · {Math.round(p.grid.voxel * 1000)} mm
            {windAngle !== 0 ? ` · yaw ${windAngle > 0 ? '+' : ''}${windAngle}°` : ''}
          </div>
        )}
        {!source && !glError && (
          <div className="empty">
            <p className="empty-title">Select a model</p>
            <p className="empty-note">Catalog or STL / OBJ / GLB</p>
          </div>
        )}
        {glError && (
          <div className="empty" role="alert">
            <p className="empty-title">Viewer unavailable</p>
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
            <div className="legend-title">{field === 'pressure' ? 'Pressure (Cp)' : field === 'speed' ? 'Speed (u/u∞)' : 'Vorticity |∇×u|'}</div>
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
