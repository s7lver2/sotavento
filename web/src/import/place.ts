// Colocación de un modelo en el túnel (M3).
// Escala, reorienta y traslada una malla para que quede lista para voxelizar: la nariz mirando
// a -x (de donde viene el viento), el suelo en z = 0 y el modelo centrado en el túnel.

import type { Mesh, Placement } from './types'

const AXIS_NAME = ['x', 'y', 'z']

/**
 * Coloca la malla en el túnel:
 * 1. La escala para que su dimensión más larga mida `p.length`.
 * 2. La reorienta con una rotación: el eje `upAxis` del fichero pasa a +z y la nariz (el
 *    extremo positivo de `noseAxis`) pasa a mirar a -x. El tercer eje se elige para que la
 *    transformación sea una rotación y no un espejo.
 * 3. La traslada: la nariz a `p.inletClearance` de la entrada, centrada en `y = tunnel.width / 2`
 *    y con su punto más bajo en `z = 0`.
 *
 * Ejes del fichero: 0 = x, 1 = y, 2 = z. Devuelve una malla nueva; la de entrada no se toca.
 */
export function place(mesh: Mesh, p: Placement): Mesh {
  const { positions, indices } = mesh
  const n = positions.length / 3
  if (n === 0 || indices.length === 0) throw new Error('place: la malla está vacía')
  const { upAxis: up, noseAxis: nose } = p
  if (up !== 0 && up !== 1 && up !== 2) throw new Error(`place: eje de arriba ${up} no válido`)
  if (nose !== 0 && nose !== 1 && nose !== 2) throw new Error(`place: eje de nariz ${nose} no válido`)
  if (up === nose) {
    throw new Error(`place: el eje de arriba y el de la nariz no pueden ser el mismo (${AXIS_NAME[up]})`)
  }
  if (!(p.length > 0) || !Number.isFinite(p.length)) {
    throw new Error(`place: la longitud debe ser positiva (${p.length})`)
  }
  if (!(p.inletClearance >= 0) || !Number.isFinite(p.inletClearance)) {
    throw new Error(`place: la distancia a la entrada debe ser positiva (${p.inletClearance})`)
  }
  const { length: tunnelLength, width: tunnelWidth, height: tunnelHeight } = p.tunnel
  if (!(tunnelLength > 0) || !(tunnelWidth > 0) || !(tunnelHeight > 0)) {
    throw new Error('place: el túnel debe tener largo, ancho y alto positivos')
  }

  // Caja envolvente del fichero.
  let min0 = Infinity
  let min1 = Infinity
  let min2 = Infinity
  let max0 = -Infinity
  let max1 = -Infinity
  let max2 = -Infinity
  for (let v = 0; v < n; v++) {
    const a = positions[3 * v]
    const b = positions[3 * v + 1]
    const c = positions[3 * v + 2]
    if (a < min0) min0 = a
    if (a > max0) max0 = a
    if (b < min1) min1 = b
    if (b > max1) max1 = b
    if (c < min2) min2 = c
    if (c > max2) max2 = c
  }
  const longest = Math.max(max0 - min0, max1 - min1, max2 - min2)
  if (!(longest > 0)) throw new Error('place: la malla no tiene tamaño (todos los vértices coinciden)')
  const scale = p.length / longest

  // Tercer eje y su signo: la transformación tiene que ser una rotación (determinante +1).
  const side = 3 - up - nose
  const even = (nose + 1) % 3 === side // ¿(nariz, lado, arriba) es una permutación par?
  const sideSign = even ? -1 : 1

  // Rotación + escala, y caja envolvente del resultado.
  const out = new Float32Array(positions.length)
  const f = new Float64Array(3)
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxY = -Infinity
  for (let v = 0; v < n; v++) {
    f[0] = positions[3 * v]
    f[1] = positions[3 * v + 1]
    f[2] = positions[3 * v + 2]
    const x = -scale * f[nose] // la nariz (extremo positivo del eje) mira a -x
    const y = sideSign * scale * f[side]
    const z = scale * f[up]
    out[3 * v] = x
    out[3 * v + 1] = y
    out[3 * v + 2] = z
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
  }

  // Traslación: la nariz es el extremo de menor x.
  const tx = p.inletClearance - minX
  const ty = tunnelWidth / 2 - (minY + maxY) / 2
  const tz = -minZ
  for (let v = 0; v < n; v++) {
    out[3 * v] += tx
    out[3 * v + 1] += ty
    out[3 * v + 2] += tz
  }

  return { positions: out, indices: new Uint32Array(indices) }
}
