// Catálogo de modelos: índice y lectura del formato binario de catalog/models.
import type { Mesh } from './import/types'

export interface CatalogEntry {
  id: string
  name: string
  category: string
  license: string
  author: string
  source: string
  /** Longitud real del modelo en metros. */
  length: number
}

export async function loadCatalog(): Promise<CatalogEntry[]> {
  const r = await fetch('/catalog/index.json', { cache: 'no-cache' })
  if (!r.ok) return []
  return (await r.json()) as CatalogEntry[]
}

/** Formato SVMH: magic, versión u32 = 1, nº de vértices, nº de índices, posiciones float32, índices uint32. */
export function parseMeshBin(buf: ArrayBuffer): Mesh {
  if (buf.byteLength < 16) throw new Error('invalid catalog model')
  const head = new DataView(buf, 0, 16)
  const magic = String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3))
  const nv = head.getUint32(8, true)
  const ni = head.getUint32(12, true)
  const expected = 16 + nv * 12 + ni * 4
  if (magic !== 'SVMH' || head.getUint32(4, true) !== 1 || buf.byteLength !== expected || ni % 3 !== 0) {
    throw new Error('invalid catalog model')
  }
  return {
    positions: new Float32Array(buf, 16, nv * 3),
    indices: new Uint32Array(buf, 16 + nv * 12, ni),
  }
}

export async function loadModel(entry: CatalogEntry): Promise<Mesh> {
  const r = await fetch(`/catalog/models/${entry.id}.bin`)
  if (!r.ok) throw new Error(`could not load ${entry.name}`)
  return parseMeshBin(await r.arrayBuffer())
}
