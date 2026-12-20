// Giro del modelo alrededor del eje vertical (z) para simular viento con ángulo de guiñada.
import type { Mesh } from './import/types'

/** Gira la malla `degrees` alrededor de z sobre el centro de su caja en x-y. */
export function yaw(mesh: Mesh, degrees: number): Mesh {
  if (degrees === 0) return mesh
  const { positions, indices } = mesh
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const a = (degrees * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i] - cx
    const dy = positions[i + 1] - cy
    out[i] = cx + dx * c - dy * s
    out[i + 1] = cy + dx * s + dy * c
    out[i + 2] = positions[i + 2]
  }
  return { positions: out, indices: new Uint32Array(indices) }
}
