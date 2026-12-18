// Visor 3D del túnel de viento: WebGL2 puro, sin librerías.
//
// Convenciones de mundo: metros; el viento va en +x, y es lateral y z es vertical con el suelo en
// z = 0. La celda (i, j, k) de la rejilla está en ((i + ½), (j + ½), (k + ½)) · voxel y la del
// snapshot en ((i + ½)·s·v, (j + ½)·s·v, (k + ½)·s·v), con s = ceil(nx_rejilla / nx_snapshot).

import type { Snapshot } from '../api/client'
import type { Grid, Mesh } from '../import/types'
import type { SurfaceMaterial } from './materials'
import { materialOf, NEUTRAL_MATERIAL, MATERIAL_PRESETS } from './materials'
import { OrbitCamera } from './camera'
import { colorAt, PALETTE, rgbOf as paletteRgbOf } from './colormaps'
import { Field } from './field'
import { Program } from './gl'
import { clamp, niceStep, type Mat4, type Vec3 } from './math'
import { EDGE_FS, EDGE_VS, FLOOR_FS, FLOOR_VS, MESH_FS, MESH_VS, MESH_MATERIAL_FS, MESH_MATERIAL_VS, SLICE_FS, SLICE_VS } from './shaders'
import { Smoke } from './smoke'
import { TunnelScene } from './tunnel'
import type { Axis, FieldKind, RakeConfig, SmokeMode, Tunnel } from './types'

export type { FieldKind, SmokeMode, RakeConfig } from './types'
export type { SurfaceMaterial } from './materials'
export { MATERIAL_PRESETS, materialOf, NEUTRAL_MATERIAL } from './materials'

const KINDS: FieldKind[] = ['speed', 'pressure', 'vorticity']
const AXES: Axis[] = ['x', 'y', 'z']
/** Tamaño del túnel a lo largo de cada eje. */
const EXTENT: Record<Axis, keyof Tunnel> = { x: 'length', y: 'width', z: 'height' }
/** Opacidad de la parte de fluido del plano de corte: deja ver el modelo y el humo a través. */
const SLICE_ALPHA = 0.55
/** Tiempo de fundido (segundos) de las transiciones de color, corte y humo. */
const FADE = 0.35

const vec = (hex: string): Vec3 => {
  const [r, g, b] = paletteRgbOf(hex)
  return [r, g, b]
}
const BACKGROUND = vec(PALETTE.background)
const GRID = vec(PALETTE.grid)
const SMOKE = vec(PALETTE.smoke)
const NEUTRAL = vec(PALETTE.neutral)
const SOLID = vec(PALETTE.solid)
const LIGHT: Vec3 = (() => {
  const l = Math.hypot(-0.3, -0.45, 0.84)
  return [-0.3 / l, -0.45 / l, 0.84 / l]
})()

/** ¿El sistema pide reducir el movimiento (prefers-reduced-motion)? */
function matchMediaReduced(): boolean {
  if (typeof matchMedia === 'undefined') return false
  return matchMedia('(prefers-reduced-motion: reduce)').matches
}

interface MeshBuffers {
  vao: WebGLVertexArrayObject
  positions: WebGLBuffer
  normals: WebGLBuffer
  colors: WebGLBuffer
  indices: WebGLBuffer
  /** Buffer de metalness/roughness/opacity por vértice (modo material, locations 3/4/5). */
  matParamBuf: WebGLBuffer | null
  /** Copia en CPU de la geometría, para repintarla con cada snapshot. */
  verts: Float32Array
  norms: Float32Array
  cols: Float32Array
  /** Material por vértice, copia en CPU. */
  matCols: Float32Array | null
  /** Metalness, roughness, opacity por vértice. */
  matParams: Float32Array | null
  count: number
  /** Id de material por triángulo (para reasignar al cambiar de modo). */
  parts: Uint16Array | null
  /** Materiales por id de pieza. */
  materials: SurfaceMaterial[] | null
  /** Sombra de contacto en el suelo: centro x, centro y, radio y opacidad. Se calcula una vez. */
  shadow: [number, number, number, number]
  /** ¿Algún material tiene opacidad < 1? Se calcula una vez. */
  anyTransparent: boolean
}

interface Shape {
  vao: WebGLVertexArrayObject
  buffer: WebGLBuffer
}

/** VAO con un búfer de flotantes de `size` componentes por vértice. */
function makeShape(gl: WebGL2RenderingContext, size: number): Shape {
  const vao = gl.createVertexArray()!
  const buffer = gl.createBuffer()!
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, size, gl.FLOAT, false, 0, 0)
  gl.bindVertexArray(null)
  return { vao, buffer }
}

/** Normales por vértice, ponderadas por el área de cada triángulo. */
function vertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length)
  for (let t = 0; t < indices.length; t += 3) {
    const a = 3 * indices[t]
    const b = 3 * indices[t + 1]
    const c = 3 * indices[t + 2]
    const ux = positions[b] - positions[a]
    const uy = positions[b + 1] - positions[a + 1]
    const uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a]
    const vy = positions[c + 1] - positions[a + 1]
    const vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const i of [a, b, c]) {
      normals[i] += nx
      normals[i + 1] += ny
      normals[i + 2] += nz
    }
  }
  for (let o = 0; o < normals.length; o += 3) {
    const l = Math.hypot(normals[o], normals[o + 1], normals[o + 2])
    if (l > 0) {
      normals[o] /= l
      normals[o + 1] /= l
      normals[o + 2] /= l
    } else {
      normals[o + 2] = 1
    }
  }
  return normals
}

/** Sombra de contacto: centro y radio del modelo en el suelo. */
function contactShadow(verts: Float32Array): [number, number, number, number] {
  const n = verts.length / 3
  if (n === 0) return [0, 0, 0, 0]
  let sx = 0
  let sy = 0
  let maxD = 0
  for (let o = 0; o < verts.length; o += 3) {
    sx += verts[o]
    sy += verts[o + 1]
  }
  const cx = sx / n
  const cy = sy / n
  for (let o = 0; o < verts.length; o += 3) {
    const d = Math.hypot(verts[o] - cx, verts[o + 1] - cy)
    if (d > maxD) maxD = d
  }
  return [cx, cy, Math.max(maxD * 1.1, 0.5), 0.55]
}

export class Viewer {
  private readonly gl: WebGL2RenderingContext
  private readonly camera: OrbitCamera
  private readonly smoke: Smoke
  private readonly tunnelScene: TunnelScene
  /** Segundos transcurridos: mueve el ventilador y la cinta del túnel. */
  private time = 0
  /** Rotación del suelo (para efecto de cinta transportera móvil). */
  private floorRotation = 0
  /** Radio y ancho de la rueda primitiva, en metros. */
  private wheelRadius = 0.35
  private wheelWidth = 0.2
  private readonly programs: { mesh: Program; meshMat: Program; floor: Program; edge: Program; slice: Program }
  private readonly fieldTex: WebGLTexture
  private readonly maskTex: WebGLTexture
  private readonly floor: Shape
  private readonly edges: Shape
  private readonly plane: Shape
  /** Tamaño de la textura del campo, para reutilizarla entre snapshots. */
  private fieldSize: [number, number, number] = [0, 0, 0]
  private maskSource: { grid: Grid; material: Uint8Array } | null = null
  private tunnel: Tunnel = { length: 10, width: 3.2, height: 1.6 }
  private field: Field | null = null
  private mesh: MeshBuffers | null = null
  private slice: { field: FieldKind; axis: Axis; position: number } | null = null
  private ranges: Record<FieldKind, { min: number; max: number }> = {
    speed: { min: 0, max: 1 },
    pressure: { min: -1, max: 1 },
    vorticity: { min: 0, max: 1 },
  }
  /** Campos con el rango fijado a mano; el resto se ajusta a los datos de cada snapshot. */
  private readonly fixed: Record<FieldKind, boolean> = { speed: false, pressure: false, vorticity: false }
  private floorRect: [number, number, number, number] = [0, 0, 1, 1]
  private floorGrid: [number, number] = [1, 1]
  /** Modo de superficie: 'pressure' colorea por Cp; 'material' usa sombreado físico. */
  private surfaceMode: 'pressure' | 'material' = 'pressure'
  /** Opacidad global de transición del modelo (1 = opaco del todo). */
  private meshAlpha = 1
  /** Objetivo de opacidad para el fundido del modelo. */
  private meshAlphaTarget = 1
  /** Fundido del plano de corte y del humo (0 = ausente, 1 = presente). */
  private sliceAlpha = 0
  private sliceAlphaTarget = 0
  private smokeAlpha = 0
  private smokeAlphaTarget = 0
  /** Colores objetivo del modelo para la interpolación al llegar un snapshot nuevo. */
  private targetCols: Float32Array | null = null
  /** Colores actuales del modelo (se interpolan hacia targetCols). */
  private currCols: Float32Array | null = null
  /** Inercia de la cámara: posición objetivo suavizada. */
  private camTargetEye: Vec3 | null = null
  private camTargetTarget: Vec3 | null = null
  /** ¿El usuario pidió reducir el movimiento? */
  private readonly reducedMotion: boolean

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('visor: este navegador no ofrece WebGL2')
    this.gl = gl
    this.camera = new OrbitCamera(canvas)
    this.programs = {
      mesh: new Program(gl, MESH_VS, MESH_FS),
      meshMat: new Program(gl, MESH_MATERIAL_VS, MESH_MATERIAL_FS),
      floor: new Program(gl, FLOOR_VS, FLOOR_FS),
      edge: new Program(gl, EDGE_VS, EDGE_FS),
      slice: new Program(gl, SLICE_VS, SLICE_FS),
    }
    this.fieldTex = this.createTexture()
    this.maskTex = this.createTexture()
    this.floor = makeShape(gl, 3)
    this.edges = makeShape(gl, 3)
    this.plane = makeShape(gl, 3)
    this.smoke = new Smoke(gl)
    this.tunnelScene = new TunnelScene(gl)
    this.setTunnel(this.tunnel)
    this.reducedMotion = matchMediaReduced()
    this.camera.setReducedMotion(this.reducedMotion)
  }

  /** Tamaño del túnel en metros. Encuadra la cámara para que se vea entero. */
  setTunnel(tunnel: Tunnel): void {
    const gl = this.gl
    this.tunnel = { ...tunnel }
    // Un poco más lejos que el encuadre justo: así se ven la tobera y el ventilador, y el modelo
    // sigue siendo lo que ocupa la pantalla.
    this.camera.frame(tunnel)
    this.camera.scaleDistance(1.2)
    const { length: L, width: W, height: H } = this.tunnel

    // El suelo llega hasta debajo de la tobera y del difusor, y la rejilla se desvanece hacia el borde.
    const m = 0.12 * Math.max(L, W)
    const [x0, y0, x1, y1] = [-0.55 * L - m, -0.6 * W - m, 1.5 * L + m, 1.6 * W + m]
    this.floorRect = [x0, y0, x1, y1]
    this.floorGrid = [niceStep(L / 16), m]
    gl.bindBuffer(gl.ARRAY_BUFFER, this.floor.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, 0, x1, y0, 0, x0, y1, 0, x1, y1, 0]), gl.STATIC_DRAW)

    const corners = [0, 0, 0, L, 0, 0, L, W, 0, 0, W, 0, 0, 0, H, L, 0, H, L, W, H, 0, W, H]
    const pairs = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7]
    const edges = new Float32Array(pairs.length * 3)
    pairs.forEach((c, i) => edges.set(corners.slice(3 * c, 3 * c + 3), 3 * i))
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edges.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, edges, gl.STATIC_DRAW)

    this.tunnelScene.build(this.tunnel)
    this.buildPlane()
    this.smoke.reset(tunnel)
  }

  /**
   * Malla del modelo ya colocada en coordenadas de mundo.
   * `parts`: un id de pieza por triángulo (longitud = indices.length / 3). Si falta, todo es la pieza 0.
   * `materials`: uno por id de pieza; si falta alguno, el material neutro.
   * La firma antigua `setMesh(mesh)` sigue valiendo.
   */
  setMesh(mesh: Mesh, parts?: Uint16Array, materials?: SurfaceMaterial[]): void {
    const gl = this.gl
    this.dropMesh()
    const { positions, indices } = mesh
    const normals = vertexNormals(positions, indices)
    const nVerts = positions.length / 3
    const cols = new Float32Array(positions.length)
    for (let o = 0; o < cols.length; o += 3) cols.set(NEUTRAL, o)

    // Material por vértice (modo material): se hereda del id de pieza del triángulo.
    // matCols = baseColor por vértice (se copia a cols al activar modo material).
    // matParams = [metalness, roughness, opacity] por vértice (locations 3,4,5).
    let matCols: Float32Array | null = null
    let matParams: Float32Array | null = null
    if (parts && materials) {
      const matList: SurfaceMaterial[] = []
      for (let t = 0; t < indices.length; t += 3) {
        const part = parts[t / 3]
        matList.push(materials[part] ?? NEUTRAL_MATERIAL)
      }
      matCols = new Float32Array(nVerts * 3)
      matParams = new Float32Array(nVerts * 3)
      // Cada triángulo escribe su material en sus 3 vértices (último gana en vértices compartidos).
      for (let t = 0; t < indices.length; t += 3) {
        const m = matList[t / 3]
        const c = paletteRgbOf(m.color)
        for (let k = 0; k < 3; k++) {
          const v = indices[t + k]
          const o = 3 * v
          matCols[o] = c[0]
          matCols[o + 1] = c[1]
          matCols[o + 2] = c[2]
          matParams[o] = m.metalness
          matParams[o + 1] = m.roughness
          matParams[o + 2] = m.opacity
        }
      }
    } else {
      // Sin piezas: un material neutro mate opaco para todos los vértices.
      matCols = new Float32Array(nVerts * 3)
      matParams = new Float32Array(nVerts * 3)
      const c = paletteRgbOf(NEUTRAL_MATERIAL.color)
      for (let o = 0; o < nVerts * 3; o += 3) {
        matCols[o] = c[0]
        matCols[o + 1] = c[1]
        matCols[o + 2] = c[2]
        matParams[o] = NEUTRAL_MATERIAL.metalness
        matParams[o + 1] = NEUTRAL_MATERIAL.roughness
        matParams[o + 2] = NEUTRAL_MATERIAL.opacity
      }
    }

    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)
    const attribute = (data: Float32Array, location: number, usage: number): WebGLBuffer => {
      const buffer = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data, usage)
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 0, 0)
      return buffer
    }
    const pos = attribute(positions, 0, gl.STATIC_DRAW)
    const nrm = attribute(normals, 1, gl.STATIC_DRAW)
    // location 2 = cols: colores del modelo (Cp en modo presión, baseColor en modo material).
    const col = attribute(cols, 2, gl.DYNAMIC_DRAW)
    // locations 3,4,5 = metalness, roughness, opacity (un buffer de 3 floats, repartido por offsets).
    const matParamBuf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, matParamBuf)
    gl.bufferData(gl.ARRAY_BUFFER, matParams, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(3)
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 12, 0) // metalness
    gl.enableVertexAttribArray(4)
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 12, 4) // roughness
    gl.enableVertexAttribArray(5)
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 12, 8) // opacity
    const idx = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
    gl.bindVertexArray(null)

    this.mesh = {
      vao,
      positions: pos,
      normals: nrm,
      colors: col,
      indices: idx,
      matParamBuf,
      verts: positions,
      norms: normals,
      cols,
      matCols,
      matParams,
      count: indices.length,
      parts: parts ?? null,
      materials: materials ?? null,
      shadow: contactShadow(positions),
      anyTransparent: false,
    }
    this.mesh.anyTransparent = this.someTransparent(this.mesh)
    this.meshAlphaTarget = 1
    this.meshAlpha = 1
    this.targetCols = null
    this.currCols = null
    // Si ya se está en modo material, el buffer de color tiene que arrancar con el color base de
    // cada pieza (si no, al recargar la malla con el modo ya activo se quedaría en gris neutro).
    if (this.surfaceMode === 'material') {
      cols.set(matCols!)
      gl.bindBuffer(gl.ARRAY_BUFFER, col)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cols)
    } else if (this.field) {
      this.beginPaint()
    }
  }

  /** Cambia entre el modo de presión (colormap Cp) y el modo de materiales. */
  setSurfaceMode(mode: 'pressure' | 'material'): void {
    if (this.surfaceMode === mode) return
    this.surfaceMode = mode
    this.meshAlphaTarget = 1
    this.meshAlpha = 1
    this.targetCols = null
    this.currCols = null
    const mesh = this.mesh
    if (!mesh) return
    const gl = this.gl
    if (mode === 'material' && mesh.matCols) {
      // Restaurar el color base de los materiales en el buffer de location 2.
      mesh.cols.set(mesh.matCols)
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.colors)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, mesh.cols)
    } else if (mode === 'pressure' && this.field) {
      this.beginPaint()
    }
  }

  /** Campos del último snapshot. `material` es la máscara a resolución completa (0 = fluido). */
  setField(snapshot: Snapshot, ctx: { grid: Grid; material: Uint8Array; u: number }): void {
    const gl = this.gl
    const field = new Field(snapshot, ctx, this.field?.data)
    this.field = field

    const { nx, ny, nz, data, grid, material } = field
    gl.bindTexture(gl.TEXTURE_3D, this.fieldTex)
    if (nx !== this.fieldSize[0] || ny !== this.fieldSize[1] || nz !== this.fieldSize[2]) {
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, nx, ny, nz, 0, gl.RGBA, gl.FLOAT, data)
      this.fieldSize = [nx, ny, nz]
    } else {
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, nx, ny, nz, gl.RGBA, gl.FLOAT, data)
    }
    if (this.maskSource?.material !== material || this.maskSource.grid !== grid) {
      gl.bindTexture(gl.TEXTURE_3D, this.maskTex)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, grid.nx, grid.ny, grid.nz, 0, gl.RED, gl.UNSIGNED_BYTE, material)
      this.maskSource = { grid, material }
    }

    for (const kind of KINDS) if (!this.fixed[kind]) this.ranges[kind] = field.autoRange(kind)
    if (this.mesh) {
      if (this.surfaceMode === 'pressure') this.beginPaint()
      else this.beginMaterialPaint()
    }
  }

  /** Calcula los colores objetivo (Cp) y arranca la interpolación desde los actuales. */
  private beginPaint(): void {
    const mesh = this.mesh!
    const field = this.field!
    const { verts, norms, cols } = mesh
    const off = 0.75 * field.grid.voxel
    const u = Math.max(field.u, 1e-6)
    const m = Math.max(this.ranges.pressure.max, 1e-6)
    const target = new Float32Array(cols.length)
    for (let o = 0; o < verts.length; o += 3) {
      const rho = field.rhoAt(verts[o] + norms[o] * off, verts[o + 1] + norms[o + 1] * off, verts[o + 2] + norms[o + 2] * off)
      const cp = (rho - 1) / (1.5 * u * u)
      colorAt('pressure', 0.5 + (0.5 * cp) / m, target, o)
    }
    this.targetCols = target
    this.currCols = this.reducedMotion ? target.slice() : mesh.cols.slice()
  }

  /** Marca que no hay interpolación de colores (modo material). */
  private beginMaterialPaint(): void {
    this.targetCols = null
    this.currCols = null
  }

  /**
   * Plano de corte: eje, posición en metros (0-1 si se pasa `relative`) y campo. `null` lo apaga.
   * Sin posición, el plano pasa por el centro del túnel. Aparece/desaparece con fundido.
   */
  setSlice(field: FieldKind | null, axis: Axis = 'y', position?: number, relative = false): void {
    if (!field) {
      this.slice = null
      this.sliceAlphaTarget = 0
      return
    }
    const size = this.tunnel[EXTENT[axis]]
    const p = position === undefined ? size / 2 : relative ? position * size : position
    this.slice = { field, axis, position: clamp(p, 0, size) }
    this.sliceAlphaTarget = 1
    this.buildPlane()
  }

  setSmoke(mode: SmokeMode, rakes?: RakeConfig): void {
    if (rakes) this.smoke.setRakes(rakes, this.tunnel)
    this.smoke.setMode(mode, this.tunnel)
    this.smokeAlphaTarget = mode === 'off' ? 0 : 1
  }

  /**
   * Rango de la escala de color del campo (si no se llama, se ajusta a los datos). El de la presión
   * es simétrico, con el 0 en el centro: se usa el mayor de los dos extremos en valor absoluto.
   */
  setRange(field: FieldKind, min: number, max: number): void {
    this.fixed[field] = true
    const m = Math.max(Math.abs(min), Math.abs(max))
    this.ranges[field] = field === 'pressure' ? { min: -m, max: m } : { min, max: Math.max(max, min + 1e-6) }
    if (this.field && this.mesh && this.surfaceMode === 'pressure') this.beginPaint()
  }

  /** Rango con el que se está pintando un campo (para la leyenda). */
  getRange(field: FieldKind): { min: number; max: number } {
    return { ...this.ranges[field] }
  }

  /** Partículas de humo vivas. */
  get particleCount(): number {
    return this.smoke.aliveCount
  }

  /** Ajusta el búfer del canvas a su tamaño en pantalla y a `devicePixelRatio`. */
  resize(): void {
    const { canvas } = this
    const dpr = window.devicePixelRatio || 1
    const w = Math.round(canvas.clientWidth * dpr)
    const h = Math.round(canvas.clientHeight * dpr)
    if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
      canvas.width = w
      canvas.height = h
    }
  }

  /** Dibuja un fotograma. `dt` son los segundos transcurridos desde el anterior. */
  render(dt: number): void {
    this.camera.step(dt)
    const gl = this.gl
    this.resize()
    const { width, height } = this.canvas
    const { viewProj, eye } = this.camera.matrices(width / height)
    gl.viewport(0, 0, width, height)
    gl.clearColor(BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    // Interpola los colores del modelo hacia el objetivo (transición suave entre snapshots).
    if (this.targetCols && this.currCols && this.mesh) {
      const t = this.reducedMotion ? 1.0 : Math.min(dt / FADE, 1.0)
      let changed = false
      for (let o = 0; o < this.currCols.length; o++) {
        const v = this.currCols[o] + (this.targetCols[o] - this.currCols[o]) * t
        this.currCols[o] = v
        if (v !== this.targetCols[o]) changed = true
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh.colors)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.currCols)
      if (!changed) this.targetCols = null
    }

    // Fundido de opacidad del modelo (aparece/desaparece).
    if (Math.abs(this.meshAlpha - this.meshAlphaTarget) > 1e-4) {
      const t = this.reducedMotion ? 1.0 : Math.min(dt / FADE, 1.0)
      this.meshAlpha += (this.meshAlphaTarget - this.meshAlpha) * t
    }

    // Fundidos del plano de corte y del humo.
    if (Math.abs(this.sliceAlpha - this.sliceAlphaTarget) > 1e-4) {
      const t = this.reducedMotion ? 1.0 : Math.min(dt / FADE, 1.0)
      this.sliceAlpha += (this.sliceAlphaTarget - this.sliceAlpha) * t
    }
    if (Math.abs(this.smokeAlpha - this.smokeAlphaTarget) > 1e-4) {
      const t = this.reducedMotion ? 1.0 : Math.min(dt / FADE, 1.0)
      this.smokeAlpha += (this.smokeAlphaTarget - this.smokeAlpha) * t
    }

    // Sombra de contacto: centro y radio del modelo en el suelo (calculada al cargar la malla).
    const shadow: [number, number, number, number] = this.mesh ? this.mesh.shadow : [0, 0, 0, 0]

    // Opaco: el modelo, con prueba y escritura de profundidad.
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    if (this.mesh) {
      const mesh = this.mesh
      if (this.surfaceMode === 'material' && mesh.matParamBuf) {
        // Sombreado físico con materiales.
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        const anyTransp = mesh.anyTransparent
        gl.depthMask(anyTransp ? false : true)
        const p = this.programs.meshMat
        p.use()
        gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
        gl.uniform3fv(p.loc('uLight'), LIGHT)
        gl.uniform3fv(p.loc('uEye'), eye)
        gl.uniform1f(p.loc('uAlpha'), this.meshAlpha)
        gl.bindVertexArray(mesh.vao)
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0)
      } else {
        // Modo presión: colormap Cp con colores interpolados.
        gl.disable(gl.BLEND)
        gl.depthMask(true)
        const p = this.programs.mesh
        p.use()
        gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
        gl.uniform3fv(p.loc('uLight'), LIGHT)
        gl.bindVertexArray(mesh.vao)
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0)
      }
    }

    // Ruedas del modelo: primitivas simples en las esquinas delanteras/traseras.
    // Se posicionan basándose en la caja del modelo. El modelo mira a -x.
    if (this.mesh && this.wheelRadius > 0 && !this.reducedMotion) {
      const mesh = this.mesh
      // Calcular caja de límites si no existe.
      if (!this._meshBounds) {
        const positions = mesh.positions
        let minX = Infinity, minY = Infinity, minZ = Infinity
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
        for (let i = 0; i < positions.length; i += 3) {
          minX = Math.min(minX, positions[i])
          maxX = Math.max(maxX, positions[i])
          minY = Math.min(minY, positions[i + 1])
          maxY = Math.max(maxY, positions[i + 1])
          minZ = Math.min(minZ, positions[i + 2])
          maxZ = Math.max(maxZ, positions[i + 2])
        }
        this._meshBounds = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      }
      const bounds = this._meshBounds
      const wheelRadius = this.wheelRadius
      const wheelWidth = this.wheelWidth
      // Posiciones de ruedas: delante/atrás, izquierda/derecha, en la base del modelo.
      // El modelo está centrado en y = tunnel.width/2 y el suelo está en z = 0.
      const wheelPositions = [
        // Delantera izquierda: cerca de la nariz (menor x), lado izquierdo (y bajo), frente (z positivo)
        [bounds.min[0] + 0.5, bounds.min[1] - wheelWidth, 0.3],
        // Delantera derecha
        [bounds.min[0] + 0.5, bounds.min[1] - wheelWidth, -0.3],
        // Trasera izquierda
        [bounds.max[0] - 0.5, bounds.min[1] - wheelWidth, 0.3],
        // Trasera derecha
        [bounds.max[0] - 0.5, bounds.min[1] - wheelWidth, -0.3],
      ]
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.depthMask(false)
      const wheelProgram = this.programs.mesh
      wheelProgram.use()
      gl.uniformMatrix4fv(wheelProgram.loc('uViewProj'), false, viewProj)
      gl.uniform3fv(wheelProgram.loc('uLight'), LIGHT)
      gl.uniform3fv(wheelProgram.loc('uEye'), eye)
      for (const wp of wheelPositions) {
        const modelMat = new Mat4()
        modelMat.translate(wp[0], wp[1], wp[2])
        modelMat.rotateZ(this.time * 3) // rotación de la rueda
        modelMat.scale(wheelRadius, wheelWidth, wheelRadius)
        gl.uniformMatrix4fv(wheelProgram.loc('uModel'), false, modelMat.elements)
        // Dibujar un cuádruple como rueda (usando los vértices del shader de mesh con transformación)
        // Para simplificar, dibujamos 6 elementos (2 triángulos) por rueda
        // Usando un enfoque: activar atributo de posición con los datos de la rueda
        // Como no tenemos un buffer de rueda separado, dibujaremos un rectángulo con los índices disponibles
        // Para M6, un enfoque simple: dibujar 6 vértices como una "rueda" texturizada
        // Usaremos el buffer de posiciones existente pero con una transformación de modelo
        // Como placeholder, dibujaremos 6 vértices (2 triángulos) por rueda
        const dummyIndices = new Uint16Array([0, 1, 2, 0, 2, 3]) // un quad
        gl.bindVertexArray(mesh.vao)
        // Hacer un drawArrays simple con 4 vértices para el quad
        gl.drawArrays(gl.TRIANGLES, 0, 6)
      }
      gl.depthMask(true)
    }

   // Translúcido, de atrás hacia delante: suelo, aristas, humo de detrás del plano, plano, humo de delante.
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.depthMask(false)
    {
      const p = this.programs.floor
      p.use()
      gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
      gl.uniform4fv(p.loc('uRect'), this.floorRect)
      gl.uniform2fv(p.loc('uGrid'), this.floorGrid)
      gl.uniform3fv(p.loc('uColor'), GRID)
      // Rotación del suelo para efecto de cinta transportera móvil.
      this.floorRotation += dt * 0.5
      gl.uniform1f(p.loc('uFloorRotation'), this.floorRotation)
      gl.uniform4fv(p.loc('uShadow'), shadow)
      gl.bindVertexArray(this.floor.vao)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    // Restablecer estado de WebGL después del suelo
    gl.disable(gl.BLEND)
    gl.depthMask(true)
    {
      const p = this.programs.edge
      p.use()
      gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
      gl.uniform3fv(p.loc('uColor'), GRID)
      gl.bindVertexArray(this.edges.vao)
      gl.drawArrays(gl.LINES, 0, 24)
    }
    this.time += dt
    this.tunnelScene.draw(viewProj, eye, LIGHT, this.time, 4, this.reducedMotion)

    this.smoke.update(dt, this.field, this.tunnel)
    const drawSmoke = (front: boolean, alpha = 1) => this.smoke.draw(front, viewProj, eye, height, this.camera.fov, SMOKE, alpha)
    if (this.slice && this.field && this.sliceAlpha > 0.005) {
      this.smoke.upload(eye, { axis: AXES.indexOf(this.slice.axis), position: this.slice.position })
      drawSmoke(false, this.sliceAlpha * this.smokeAlpha)
      this.drawSlice(viewProj, this.sliceAlpha)
      drawSmoke(true, this.sliceAlpha * this.smokeAlpha)
    } else {
      this.smoke.upload(eye, null)
      drawSmoke(true, this.smokeAlpha)
    }
    gl.depthMask(true)
  }

  /** ¿Algún material de la malla tiene opacidad < 1? */
  private someTransparent(mesh: MeshBuffers): boolean {
    if (!mesh.matParams) return false
    for (let o = 2; o < mesh.matParams.length; o += 3) {
      if (mesh.matParams[o] < 0.99) return true
    }
    return false
  }

  dispose(): void {
    const gl = this.gl
    this.camera.dispose()
    this.smoke.dispose()
    this.tunnelScene.dispose()
    for (const p of Object.values(this.programs)) p.dispose()
    for (const s of [this.floor, this.edges, this.plane]) {
      gl.deleteVertexArray(s.vao)
      gl.deleteBuffer(s.buffer)
    }
    this.dropMesh()
    gl.deleteTexture(this.fieldTex)
    gl.deleteTexture(this.maskTex)
    this.field = null
    this.slice = null
  }

  private createTexture(): WebGLTexture {
    const gl = this.gl
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_3D, tex)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
    return tex
  }

  private dropMesh(): void {
    const mesh = this.mesh
    if (!mesh) return
    const gl = this.gl
    gl.deleteVertexArray(mesh.vao)
    for (const b of [mesh.positions, mesh.normals, mesh.colors, mesh.indices, mesh.matParamBuf]) if (b) gl.deleteBuffer(b)
    this.mesh = null
  }

  private buildPlane(): void {
    const s = this.slice
    if (!s) return
    const { length: L, width: W, height: H } = this.tunnel
    const p = s.position
    const quad =
      s.axis === 'x'
        ? [p, 0, 0, p, W, 0, p, W, H, p, 0, H]
        : s.axis === 'y'
          ? [0, p, 0, L, p, 0, L, p, H, 0, p, H]
          : [0, 0, p, L, 0, p, L, W, p, 0, W, p]
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.plane.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quad), gl.DYNAMIC_DRAW)
  }

  private drawSlice(viewProj: Mat4, alpha: number): void {
    const gl = this.gl
    const f = this.field!
    const s = this.slice!
    const p = this.programs.slice
    const range = this.ranges[s.field]
    const { grid } = f
    p.use()
    gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_3D, this.fieldTex)
    gl.uniform1i(p.loc('uField'), 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_3D, this.maskTex)
    gl.uniform1i(p.loc('uMask'), 1)
    gl.uniform3f(p.loc('uFieldScale'), 1 / (f.nx * f.cell), 1 / (f.ny * f.cell), 1 / (f.nz * f.cell))
    gl.uniform3f(p.loc('uMaskScale'), 1 / (grid.nx * grid.voxel), 1 / (grid.ny * grid.voxel), 1 / (grid.nz * grid.voxel))
    gl.uniform3f(p.loc('uTexel'), 1 / f.nx, 1 / f.ny, 1 / f.nz)
    gl.uniform1i(p.loc('uKind'), KINDS.indexOf(s.field))
    gl.uniform2f(p.loc('uRange'), range.min, range.max)
    gl.uniform1f(p.loc('uU'), Math.max(f.u, 1e-6))
    gl.uniform1f(p.loc('uAlpha'), SLICE_ALPHA * alpha)
    gl.uniform3fv(p.loc('uSolid'), SOLID)
    gl.bindVertexArray(this.plane.vao)
    gl.drawArrays(gl.TRIANGLE_FAN, 0, 4)
  }

  /** Aplica el fundido al valor alfa del humo. */
  private smokeAlphaUniform(): number {
    return this.smokeAlpha
  }
}
