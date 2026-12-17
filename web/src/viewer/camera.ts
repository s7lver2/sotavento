// Cámara orbital con z arriba: arrastrar orbita, la rueda hace zoom y el botón derecho o Mayús desplazan.
// Con el dedo: uno orbita y dos dedos hacen zoom.

import { clamp, lookAt, multiply, perspective, type Mat4, type Vec3 } from './math'
import type { Tunnel } from './types'

const MIN_ELEVATION = 0.02
const MAX_ELEVATION = Math.PI / 2 - 0.02
/** Radianes por píxel arrastrado. */
const ORBIT_SPEED = 0.005
/** Factor de zoom por unidad de desplazamiento de la rueda. */
const ZOOM_SPEED = 0.0012

export class OrbitCamera {
  /** Campo de visión vertical en radianes. */
  readonly fov = (38 * Math.PI) / 180
  /** Punto al que mira la cámara; se mantiene dentro del túnel y sobre el suelo. */
  readonly target: Vec3 = [0, 0, 0]
  distance = 10
  /** Ángulo alrededor del eje z. */
  azimuth = -Math.PI / 2 - 0.55
  /** Ángulo sobre el plano del suelo: nunca baja de él. */
  elevation = 0.32

  private tunnel: Tunnel = { length: 1, width: 1, height: 1 }
  /** Semidiagonal del túnel: radio de la esfera que lo contiene. */
  private radius = 0.5
  private readonly pointers = new Map<number, { x: number; y: number }>()
  private pinch = 0
  private readonly abort = new AbortController()
  /** Inercia: objetivo suave hacia donde la cámara se desplaza tras soltar. */
  private targetAzimuth = -Math.PI / 2 - 0.55
  private targetElevation = 0.32
  private targetDistance = 10
  private targetPosition: Vec3 = [0, 0, 0]
  private reducedMotion = false

  constructor(private readonly canvas: HTMLCanvasElement) {
    const opts = { signal: this.abort.signal }
    canvas.addEventListener('pointerdown', this.onDown, opts)
    canvas.addEventListener('pointermove', this.onMove, opts)
    canvas.addEventListener('pointerup', this.onUp, opts)
    canvas.addEventListener('pointercancel', this.onUp, opts)
    canvas.addEventListener('wheel', this.onWheel, { passive: false, signal: this.abort.signal })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), opts)
    canvas.style.touchAction = 'none'
  }

  /** Activa/desactiva el modo de movimiento reducido (sin inercia). */
  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced
    if (reduced) {
      this.targetAzimuth = this.azimuth
      this.targetElevation = this.elevation
      this.targetDistance = this.distance
      this.targetPosition[0] = this.target[0]
      this.targetPosition[1] = this.target[1]
      this.targetPosition[2] = this.target[2]
    }
  }

  /** Aplica la inercia amortiguada. Llama cada fotograma antes de matrices(). */
  step(dt: number): void {
    if (this.reducedMotion) return
    const k = Math.pow(0.15, dt * 60) // amortiguación hacia el objetivo
    this.azimuth += (this.targetAzimuth - this.azimuth) * (1 - k)
    this.elevation += (this.targetElevation - this.elevation) * (1 - k)
    this.distance += (this.targetDistance - this.distance) * (1 - k)
    this.target[0] += (this.targetPosition[0] - this.target[0]) * (1 - k)
    this.target[1] += (this.targetPosition[1] - this.target[1]) * (1 - k)
    this.target[2] += (this.targetPosition[2] - this.target[2]) * (1 - k)
    this.elevation = clamp(this.elevation, MIN_ELEVATION, MAX_ELEVATION)
    this.distance = clamp(this.distance, 0.05 * this.radius, 6 * this.radius)
  }

  /** Encuadra el túnel entero desde la orientación actual. */
  frame(tunnel: Tunnel): void {
    this.tunnel = tunnel
    const { length, width, height } = tunnel
    this.radius = Math.hypot(length, width, height) / 2
    this.target[0] = length / 2
    this.target[1] = width / 2
    this.target[2] = height / 2
    this.targetPosition[0] = this.target[0]
    this.targetPosition[1] = this.target[1]
    this.targetPosition[2] = this.target[2]

    // Distancia mínima a la que caben las ocho esquinas: cada una pide una distancia propia.
    const th = Math.tan(this.fov / 2)
    const tw = th * (this.canvas.clientWidth / Math.max(this.canvas.clientHeight, 1) || 1)
    const ca = Math.cos(this.azimuth)
    const sa = Math.sin(this.azimuth)
    const ce = Math.cos(this.elevation)
    const se = Math.sin(this.elevation)
    let d = 0
    for (let i = 0; i < 8; i++) {
      const x = (i & 1 ? length : 0) - length / 2
      const y = (i & 2 ? width : 0) - width / 2
      const z = (i & 4 ? height : 0) - height / 2
      const depth = -(x * ce * ca + y * ce * sa + z * se)
      const across = Math.abs(-x * sa + y * ca)
      const up = Math.abs(-x * se * ca - y * se * sa + z * ce)
      d = Math.max(d, depth + across / tw, depth + up / th)
    }
    this.distance = d * 1.06
    // La inercia tira de la distancia hacia su objetivo: si no se actualiza, el encuadre se pierde.
    this.targetDistance = this.distance
  }

  /** Aleja la cámara (factor > 1) o la acerca, sin cambiar la orientación ni el punto al que mira. */
  scaleDistance(factor: number): void {
    this.distance = clamp(this.distance * factor, 0.05 * this.radius, 6 * this.radius)
    this.targetDistance = this.distance
  }

  /** Matriz de vista·proyección y posición de la cámara. */
  matrices(aspect: number): { viewProj: Mat4; eye: Vec3 } {
    const ce = Math.cos(this.elevation)
    const eye: Vec3 = [
      this.target[0] + this.distance * ce * Math.cos(this.azimuth),
      this.target[1] + this.distance * ce * Math.sin(this.azimuth),
      this.target[2] + this.distance * Math.sin(this.elevation),
    ]
    const view = lookAt(eye, this.target, [0, 0, 1])
    const near = Math.max(0.01, this.distance * 0.01)
    return { viewProj: multiply(perspective(this.fov, aspect, near, this.distance + 3 * this.radius), view), eye }
  }

  dispose(): void {
    this.abort.abort()
  }

  private orbit(dx: number, dy: number): void {
    this.azimuth -= dx * ORBIT_SPEED
    this.elevation = clamp(this.elevation + dy * ORBIT_SPEED, MIN_ELEVATION, MAX_ELEVATION)
    this.targetAzimuth = this.azimuth
    this.targetElevation = this.elevation
  }

  private zoom(factor: number): void {
    this.distance = clamp(this.distance * factor, 0.05 * this.radius, 6 * this.radius)
    this.targetDistance = this.distance
  }

  /** Desplaza el objetivo en el plano de la pantalla, de modo que la escena siga al cursor. */
  private pan(dx: number, dy: number): void {
    const k = (2 * this.distance * Math.tan(this.fov / 2)) / Math.max(this.canvas.clientHeight, 1)
    const ca = Math.cos(this.azimuth)
    const sa = Math.sin(this.azimuth)
    const ce = Math.cos(this.elevation)
    const se = Math.sin(this.elevation)
    this.target[0] = clamp(this.target[0] + (dx * sa - dy * se * ca) * k, 0, this.tunnel.length)
    this.target[1] = clamp(this.target[1] - (dx * ca + dy * se * sa) * k, 0, this.tunnel.width)
    this.target[2] = clamp(this.target[2] + dy * ce * k, 0, this.tunnel.height)
    this.targetPosition[0] = this.target[0]
    this.targetPosition[1] = this.target[1]
    this.targetPosition[2] = this.target[2]
  }

  /** Distancia entre los dos punteros activos (para el pellizco). */
  private spread(): number {
    const [a, b] = [...this.pointers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }

  private readonly onDown = (e: PointerEvent): void => {
    this.canvas.setPointerCapture(e.pointerId)
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (this.pointers.size === 2) this.pinch = this.spread()
  }

  private readonly onMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId)
    if (!p) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    p.x = e.clientX
    p.y = e.clientY
    if (this.pointers.size === 1) {
      if (e.pointerType === 'mouse' && (e.buttons & 2 || e.shiftKey)) this.pan(dx, dy)
      else this.orbit(dx, dy)
    } else if (this.pointers.size === 2) {
      const d = this.spread()
      if (this.pinch > 0 && d > 0) this.zoom(this.pinch / d)
      this.pinch = d
    }
  }

  private readonly onUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId)
    this.pinch = 0
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1
    this.zoom(Math.exp(e.deltaY * unit * ZOOM_SPEED))
  }
}
