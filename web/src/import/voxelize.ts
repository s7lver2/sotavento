// Voxelización de una malla a campo de distancias (M3).
//
// Rejilla: la celda (i, j, k) tiene su centro en ((i + ½), (j + ½), (k + ½)) · voxel y su índice
// es x + nx·(y + ny·z). El viento va en +x.
//
// Método (todo en CPU, sin dependencias ni APIs de DOM, para correr igual en un worker y en Node):
//   1. Se soldan los vértices idénticos y se orientan los triángulos hacia fuera.
//   2. Si la malla está abierta, se cierra: por cada componente conexa de aristas de frontera se
//      añade un abanico de triángulos desde su centroide. Sin ese cierre, la inundación del
//      punto 4 se colaría por los huecos y las normales de arista no tendrían cara vecina.
//   3. Se construye un BVH (corte SAH con bins) sobre los triángulos.
//   4. Banda estrecha: se marcan las celdas candidatas expandiendo la caja de cada triángulo
//      3 vóxeles y, en ellas, se calcula la distancia exacta al triángulo más cercano (punto más
//      cercano de Ericson). El signo sale de la normal con pesos angulares de la característica
//      más cercana (cara, arista o vértice); junto a los triángulos sintéticos del cierre, del
//      número de enrollamiento generalizado, que no depende de que la superficie sea limpia.
//   5. Fuera de la banda, una inundación desde una esquina del túnel (que es exterior) a través de
//      las celdas que no están en la banda decide qué es interior; el sdf vale ±3 vóxeles.
//   6. Engordado: el sdf devuelto es el exacto menos 0,75 · voxel, y material = sdf < 0.

import type { Grid, Mesh, Voxels } from './types'

/** Semigrosor de la banda estrecha, en vóxeles. */
const BAND = 3
/** Engordado, en vóxeles: el sdf devuelto es el exacto menos esto. */
const FATTEN = 0.75
/** Máximo de triángulos por hoja del BVH. */
const MAX_LEAF = 4
/** Bins por eje en el corte SAH. */
const BINS = 16
/** Error por nodo admitido al aproximar el número de enrollamiento con un dipolo. */
const WINDING_EPS = 2e-3
/** Tolerancia relativa para descartar triángulos de área nula. */
const AREA_EPS = 1e-14
/** Tamaño del bloque para sellar mallas abiertas, en vóxeles. */
const SEAL_BLOCK = 8

/** Caja de trabajo en celdas (se reutiliza entre triángulos al marcar candidatas). */
const boxLo = new Float64Array(3)
const boxHi = new Float64Array(3)

/** Triángulos soldados y en el orden en que los recorre el BVH. */
interface Triangles {
  /** Número de triángulos. */
  n: number
  /** Número de vértices soldados. */
  nv: number
  /** Posiciones de los vértices soldados (3 por vértice). */
  pos: Float32Array
  /** 9 doubles por triángulo: a, b, c. */
  tri: Float64Array
  /** 3 índices de vértice soldado por triángulo. */
  idx: Uint32Array
  /** Normal unitaria por triángulo. */
  nrm: Float64Array
  /** Área por triángulo. */
  area: Float64Array
  /** 1 si el triángulo es sintético (añadido para cerrar la malla). */
  synthetic: Uint8Array
}

/** BVH binario sobre los triángulos. */
interface Bvh {
  nodes: number
  /** 6 doubles por nodo: mínimo y máximo de la caja. */
  bounds: Float64Array
  /** Hijo izquierdo, o -1 si es hoja. */
  left: Int32Array
  right: Int32Array
  /** Primer triángulo y número de triángulos de la hoja. */
  start: Int32Array
  count: Int32Array
  /** Centro de masas ponderado por área (3 por nodo), normal de área y área total. */
  cen: Float64Array
  nrm: Float64Array
  area: Float64Array
  /** Radio: la distancia máxima del centro de masas a cualquier punto del nodo. */
  rad: Float64Array
}

/** Normales con pesos angulares. */
interface Adjacency {
  /** 3 por vértice soldado: suma de las normales de las caras, ponderada por el ángulo. */
  vertN: Float64Array
  /** 3 por arista: suma de las normales de las caras que la comparten. */
  edgeN: Float64Array
  /** 3 por triángulo: índice de la arista AB, BC y CA. */
  edgeOf: Int32Array
  /** Número de aristas de frontera (usadas por una sola cara). */
  boundaryEdges: number
}

// ───────────────────────────── preparación ─────────────────────────────

/** Suelda vértices idénticos, descarta triángulos degenerados y orienta la malla hacia fuera. */
function prepare(mesh: Mesh): Triangles {
  const pos = mesh.positions
  const idxIn = mesh.indices
  const nvIn = pos.length / 3
  if (nvIn === 0) throw new Error('voxelize: la malla no tiene vértices')
  if (idxIn.length < 3) throw new Error('voxelize: la malla no tiene triángulos')

  // 1. Soldadura: tabla hash abierta sobre los bits de las tres coordenadas.
  const bits = new Uint32Array(pos.buffer, pos.byteOffset, pos.length)
  let cap = 16
  while (cap < nvIn * 2) cap *= 2
  const mask = cap - 1
  const table = new Int32Array(cap).fill(-1)
  const remap = new Uint32Array(nvIn)
  const welded = new Float32Array(nvIn * 3)
  let nv = 0
  for (let v = 0; v < nvIn; v++) {
    const x = pos[3 * v]
    const y = pos[3 * v + 1]
    const z = pos[3 * v + 2]
    let h =
      (Math.imul(bits[3 * v], 73856093) ^
        Math.imul(bits[3 * v + 1], 19349663) ^
        Math.imul(bits[3 * v + 2], 83492791)) &
      mask
    for (;;) {
      const u = table[h]
      if (u < 0) {
        table[h] = v
        remap[v] = nv
        welded[3 * nv] = x
        welded[3 * nv + 1] = y
        welded[3 * nv + 2] = z
        nv++
        break
      }
      const r = remap[u]
      if (welded[3 * r] === x && welded[3 * r + 1] === y && welded[3 * r + 2] === z) {
        remap[v] = r
        break
      }
      h = (h + 1) & mask
    }
  }

  // 2. Triángulos válidos (sin vértices repetidos, sin coordenadas no finitas, con área).
  const nTri = Math.floor(idxIn.length / 3)
  const tri = new Float64Array(nTri * 9)
  const idx = new Uint32Array(nTri * 3)
  const nrm = new Float64Array(nTri * 3)
  const area = new Float64Array(nTri)
  let n = 0
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let t = 0; t < nTri; t++) {
    const a = idxIn[3 * t]
    const b = idxIn[3 * t + 1]
    const c = idxIn[3 * t + 2]
    if (a >= nvIn || b >= nvIn || c >= nvIn) {
      throw new Error(`voxelize: el triángulo ${t} usa un vértice fuera de rango`)
    }
    const ia = remap[a]
    const ib = remap[b]
    const ic = remap[c]
    if (ia === ib || ib === ic || ia === ic) continue
    const ax = welded[3 * ia]
    const ay = welded[3 * ia + 1]
    const az = welded[3 * ia + 2]
    const bx = welded[3 * ib]
    const by = welded[3 * ib + 1]
    const bz = welded[3 * ib + 2]
    const cx = welded[3 * ic]
    const cy = welded[3 * ic + 1]
    const cz = welded[3 * ic + 2]
    if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) continue
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (!(len > 0)) continue
    const o = n * 9
    tri[o] = ax
    tri[o + 1] = ay
    tri[o + 2] = az
    tri[o + 3] = bx
    tri[o + 4] = by
    tri[o + 5] = bz
    tri[o + 6] = cx
    tri[o + 7] = cy
    tri[o + 8] = cz
    idx[3 * n] = ia
    idx[3 * n + 1] = ib
    idx[3 * n + 2] = ic
    nrm[3 * n] = nx / len
    nrm[3 * n + 1] = ny / len
    nrm[3 * n + 2] = nz / len
    area[n] = len / 2
    n++
    if (ax < minX) minX = ax
    if (bx < minX) minX = bx
    if (cx < minX) minX = cx
    if (ax > maxX) maxX = ax
    if (bx > maxX) maxX = bx
    if (cx > maxX) maxX = cx
    if (ay < minY) minY = ay
    if (by < minY) minY = by
    if (cy < minY) minY = cy
    if (ay > maxY) maxY = ay
    if (by > maxY) maxY = by
    if (cy > maxY) maxY = cy
    if (az < minZ) minZ = az
    if (bz < minZ) minZ = bz
    if (cz < minZ) minZ = cz
    if (az > maxZ) maxZ = az
    if (bz > maxZ) maxZ = bz
    if (cz > maxZ) maxZ = cz
  }
  if (n === 0) throw new Error('voxelize: la malla no tiene triángulos válidos')

  // 3. Orientación: si el volumen con signo es negativo, la malla está del revés y se invierte.
  const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ)
  const ox = (minX + maxX) / 2
  const oy = (minY + maxY) / 2
  const oz = (minZ + maxZ) / 2
  const eps = AREA_EPS * size * size
  let vol = 0
  for (let t = 0; t < n; t++) {
    const o = t * 9
    const ax = tri[o] - ox
    const ay = tri[o + 1] - oy
    const az = tri[o + 2] - oz
    const bx = tri[o + 3] - ox
    const by = tri[o + 4] - oy
    const bz = tri[o + 5] - oz
    const cx = tri[o + 6] - ox
    const cy = tri[o + 7] - oy
    const cz = tri[o + 8] - oz
    vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    if (area[t] < eps) area[t] = 0
  }
  if (vol < 0) {
    for (let t = 0; t < n; t++) {
      const o = t * 9
      const tx = tri[o + 3]
      const ty = tri[o + 4]
      const tz = tri[o + 5]
      tri[o + 3] = tri[o + 6]
      tri[o + 4] = tri[o + 7]
      tri[o + 5] = tri[o + 8]
      tri[o + 6] = tx
      tri[o + 7] = ty
      tri[o + 8] = tz
      const ti = idx[3 * t + 1]
      idx[3 * t + 1] = idx[3 * t + 2]
      idx[3 * t + 2] = ti
      nrm[3 * t] = -nrm[3 * t]
      nrm[3 * t + 1] = -nrm[3 * t + 1]
      nrm[3 * t + 2] = -nrm[3 * t + 2]
    }
  }

  const synthetic = new Uint8Array(n)
  return { n, nv, pos: new Float32Array(0), tri: tri.subarray(0, n * 9), idx: idx.subarray(0, n * 3), nrm: nrm.subarray(0, n * 3), area: area.subarray(0, n), synthetic }
}

// ───────────────────────────────── BVH ─────────────────────────────────

/** Construye el BVH y devuelve los triángulos reordenados según sus hojas. */
function buildBvh(t0: Triangles): { t: Triangles; bvh: Bvh } {
  const n = t0.n
  const order = new Int32Array(n)
  for (let i = 0; i < n; i++) order[i] = i
  const tmin = new Float64Array(n * 3)
  const tmax = new Float64Array(n * 3)
  const cen = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) {
    const o = i * 9
    for (let k = 0; k < 3; k++) {
      const a = t0.tri[o + k]
      const b = t0.tri[o + 3 + k]
      const c = t0.tri[o + 6 + k]
      tmin[3 * i + k] = Math.min(a, b, c)
      tmax[3 * i + k] = Math.max(a, b, c)
      cen[3 * i + k] = (a + b + c) / 3
    }
  }

  const maxNodes = 2 * n + 1
  const bounds = new Float64Array(maxNodes * 6)
  const left = new Int32Array(maxNodes).fill(-1)
  const right = new Int32Array(maxNodes).fill(-1)
  const start = new Int32Array(maxNodes)
  const count = new Int32Array(maxNodes)
  let nodes = 1
  start[0] = 0
  count[0] = n
  const pending: number[] = [0]
  const binCount = new Int32Array(BINS)
  const binBounds = new Float64Array(BINS * 6)
  const leftArea = new Float64Array(BINS)
  const rightArea = new Float64Array(BINS)
  const leftCount = new Int32Array(BINS)
  const box = new Float64Array(6)
  const cbox = new Float64Array(6)

  while (pending.length > 0) {
    const node = pending.pop()!
    const s = start[node]
    const e = s + count[node]
    for (let k = 0; k < 3; k++) {
      box[k] = Infinity
      box[k + 3] = -Infinity
      cbox[k] = Infinity
      cbox[k + 3] = -Infinity
    }
    for (let i = s; i < e; i++) {
      const t = order[i]
      for (let k = 0; k < 3; k++) {
        const lo = tmin[3 * t + k]
        const hi = tmax[3 * t + k]
        const c = cen[3 * t + k]
        if (lo < box[k]) box[k] = lo
        if (hi > box[k + 3]) box[k + 3] = hi
        if (c < cbox[k]) cbox[k] = c
        if (c > cbox[k + 3]) cbox[k + 3] = c
      }
    }
    for (let k = 0; k < 6; k++) bounds[node * 6 + k] = box[k]
    if (e - s <= MAX_LEAF) continue

    // Mejor corte por SAH con bins, en los tres ejes.
    let bestAxis = -1
    let bestSplit = -1
    let bestCost = Infinity
    for (let axis = 0; axis < 3; axis++) {
      const lo = cbox[axis]
      const ext = cbox[axis + 3] - lo
      if (!(ext > 0)) continue
      const scale = BINS / ext
      binCount.fill(0)
      for (let b = 0; b < BINS * 6; b++) binBounds[b] = b % 6 < 3 ? Infinity : -Infinity
      for (let i = s; i < e; i++) {
        const t = order[i]
        let b = Math.floor((cen[3 * t + axis] - lo) * scale)
        if (b >= BINS) b = BINS - 1
        else if (b < 0) b = 0
        binCount[b]++
        const o = b * 6
        for (let k = 0; k < 3; k++) {
          const tlo = tmin[3 * t + k]
          const thi = tmax[3 * t + k]
          if (tlo < binBounds[o + k]) binBounds[o + k] = tlo
          if (thi > binBounds[o + k + 3]) binBounds[o + k + 3] = thi
        }
      }
      let x0 = Infinity
      let y0 = Infinity
      let z0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      let z1 = -Infinity
      let cnt = 0
      for (let b = 0; b < BINS - 1; b++) {
        if (binCount[b] > 0) {
          const o = b * 6
          if (binBounds[o] < x0) x0 = binBounds[o]
          if (binBounds[o + 1] < y0) y0 = binBounds[o + 1]
          if (binBounds[o + 2] < z0) z0 = binBounds[o + 2]
          if (binBounds[o + 3] > x1) x1 = binBounds[o + 3]
          if (binBounds[o + 4] > y1) y1 = binBounds[o + 4]
          if (binBounds[o + 5] > z1) z1 = binBounds[o + 5]
        }
        cnt += binCount[b]
        leftCount[b] = cnt
        leftArea[b] = cnt > 0 ? (x1 - x0) * (y1 - y0) + (y1 - y0) * (z1 - z0) + (z1 - z0) * (x1 - x0) : 0
      }
      x0 = Infinity
      y0 = Infinity
      z0 = Infinity
      x1 = -Infinity
      y1 = -Infinity
      z1 = -Infinity
      cnt = 0
      for (let b = BINS - 1; b > 0; b--) {
        if (binCount[b] > 0) {
          const o = b * 6
          if (binBounds[o] < x0) x0 = binBounds[o]
          if (binBounds[o + 1] < y0) y0 = binBounds[o + 1]
          if (binBounds[o + 2] < z0) z0 = binBounds[o + 2]
          if (binBounds[o + 3] > x1) x1 = binBounds[o + 3]
          if (binBounds[o + 4] > y1) y1 = binBounds[o + 4]
          if (binBounds[o + 5] > z1) z1 = binBounds[o + 5]
        }
        cnt += binCount[b]
        rightArea[b] = cnt > 0 ? (x1 - x0) * (y1 - y0) + (y1 - y0) * (z1 - z0) + (z1 - z0) * (x1 - x0) : 0
      }
      for (let b = 0; b < BINS - 1; b++) {
        const lc = leftCount[b]
        const rc = e - s - lc
        if (lc === 0 || rc === 0) continue
        const cost = leftArea[b] * lc + rightArea[b + 1] * rc
        if (cost < bestCost) {
          bestCost = cost
          bestAxis = axis
          bestSplit = b + 1
        }
      }
    }

    // Partición por el bin elegido; si no hay corte útil, por la mitad.
    let mid = (s + e) >> 1
    if (bestAxis >= 0) {
      const lo = cbox[bestAxis]
      const scale = BINS / (cbox[bestAxis + 3] - lo)
      let i = s
      let j = e - 1
      while (i <= j) {
        const t = order[i]
        let b = Math.floor((cen[3 * t + bestAxis] - lo) * scale)
        if (b >= BINS) b = BINS - 1
        else if (b < 0) b = 0
        if (b < bestSplit) i++
        else {
          order[i] = order[j]
          order[j] = t
          j--
        }
      }
      if (i > s && i < e) mid = i
    }
    const l = nodes++
    const r = nodes++
    left[node] = l
    right[node] = r
    start[l] = s
    count[l] = mid - s
    start[r] = mid
    count[r] = e - mid
    pending.push(l, r)
  }

  // Triángulos en el orden de las hojas.
  const tri = new Float64Array(n * 9)
  const idx = new Uint32Array(n * 3)
  const nrm = new Float64Array(n * 3)
  const area = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const t = order[i]
    for (let k = 0; k < 9; k++) tri[i * 9 + k] = t0.tri[t * 9 + k]
    idx[3 * i] = t0.idx[3 * t]
    idx[3 * i + 1] = t0.idx[3 * t + 1]
    idx[3 * i + 2] = t0.idx[3 * t + 2]
    nrm[3 * i] = t0.nrm[3 * t]
    nrm[3 * i + 1] = t0.nrm[3 * t + 1]
    nrm[3 * i + 2] = t0.nrm[3 * t + 2]
    area[i] = t0.area[t]
  }

  // De abajo arriba: centro de masas, normal de área, área y radio de cada nodo (para el
  // número de enrollamiento). Los hijos se crean después que el padre, así que basta recorrer
  // los nodos en orden inverso.
  const ncen = new Float64Array(nodes * 3)
  const nnrm = new Float64Array(nodes * 3)
  const narea = new Float64Array(nodes)
  const rad = new Float64Array(nodes)
  for (let node = nodes - 1; node >= 0; node--) {
    const l = left[node]
    if (l < 0) {
      let a = 0
      let cx = 0
      let cy = 0
      let cz = 0
      let sx = 0
      let sy = 0
      let sz = 0
      const e = start[node] + count[node]
      for (let t = start[node]; t < e; t++) {
        const at = area[t]
        const o = t * 9
        a += at
        cx += (at * (tri[o] + tri[o + 3] + tri[o + 6])) / 3
        cy += (at * (tri[o + 1] + tri[o + 4] + tri[o + 7])) / 3
        cz += (at * (tri[o + 2] + tri[o + 5] + tri[o + 8])) / 3
        sx += at * nrm[3 * t]
        sy += at * nrm[3 * t + 1]
        sz += at * nrm[3 * t + 2]
      }
      narea[node] = a
      nnrm[3 * node] = sx
      nnrm[3 * node + 1] = sy
      nnrm[3 * node + 2] = sz
      const mx = a > 0 ? cx / a : (bounds[node * 6] + bounds[node * 6 + 3]) / 2
      const my = a > 0 ? cy / a : (bounds[node * 6 + 1] + bounds[node * 6 + 4]) / 2
      const mz = a > 0 ? cz / a : (bounds[node * 6 + 2] + bounds[node * 6 + 5]) / 2
      ncen[3 * node] = mx
      ncen[3 * node + 1] = my
      ncen[3 * node + 2] = mz
      const o = node * 6
      let r2 = 0
      for (let c = 0; c < 8; c++) {
        const dx = (c & 1 ? bounds[o + 3] : bounds[o]) - mx
        const dy = (c & 2 ? bounds[o + 4] : bounds[o + 1]) - my
        const dz = (c & 4 ? bounds[o + 5] : bounds[o + 2]) - mz
        const d2 = dx * dx + dy * dy + dz * dz
        if (d2 > r2) r2 = d2
      }
      rad[node] = Math.sqrt(r2)
    } else {
      const r = right[node]
      const al = narea[l]
      const ar = narea[r]
      const a = al + ar
      narea[node] = a
      nnrm[3 * node] = nnrm[3 * l] + nnrm[3 * r]
      nnrm[3 * node + 1] = nnrm[3 * l + 1] + nnrm[3 * r + 1]
      nnrm[3 * node + 2] = nnrm[3 * l + 2] + nnrm[3 * r + 2]
      const mx = a > 0 ? (ncen[3 * l] * al + ncen[3 * r] * ar) / a : ncen[3 * l]
      const my = a > 0 ? (ncen[3 * l + 1] * al + ncen[3 * r + 1] * ar) / a : ncen[3 * l + 1]
      const mz = a > 0 ? (ncen[3 * l + 2] * al + ncen[3 * r + 2] * ar) / a : ncen[3 * l + 2]
      ncen[3 * node] = mx
      ncen[3 * node + 1] = my
      ncen[3 * node + 2] = mz
      let rr = 0
      for (const child of [l, r]) {
        const dx = ncen[3 * child] - mx
        const dy = ncen[3 * child + 1] - my
        const dz = ncen[3 * child + 2] - mz
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + rad[child]
        if (d > rr) rr = d
      }
      rad[node] = rr
    }
  }

  return {
    t: { n, nv: t0.nv, pos: t0.pos, tri, idx, nrm, area, synthetic: t0.synthetic },
    bvh: { nodes, bounds, left, right, start, count, cen: ncen, nrm: nnrm, area: narea, rad },
  }
}

// ────────────────────── normales con pesos angulares ──────────────────────

/**
 * Normales de vértice (pesos angulares) y de arista (suma de las caras que la comparten), y
 * conteo de aristas de frontera. Es lo que da el signo correcto cuando el punto más cercano
 * cae en una arista o en un vértice (Bærentzen y Aanæs, 2005).
 */
function buildAdjacency(t: Triangles): Adjacency {
  const { n, nv, tri, idx, nrm } = t
  const vertN = new Float64Array(nv * 3)
  const edgeOf = new Int32Array(n * 3)
  const edgeSlot = new Map<number, number>()
  let edgeN = new Float64Array(n * 9)
  let edgeUses = new Int32Array(n * 3)
  let edges = 0

  const addEdge = (a: number, b: number, nx: number, ny: number, nz: number): number => {
    const key = a < b ? a * nv + b : b * nv + a
    let slot = edgeSlot.get(key)
    if (slot === undefined) {
      slot = edges++
      edgeSlot.set(key, slot)
      if (slot >= edgeUses.length) {
        const grown = new Int32Array(edgeUses.length * 2)
        grown.set(edgeUses)
        edgeUses = grown
      }
    }
    const o = slot * 3
    if (o + 2 >= edgeN.length) {
      const grown = new Float64Array(edgeN.length * 2)
      grown.set(edgeN)
      edgeN = grown
    }
    edgeN[o] += nx
    edgeN[o + 1] += ny
    edgeN[o + 2] += nz
    edgeUses[slot]++
    return slot
  }

  for (let i = 0; i < n; i++) {
    const i0 = idx[3 * i]
    const i1 = idx[3 * i + 1]
    const i2 = idx[3 * i + 2]
    const nx = nrm[3 * i]
    const ny = nrm[3 * i + 1]
    const nz = nrm[3 * i + 2]
    const o = i * 9
    // Ángulo en cada vértice: entre los dos lados que salen de él.
    for (let v = 0; v < 3; v++) {
      const p = v === 0 ? i0 : v === 1 ? i1 : i2
      const q = v === 0 ? i1 : v === 1 ? i2 : i0
      const r = v === 0 ? i2 : v === 1 ? i0 : i1
      const ux = tri[o + q * 3] - tri[o + p * 3]
      const uy = tri[o + q * 3 + 1] - tri[o + p * 3 + 1]
      const uz = tri[o + q * 3 + 2] - tri[o + p * 3 + 2]
      const wx = tri[o + r * 3] - tri[o + p * 3]
      const wy = tri[o + r * 3 + 1] - tri[o + p * 3 + 1]
      const wz = tri[o + r * 3 + 2] - tri[o + p * 3 + 2]
      const lu = Math.sqrt(ux * ux + uy * uy + uz * uz)
      const lw = Math.sqrt(wx * wx + wy * wy + wz * wz)
      let cos = lu > 0 && lw > 0 ? (ux * wx + uy * wy + uz * wz) / (lu * lw) : 1
      if (cos > 1) cos = 1
      else if (cos < -1) cos = -1
      const w = Math.acos(cos)
      vertN[3 * p] += w * nx
      vertN[3 * p + 1] += w * ny
      vertN[3 * p + 2] += w * nz
    }
    edgeOf[3 * i] = addEdge(i0, i1, nx, ny, nz)
    edgeOf[3 * i + 1] = addEdge(i1, i2, nx, ny, nz)
    edgeOf[3 * i + 2] = addEdge(i2, i0, nx, ny, nz)
  }

  let boundaryEdges = 0
  for (let s = 0; s < edges; s++) if (edgeUses[s] === 1) boundaryEdges++
  return { vertN, edgeN: edgeN.subarray(0, edges * 3), edgeOf, boundaryEdges }
}

// ─────────────────────── consultas sobre el BVH ───────────────────────

/** Resultado de la última consulta de punto más cercano. */
let hitTri = -1
let hitFeat = 0
let hitX = 0
let hitY = 0
let hitZ = 0
/** Pila de recorrido, dimensionada para el peor caso (un nodo por triángulo). */
let qStack = new Int32Array(0)

/**
 * Distancia exacta del punto p a la malla, con corte en maxD2 (distancia² máxima): devuelve -1
 * si no hay nada más cerca que esa distancia. Deja en hitTri/hitFeat/hitX.. el triángulo más
 * cercano, la característica (0 cara, 1 arista AB, 2 arista BC, 3 arista CA, 4-6 vértices A, B, C)
 * y el punto más cercano. El punto más cercano en un triángulo es el de Ericson (2004, 5.1.5).
 */
function closestPoint(px: number, py: number, pz: number, maxD2: number, bvh: Bvh, tri: Float64Array): number {
  const { bounds, left, right, start, count } = bvh
  const stack = qStack
  let sp = 0
  let best = maxD2
  let bestTri = -1
  let bestFeat = 0
  let bestX = 0
  let bestY = 0
  let bestZ = 0
  stack[sp++] = 0
  while (sp > 0) {
    const node = stack[--sp]
    const o = node * 6
    let d = bounds[o] - px
    let boxD2 = 0
    if (d > 0) boxD2 += d * d
    d = px - bounds[o + 3]
    if (d > 0) boxD2 += d * d
    d = bounds[o + 1] - py
    if (d > 0) boxD2 += d * d
    d = py - bounds[o + 4]
    if (d > 0) boxD2 += d * d
    d = bounds[o + 2] - pz
    if (d > 0) boxD2 += d * d
    d = pz - bounds[o + 5]
    if (d > 0) boxD2 += d * d
    if (boxD2 >= best) continue

    const l = left[node]
    if (l < 0) {
      const e = start[node] + count[node]
      for (let t = start[node]; t < e; t++) {
        const q = t * 9
        const ax = tri[q]
        const ay = tri[q + 1]
        const az = tri[q + 2]
        const abx = tri[q + 3] - ax
        const aby = tri[q + 4] - ay
        const abz = tri[q + 5] - az
        const acx = tri[q + 6] - ax
        const acy = tri[q + 7] - ay
        const acz = tri[q + 8] - az
        const apx = px - ax
        const apy = py - ay
        const apz = pz - az
        const d1 = abx * apx + aby * apy + abz * apz
        const d2 = acx * apx + acy * apy + acz * apz
        let qx: number
        let qy: number
        let qz: number
        let feat: number
        if (d1 <= 0 && d2 <= 0) {
          qx = ax
          qy = ay
          qz = az
          feat = 4
        } else {
          const bpx = px - tri[q + 3]
          const bpy = py - tri[q + 4]
          const bpz = pz - tri[q + 5]
          const d3 = abx * bpx + aby * bpy + abz * bpz
          const d4 = acx * bpx + acy * bpy + acz * bpz
          if (d3 >= 0 && d4 <= d3) {
            qx = tri[q + 3]
            qy = tri[q + 4]
            qz = tri[q + 5]
            feat = 5
          } else {
            const vc = d1 * d4 - d3 * d2
            if (vc <= 0 && d1 >= 0 && d3 <= 0) {
              const v = d1 / (d1 - d3)
              qx = ax + v * abx
              qy = ay + v * aby
              qz = az + v * abz
              feat = 1
            } else {
              const cpx = px - tri[q + 6]
              const cpy = py - tri[q + 7]
              const cpz = pz - tri[q + 8]
              const d5 = abx * cpx + aby * cpy + abz * cpz
              const d6 = acx * cpx + acy * cpy + acz * cpz
              if (d6 >= 0 && d5 <= d6) {
                qx = tri[q + 6]
                qy = tri[q + 7]
                qz = tri[q + 8]
                feat = 6
              } else {
                const vb = d5 * d2 - d1 * d6
                if (vb <= 0 && d2 >= 0 && d6 <= 0) {
                  const w = d2 / (d2 - d6)
                  qx = ax + w * acx
                  qy = ay + w * acy
                  qz = az + w * acz
                  feat = 3
                } else {
                  const va = d3 * d6 - d5 * d4
                  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
                    qx = tri[q + 3] + w * (tri[q + 6] - tri[q + 3])
                    qy = tri[q + 4] + w * (tri[q + 7] - tri[q + 4])
                    qz = tri[q + 5] + w * (tri[q + 8] - tri[q + 5])
                    feat = 2
                  } else {
                    const denom = 1 / (va + vb + vc)
                    const v = vb * denom
                    const w = vc * denom
                    qx = ax + abx * v + acx * w
                    qy = ay + aby * v + acy * w
                    qz = az + abz * v + acz * w
                    feat = 0
                  }
                }
              }
            }
          }
        }
        const ex = px - qx
        const ey = py - qy
        const ez = pz - qz
        const dist2 = ex * ex + ey * ey + ez * ez
        if (dist2 < best) {
          best = dist2
          bestTri = t
          bestFeat = feat
          bestX = qx
          bestY = qy
          bestZ = qz
        }
      }
    } else {
      // Se visita primero el hijo más cercano; el otro solo si aún puede mejorar.
      const r = right[node]
      const ol = l * 6
      const or = r * 6
      let dl = 0
      let dr = 0
      let e = bounds[ol] - px
      if (e > 0) dl += e * e
      e = px - bounds[ol + 3]
      if (e > 0) dl += e * e
      e = bounds[ol + 1] - py
      if (e > 0) dl += e * e
      e = py - bounds[ol + 4]
      if (e > 0) dl += e * e
      e = bounds[ol + 2] - pz
      if (e > 0) dl += e * e
      e = pz - bounds[ol + 5]
      if (e > 0) dl += e * e
      e = bounds[or] - px
      if (e > 0) dr += e * e
      e = px - bounds[or + 3]
      if (e > 0) dr += e * e
      e = bounds[or + 1] - py
      if (e > 0) dr += e * e
      e = py - bounds[or + 4]
      if (e > 0) dr += e * e
      e = bounds[or + 2] - pz
      if (e > 0) dr += e * e
      e = pz - bounds[or + 5]
      if (e > 0) dr += e * e
      if (dl < dr) {
        if (dr < best) stack[sp++] = r
        if (dl < best) stack[sp++] = l
      } else {
        if (dl < best) stack[sp++] = l
        if (dr < best) stack[sp++] = r
      }
    }
  }
  if (bestTri < 0) return -1
  hitTri = bestTri
  hitFeat = bestFeat
  hitX = bestX
  hitY = bestY
  hitZ = bestZ
  return Math.sqrt(best)
}

/**
 * Número de enrollamiento generalizado en p (1 dentro de una malla cerrada orientada hacia
 * fuera, 0 fuera). Los nodos lejanos se sustituyen por su dipolo (Barill et al., 2018) con un
 * error acotado; los cercanos se suman triángulo a triángulo con el ángulo sólido exacto
 * (Van Oosterom y Strackee, 1983).
 */
function windingNumber(px: number, py: number, pz: number, bvh: Bvh, tri: Float64Array): number {
  const { left, right, start, count, cen, nrm, area, rad } = bvh
  const stack = qStack
  let sp = 0
  let w = 0
  stack[sp++] = 0
  while (sp > 0) {
    const node = stack[--sp]
    const o = node * 3
    const dx = cen[o] - px
    const dy = cen[o + 1] - py
    const dz = cen[o + 2] - pz
    const r2 = dx * dx + dy * dy + dz * dz
    const r = rad[node]
    const gap = Math.sqrt(r2) - r
    // Error del dipolo: 4·A·r / (4π·gap³) en unidades de número de enrollamiento.
    if (gap > 0 && area[node] * r < WINDING_EPS * Math.PI * gap * gap * gap) {
      w += (nrm[o] * dx + nrm[o + 1] * dy + nrm[o + 2] * dz) / (r2 * Math.sqrt(r2))
      continue
    }
    const l = left[node]
    if (l < 0) {
      const e = start[node] + count[node]
      for (let t = start[node]; t < e; t++) {
        const q = t * 9
        const ax = tri[q] - px
        const ay = tri[q + 1] - py
        const az = tri[q + 2] - pz
        const bx = tri[q + 3] - px
        const by = tri[q + 4] - py
        const bz = tri[q + 5] - pz
        const cx = tri[q + 6] - px
        const cy = tri[q + 7] - py
        const cz = tri[q + 8] - pz
        const la = Math.sqrt(ax * ax + ay * ay + az * az)
        const lb = Math.sqrt(bx * bx + by * by + bz * bz)
        const lc = Math.sqrt(cx * cx + cy * cy + cz * cz)
        const num = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
        const den =
          la * lb * lc +
          (ax * bx + ay * by + az * bz) * lc +
          (ax * cx + ay * cy + az * cz) * lb +
          (bx * cx + by * cy + bz * cz) * la
        w += 2 * Math.atan2(num, den)
      }
    } else {
      stack[sp++] = l
      stack[sp++] = right[node]
    }
  }
  return w / (4 * Math.PI)
}

// ─────────────────────────────── voxelizado ───────────────────────────────

/**
 * Voxeliza una malla en la rejilla del túnel. `onProgress` recibe una fracción de 0 a 1.
 *
 * El `sdf` devuelto es la distancia exacta con signo (negativa dentro) menos 0,75 · voxel, y
 * `material = sdf < 0`. Fuera de la banda estrecha vale ±3 vóxeles (antes del engordado).
 */
export function voxelize(mesh: Mesh, grid: Grid, onProgress?: (f: number) => void): Voxels {
  const { nx, ny, nz, voxel } = grid
  for (const [name, v] of [['nx', nx], ['ny', ny], ['nz', nz]] as const) {
    if (!Number.isInteger(v) || v <= 0) throw new Error(`voxelize: ${name} = ${v} no es un tamaño de rejilla válido`)
  }
  if (!(voxel > 0) || !Number.isFinite(voxel)) {
    throw new Error(`voxelize: tamaño de vóxel ${voxel} no válido`)
  }
  const N = nx * ny * nz
  const nxy = nx * ny
  let lastProgress = -1
  const report = (f: number) => {
    if (onProgress && f > lastProgress) {
      lastProgress = f
      onProgress(f > 1 ? 1 : f)
    }
  }

  report(0)
  const t0 = prepare(mesh)
  report(0.08)
  const { t, bvh } = buildBvh(t0)
  qStack = new Int32Array(t.n + 2)
  report(0.2)
  const adj = buildAdjacency(t)
  const open = adj.boundaryEdges > 0
  report(0.28)

  // 1. Candidatas: la caja de cada triángulo, expandida BAND vóxeles.
  const band = new Uint8Array(N)
  const reach = BAND * voxel
  const inv = 1 / voxel
  for (let i = 0; i < t.n; i++) {
    const o = i * 9
    for (let k = 0; k < 3; k++) {
      const a = t.tri[o + k]
      const b = t.tri[o + 3 + k]
      const c = t.tri[o + 6 + k]
      const lo = (Math.min(a, b, c) - reach) * inv - 0.5
      const hi = (Math.max(a, b, c) + reach) * inv - 0.5
      // Se guarda por eje y se convierte a celdas después: la caja es la intersección de las tres.
      boxLo[k] = lo
      boxHi[k] = hi
    }
    const i0 = Math.max(0, Math.ceil(boxLo[0]))
    const i1 = Math.min(nx - 1, Math.floor(boxHi[0]))
    const j0 = Math.max(0, Math.ceil(boxLo[1]))
    const j1 = Math.min(ny - 1, Math.floor(boxHi[1]))
    const k0 = Math.max(0, Math.ceil(boxLo[2]))
    const k1 = Math.min(nz - 1, Math.floor(boxHi[2]))
    for (let k = k0; k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        const row = nx * (j + ny * k)
        for (let ii = i0; ii <= i1; ii++) band[row + ii] = 1
      }
    }
  }
  report(0.36)

  // 2. Distancia exacta y signo en la banda.
  const sdf = new Float32Array(N)
  const maxD2 = reach * reach
  const { vertN, edgeN, edgeOf } = adj
  const tn = t.nrm
  for (let k = 0; k < nz; k++) {
    const pz = (k + 0.5) * voxel
    for (let j = 0; j < ny; j++) {
      const py = (j + 0.5) * voxel
      let c = nx * (j + ny * k)
      for (let i = 0; i < nx; i++, c++) {
        if (band[c] === 0) continue
        const px = (i + 0.5) * voxel
        const dist = closestPoint(px, py, pz, maxD2, bvh, t.tri)
        if (dist < 0) {
          band[c] = 0 // candidata que no llega a la banda: la inundación puede pasar por ella
          continue
        }
        band[c] = 1
        let inside: boolean
        if (open) {
          inside = windingNumber(px, py, pz, bvh, t.tri) > 0.5
        } else {
          // Normal con pesos angulares de la característica más cercana.
          const ti = hitTri
          let nxw: number
          let nyw: number
          let nzw: number
          if (hitFeat === 0) {
            nxw = tn[3 * ti]
            nyw = tn[3 * ti + 1]
            nzw = tn[3 * ti + 2]
          } else if (hitFeat <= 3) {
            const s = 3 * edgeOf[3 * ti + hitFeat - 1]
            nxw = edgeN[s]
            nyw = edgeN[s + 1]
            nzw = edgeN[s + 2]
          } else {
            const v = 3 * t.idx[3 * ti + hitFeat - 4]
            nxw = vertN[v]
            nyw = vertN[v + 1]
            nzw = vertN[v + 2]
          }
          inside =
            (px - hitX) * nxw + (py - hitY) * nyw + (pz - hitZ) * nzw < 0
        }
        sdf[c] = inside ? -dist : dist
      }
    }
    if ((k & 7) === 7) report(0.36 + (0.44 * (k + 1)) / nz)
  }
  report(0.8)

  // 3. Mallas abiertas: el número de enrollamiento decide qué celdas de fuera de la banda son
  // interiores, para que la inundación no se cuele por los huecos de la malla. En los bloques
  // que tocan la banda se decide celda a celda (están cerca de la superficie, donde el número
  // de enrollamiento cambia rápido); en los demás, con un solo valor en el centro del bloque.
  // 0 = sin decidir, 1 = exterior, 2 = interior sellado.
  const state = new Uint8Array(N)
  if (open) {
    const bx = Math.ceil(nx / SEAL_BLOCK)
    const by = Math.ceil(ny / SEAL_BLOCK)
    const bz = Math.ceil(nz / SEAL_BLOCK)
    const hasBand = new Uint8Array(bx * by * bz)
    for (let k = 0; k < nz; k++) {
      const bk = Math.floor(k / SEAL_BLOCK)
      for (let j = 0; j < ny; j++) {
        const row = nx * (j + ny * k)
        const brow = bx * (Math.floor(j / SEAL_BLOCK) + by * bk)
        for (let i = 0; i < nx; i++) {
          if (band[row + i]) hasBand[brow + Math.floor(i / SEAL_BLOCK)] = 1
        }
      }
    }
    for (let bk = 0; bk < bz; bk++) {
      const k0 = bk * SEAL_BLOCK
      const k1 = Math.min(nz, k0 + SEAL_BLOCK)
      for (let bj = 0; bj < by; bj++) {
        const j0 = bj * SEAL_BLOCK
        const j1 = Math.min(ny, j0 + SEAL_BLOCK)
        for (let bi = 0; bi < bx; bi++) {
          const i0 = bi * SEAL_BLOCK
          const i1 = Math.min(nx, i0 + SEAL_BLOCK)
          if (!hasBand[bx * (bj + by * bk) + bi]) {
            const w = windingNumber(
              ((i0 + i1) / 2) * voxel,
              ((j0 + j1) / 2) * voxel,
              ((k0 + k1) / 2) * voxel,
              bvh,
              t.tri,
            )
            if (w <= 0.5) continue
            for (let k = k0; k < k1; k++) {
              for (let j = j0; j < j1; j++) {
                const row = nx * (j + ny * k)
                for (let i = i0; i < i1; i++) state[row + i] = 2
              }
            }
            continue
          }
          for (let k = k0; k < k1; k++) {
            const pz = (k + 0.5) * voxel
            for (let j = j0; j < j1; j++) {
              const py = (j + 0.5) * voxel
              const row = nx * (j + ny * k)
              for (let i = i0; i < i1; i++) {
                const c = row + i
                if (band[c]) continue
                if (windingNumber((i + 0.5) * voxel, py, pz, bvh, t.tri) > 0.5) state[c] = 2
              }
            }
          }
        }
      }
    }
    report(0.86)
  }

  // 4. Inundación desde una esquina del túnel (que es exterior) por las celdas fuera de la banda.
  const queue = new Int32Array(N)
  let head = 0
  let tail = 0
  const seed = (c: number) => {
    if (state[c] === 0 && band[c] === 0) {
      state[c] = 1
      queue[tail++] = c
    }
  }
  seed(0)
  if (head === tail) {
    // La esquina está tapada por el modelo: se prueba con las otras y, si tampoco, con todo el borde.
    seed(nx - 1)
    seed(nx * (ny - 1))
    seed(nx * (ny - 1) + nx - 1)
    seed(nxy * (nz - 1))
    seed(nxy * (nz - 1) + nx - 1)
    seed(nxy * (nz - 1) + nx * (ny - 1))
    seed(nxy * (nz - 1) + nx * (ny - 1) + nx - 1)
    if (head === tail) {
      for (let k = 0; k < nz; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
              seed(i + nx * (j + ny * k))
            }
          }
        }
      }
    }
  }
  while (head < tail) {
    const c = queue[head++]
    const i = c % nx
    const r = (c - i) / nx
    const j = r % ny
    const k = (r - j) / ny
    if (i > 0 && state[c - 1] === 0 && band[c - 1] === 0) {
      state[c - 1] = 1
      queue[tail++] = c - 1
    }
    if (i < nx - 1 && state[c + 1] === 0 && band[c + 1] === 0) {
      state[c + 1] = 1
      queue[tail++] = c + 1
    }
    if (j > 0 && state[c - nx] === 0 && band[c - nx] === 0) {
      state[c - nx] = 1
      queue[tail++] = c - nx
    }
    if (j < ny - 1 && state[c + nx] === 0 && band[c + nx] === 0) {
      state[c + nx] = 1
      queue[tail++] = c + nx
    }
    if (k > 0 && state[c - nxy] === 0 && band[c - nxy] === 0) {
      state[c - nxy] = 1
      queue[tail++] = c - nxy
    }
    if (k < nz - 1 && state[c + nxy] === 0 && band[c + nxy] === 0) {
      state[c + nxy] = 1
      queue[tail++] = c + nxy
    }
  }
  report(0.9)

  // 5. Engordado y material.
  const fatten = FATTEN * voxel
  const far = BAND * voxel
  const material = new Uint8Array(N)
  let solidCells = 0
  const columns = new Uint8Array(ny * nz)
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      let c = nx * (j + ny * k)
      for (let i = 0; i < nx; i++, c++) {
        let solid: boolean
        if (band[c]) {
          const v = sdf[c] - fatten
          sdf[c] = v
          solid = v < 0
        } else if (state[c] === 1) {
          sdf[c] = far - fatten
          solid = false
        } else {
          sdf[c] = -far - fatten
          solid = true
        }
        if (solid) {
          material[c] = 1
          solidCells++
          columns[j + ny * k] = 1
        }
      }
    }
  }
  let cols = 0
  for (let i = 0; i < columns.length; i++) cols += columns[i]
  const frontalArea = cols * voxel * voxel

  // 6. Fracción de celdas de sólido con fluido a ambos lados en algún eje (espesor ≤ 3 vóxeles).
  let thin = 0
  if (solidCells > 0) {
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        let c = nx * (j + ny * k)
        for (let i = 0; i < nx; i++, c++) {
          if (!material[c]) continue
          let isThin = false
          for (let axis = 0; axis < 3 && !isThin; axis++) {
            const stride = axis === 0 ? 1 : axis === 1 ? nx : nxy
            const lo = axis === 0 ? i : axis === 1 ? j : k
            const hi = axis === 0 ? nx : axis === 1 ? ny : nz
            let fwd = 0
            while (fwd < 3 && lo + 1 + fwd < hi && material[c + (1 + fwd) * stride]) fwd++
            if (fwd === 3 || lo + 1 + fwd >= hi) continue
            let back = 0
            while (back < 3 && lo - 1 - back >= 0 && material[c - (1 + back) * stride]) back++
            if (back === 3 || lo - 1 - back < 0) continue
            if (fwd + back + 1 <= 3) isThin = true
          }
          if (isThin) thin++
        }
      }
    }
  }
  report(1)

  return {
    material,
    sdf,
    frontalArea,
    solidCells,
    thinFraction: solidCells > 0 ? thin / solidCells : 0,
  }
}
