// Programa de GLSL con sus uniformes cacheados.

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`viewer: ${gl.getShaderInfoLog(shader)}`)
  }
  return shader
}

export class Program {
  readonly handle: WebGLProgram
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>()

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
  ) {
    const vs = compile(gl, gl.VERTEX_SHADER, vertex)
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragment)
    const handle = gl.createProgram()!
    gl.attachShader(handle, vs)
    gl.attachShader(handle, fs)
    gl.linkProgram(handle)
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      throw new Error(`viewer: ${gl.getProgramInfoLog(handle)}`)
    }
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    this.handle = handle
  }

  use(): void {
    this.gl.useProgram(this.handle)
  }

  /** Ubicación de un uniforme (null si el compilador lo ha eliminado). */
  loc(name: string): WebGLUniformLocation | null {
    let l = this.uniforms.get(name)
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.handle, name)
      this.uniforms.set(name, l)
    }
    return l
  }

  dispose(): void {
    this.gl.deleteProgram(this.handle)
  }
}
