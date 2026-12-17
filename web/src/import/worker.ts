// Worker de voxelización (M3): recibe { mesh, grid }, va publicando el progreso y devuelve los
// Voxels con los buffers transferidos (sin copiarlos por el hilo).

import { voxelize } from './voxelize'
import type { Grid, Mesh, Voxels } from './types'

/** Lo mínimo del ámbito de un worker dedicado, sin depender de la lib WebWorker. */
interface WorkerScope {
  onmessage: ((ev: MessageEvent) => void) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
}

const ctx = self as unknown as WorkerScope

ctx.onmessage = (ev: MessageEvent) => {
  const data = ev.data as { mesh: Mesh; grid: Grid }
  try {
    const voxels = voxelize(data.mesh, data.grid, (f) => ctx.postMessage({ type: 'progress', value: f }))
    ctx.postMessage({ type: 'done', voxels }, [
      voxels.material.buffer as ArrayBuffer,
      voxels.sdf.buffer as ArrayBuffer,
    ])
  } catch (e) {
    ctx.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) })
  }
}
