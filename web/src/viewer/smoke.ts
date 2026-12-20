// Humo: partículas arrastradas por el campo de velocidades y pintadas como estelas cortas.

import type { Field } from './field'
import { Program } from './gl'
import { clamp, type Mat4, type Vec3 } from './math'
import { SMOKE_FS, SMOKE_VS } from './shaders'
import { MAX_RAKE_COLUMNS, MAX_RAKE_LINES, type RakeConfig, type SmokeMode, type Tunnel } from './types'

/** Partículas del sistema. */
const COUNT = 48000
/** Paso de simulación en modo volumen, en segundos. */
const STEP = 1 / 60
/** Segundos que tarda el flujo libre en recorrer el túnel: fija la velocidad a la que se ve el humo. */
const FLOW_THROUGH = 4
/** Las partículas del modo peine viven 1,5 tiempos de paso del flujo. */
const RAKE_LIFETIME = 1.5 * FLOW_THROUGH
/** Pasos que cubre una estela en modo volumen. */
const TRAIL = 6
/** Hasta 15 columnas × 128 rayos. */
const MAX_NOZZLES = MAX_RAKE_COLUMNS * MAX_RAKE_LINES
/** Ancho mínimo en píxeles de una estela, para que no parpadee al alejarse. */
const MIN_PIXELS = 1.6
/** Estelas a menos de esta distancia del plano de corte se pintan delante de él. */
const NEAR_PLANE = 0.02
/** Flotantes por partícula en la GPU: cola (3), cabeza (3) y edad (1). */
const STRIDE = 7

/** Plano de corte: eje (0 = x, 1 = y, 2 = z) y posición en metros. */
export interface Plane {
  axis: number
  position: number
}

interface Batch {
  vao: WebGLVertexArrayObject
  buffer: WebGLBuffer
  data: Float32Array
  count: number
}

export class Smoke {
  /** Posición al final del último paso. */
  private readonly cur = new Float32Array(COUNT * 3)
  /** Posición cuando se sembró la siguiente partícula de su tobera. */
  private readonly tail = new Float32Array(COUNT * 3)
  /** Velocidad en m/s en el último paso. */
  private readonly vel = new Float32Array(COUNT * 3)
  private readonly age = new Float32Array(COUNT)
  private readonly life = new Float32Array(COUNT)
  private readonly alive = new Uint8Array(COUNT)
  /** Última partícula emitida por cada tobera (un anillo por tobera). */
  private readonly ring = new Int32Array(MAX_NOZZLES)
  /** Configuración de los peines de toberas. */
  private rakes: RakeConfig = { columns: 1, lines: 48, offset: 0.5, height: 1 }
  private tunnel: Tunnel = { length: 1, width: 1, height: 1 }
  /** Posición de cada tobera; las de una misma columna van seguidas. */
  private readonly nozzleY = new Float32Array(MAX_NOZZLES)
  private readonly nozzleZ = new Float32Array(MAX_NOZZLES)
  private readonly corner: WebGLBuffer
  /** [0] = estelas detrás del plano de corte, [1] = delante. */
  private readonly batches: [Batch, Batch]
  private readonly program: Program
  private mode: SmokeMode = 'off'
  private nozzles = 0
  private per = 0
  private step = STEP
  /** Tiempo simulado que aún no se ha avanzado. */
  private acc = 0
  private ticks = 0
  private fresh = true

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = new Program(gl, SMOKE_VS, SMOKE_FS)
    this.corner = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corner)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW)
    const make = (): Batch => {
      const vao = gl.createVertexArray()!
      const buffer = gl.createBuffer()!
      const data = new Float32Array((COUNT + MAX_NOZZLES) * STRIDE)
      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corner)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW)
      for (let i = 0; i < 3; i++) {
        gl.enableVertexAttribArray(1 + i)
        gl.vertexAttribPointer(1 + i, i < 2 ? 3 : 1, gl.FLOAT, false, STRIDE * 4, i * 12)
        gl.vertexAttribDivisor(1 + i, 1)
      }
      return { vao, buffer, data, count: 0 }
    }
    this.batches = [make(), make()]
    gl.bindVertexArray(null)
  }

  setMode(mode: SmokeMode, tunnel: Tunnel): void {
    if (mode === this.mode) return
    this.mode = mode
    this.reset(tunnel)
  }

  /** Configura los peines de toberas (columnas, rayos por columna, posición lateral y altura) y vuelve a sembrar. */
  setRakes(cfg: RakeConfig, tunnel: Tunnel): void {
    this.rakes = {
      columns: clamp(Math.round(cfg.columns), 1, MAX_RAKE_COLUMNS),
      lines: clamp(Math.round(cfg.lines), 1, MAX_RAKE_LINES),
      offset: clamp(cfg.offset, 0, 1),
      height: clamp(cfg.height, 0.1, 1),
    }
    this.reset(tunnel)
  }

  /** Vacía el humo para que vuelva a sembrarse. */
  reset(tunnel: Tunnel): void {
    this.tunnel = tunnel
    this.alive.fill(0)
    this.acc = 0
    this.fresh = true
    // Peines: `columns` columnas verticales repartidas a lo ancho del túnel (separación W/6 hasta
    // 7 columnas; con más se estrecha para que quepan), cada una con `lines` toberas repartidas en
    // altura. En modo peine el paso se ajusta para que a cada tobera le dé para 1,5 tiempos de paso
    // del flujo: las líneas llegan al final y se apagan allí.
    const { columns, lines, offset, height } = this.rakes
    const rows = clamp(Math.round(lines), 1, MAX_RAKE_LINES)
    this.nozzles = columns * rows
    this.per = Math.floor(COUNT / this.nozzles)
    this.step = this.mode === 'rake' ? RAKE_LIFETIME / this.per : STEP
    this.ring.fill(this.per - 1)
    // Separación W/6 hasta 7 columnas; con más se estrecha para que el grupo quepa en el 96 % del ancho.
    const span = Math.min(tunnel.width * 0.96, (tunnel.width * (columns - 1)) / Math.max(6, columns - 1))
    const gap = columns > 1 ? span / (columns - 1) : 0
    const center = clamp(
      offset * tunnel.width,
      0.02 * tunnel.width + span / 2,
      0.98 * tunnel.width - span / 2,
    )
    const y0 = center - span / 2
    for (let c = 0; c < columns; c++) {
      const y = y0 + gap * c
      for (let r = 0; r < rows; r++) {
        const n = c * rows + r
        this.nozzleY[n] = y
        this.nozzleZ[n] = tunnel.height * (0.05 + ((height - 0.05) * (r + 0.5)) / rows)
      }
    }
  }

  /** Partículas vivas. */
  get aliveCount(): number {
    let n = 0
    for (let i = 0; i < COUNT; i++) n += this.alive[i]
    return n
  }

  /** Avanza las partículas. `dt` en segundos; sin campo no hay nada que mover. */
  update(dt: number, field: Field | null, tunnel: Tunnel): void {
    if (this.mode === 'off' || !field || !(dt > 0)) return
    // Metros por segundo por unidad de malla: el flujo libre recorre el túnel en FLOW_THROUGH segundos.
    const k = tunnel.length / (FLOW_THROUGH * Math.max(field.u, 1e-6))
    this.acc = Math.min(this.acc + dt, 0.1)
    while (this.acc >= this.step) {
      this.tick(field, tunnel, k)
      this.acc -= this.step
    }
  }

  private tick(field: Field, tunnel: Tunnel, k: number): void {
    const { cur, tail, vel, age, life, alive } = this
    const h = this.step
    // Cada estela va de donde estaba la partícula al sembrarse la siguiente hasta donde está ahora:
    // así las de una misma tobera empalman en una línea continua. En modo volumen la cola se
    // actualiza solo de vez en cuando (escalonada) para que las estelas sean más largas.
    this.ticks++
    for (let i = 0; i < COUNT; i++) {
      if (!alive[i] || (this.mode === 'volume' && (this.ticks + i) % TRAIL !== 0)) continue
      const o = 3 * i
      tail[o] = cur[o]
      tail[o + 1] = cur[o + 1]
      tail[o + 2] = cur[o + 2]
    }

    // Al arrancar en modo volumen se les da una edad al azar para que el túnel aparezca ya lleno.
    const prewarm = this.fresh && this.mode === 'volume'
    if (this.mode === 'rake') {
      for (let n = 0; n < this.nozzles; n++) {
        const slot = n * this.per + (this.ring[n] = (this.ring[n] + 1) % this.per)
        this.spawn(slot, this.nozzleY[n], this.nozzleZ[n], 0, this.per * h)
      }
    } else {
      for (let i = 0; i < COUNT; i++) {
        if (!alive[i]) this.spawn(i, Math.random() * tunnel.width, Math.random() * tunnel.height, prewarm ? Math.random() * FLOW_THROUGH : 0, RAKE_LIFETIME)
      }
    }

    for (let i = 0; i < COUNT; i++) {
      if (!alive[i]) continue
      const o = 3 * i
      field.velocityAt(cur[o], cur[o + 1], cur[o + 2], vel, o)
      const t = (h + (prewarm ? age[i] : 0)) * k
      const x = (cur[o] += vel[o] * t)
      const y = (cur[o + 1] += vel[o + 1] * t)
      const z = (cur[o + 2] += vel[o + 2] * t)
      vel[o] *= k
      vel[o + 1] *= k
      vel[o + 2] *= k
      age[i] += h
      const out = x < 0 || x > tunnel.length || y < 0 || y > tunnel.width || z < 0 || z > tunnel.height
      if (out || age[i] >= life[i] || field.solidAt(x, y, z)) alive[i] = 0
    }
    if (prewarm) tail.set(cur)
    this.fresh = false
  }

  /** Siembra una partícula en el plano de entrada. */
  private spawn(i: number, y: number, z: number, age: number, life: number): void {
    const o = 3 * i
    this.cur[o] = this.tail[o] = 0
    this.cur[o + 1] = this.tail[o + 1] = y
    this.cur[o + 2] = this.tail[o + 2] = z
    this.age[i] = age
    this.life[i] = life
    this.alive[i] = 1
  }

  /** Vuelca las estelas a la GPU: primero las que quedan detrás del plano de corte y luego las de delante. */
  upload(eye: Vec3, plane: Plane | null): void {
    const [back, front] = this.batches
    back.count = 0
    front.count = 0
    if (this.mode === 'off') return
    const { cur, tail, vel, alive, acc } = this
    const side = plane ? Math.sign(eye[plane.axis] - plane.position) || 1 : 0
    if (this.mode === 'rake') {
      // En modo peine cada estela arranca en la cabeza de la siguiente partícula de su tobera (la
      // emitida justo después): la línea queda continua aunque el flujo no sea estacionario.
      for (let n = 0; n < this.nozzles; n++) {
        let joined = false
        let px = 0
        let py = 0
        let pz = 0
        for (let k = 0; k < this.per; k++) {
          const i = n * this.per + ((this.ring[n] - k + this.per) % this.per)
          if (!alive[i]) {
            joined = false
            continue
          }
          const o = 3 * i
          const hx = cur[o] + vel[o] * acc
          const hy = cur[o + 1] + vel[o + 1] * acc
          const hz = cur[o + 2] + vel[o + 2] * acc
          if (joined) this.push(i, px, py, pz, hx, hy, hz, plane, side)
          else this.push(i, tail[o] + vel[o] * acc, tail[o + 1] + vel[o + 1] * acc, tail[o + 2] + vel[o + 2] * acc, hx, hy, hz, plane, side)
          px = hx
          py = hy
          pz = hz
          joined = true
        }
      }
    } else {
      for (let i = 0; i < COUNT; i++) {
        if (!alive[i]) continue
        const o = 3 * i
        this.push(i, tail[o] + vel[o] * acc, tail[o + 1] + vel[o + 1] * acc, tail[o + 2] + vel[o + 2] * acc, cur[o] + vel[o] * acc, cur[o + 1] + vel[o + 1] * acc, cur[o + 2] + vel[o + 2] * acc, plane, side)
      }
    }
    if (this.mode === 'rake') {
      // Una marca corta en cada tobera: el peine se ve aunque el humo aún no haya llegado.
      const d = 0.006 * this.tunnel.length
      const front = this.batches[1]
      const data = front.data
      for (let n = 0; n < this.nozzles; n++) {
        let w = STRIDE * front.count++
        data[w++] = -d
        data[w++] = this.nozzleY[n]
        data[w++] = this.nozzleZ[n]
        data[w++] = d
        data[w++] = this.nozzleY[n]
        data[w++] = this.nozzleZ[n]
        data[w] = 0.1
      }
    }
    const gl = this.gl
    for (const b of this.batches) {
      if (b.count === 0) continue
      gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.data, 0, STRIDE * b.count)
    }
  }

  /** Añade una estela al grupo de detrás o de delante del plano de corte. */
  private push(i: number, tx: number, ty: number, tz: number, hx: number, hy: number, hz: number, plane: Plane | null, side: number): void {
    const behind = plane !== null && ((hx + tx) * 0.5 - plane.position) * side < -NEAR_PLANE
    const batch = this.batches[behind ? 0 : 1]
    const d = batch.data
    let w = STRIDE * batch.count++
    d[w++] = tx
    d[w++] = ty
    d[w++] = tz
    d[w++] = hx
    d[w++] = hy
    d[w++] = hz
    d[w] = this.age[i] / this.life[i]
  }

  /** Dibuja uno de los dos grupos de estelas. `alpha` aplica un fundido global (0-1). */
  draw(front: boolean, viewProj: Mat4, eye: Vec3, viewportHeight: number, fov: number, color: Vec3, alpha = 1): void {
    const batch = this.batches[front ? 1 : 0]
    if (batch.count === 0) return
    const gl = this.gl
    const p = this.program
    const rake = this.mode === 'rake'
    p.use()
    gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
    gl.uniform3fv(p.loc('uEye'), eye)
    gl.uniform4f(
      p.loc('uWidth'),
      rake ? 0.016 : 0.03,
      MIN_PIXELS,
      (2 * Math.tan(fov / 2)) / viewportHeight,
      (rake ? 0.6 : 0.4) * alpha,
    )
    gl.uniform3fv(p.loc('uColor'), color)
    gl.bindVertexArray(batch.vao)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count)
  }

  dispose(): void {
    const gl = this.gl
    this.program.dispose()
    for (const b of this.batches) {
      gl.deleteVertexArray(b.vao)
      gl.deleteBuffer(b.buffer)
    }
    gl.deleteBuffer(this.corner)
  }
}
