// Entorno del túnel de viento: tobera de contracción con rectificador de flujo, sección de ensayo
// con cinta móvil y plataforma dinamométrica, difusor y ventilador. Todo es procedural y se
// reconstruye al cambiar el túnel. Se dibuja en el pase translúcido (sin escritura de profundidad):
// nunca tapa al modelo, y las paredes son casi transparentes para poder mirar a través de ellas.

import { Program } from './gl'
import type { Mat4, Vec3 } from './math'
import type { Tunnel } from './types'

/** Flotantes por vértice: posición (3), color rgb (3), alfa (1) y modo (1). */
const STRIDE = 8

/** Modos del sombreador. */
const UNLIT = 0
/** Superficie con sombreado sencillo. */
const LIT = 1
/** Cinta móvil: franjas que se desplazan con el flujo. */
const BELT = 2
/** Álabes del ventilador: sombreados y además giran. */
const BLADE = 3

type Rgb = readonly [number, number, number]

const WALL: Rgb = [0.075, 0.082, 0.095]
const RIM: Rgb = [0.22, 0.25, 0.29]
const DIM: Rgb = [0.14, 0.155, 0.175]
const HONEY: Rgb = [0.12, 0.135, 0.155]
const STRIP: Rgb = [0.045, 0.05, 0.058]
const PLATE: Rgb = [0.09, 0.1, 0.115]
const BLADE_COLOR: Rgb = [0.1, 0.11, 0.125]
const HUB: Rgb = [0.06, 0.065, 0.075]
/** Acento cálido, el mismo tono que el de la interfaz. */
const ACCENT: Rgb = [0.796, 0.384, 0.31]
const LIGHT: Rgb = [0.81, 0.85, 0.9]

const TUNNEL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aMode;
uniform mat4 uViewProj;
uniform vec2 uFanCenter;
uniform float uSpin;
out vec4 vColor;
out vec3 vWorld;
out float vMode;
void main() {
  vec3 p = aPos;
  if (aMode > 2.5) {
    float c = cos(uSpin);
    float s = sin(uSpin);
    vec2 d = p.yz - uFanCenter;
    p.y = uFanCenter.x + c * d.x - s * d.y;
    p.z = uFanCenter.y + s * d.x + c * d.y;
  }
  vWorld = p;
  vColor = aColor;
  vMode = aMode;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`

const TUNNEL_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vWorld;
in float vMode;
uniform vec3 uEye;
uniform vec3 uLight;
uniform float uBelt;
uniform float uBeltPeriod;
out vec4 outColor;
void main() {
  vec4 c = vColor;
  if ((vMode > 0.5 && vMode < 1.5) || vMode > 2.5) {
    // El normal sale de las derivadas y se orienta hacia la cámara: las paredes se ven por las dos caras.
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (dot(n, uEye - vWorld) < 0.0) n = -n;
    c.rgb *= 0.5 + 0.8 * max(dot(n, uLight), 0.0);
  } else if (vMode > 1.5 && vMode < 2.5) {
    float s = fract((vWorld.x - uBelt) / uBeltPeriod);
    c.rgb += vec3(0.05, 0.055, 0.065) * smoothstep(0.0, 0.05, s) * (1.0 - smoothstep(0.12, 0.17, s));
  }
  outColor = vec4(c.rgb * c.a, c.a);
}
`

/** Acumula triángulos y líneas con el formato de vértice del entorno. */
class Builder {
  readonly tris: number[] = []
  readonly lines: number[] = []

  private static push(out: number[], p: Vec3, c: Rgb, a: number, mode: number): void {
    out.push(p[0], p[1], p[2], c[0], c[1], c[2], a, mode)
  }

  tri(a: Vec3, b: Vec3, c: Vec3, col: Rgb, alpha: number, mode: number): void {
    Builder.push(this.tris, a, col, alpha, mode)
    Builder.push(this.tris, b, col, alpha, mode)
    Builder.push(this.tris, c, col, alpha, mode)
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, col: Rgb, alpha: number, mode: number): void {
    this.tri(a, b, c, col, alpha, mode)
    this.tri(a, c, d, col, alpha, mode)
  }

  line(a: Vec3, b: Vec3, col: Rgb, alpha: number): void {
    Builder.push(this.lines, a, col, alpha, UNLIT)
    Builder.push(this.lines, b, col, alpha, UNLIT)
  }
}

export class TunnelScene {
  private readonly program: Program
  private readonly triVao: WebGLVertexArrayObject
  private readonly triBuf: WebGLBuffer
  private readonly lineVao: WebGLVertexArrayObject
  private readonly lineBuf: WebGLBuffer
  private triCount = 0
  private lineCount = 0
  /** Centro del ventilador en el plano y-z. */
  private fanCenter: [number, number] = [0, 0]
  private beltPeriod = 1
  private length = 1

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = new Program(gl, TUNNEL_VS, TUNNEL_FS)
    const make = (): [WebGLVertexArrayObject, WebGLBuffer] => {
      const vao = gl.createVertexArray()!
      const buffer = gl.createBuffer()!
      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE * 4, 0)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE * 4, 12)
      gl.enableVertexAttribArray(2)
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, STRIDE * 4, 28)
      gl.bindVertexArray(null)
      return [vao, buffer]
    }
    ;[this.triVao, this.triBuf] = make()
    ;[this.lineVao, this.lineBuf] = make()
  }

  /** Reconstruye la geometría para la sección de ensayo [0, L] × [0, W] × [0, H]. */
  build(tunnel: Tunnel): void {
    const { length: L, width: W, height: H } = tunnel
    const b = new Builder()
    this.length = L

    // Tobera de contracción: de la boca (x = -Ln) a la sección de ensayo. El suelo no se dibuja:
    // lo pone el suelo del visor.
    const Ln = 0.55 * L
    const dn = 0.35 * W
    const dz = 0.35 * H
    const A: Vec3 = [-Ln, -dn, H + dz]
    const B: Vec3 = [-Ln, W + dn, H + dz]
    const C: Vec3 = [0, W, H]
    const D: Vec3 = [0, 0, H]
    const E: Vec3 = [-Ln, -dn, 0]
    const G: Vec3 = [-Ln, W + dn, 0]
    const F: Vec3 = [0, 0, 0]
    const K: Vec3 = [0, W, 0]
    b.quad(A, B, C, D, WALL, 0.42, LIT)
    b.quad(E, A, D, F, WALL, 0.42, LIT)
    b.quad(B, G, K, C, WALL, 0.42, LIT)
    for (const [p, q] of [[A, B], [B, G], [G, E], [E, A], [A, D], [B, C], [E, F], [G, K]]) b.line(p, q, RIM, 0.9)
    // Rectificador de flujo en la boca: una rejilla de líneas finas.
    const ny = 14
    const nz = 10
    for (let i = 1; i < ny; i++) {
      const y = -dn + ((W + 2 * dn) * i) / ny
      b.line([-Ln, y, 0], [-Ln, y, H + dz], HONEY, 0.5)
    }
    for (let k = 1; k < nz; k++) {
      const z = ((H + dz) * k) / nz
      b.line([-Ln, -dn, z], [-Ln, W + dn, z], HONEY, 0.5)
    }

    // Difusor: de la sección de ensayo a la boca de salida (x = L + Ld).
    const Ld = 0.5 * L
    const dd = 0.6 * W
    const ddz = 0.6 * H
    const x1 = L + Ld
    const P: Vec3 = [L, 0, H]
    const Q: Vec3 = [L, W, H]
    const R: Vec3 = [x1, W + dd, H + ddz]
    const S: Vec3 = [x1, -dd, H + ddz]
    const T: Vec3 = [L, 0, 0]
    const U: Vec3 = [L, W, 0]
    const V: Vec3 = [x1, -dd, 0]
    const X: Vec3 = [x1, W + dd, 0]
    b.quad(P, Q, R, S, WALL, 0.42, LIT)
    b.quad(T, P, S, V, WALL, 0.42, LIT)
    b.quad(U, X, R, Q, WALL, 0.42, LIT)
    for (const [p, q] of [[S, R], [R, X], [X, V], [V, S], [P, S], [Q, R], [T, V], [U, X]]) b.line(p, q, RIM, 0.9)

    // Marcos de la sección de ensayo: dan la sensación de paneles de vidrio.
    for (let k = 1; k < 6; k++) {
      const x = (L * k) / 6
      b.line([x, 0, 0], [x, 0, H], DIM, 0.6)
      b.line([x, W, 0], [x, W, H], DIM, 0.6)
      b.line([x, 0, H], [x, W, H], DIM, 0.6)
    }

    // Tiras de luz en el techo, a lo largo de la sección de ensayo.
    const lw = 0.012 * W
    const lx0 = 0.02 * L
    const lx1 = 0.98 * L
    for (const y of [0.012 * W, W - 0.012 * W - lw]) {
      b.quad([lx0, y, H], [lx1, y, H], [lx1, y + lw, H], [lx0, y + lw, H], LIGHT, 0.5, UNLIT)
    }

    // Plataforma dinamométrica y cinta móvil bajo el modelo (la nariz está a 0,8 × el largo del
    // modelo de la entrada y el modelo mide L / 2,5).
    const bx0 = 0.22 * L
    const bx1 = 0.86 * L
    const by = 0.085 * W
    const z0 = 0.002 * H
    b.quad([bx0, W / 2 - by, z0], [bx1, W / 2 - by, z0], [bx1, W / 2 + by, z0], [bx0, W / 2 + by, z0], STRIP, 0.85, BELT)
    this.beltPeriod = 0.05 * L
    const px0 = bx0 - 0.02 * L
    const px1 = bx1 + 0.02 * L
    const py0 = W / 2 - by - 0.03 * W
    const py1 = W / 2 + by + 0.03 * W
    b.quad([px0, py0, 0], [px1, py0, 0], [px1, py1, 0], [px0, py1, 0], PLATE, 0.25, UNLIT)
    b.line([px0, py0, 0], [px1, py0, 0], DIM, 0.7)
    b.line([px1, py0, 0], [px1, py1, 0], DIM, 0.7)
    b.line([px1, py1, 0], [px0, py1, 0], DIM, 0.7)
    b.line([px0, py1, 0], [px0, py0, 0], DIM, 0.7)
    // Esquinas en el color de acento: marcan la plataforma.
    const cm = 0.025 * L
    for (const [cx, cy, sx, sy] of [[px0, py0, 1, 1], [px1, py0, -1, 1], [px1, py1, -1, -1], [px0, py1, 1, -1]]) {
      b.line([cx, cy, 0], [cx + sx * cm, cy, 0], ACCENT, 0.9)
      b.line([cx, cy, 0], [cx, cy + sy * cm, 0], ACCENT, 0.9)
    }

    // Escala graduada en el borde del suelo, por fuera de la pared.
    const ry = -0.035 * W
    b.line([0, ry, 0], [L, ry, 0], DIM, 0.7)
    for (let k = 0; k <= 40; k++) {
      const x = (L * k) / 40
      b.line([x, ry, 0], [x, ry - (k % 5 === 0 ? 0.022 : 0.011) * W, 0], DIM, 0.7)
    }

    // Ventilador en la boca de salida: álabes que giran, buje, corona y estatores fijos detrás.
    const cy = W / 2
    const cz = (H + ddz) / 2
    const Rf = 0.46 * Math.min(W + 2 * dd, H + ddz)
    const r0 = 0.2 * Rf
    const pitch = 0.06 * Rf
    this.fanCenter = [cy, cz]
    const at = (r: number, a: number, dx: number): Vec3 => [x1 + dx, cy + r * Math.cos(a), cz + r * Math.sin(a)]
    const BLADES = 9
    for (let k = 0; k < BLADES; k++) {
      const a = (2 * Math.PI * k) / BLADES
      b.quad(at(r0, a - 0.3, pitch), at(r0, a + 0.3, -pitch), at(Rf, a + 0.2, -pitch), at(Rf, a - 0.2, pitch), BLADE_COLOR, 0.85, BLADE)
    }
    const SEG = 48
    for (let k = 0; k < SEG; k++) {
      const a0 = (2 * Math.PI * k) / SEG
      const a1 = (2 * Math.PI * (k + 1)) / SEG
      b.tri(at(0, 0, -0.03 * Rf), at(r0 * 1.05, a0, -0.03 * Rf), at(r0 * 1.05, a1, -0.03 * Rf), HUB, 0.95, LIT)
      b.line(at(Rf, a0, 0), at(Rf, a1, 0), RIM, 0.9)
      b.line(at(r0, a0, 0.08 * Rf), at(r0, a1, 0.08 * Rf), DIM, 0.6)
    }
    for (let k = 0; k < 8; k++) {
      const a = (2 * Math.PI * (k + 0.5)) / 8
      b.line(at(r0, a, 0.08 * Rf), at(Rf, a, 0.08 * Rf), DIM, 0.6)
    }
    // Buje en el color de acento: el punto rojo del centro del ventilador.
    for (let k = 0; k < 16; k++) {
      const a0 = (2 * Math.PI * k) / 16
      const a1 = (2 * Math.PI * (k + 1)) / 16
      b.tri(at(0, 0, -0.05 * Rf), at(0.3 * r0, a0, -0.05 * Rf), at(0.3 * r0, a1, -0.05 * Rf), ACCENT, 0.9, UNLIT)
    }

    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.triBuf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.tris), gl.STATIC_DRAW)
    this.triCount = b.tris.length / STRIDE
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.lines), gl.STATIC_DRAW)
    this.lineCount = b.lines.length / STRIDE
  }

  /**
   * Dibuja el entorno. `time` en segundos, `flowSeconds` = lo que tarda el flujo libre en recorrer
   * el túnel (la cinta se mueve a esa velocidad) y `reducedMotion` congela el ventilador y la cinta.
   */
  draw(viewProj: Mat4, eye: Vec3, light: Vec3, time: number, flowSeconds: number, reducedMotion: boolean): void {
    if (this.triCount === 0 && this.lineCount === 0) return
    const gl = this.gl
    const p = this.program
    p.use()
    gl.uniformMatrix4fv(p.loc('uViewProj'), false, viewProj)
    gl.uniform3fv(p.loc('uEye'), eye)
    gl.uniform3fv(p.loc('uLight'), light)
    gl.uniform2fv(p.loc('uFanCenter'), this.fanCenter)
    gl.uniform1f(p.loc('uSpin'), reducedMotion ? 0 : time * 0.7)
    gl.uniform1f(p.loc('uBelt'), reducedMotion ? 0 : (time * this.length) / flowSeconds)
    gl.uniform1f(p.loc('uBeltPeriod'), this.beltPeriod)
    gl.bindVertexArray(this.triVao)
    gl.drawArrays(gl.TRIANGLES, 0, this.triCount)
    gl.bindVertexArray(this.lineVao)
    gl.drawArrays(gl.LINES, 0, this.lineCount)
    gl.bindVertexArray(null)
  }

  dispose(): void {
    const gl = this.gl
    this.program.dispose()
    for (const vao of [this.triVao, this.lineVao]) gl.deleteVertexArray(vao)
    for (const buf of [this.triBuf, this.lineBuf]) gl.deleteBuffer(buf)
    this.triCount = 0
    this.lineCount = 0
  }
}
