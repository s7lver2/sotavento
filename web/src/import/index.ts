// Importación de modelos 3D (M3): parsers, colocación en el túnel y voxelización a campo de
// distancias. Todo el cálculo vive en módulos sin dependencias ni APIs de DOM, así que el mismo
// código corre en el navegador (dentro de un Web Worker) y en Node (herramienta de catálogo).

export type { Grid, Mesh, Placement, Voxels } from './types'
export { parseGlb, parseObj, parseStl } from './parsers'
export { place } from './place'
export { voxelize } from './voxelize'

import type { Grid, Mesh, Voxels } from './types'

/**
 * Voxeliza en un Web Worker para no bloquear el hilo principal: la malla se copia al worker y
 * los buffers del resultado se transfieren de vuelta. `onProgress` recibe una fracción de 0 a 1.
 */
export function voxelizeInWorker(
  mesh: Mesh,
  grid: Grid,
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
): Promise<Voxels> {
  return new Promise<Voxels>((resolve, reject) => {
    const aborted = () => {
      const err = new Error('voxelización cancelada')
      err.name = 'AbortError'
      return err
    }
    if (signal?.aborted) {
      reject(aborted())
      return
    }
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      worker.terminate()
      fn()
    }
    const onAbort = () => finish(() => reject(aborted()))
    signal?.addEventListener('abort', onAbort)
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data
      if (msg?.type === 'progress') onProgress?.(msg.value)
      else if (msg?.type === 'done') finish(() => resolve(msg.voxels as Voxels))
      else if (msg?.type === 'error') finish(() => reject(new Error(msg.message)))
    }
    worker.onerror = (ev) => finish(() => reject(new Error(ev.message || 'Error en el worker de voxelización')))
    worker.postMessage({ mesh, grid })
  })
}
