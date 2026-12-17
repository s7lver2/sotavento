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
): Promise<Voxels> {
  return new Promise<Voxels>((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    const finish = (fn: () => void) => {
      worker.terminate()
      fn()
    }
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
