// Piezas de una malla: componentes conexas de triángulos, numeradas de mayor a menor tamaño.
//
// Antes de buscar componentes se funden los vértices que coinciden en posición: los GLB suelen
// duplicarlos por cara o por normal, y sin esa soldadura cada triángulo sería su propia pieza
// (el monoplaza del catálogo daba 160). Las piezas pequeñas se funden con la mayor y nunca se
// devuelven más de MAX_PARTS.
import type { Mesh } from './import/types'

export const MAX_PARTS = 12

export function splitParts(mesh: Mesh): { ids: Uint16Array; count: number } {
  const { positions, indices } = mesh
  const ntri = indices.length / 3
  const ids = new Uint16Array(ntri)
  ids.fill(0xffff)

  // Soldadura por posición, con una tolerancia proporcional al tamaño del modelo.
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i])
    maxX = Math.max(maxX, positions[i])
    minY = Math.min(minY, positions[i + 1])
    maxY = Math.max(maxY, positions[i + 1])
    minZ = Math.min(minZ, positions[i + 2])
    maxZ = Math.max(maxZ, positions[i + 2])
  }
  const tol = 1e-5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1e-6
  const weld = new Uint32Array(positions.length / 3)
  const seen = new Map<string, number>()
  for (let v = 0; v < weld.length; v++) {
    const key = `${Math.round(positions[v * 3] / tol)},${Math.round(positions[v * 3 + 1] / tol)},${Math.round(positions[v * 3 + 2] / tol)}`
    let id = seen.get(key)
    if (id === undefined) {
      id = seen.size
      seen.set(key, id)
    }
    weld[v] = id
  }

  // Índice de vértice soldado → lista enlazada de triángulos que lo usan.
  const head = new Int32Array(seen.size).fill(-1)
  const linkNext = new Int32Array(ntri * 3)
  const linkTri = new Uint32Array(ntri * 3)
  let linkLen = 0
  for (let t = 0; t < ntri; t++) {
    for (let k = 0; k < 3; k++) {
      const v = weld[indices[t * 3 + k]]
      linkNext[linkLen] = head[v]
      linkTri[linkLen] = t
      head[v] = linkLen++
    }
  }

  // Recorrido en anchura: cada componente conexa es una pieza.
  const sizes: number[] = []
  let parts = 0
  const queue = new Int32Array(ntri)
  for (let t = 0; t < ntri; t++) {
    if (ids[t] !== 0xffff) continue
    let qh = 0
    let qt = 0
    queue[qt++] = t
    ids[t] = parts
    while (qh < qt) {
      const ct = queue[qh++]
      for (let k = 0; k < 3; k++) {
        const v = weld[indices[ct * 3 + k]]
        for (let e = head[v]; e !== -1; e = linkNext[e]) {
          const ot = linkTri[e]
          if (ids[ot] === 0xffff) {
            ids[ot] = parts
            queue[qt++] = ot
          }
        }
      }
    }
    sizes.push(qt)
    parts++
  }

  // De mayor a menor, y las pequeñas (menos de 20 triángulos o del 1 % del total) se funden con la mayor.
  const order = Array.from({ length: parts }, (_, i) => i).sort((a, b) => sizes[b] - sizes[a])
  const remap = new Uint16Array(parts)
  for (let i = 0; i < parts; i++) remap[order[i]] = i
  const small = Math.max(20, Math.floor(ntri * 0.01))
  const keep = order.filter((p) => sizes[p] >= small)
  // Como mucho MAX_PARTS piezas: las más pequeñas pasan a la mayor.
  const shown = keep.slice(0, MAX_PARTS)
  const target = remap[order[0]]
  for (let t = 0; t < ntri; t++) {
    const orig = ids[t]
    const p = remap[orig]
    ids[t] = p < shown.length ? p : target
  }
  return { ids, count: Math.max(1, shown.length) }
}
