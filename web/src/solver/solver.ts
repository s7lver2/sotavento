import { Q } from './lattice'
import { STEP_WGSL } from './kernel'

export interface Grid {
  nx: number
  ny: number
  nz: number
}

/**
 * Solver LBM mínimo en WebGPU.
 * Patrón AA: cada paso lee de un buffer y escribe en el otro; el siguiente los intercambia.
 */
export class LbmSolver {
  readonly n: number
  step = 0
  tau = 0.56

  private even = true
  private readonly device: GPUDevice
  private readonly grid: Grid
  private readonly bufA: GPUBuffer
  private readonly bufB: GPUBuffer
  private readonly params: GPUBuffer
  private readonly pipeline: GPUComputePipeline
  private readonly bindAB: GPUBindGroup
  private readonly bindBA: GPUBindGroup

  private constructor(device: GPUDevice, grid: Grid) {
    this.device = device
    this.grid = grid
    this.n = grid.nx * grid.ny * grid.nz

    const size = this.n * Q * 4
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    this.bufA = device.createBuffer({ size, usage })
    this.bufB = device.createBuffer({ size, usage })
    this.params = device.createBuffer({
      size: 32,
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
        ],
      })
    this.bindAB = bind(this.bufA, this.bufB)
    this.bindBA = bind(this.bufB, this.bufA)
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

  /** Escribe el estado completo (disposición q·N + celda) en el buffer actual. */
  setState(f: Float32Array): void {
    this.device.queue.writeBuffer(this.even ? this.bufA : this.bufB, 0, f)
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
    const data = new ArrayBuffer(32)
    const u = new Uint32Array(data)
    const f = new Float32Array(data)
    u[0] = this.grid.nx
    u[1] = this.grid.ny
    u[2] = this.grid.nz
    f[4] = this.tau
    this.device.queue.writeBuffer(this.params, 0, data)
  }
}
