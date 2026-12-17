import { Q } from './lattice'
import { FORCE_SCALE, INIT_WGSL, STEP_WGSL } from './kernel'

export interface Grid {
  nx: number
  ny: number
  nz: number
}

export type BoundaryMode = 'periodic' | 'tunnel' | 'cavity'
export type WallMode = 'bounce' | 'interpolated'

/**
 * Solver LBM en WebGPU.
 * Patrón AA: cada paso lee de un buffer y escribe en el otro; el siguiente los intercambia.
 */
export class LbmSolver {
  readonly n: number
  step = 0
  tau = 0.56

  private even = true
  private mode: BoundaryMode = 'periodic'
  private wall: WallMode = 'bounce'
  private uIn = 0
  private spongeCells = 0
  private spongeSigma = 0

  private readonly device: GPUDevice
  private readonly grid: Grid
  private readonly bufA: GPUBuffer
  private readonly bufB: GPUBuffer
  private readonly mat: GPUBuffer
  private readonly sdf: GPUBuffer
  private readonly force: GPUBuffer
  private readonly params: GPUBuffer
  private readonly pipeline: GPUComputePipeline
  private readonly bindAB: GPUBindGroup
  private readonly bindBA: GPUBindGroup
  private readonly initPipeline: GPUComputePipeline
  private readonly initA: GPUBindGroup
  private readonly initB: GPUBindGroup

  private constructor(device: GPUDevice, grid: Grid) {
    this.device = device
    this.grid = grid
    this.n = grid.nx * grid.ny * grid.nz

    const size = this.n * Q * 4
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    this.bufA = device.createBuffer({ size, usage })
    this.bufB = device.createBuffer({ size, usage })
    this.mat = device.createBuffer({
      size: this.n * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    this.sdf = device.createBuffer({
      size: this.n * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    this.force = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    })
    this.params = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })

    const module = device.createShaderModule({ code: STEP_WGSL })
    this.pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    })
    const bind = (src: GPUBuffer, dst: GPUBuffer) =>
      device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: { buffer: src } },
          { binding: 2, resource: { buffer: dst } },
          { binding: 3, resource: { buffer: this.mat } },
          { binding: 4, resource: { buffer: this.force } },
          { binding: 5, resource: { buffer: this.sdf } },
        ],
      })
    this.bindAB = bind(this.bufA, this.bufB)
    this.bindBA = bind(this.bufB, this.bufA)

    const initModule = device.createShaderModule({ code: INIT_WGSL })
    this.initPipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: initModule, entryPoint: 'main' },
    })
    const initBind = (target: GPUBuffer) =>
      device.createBindGroup({
        layout: this.initPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: { buffer: target } },
        ],
      })
    this.initA = initBind(this.bufA)
    this.initB = initBind(this.bufB)
    this.writeParams()
  }

  static async create(grid: Grid): Promise<LbmSolver> {
    if (!navigator.gpu) throw new Error('Este navegador no tiene WebGPU')
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) throw new Error('No hay adaptador WebGPU disponible')
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      },
    })
    return new LbmSolver(device, grid)
  }

  setTau(tau: number): void {
    this.tau = tau
    this.writeParams()
  }

  setMode(mode: BoundaryMode): void {
    this.mode = mode
    this.writeParams()
  }

  /** Velocidad de entrada en unidades de malla (solo modo túnel). */
  setInlet(u: number): void {
    this.uIn = u
    this.writeParams()
  }

  /** Zona de amortiguación antes de la salida: nº de celdas y fuerza máxima (0-1). */
  setSponge(cells: number, sigma: number): void {
    this.spongeCells = cells
    this.spongeSigma = sigma
    this.writeParams()
  }

  /** Máscara de materiales: 0 = fluido, distinto de 0 = sólido. */
  setMaterial(m: Uint32Array): void {
    this.device.queue.writeBuffer(this.mat, 0, m)
  }

  /** Campo de distancias en los centros de celda (negativo dentro del sólido). */
  setSdf(d: Float32Array): void {
    this.device.queue.writeBuffer(this.sdf, 0, d)
  }

  setWall(wall: WallMode): void {
    this.wall = wall
    this.writeParams()
  }

  /** Escribe el estado completo (disposición q·N + celda) en el buffer actual. */
  setState(f: Float32Array): void {
    this.device.queue.writeBuffer(this.even ? this.bufA : this.bufB, 0, f)
  }

  /** Inicializa todo el dominio en equilibrio con velocidad (u, 0, 0), en la GPU. */
  initUniform(u: number): void {
    this.uIn = u
    this.writeParams()
    const { nx, ny, nz } = this.grid
    const enc = this.device.createCommandEncoder()
    const pass = enc.beginComputePass()
    pass.setPipeline(this.initPipeline)
    pass.setBindGroup(0, this.even ? this.initB : this.initA)
    pass.dispatchWorkgroups(Math.ceil(nx / 4), Math.ceil(ny / 4), Math.ceil(nz / 4))
    pass.end()
    this.device.queue.submit([enc.finish()])
    this.even = !this.even
  }

  /** Avanza n pasos. Los despachos de un mismo pase se ejecutan en orden. */
  advance(n: number): void {
    const { nx, ny, nz } = this.grid
    const enc = this.device.createCommandEncoder()
    const pass = enc.beginComputePass()
    pass.setPipeline(this.pipeline)
    for (let i = 0; i < n; i++) {
      pass.setBindGroup(0, this.even ? this.bindAB : this.bindBA)
      pass.dispatchWorkgroups(Math.ceil(nx / 4), Math.ceil(ny / 4), Math.ceil(nz / 4))
      this.even = !this.even
    }
    pass.end()
    this.device.queue.submit([enc.finish()])
    this.step += n
  }

  /** Espera a que la GPU termine lo enviado. */
  async waitIdle(): Promise<void> {
    await this.device.queue.onSubmittedWorkDone()
  }

  /** Fuerza sobre el sólido acumulada desde la última lectura (unidades de malla). La pone a cero. */
  async readForces(): Promise<[number, number, number]> {
    const staging = this.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
    const enc = this.device.createCommandEncoder()
    enc.copyBufferToBuffer(this.force, 0, staging, 0, 16)
    this.device.queue.submit([enc.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const raw = new Int32Array(staging.getMappedRange()).slice()
    staging.unmap()
    staging.destroy()
    this.device.queue.writeBuffer(this.force, 0, new Int32Array(3))
    return [raw[0] / FORCE_SCALE, raw[1] / FORCE_SCALE, raw[2] / FORCE_SCALE]
  }

  /** Lee el estado completo. Solo para rejillas pequeñas (validación). */
  async readState(): Promise<Float32Array> {
    const size = this.n * Q * 4
    const staging = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
    const enc = this.device.createCommandEncoder()
    enc.copyBufferToBuffer(this.even ? this.bufA : this.bufB, 0, staging, 0, size)
    this.device.queue.submit([enc.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(staging.getMappedRange()).slice()
    staging.unmap()
    staging.destroy()
    return out
  }

  private writeParams(): void {
    const data = new ArrayBuffer(48)
    const u = new Uint32Array(data)
    const f = new Float32Array(data)
    u[0] = this.grid.nx
    u[1] = this.grid.ny
    u[2] = this.grid.nz
    u[3] = this.mode === 'tunnel' ? 1 : this.mode === 'cavity' ? 2 : 0
    f[4] = this.tau
    f[5] = this.uIn
    f[6] = this.spongeCells
    f[7] = this.spongeSigma
    u[8] = this.wall === 'interpolated' ? 1 : 0
    this.device.queue.writeBuffer(this.params, 0, data)
  }
}
