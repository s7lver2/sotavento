// Parsers de modelos 3D (M3): STL binario y ASCII, OBJ y GLB 2.0.
// Sin dependencias ni APIs de DOM: el mismo código corre en un Web Worker y en Node.
// Todos devuelven el `Mesh` del contrato (posiciones Float32 e índices Uint32).

import type { Mesh } from './types'
import { loadDraco, decodeDracoMesh } from './draco'

// ───────────────────────────── utilidades ─────────────────────────────

/** Lee hasta `max` números separados por espacios en text[from, to). Devuelve cuántos ha leído. */
function readNumbers(text: string, from: number, to: number, out: Float64Array, max: number): number {
  let count = 0
  let p = from
  while (p < to && count < max) {
    while (p < to && text.charCodeAt(p) <= 32) p++
    if (p >= to) break
    let q = p
    while (q < to && text.charCodeAt(q) > 32) q++
    out[count++] = Number(text.slice(p, q))
    p = q
  }
  return count
}

/**
 * Sopa de triángulos (3 vértices por triángulo) → malla indexada con los vértices idénticos
 * soldados. El STL guarda cada triángulo por su cuenta; soldar reduce mucho la memoria y deja
 * la malla lista para calcular normales de arista y de vértice.
 */
function weldSoup(pos: Float32Array): Mesh {
  const n = pos.length / 3
  const bits = new Uint32Array(pos.buffer, pos.byteOffset, pos.length)
  let cap = 16
  while (cap < n * 2) cap *= 2
  const mask = cap - 1
  const table = new Int32Array(cap).fill(-1)
  const remap = new Uint32Array(n)
  const out = new Float32Array(n * 3)
  let unique = 0
  for (let v = 0; v < n; v++) {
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
        remap[v] = unique
        out[3 * unique] = x
        out[3 * unique + 1] = y
        out[3 * unique + 2] = z
        unique++
        break
      }
      const r = remap[u]
      if (out[3 * r] === x && out[3 * r + 1] === y && out[3 * r + 2] === z) {
        remap[v] = r
        break
      }
      h = (h + 1) & mask
    }
  }
  const indices = new Uint32Array(n)
  for (let v = 0; v < n; v++) indices[v] = remap[v]
  return { positions: out.slice(0, unique * 3), indices }
}

// ───────────────────────────────── STL ─────────────────────────────────

/** STL binario: 80 bytes de cabecera, u32 con el número de triángulos y 50 bytes por triángulo. */
function parseStlBinary(view: DataView, n: number): Mesh {
  const pos = new Float32Array(n * 9)
  let o = 84
  for (let t = 0; t < n; t++) {
    o += 12 // normal del facet: se ignora, se recalcula
    for (let v = 0; v < 9; v++) {
      pos[t * 9 + v] = view.getFloat32(o, true)
      o += 4
    }
    o += 2 // atributo
  }
  return weldSoup(pos)
}

/** STL ASCII: se leen las líneas «vertex x y z»; las normales se ignoran. */
function parseStlAscii(text: string): Mesh {
  const pos: number[] = []
  const nums = new Float64Array(3)
  const n = text.length
  let i = 0
  while (i < n) {
    let j = text.indexOf('\n', i)
    if (j < 0) j = n
    let p = i
    while (p < j && text.charCodeAt(p) <= 32) p++
    if (j - p >= 6 && text.startsWith('vertex', p)) {
      const k = readNumbers(text, p + 6, j, nums, 3)
      if (k !== 3) throw new Error(`STL ASCII: línea «vertex» con ${k} coordenadas`)
      pos.push(nums[0], nums[1], nums[2])
    }
    i = j + 1
  }
  if (pos.length === 0) throw new Error('STL ASCII: no se ha encontrado ningún triángulo')
  if (pos.length % 9 !== 0) throw new Error('STL ASCII: el número de vértices no es múltiplo de 3')
  return weldSoup(new Float32Array(pos))
}

/** STL binario o ASCII (se distinguen por el tamaño exacto del fichero y por el texto). */
export function parseStl(buf: ArrayBuffer): Mesh {
  if (buf.byteLength < 84) throw new Error('STL: fichero demasiado corto')
  const view = new DataView(buf)
  const n = view.getUint32(80, true)
  // Binario: el tamaño cuadra exactamente con el número de triángulos de la cabecera.
  if (84 + 50 * n === buf.byteLength) return parseStlBinary(view, n)
  // ASCII: empieza por «solid» y no lleva bytes nulos en la cabecera.
  const head = new Uint8Array(buf, 0, Math.min(256, buf.byteLength))
  let printable = true
  for (let i = 0; i < head.length; i++) {
    if (head[i] === 0) {
      printable = false
      break
    }
  }
  if (printable) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buf))
    if (/^\s*solid/i.test(text) || /facet\s+normal/i.test(text)) return parseStlAscii(text)
  }
  // Binario con la cabecera mal: se usa el número de triángulos si cabe.
  if (n > 0 && 84 + 50 * n <= buf.byteLength) return parseStlBinary(view, n)
  throw new Error('STL: no se reconoce el formato (ni binario ni ASCII)')
}

// ───────────────────────────────── OBJ ─────────────────────────────────

/**
 * OBJ: posiciones (v) e índices (f). Los polígonos de más de 3 lados se triangulan en abanico
 * desde el primer vértice. Se ignoran materiales (mtllib, usemtl), normales (vn), texturas (vt)
 * y grupos; si el fichero trae varios objetos, sus triángulos se unen en una sola malla.
 */
export function parseObj(text: string): Mesh {
  const positions: number[] = []
  const indices: number[] = []
  const nums = new Float64Array(3)
  const poly: number[] = []
  const n = text.length
  let i = 0
  while (i < n) {
    let j = text.indexOf('\n', i)
    if (j < 0) j = n
    let p = i
    while (p < j && text.charCodeAt(p) <= 32) p++
    if (p < j) {
      const c = text.charCodeAt(p)
      const c2 = p + 1 < j ? text.charCodeAt(p + 1) : 32
      if (c === 118 /* v */ && c2 <= 32) {
        const k = readNumbers(text, p + 2, j, nums, 3)
        if (k !== 3) throw new Error(`OBJ: línea «v» con ${k} coordenadas`)
        positions.push(nums[0], nums[1], nums[2])
      } else if (c === 102 /* f */ && c2 <= 32) {
        poly.length = 0
        let q = p + 2
        while (q < j) {
          while (q < j && text.charCodeAt(q) <= 32) q++
          if (q >= j) break
          let e = q
          while (e < j && text.charCodeAt(e) > 32) e++
          // «v», «v/vt», «v//vn» o «v/vt/vn»: solo cuenta el primer campo.
          let slash = q
          while (slash < e && text.charCodeAt(slash) !== 47 /* / */) slash++
          let vi = Number(text.slice(q, slash))
          if (!Number.isInteger(vi) || vi === 0) {
            throw new Error(`OBJ: índice de cara no válido «${text.slice(q, e)}»`)
          }
          if (vi < 0) vi = positions.length / 3 + vi + 1 // relativo al final
          poly.push(vi - 1)
          q = e
        }
        for (let k = 1; k + 1 < poly.length; k++) indices.push(poly[0], poly[k], poly[k + 1])
      }
    }
    i = j + 1
  }
  const nv = positions.length / 3
  if (indices.length === 0) throw new Error('OBJ: no se ha encontrado ninguna cara')
  for (const vi of indices) {
    if (vi < 0 || vi >= nv) throw new Error(`OBJ: la cara usa el vértice ${vi + 1}, pero solo hay ${nv}`)
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

// ───────────────────────────────── GLB ─────────────────────────────────

/** Matriz 4×4 por columnas (como en glTF). */
type Mat4 = number[]

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }

/** Extensiones que cambian la geometría y que no se pueden leer sin un decodificador. */
const DRACO = 'KHR_draco_mesh_compression'
const MESHOPT = 'EXT_meshopt_compression'

interface GltfNode {
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
}

interface GltfPrimitive {
  attributes?: Record<string, number>
  indices?: number
  mode?: number
  extensions?: Record<string, unknown>
}

interface GltfAccessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  normalized?: boolean
  count: number
  type: string
  sparse?: unknown
}

interface GltfBufferView {
  buffer?: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
  extensions?: Record<string, unknown>
}

/** Lo que se lee del JSON de un GLB: solo lo que afecta a la geometría. */
interface Gltf {
  extensionsUsed?: string[]
  extensionsRequired?: string[]
  nodes?: GltfNode[]
  meshes?: { primitives?: GltfPrimitive[] }[]
  accessors?: GltfAccessor[]
  bufferViews?: GltfBufferView[]
  buffers?: { byteLength: number }[]
  scenes?: { nodes?: number[] }[]
  scene?: number
}

/** Matriz local de un nodo: la `matrix` si la trae, o T·R·S con translation/rotation/scale. */
function nodeLocalMatrix(node: GltfNode): Mat4 {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix.slice()
  const t = node.translation ?? [0, 0, 0]
  const q = node.rotation ?? [0, 0, 0, 1]
  const s = node.scale ?? [1, 1, 1]
  const [x, y, z, w] = q
  const xx = x * x
  const yy = y * y
  const zz = z * z
  const xy = x * y
  const xz = x * z
  const yz = y * z
  const wx = w * x
  const wy = w * y
  const wz = w * z
  return [
    (1 - 2 * (yy + zz)) * s[0],
    2 * (xy + wz) * s[0],
    2 * (xz - wy) * s[0],
    0,
    2 * (xy - wz) * s[1],
    (1 - 2 * (xx + zz)) * s[1],
    2 * (yz + wx) * s[1],
    0,
    2 * (xz + wy) * s[2],
    2 * (yz - wx) * s[2],
    (1 - 2 * (xx + yy)) * s[2],
    0,
    t[0],
    t[1],
    t[2],
    1,
  ]
}

/** a·b (b se aplica primero). */
function mulMat(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
    }
  }
  return out
}

/** Determinante del bloque 3×3: negativo si el nodo espeja la geometría. */
function det3(m: Mat4): number {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6] - m[5] * m[2])
  )
}

/** Devuelve el bufferView si se puede leer tal cual, sin descompresión. */
function plainBufferView(bv: GltfBufferView | undefined, what: string): GltfBufferView {
  if (!bv) throw new Error(`GLB: ${what} no tiene bufferView`)
  if (bv.extensions?.[MESHOPT]) throw new Error('GLB con compresión meshopt: no soportado')
  return bv
}

/** Lee un accessor como float64 (con la normalización de enteros que indica glTF). */
function readFloats(gltf: Gltf, bin: ArrayBuffer, index: number, expectSize: number): Float64Array {
  const acc = gltf.accessors?.[index]
  if (!acc) throw new Error(`GLB: falta el accessor ${index}`)
  if (acc.sparse) throw new Error('GLB: los accessors dispersos (sparse) no están soportados')
  const size = TYPE_SIZE[acc.type]
  if (size !== expectSize) {
    throw new Error(`GLB: el accessor ${index} es ${acc.type} y se esperaba un tamaño ${expectSize}`)
  }
  const bv = plainBufferView(gltf.bufferViews?.[acc.bufferView ?? -1], `el accessor ${index}`)
  if ((bv.buffer ?? 0) !== 0) throw new Error('GLB: solo se admite el buffer 0 (el del propio fichero)')
  const comp = acc.componentType
  const csize = COMPONENT_BYTES[comp]
  if (!csize) throw new Error(`GLB: tipo de componente ${comp} desconocido`)
  const count = acc.count
  const stride = bv.byteStride ?? size * csize
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const need = count > 0 ? (count - 1) * stride + size * csize : 0
  if (base < 0 || base + need > bin.byteLength) {
    throw new Error(`GLB: el accessor ${index} se sale del bloque binario`)
  }
  const view = new DataView(bin, base, need)
  const out = new Float64Array(count * size)
  const norm = acc.normalized === true
  for (let i = 0; i < count; i++) {
    const o = i * stride
    for (let k = 0; k < size; k++) {
      let v: number
      switch (comp) {
        case 5126:
          v = view.getFloat32(o + k * 4, true)
          break
        case 5125:
          v = view.getUint32(o + k * 4, true)
          break
        case 5123:
          v = view.getUint16(o + k * 2, true)
          break
        case 5122:
          v = view.getInt16(o + k * 2, true)
          break
        case 5121:
          v = view.getUint8(o + k)
          break
        default:
          v = view.getInt8(o + k)
      }
      if (norm) {
        if (comp === 5121) v /= 255
        else if (comp === 5123) v /= 65535
        else if (comp === 5120) v = Math.max(v / 127, -1)
        else if (comp === 5122) v = Math.max(v / 32767, -1)
      }
      out[i * size + k] = v
    }
  }
  return out
}

/** Lee un accessor de índices (SCALAR) como uint32. */
function readIndices(gltf: Gltf, bin: ArrayBuffer, index: number): Uint32Array {
  const acc = gltf.accessors?.[index]
  if (!acc) throw new Error(`GLB: falta el accessor de índices ${index}`)
  if (acc.sparse) throw new Error('GLB: los accessors dispersos (sparse) no están soportados')
  if (acc.type !== 'SCALAR') throw new Error(`GLB: el accessor de índices ${index} no es SCALAR`)
  const bv = plainBufferView(gltf.bufferViews?.[acc.bufferView ?? -1], `el accessor de índices ${index}`)
  if ((bv.buffer ?? 0) !== 0) throw new Error('GLB: solo se admite el buffer 0 (el del propio fichero)')
  const comp = acc.componentType
  const csize = COMPONENT_BYTES[comp]
  if (!csize || comp === 5126) throw new Error(`GLB: índices con tipo de componente ${comp} no válidos`)
  const count = acc.count
  const stride = bv.byteStride ?? csize
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const need = count > 0 ? (count - 1) * stride + csize : 0
  if (base < 0 || base + need > bin.byteLength) {
    throw new Error(`GLB: el accessor de índices ${index} se sale del bloque binario`)
  }
  const view = new DataView(bin, base, need)
  const out = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const o = i * stride
    switch (comp) {
      case 5125:
        out[i] = view.getUint32(o, true)
        break
      case 5123:
        out[i] = view.getUint16(o, true)
        break
      case 5121:
        out[i] = view.getUint8(o)
        break
      default:
        throw new Error(`GLB: índices con tipo de componente ${comp} no válidos`)
    }
  }
  return out
}

/** Nodos raíz: los de la escena activa o, si no hay escenas, los que no son hijos de nadie. */
function rootNodes(gltf: Gltf): number[] {
  const nodes = gltf.nodes ?? []
  const scene = gltf.scenes?.[gltf.scene ?? 0]
  if (scene?.nodes?.length) return scene.nodes
  const isChild = new Uint8Array(nodes.length)
  for (const node of nodes) for (const c of node.children ?? []) if (c < nodes.length) isChild[c] = 1
  const roots: number[] = []
  for (let i = 0; i < nodes.length; i++) if (!isChild[i]) roots.push(i)
  return roots
}

/**
 * GLB 2.0: recorre los nodos de la escena, aplica a cada malla la transformación de mundo
 * (matriz o TRS, acumulada por la jerarquía) y une todas las mallas en una sola. Se ignoran
 * materiales, texturas y animaciones. Las primitivas comprimidas con KHR_draco_mesh_compression
 * se decodifican con el decodificador Draco vendorizado. meshopt sigue sin soportarse.
 */
export async function parseGlb(buf: ArrayBuffer): Promise<Mesh> {
  if (buf.byteLength < 20) throw new Error('GLB: fichero demasiado corto')
  const view = new DataView(buf)
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('GLB: falta la firma «glTF»')
  const version = view.getUint32(4, true)
  if (version !== 2) throw new Error(`GLB: versión ${version} no soportada (solo la 2)`)
  const total = Math.min(view.getUint32(8, true), buf.byteLength)

  let gltf: Gltf | null = null
  let bin: ArrayBuffer | null = null
  let offset = 12
  while (offset + 8 <= total) {
    const len = view.getUint32(offset, true)
    const type = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + len > buf.byteLength) throw new Error('GLB: un bloque se sale del fichero')
    if (type === 0x4e4f534a) {
      gltf = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buf, start, len))) as Gltf
    } else if (type === 0x004e4942) {
      bin = buf.slice(start, start + len)
    }
    offset = start + len
  }
  if (!gltf) throw new Error('GLB: no hay bloque JSON')
  if (!bin) throw new Error('GLB: no hay bloque binario (la geometría no está en el fichero)')
  // La compresión meshopt cambia los bytes de la geometría: sin decodificador no hay nada
  // que leer, así que se avisa antes de tocar ningún accessor. Draco sí se decodifica más
  // abajo cuando se encuentra una primitiva con KHR_draco_mesh_compression.
  if (gltf.extensionsRequired?.includes(MESHOPT)) {
    throw new Error('GLB con compresión meshopt: no soportado')
  }

  const nodes = gltf.nodes ?? []
  const meshes = gltf.meshes ?? []
  const positions: number[] = []
  const indices: number[] = []
  const visited = new Uint8Array(nodes.length)
  const stack: { node: number; world: Mat4 }[] = []
  for (const r of rootNodes(gltf)) stack.push({ node: r, world: IDENTITY })

  while (stack.length > 0) {
    const { node: ni, world: parent } = stack.pop()!
    if (ni >= nodes.length || visited[ni]) continue
    visited[ni] = 1
    const node = nodes[ni]
    const world = mulMat(parent, nodeLocalMatrix(node))
    for (const c of node.children ?? []) stack.push({ node: c, world })

    if (node.mesh === undefined) continue
    const mesh = meshes[node.mesh]
    if (!mesh) throw new Error(`GLB: el nodo ${ni} apunta a la malla ${node.mesh}, que no existe`)
    const flip = det3(world) < 0 // nodo espejado: se invierte el sentido de los triángulos
    for (const prim of mesh.primitives ?? []) {
      const mode = prim.mode ?? 4
      if (mode < 4 || mode > 6) continue // puntos y líneas: no son superficie
      const draco = prim.extensions?.[DRACO] as { bufferView: number } | undefined
      let p: Float64Array
      let nv: number
      let src: Uint32Array
      if (draco) {
        const decoded = await decodeDracoPrimitive(gltf, bin, draco)
        p = decoded.positions
        nv = p.length / 3
        src = decoded.indices
      } else {
        const posAcc = prim.attributes?.POSITION
        if (posAcc === undefined) continue
        p = readFloats(gltf, bin, posAcc, 3)
        nv = p.length / 3
        if (prim.indices !== undefined) {
          src = readIndices(gltf, bin, prim.indices)
        } else {
          src = new Uint32Array(nv)
          for (let v = 0; v < nv; v++) src[v] = v
        }
      }
      const base = positions.length / 3
      for (let v = 0; v < nv; v++) {
        const x = p[3 * v]
        const y = p[3 * v + 1]
        const z = p[3 * v + 2]
        positions.push(
          world[0] * x + world[4] * y + world[8] * z + world[12],
          world[1] * x + world[5] * y + world[9] * z + world[13],
          world[2] * x + world[6] * y + world[10] * z + world[14],
        )
      }
      for (let v = 0; v < src.length; v++) {
        if (src[v] >= nv) throw new Error(`GLB: índice ${src[v]} fuera de rango (la malla tiene ${nv} vértices)`)
      }
      const push = (a: number, b: number, c: number) => {
        if (flip) indices.push(base + a, base + c, base + b)
        else indices.push(base + a, base + b, base + c)
      }
      if (mode === 4) {
        for (let t = 0; t + 2 < src.length; t += 3) push(src[t], src[t + 1], src[t + 2])
      } else if (mode === 5) {
        // Tira de triángulos: el sentido se alterna.
        for (let t = 0; t + 2 < src.length; t++) {
          if (t % 2 === 0) push(src[t], src[t + 1], src[t + 2])
          else push(src[t + 1], src[t], src[t + 2])
        }
      } else {
        // Abanico: todos los triángulos comparten el primer vértice.
        for (let t = 1; t + 1 < src.length; t++) push(src[0], src[t], src[t + 1])
      }
    }
  }

  if (indices.length === 0) throw new Error('GLB: no se ha encontrado ninguna malla con triángulos')
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/** Decodifica una primitiva GLB comprimida con KHR_draco_mesh_compression. */
async function decodeDracoPrimitive(
  gltf: Gltf,
  bin: ArrayBuffer,
  draco: { bufferView: number },
): Promise<{ positions: Float64Array; indices: Uint32Array }> {
  const bv = gltf.bufferViews?.[draco.bufferView]
  if (!bv) throw new Error('GLB: el bufferView de Draco no existe')
  if ((bv.buffer ?? 0) !== 0) throw new Error('GLB: solo se admite el buffer 0 (el del propio fichero)')
  const base = bv.byteOffset ?? 0
  const bytes = new Uint8Array(bin, base, bv.byteLength)
  return decodeDracoMesh(bytes)
}
