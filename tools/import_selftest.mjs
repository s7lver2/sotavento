#!/usr/bin/env node
// Autotest de la importación (M3): parsers, colocación en el túnel y voxelización.
// Genera sus propias mallas y las compara con la solución analítica; si existe catalog/raw/,
// usa también los modelos reales (GLB de Kenney y Mint, STL del Smithsonian).
//
// Uso: node tools/import_selftest.mjs
// Sale con código 0 si todo pasa y 1 si hay algún FAIL.

import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')

/** Carga los módulos TypeScript de web/src/import con el servidor de Vite en modo SSR. */
async function loadImport() {
  const require = createRequire(path.join(WEB, 'package.json'))
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
  const server = await createServer({
    root: WEB,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
  })
  const [parsers, placer, vox] = await Promise.all([
    server.ssrLoadModule('/src/import/parsers.ts'),
    server.ssrLoadModule('/src/import/place.ts'),
    server.ssrLoadModule('/src/import/voxelize.ts'),
  ])
  return { ...parsers, ...placer, ...vox, server }
}

// ───────────────────────────── utilidades ─────────────────────────────

let failures = 0
let checks = 0

function check(name, ok, detail = '') {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const fmt = (v, digits = 3) => v.toFixed(digits)

function mesh(positions, indices) {
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/** Volumen con signo (positivo si las normales apuntan hacia fuera). */
function signedVolume(m) {
  const p = m.positions
  let vol = 0
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t] * 3
    const b = m.indices[t + 1] * 3
    const c = m.indices[t + 2] * 3
    vol +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
      p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return vol / 6
}

/** Invierte el sentido de todos los triángulos (deja la geometría intacta). */
function flip(m) {
  const idx = new Uint32Array(m.indices)
  for (let t = 0; t < idx.length; t += 3) {
    const tmp = idx[t + 1]
    idx[t + 1] = idx[t + 2]
    idx[t + 2] = tmp
  }
  return { positions: new Float32Array(m.positions), indices: idx }
}

function bboxOf(m) {
  const p = m.positions
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let v = 0; v < p.length; v += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[v + k] < min[k]) min[k] = p[v + k]
      if (p[v + k] > max[k]) max[k] = p[v + k]
    }
  }
  return { min, max }
}

const fmtBox = (b) =>
  `[${b.min.map((v) => v.toFixed(3)).join(', ')}] → [${b.max.map((v) => v.toFixed(3)).join(', ')}]`

// ─────────────────────────── generadores ───────────────────────────

/**
 * Esfera UV cerrada, con el eje en z. Con `skipRings` > 0 quita los anillos del polo norte
 * (deja un casquete abierto).
 */
function uvSphere(center, r, segU, segV, skipRings = 0) {
  const positions = []
  const indices = []
  const [cx, cy, cz] = center
  positions.push(cx, cy, cz + r)
  for (let j = 1; j < segV; j++) {
    const phi = (Math.PI * j) / segV
    for (let i = 0; i < segU; i++) {
      const th = (2 * Math.PI * i) / segU
      positions.push(
        cx + r * Math.sin(phi) * Math.cos(th),
        cy + r * Math.sin(phi) * Math.sin(th),
        cz + r * Math.cos(phi),
      )
    }
  }
  positions.push(cx, cy, cz - r)
  const south = 1 + (segV - 1) * segU
  const ring = (j, i) => 1 + (j - 1) * segU + (i % segU)
  for (let i = 0; i < segU; i++) {
    if (skipRings === 0) indices.push(0, ring(1, i), ring(1, i + 1))
    for (let j = Math.max(1, skipRings); j < segV - 1; j++) {
      const a = ring(j, i)
      const b = ring(j, i + 1)
      const c = ring(j + 1, i)
      const d = ring(j + 1, i + 1)
      indices.push(a, c, d, a, d, b)
    }
    indices.push(south, ring(segV - 1, i + 1), ring(segV - 1, i))
  }
  const m = mesh(positions, indices)
  return signedVolume(m) < 0 ? flip(m) : m
}

/** Toro cerrado con el eje en z. */
function torus(center, R, r, segU, segV) {
  const positions = []
  const indices = []
  const [cx, cy, cz] = center
  for (let j = 0; j < segU; j++) {
    const u = (2 * Math.PI * j) / segU
    for (let i = 0; i < segV; i++) {
      const v = (2 * Math.PI * i) / segV
      const q = R + r * Math.cos(v)
      positions.push(cx + q * Math.cos(u), cy + q * Math.sin(u), cz + r * Math.sin(v))
    }
  }
  const at = (j, i) => (j % segU) * segV + (i % segV)
  for (let j = 0; j < segU; j++) {
    for (let i = 0; i < segV; i++) {
      const a = at(j, i)
      const b = at(j + 1, i)
      const c = at(j, i + 1)
      const d = at(j + 1, i + 1)
      indices.push(a, b, d, a, d, c)
    }
  }
  const m = mesh(positions, indices)
  return signedVolume(m) < 0 ? flip(m) : m
}

/** Caja alineada con los ejes (12 triángulos, cerrada). */
function box(min, max) {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const positions = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]
  const indices = [
    0, 2, 1, 0, 3, 2, // z = z0
    4, 5, 6, 4, 6, 7, // z = z1
    0, 1, 5, 0, 5, 4, // y = y0
    3, 7, 6, 3, 6, 2, // y = y1
    0, 4, 7, 0, 7, 3, // x = x0
    1, 2, 6, 1, 6, 5, // x = x1
  ]
  const m = mesh(positions, indices)
  return signedVolume(m) < 0 ? flip(m) : m
}

/** Gira una malla alrededor del eje z (por su centro) y la devuelve nueva. */
function rotateZ(m, angle) {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const b = bboxOf(m)
  const ox = (b.min[0] + b.max[0]) / 2
  const oy = (b.min[1] + b.max[1]) / 2
  const out = new Float32Array(m.positions.length)
  for (let v = 0; v < m.positions.length; v += 3) {
    const x = m.positions[v] - ox
    const y = m.positions[v + 1] - oy
    out[v] = ox + c * x - s * y
    out[v + 1] = oy + s * x + c * y
    out[v + 2] = m.positions[v + 2]
  }
  return { positions: out, indices: new Uint32Array(m.indices) }
}

/** Elipsoide cerrado con el eje en z (para la prueba de rendimiento). */
function ellipsoid(center, a, b, c, segU, segV) {
  const positions = []
  const indices = []
  const [cx, cy, cz] = center
  positions.push(cx, cy, cz + c)
  for (let j = 1; j < segV; j++) {
    const phi = (Math.PI * j) / segV
    for (let i = 0; i < segU; i++) {
      const th = (2 * Math.PI * i) / segU
      positions.push(
        cx + a * Math.sin(phi) * Math.cos(th),
        cy + b * Math.sin(phi) * Math.sin(th),
        cz + c * Math.cos(phi),
      )
    }
  }
  positions.push(cx, cy, cz - c)
  const south = 1 + (segV - 1) * segU
  const ring = (j, i) => 1 + (j - 1) * segU + (i % segU)
  for (let i = 0; i < segU; i++) {
    indices.push(0, ring(1, i), ring(1, i + 1))
    for (let j = 1; j < segV - 1; j++) {
      const p0 = ring(j, i)
      const p1 = ring(j, i + 1)
      const p2 = ring(j + 1, i)
      const p3 = ring(j + 1, i + 1)
      indices.push(p0, p2, p3, p0, p3, p1)
    }
    indices.push(south, ring(segV - 1, i + 1), ring(segV - 1, i))
  }
  const m = mesh(positions, indices)
  return signedVolume(m) < 0 ? flip(m) : m
}

// ─────────────────────── escritor de ficheros de prueba ───────────────────────

function toStlBinary(m) {
  const n = m.indices.length / 3
  const buf = new ArrayBuffer(84 + 50 * n)
  const view = new DataView(buf)
  view.setUint32(80, n, true)
  let o = 84
  for (let t = 0; t < n; t++) {
    for (let v = 0; v < 3; v++) {
      const i = m.indices[3 * t + v] * 3
      view.setFloat32(o + 12 + v * 12, m.positions[i], true)
      view.setFloat32(o + 16 + v * 12, m.positions[i + 1], true)
      view.setFloat32(o + 20 + v * 12, m.positions[i + 2], true)
    }
    o += 50
  }
  return buf
}

function toStlAscii(m) {
  const lines = ['solid prueba']
  for (let t = 0; t < m.indices.length; t += 3) {
    lines.push('  facet normal 0 0 0', '    outer loop')
    for (let v = 0; v < 3; v++) {
      const i = m.indices[t + v] * 3
      lines.push(`      vertex ${m.positions[i]} ${m.positions[i + 1]} ${m.positions[i + 2]}`)
    }
    lines.push('    endloop', '  endfacet')
  }
  lines.push('endsolid prueba')
  return lines.join('\n')
}

function toObj(m) {
  const lines = ['# prueba', 'mtllib ignorado.mtl', 'o objeto']
  for (let v = 0; v < m.positions.length; v += 3) {
    lines.push(`v ${m.positions[v]} ${m.positions[v + 1]} ${m.positions[v + 2]}`)
  }
  for (let v = 0; v < m.positions.length; v += 3) {
    lines.push(`vn 0 0 1`, `vt 0.5 0.5`)
  }
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t] + 1, m.indices[t + 1] + 1, m.indices[t + 2] + 1]
    lines.push(`f ${a}/1/1 ${b}/2/2 ${c}/3/3`)
  }
  return lines.join('\n')
}

/**
 * GLB mínimo con una malla por nodo. Cada parte: { positions, indices, matrix | translation,
 * rotation, scale }. Los índices van en uint16 y el JSON se rellena con espacios.
 */
function toGlb(parts) {
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    accessors: [],
    bufferViews: [],
    buffers: [{ byteLength: 0 }],
    materials: [{ name: 'ignorado' }],
  }
  const chunks = []
  let offset = 0
  const push = (bytes) => {
    const pad = (4 - (bytes.length % 4)) % 4
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length })
    chunks.push(bytes, new Uint8Array(pad))
    offset += bytes.length + pad
    return json.bufferViews.length - 1
  }
  parts.forEach((part, i) => {
    const nv = part.positions.length / 3
    const pos = new Float32Array(part.positions)
    json.accessors.push({ bufferView: push(new Uint8Array(pos.buffer)), componentType: 5126, count: nv, type: 'VEC3' })
    const posAcc = json.accessors.length - 1
    const idx = new Uint16Array(part.indices)
    json.accessors.push({ bufferView: push(new Uint8Array(idx.buffer)), componentType: 5123, count: idx.length, type: 'SCALAR' })
    const idxAcc = json.accessors.length - 1
    json.meshes.push({ primitives: [{ attributes: { POSITION: posAcc }, indices: idxAcc, mode: 4, material: 0 }] })
    const node = { name: `nodo${i}`, mesh: i }
    if (part.matrix) node.matrix = part.matrix
    if (part.translation) node.translation = part.translation
    if (part.rotation) node.rotation = part.rotation
    if (part.scale) node.scale = part.scale
    json.nodes.push(node)
    json.scenes[0].nodes.push(i)
  })
  json.buffers[0].byteLength = offset
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + offset
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonBytes.length + jsonPad, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.set(jsonBytes, 20)
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20
  let o = 20 + jsonBytes.length + jsonPad
  view.setUint32(o, offset, true)
  view.setUint32(o + 4, 0x004e4942, true)
  o += 8
  for (const chunk of chunks) {
    out.set(chunk, o)
    o += chunk.length
  }
  return out.buffer
}

// ─────────────────────────────── pruebas ───────────────────────────────

const VOXEL = 0.02
const { parseStl, parseObj, parseGlb, place, voxelize, server } = await loadImport()

/** Compara el sdf de la banda y el material con una distancia analítica. */
function compareAnalytic(name, m, grid, analytic, toleranceVoxels = 0.05) {
  const { nx, ny, nz, voxel } = grid
  const N = nx * ny * nz
  const v = voxelize(m, grid)
  let maxErr = 0
  let bandCells = 0
  let diff = 0
  let solidAnalytic = 0
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const c = i + nx * (j + ny * k)
        const d = analytic((i + 0.5) * voxel, (j + 0.5) * voxel, (k + 0.5) * voxel)
        if (Math.abs(d) < 2.9 * voxel) {
          bandCells++
          const err = Math.abs(v.sdf[c] + 0.75 * voxel - d) / voxel
          if (err > maxErr) maxErr = err
        }
        const solid = d < 0.75 * voxel
        if (solid) solidAnalytic++
        if (solid !== (v.material[c] === 1)) diff++
      }
    }
  }
  check(
    `${name}: sdf en la banda frente al analítico`,
    maxErr < toleranceVoxels && bandCells > 0,
    `error máx ${fmt(maxErr, 4)} vóxel en ${bandCells} celdas de banda`,
  )
  check(
    `${name}: material frente al sólido analítico`,
    diff / N < 0.005,
    `${diff} celdas distintas de ${N} (${fmt((100 * diff) / N, 3)} %), sólido ${v.solidCells} frente a ${solidAnalytic}`,
  )
  return v
}

// 1. Esfera cerrada.
{
  const grid = { nx: 56, ny: 56, nz: 56, voxel: VOXEL }
  const center = [28 * VOXEL, 28 * VOXEL, 28 * VOXEL]
  const r = 16 * VOXEL
  const m = uvSphere(center, r, 128, 64)
  compareAnalytic('esfera', m, grid, (x, y, z) => Math.hypot(x - center[0], y - center[1], z - center[2]) - r)
}

// 2. Toro cerrado.
{
  const grid = { nx: 64, ny: 64, nz: 48, voxel: VOXEL }
  const center = [32 * VOXEL, 32 * VOXEL, 24 * VOXEL]
  const R = 14 * VOXEL
  const r = 6 * VOXEL
  const m = torus(center, R, r, 160, 96)
  compareAnalytic('toro', m, grid, (x, y, z) => {
    const q = Math.hypot(x - center[0], y - center[1]) - R
    return Math.hypot(q, z - center[2]) - r
  })
}

// 3. Cubo girado 30°: área frontal frente a la proyección analítica.
// El área voxelizada incluye el engordado (0,75 vóxel), así que la referencia es la proyección
// analítica engordada: A + P·ρ + π·ρ² (fórmula de Steiner para la suma de Minkowski con un disco).
{
  const a = 40 * VOXEL
  const grid = { nx: 100, ny: 100, nz: 100, voxel: VOXEL }
  const center = [50 * VOXEL, 50 * VOXEL, 50 * VOXEL]
  const half = a / 2
  const m = rotateZ(
    box([center[0] - half, center[1] - half, center[2] - half], [center[0] + half, center[1] + half, center[2] + half]),
    (30 * Math.PI) / 180,
  )
  const v = voxelize(m, grid)
  const theta = (30 * Math.PI) / 180
  const width = a * (Math.sin(theta) + Math.cos(theta))
  const area = a * width
  const perimeter = 2 * (a + width)
  const rho = 0.75 * VOXEL
  const reference = area + perimeter * rho + Math.PI * rho * rho
  const err = Math.abs(v.frontalArea - reference) / reference
  check(
    'cubo girado 30°: área frontal frente a la proyección analítica',
    err < 0.02,
    `${fmt(v.frontalArea, 4)} m² frente a ${fmt(reference, 4)} m² (error ${fmt(100 * err, 2)} %; sin engordar ${fmt(area, 4)} m²)`,
  )
}

// 4. Placa de 0,5 vóxel de grosor: sigue siendo sólida tras el engordado.
{
  const grid = { nx: 40, ny: 40, nz: 20, voxel: VOXEL }
  const t = 0.5 * VOXEL
  const m = box([10 * VOXEL, 10 * VOXEL, 10 * VOXEL], [30 * VOXEL, 30 * VOXEL, 10 * VOXEL + t])
  const v = voxelize(m, grid)
  // El centro de la placa debe ser sólido.
  const cx = 20
  const cy = 20
  let solidCenter = 0
  for (let k = 0; k < grid.nz; k++) if (v.material[cx + grid.nx * (cy + grid.ny * k)]) solidCenter++
  const expected = 2 // 0,5 + 2 × 0,75 = 2 vóxeles de grosor
  check(
    'placa de 0,5 vóxel: sólida tras el engordado',
    solidCenter === expected && v.solidCells > 0,
    `${solidCenter} capas de sólido en el centro (se esperaban ${expected}), ${v.solidCells} celdas de sólido`,
  )
  check('placa de 0,5 vóxel: thinFraction > 0', v.thinFraction > 0, `thinFraction = ${fmt(v.thinFraction, 3)}`)
}

// 5. Esfera con un casquete abierto: no revienta y el resultado es un sólido o una cáscara cerrada.
{
  const grid = { nx: 64, ny: 64, nz: 64, voxel: VOXEL }
  const { nx, ny, nz, voxel } = grid
  const center = [32 * voxel, 32 * voxel, 32 * voxel]
  const r = 20 * voxel
  // Casquete de ~35° de semiángulo: el hueco (11,5 vóxeles de radio) es mayor que la banda.
  const m = uvSphere(center, r, 96, 48, 9)
  let v
  let error = null
  try {
    v = voxelize(m, grid)
  } catch (e) {
    error = e
  }
  if (error) {
    check('esfera con casquete abierto: no revienta', false, `error: ${error.message}`)
  } else {
    const N = nx * ny * nz
    let finite = true
    for (let c = 0; c < N; c++) if (!Number.isFinite(v.sdf[c])) finite = false
    check('esfera con casquete abierto: no revienta', finite && v.solidCells > 0, `${v.solidCells} celdas de sólido`)

    // Inundación propia desde la esquina por las celdas de fluido: lo que alcance es exterior.
    const outside = new Uint8Array(N)
    const queue = new Int32Array(N)
    let head = 0
    let tail = 0
    outside[0] = 1
    queue[tail++] = 0
    const nxy = nx * ny
    while (head < tail) {
      const c = queue[head++]
      const i = c % nx
      const r2 = (c - i) / nx
      const j = r2 % ny
      const k = (r2 - j) / ny
      const visit = (d) => {
        const q = c + d
        if (!outside[q] && !v.material[q]) {
          outside[q] = 1
          queue[tail++] = q
        }
      }
      if (i > 0) visit(-1)
      if (i < nx - 1) visit(1)
      if (j > 0) visit(-nx)
      if (j < ny - 1) visit(nx)
      if (k > 0) visit(-nxy)
      if (k < nz - 1) visit(nxy)
    }
    let leak = 0
    let spurious = 0
    let deepSolid = 0
    let deepTotal = 0
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + nx * (j + ny * k)
          const d = (Math.hypot((i + 0.5) * voxel - center[0], (j + 0.5) * voxel - center[1], (k + 0.5) * voxel - center[2]) - r) / voxel
          if (d < -4) {
            deepTotal++
            if (v.material[c]) deepSolid++
            if (outside[c]) leak++
          }
          if (d > 2 && v.material[c]) spurious++
        }
      }
    }
    const kind = deepSolid === deepTotal ? 'sólido' : deepSolid === 0 ? 'cáscara cerrada' : 'mixto'
    check(
      'esfera con casquete abierto: sólido o cáscara cerrada',
      leak === 0 && spurious === 0 && deepTotal > 0 && (kind === 'sólido' || kind === 'cáscara cerrada'),
      `${kind}; ${deepSolid}/${deepTotal} celdas profundas sólidas, ${leak} fugas al interior, ${spurious} celdas sólidas fuera`,
    )
  }
}

// 6. Malla del revés: el voxelizador la orienta sola y da el mismo resultado.
{
  const grid = { nx: 40, ny: 40, nz: 40, voxel: VOXEL }
  const center = [20 * VOXEL, 20 * VOXEL, 20 * VOXEL]
  const m = uvSphere(center, 10 * VOXEL, 48, 24)
  const a = voxelize(m, grid)
  const b = voxelize(flip(m), grid)
  let diff = 0
  for (let c = 0; c < a.material.length; c++) if (a.material[c] !== b.material[c]) diff++
  check('malla del revés: mismo resultado', diff === 0, `${diff} celdas distintas`)
}

// 7. Colocación en el túnel.
{
  const src = box([-1, -0.5, -0.25], [1, 0.5, 0.25]) // x: 2, y: 1, z: 0,5
  const tunnel = { length: 10, width: 3.2, height: 1.6 }
  const out = place(src, { length: 4, upAxis: 2, noseAxis: 0, tunnel, inletClearance: 1 })
  const b = bboxOf(out)
  const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
  const ok =
    Math.abs(size[0] - 4) < 1e-5 &&
    Math.abs(size[1] - 2) < 1e-5 &&
    Math.abs(size[2] - 1) < 1e-5 &&
    Math.abs(b.min[0] - 1) < 1e-5 &&
    Math.abs((b.min[1] + b.max[1]) / 2 - 1.6) < 1e-5 &&
    Math.abs(b.min[2]) < 1e-5
  check(
    'place: escala, orientación y traslación',
    ok,
    `caja ${fmtBox(b)} (nariz a 1 m de la entrada, centrada en y = 1,6, suelo en z = 0)`,
  )
  const vol = signedVolume(out)
  check(
    'place: la reorientación es una rotación (volumen conservado)',
    Math.abs(vol - 4 * 2 * 1) < 1e-3,
    `volumen ${fmt(vol, 4)} m³ frente a 8`,
  )
  // Ejes del fichero distintos: arriba = y, nariz = z → el lado (x) va a -y.
  const out2 = place(src, { length: 4, upAxis: 1, noseAxis: 2, tunnel, inletClearance: 1 })
  const b2 = bboxOf(out2)
  const s2 = [b2.max[0] - b2.min[0], b2.max[1] - b2.min[1], b2.max[2] - b2.min[2]]
  check(
    'place: arriba = y, nariz = z',
    Math.abs(s2[0] - 1) < 1e-5 && Math.abs(s2[1] - 4) < 1e-5 && Math.abs(s2[2] - 2) < 1e-5 && Math.abs(b2.min[0] - 1) < 1e-5,
    `caja ${fmtBox(b2)} (la nariz z → -x, el lado x → -y)`,
  )
  let threw = ''
  try {
    place(src, { length: 4, upAxis: 1, noseAxis: 1, tunnel, inletClearance: 1 })
  } catch (e) {
    threw = e.message
  }
  check('place: error si upAxis == noseAxis', threw.length > 0, threw)
}

// 8. Parsers con mallas sintéticas (ida y vuelta por cada formato).
{
  const src = uvSphere([0.1, 0.2, 0.3], 0.5, 16, 8)
  const b = bboxOf(src)

  const bin = parseStl(toStlBinary(src))
  check(
    'STL binario: ida y vuelta',
    bin.indices.length === src.indices.length && bin.positions.length <= src.positions.length,
    `${bin.indices.length / 3} triángulos, ${bin.positions.length / 3} vértices soldados (de ${src.positions.length / 3})`,
  )
  const ascii = parseStl(new TextEncoder().encode(toStlAscii(src)).buffer)
  const bAscii = bboxOf(ascii)
  let sameAscii = ascii.indices.length === src.indices.length
  for (let i = 0; i < 3 && sameAscii; i++) {
    if (Math.abs(bAscii.min[i] - b.min[i]) > 1e-6 || Math.abs(bAscii.max[i] - b.max[i]) > 1e-6) sameAscii = false
  }
  check('STL ASCII: ida y vuelta', sameAscii, `${ascii.indices.length / 3} triángulos, caja ${fmtBox(bAscii)}`)

  const obj = parseObj(toObj(src))
  const bObj = bboxOf(obj)
  let sameObj = obj.indices.length === src.indices.length
  for (let i = 0; i < 3 && sameObj; i++) {
    if (Math.abs(bObj.min[i] - b.min[i]) > 1e-6 || Math.abs(bObj.max[i] - b.max[i]) > 1e-6) sameObj = false
  }
  check('OBJ: ida y vuelta (ignora materiales y normales)', sameObj, `${obj.indices.length / 3} triángulos, caja ${fmtBox(bObj)}`)

  // OBJ con un cuadrilátero y un índice negativo: el abanico da 2 triángulos.
  const quad = parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\nf -4 -3 -2\n')
  check(
    'OBJ: polígono de 4 lados y índices negativos',
    quad.indices.length === 9 && quad.positions.length === 12,
    `${quad.indices.length / 3} triángulos de 2 caras`,
  )

  // GLB con dos nodos: uno con TRS y otro con matriz, y una malla compartida.
  const cube = box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5])
  const positions = Array.from(cube.positions)
  const indices = Array.from(cube.indices)
  const glb = await parseGlb(
    toGlb([
      { positions, indices, translation: [1, 0, 0], scale: [2, 2, 2] },
      // Matriz por columnas: traslación (0, 3, 0) y escala 1.
      { positions, indices, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 3, 0, 1] },
    ]),
  )
  const bGlb = bboxOf(glb)
  // Nodo 1: escala 2 y traslación (1, 0, 0) → x ∈ [0, 2], y ∈ [-1, 1]. Nodo 2: traslación
  // (0, 3, 0) → x ∈ [-0,5, 0,5], y ∈ [2,5, 3,5]. Todo junto: x ∈ [-0,5, 2], y ∈ [-1, 3,5].
  const okGlb =
    glb.indices.length === 72 &&
    Math.abs(bGlb.min[0] + 0.5) < 1e-6 &&
    Math.abs(bGlb.max[0] - 2) < 1e-6 &&
    Math.abs(bGlb.min[1] + 1) < 1e-6 &&
    Math.abs(bGlb.max[1] - 3.5) < 1e-6
  check(
    'GLB: dos nodos (TRS y matriz) unidos en una malla',
    okGlb,
    `${glb.indices.length / 3} triángulos, caja ${fmtBox(bGlb)}`,
  )
}

// 9. Rendimiento: 100 000 triángulos en 500 × 160 × 80 (6,4 M de celdas).
{
  const grid = { nx: 500, ny: 160, nz: 80, voxel: VOXEL }
  const tunnel = { length: 10, width: 3.2, height: 1.6 }
  // Elipsoide de 4,5 m de largo: 500 × 2 × (101 − 1) = 100 000 triángulos.
  const src = ellipsoid([0, 0, 0], 2.25, 0.9, 0.65, 500, 101)
  const tris = src.indices.length / 3
  const m = place(src, { length: 4.5, upAxis: 2, noseAxis: 0, tunnel, inletClearance: 1 })
  let last = -1
  let calls = 0
  const t0 = performance.now()
  const v = voxelize(m, grid, (f) => {
    calls++
    if (f < last) throw new Error(`progreso no monótono: ${f} tras ${last}`)
    last = f
  })
  const ms = performance.now() - t0
  check(
    'rendimiento: 100 000 triángulos en 500 × 160 × 80',
    tris === 100000 && ms < 10000 && v.solidCells > 0 && last === 1,
    `${tris} triángulos, ${grid.nx * grid.ny * grid.nz} celdas, ${fmt(ms / 1000, 2)} s (límite 10 s), ${v.solidCells} celdas de sólido, ${calls} avisos de progreso`,
  )
}

// 10. Modelos reales de catalog/raw (si están descargados).
{
  const RAW = path.join(ROOT, 'catalog', 'raw')
  if (!fs.existsSync(RAW)) {
    console.log('OK   catalog/raw no existe: se omiten los casos reales')
  } else {
    const DRACO = ['avion-nasa-x57/X-57.glb', 'objeto-nasa-wrench/Wrench.glb']
    const glbs = []
    const stls = []
    for (const sub of fs.readdirSync(RAW, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue
      for (const f of fs.readdirSync(path.join(RAW, sub.name))) {
        const rel = `${sub.name}/${f}`
        if (f.toLowerCase().endsWith('.glb')) glbs.push(rel)
        else if (f.toLowerCase().endsWith('.stl')) stls.push(rel)
      }
    }
    glbs.sort()
    for (const rel of glbs) {
      const buf = fs.readFileSync(path.join(RAW, rel))
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      const t0 = performance.now()
      try {
        const m = await parseGlb(ab)
        const tParse = performance.now() - t0
        const tris = m.indices.length / 3
        let finite = true
        for (let i = 0; i < m.positions.length; i++) if (!Number.isFinite(m.positions[i])) finite = false
        check(
          `GLB real ${rel}`,
          tris > 0 && finite && m.indices.length % 3 === 0,
          `${tris} triángulos, ${m.positions.length / 3} vértices, caja ${fmtBox(bboxOf(m))}, ${fmt(tParse / 1000, 2)} s`,
        )
      } catch (e) {
        check(`GLB real ${rel}`, false, `error inesperado: ${e.message}`)
      }
    }
    for (const rel of stls) {
      const buf = fs.readFileSync(path.join(RAW, rel))
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      const t0 = performance.now()
      const m = parseStl(ab)
      const tParse = performance.now() - t0
      const grid = { nx: 500, ny: 160, nz: 80, voxel: VOXEL }
      const placed = place(m, { length: 6, upAxis: 2, noseAxis: 0, tunnel: { length: 10, width: 3.2, height: 1.6 }, inletClearance: 1 })
      const t1 = performance.now()
      const v = voxelize(placed, grid)
      const tVox = performance.now() - t1
      check(
        `STL real ${rel}`,
        m.indices.length > 0 && v.solidCells > 0,
        `${m.indices.length / 3} triángulos (${fmt(tParse / 1000, 2)} s en parsear), voxelizado en ${fmt(tVox / 1000, 2)} s, ${v.solidCells} celdas de sólido, thinFraction ${fmt(v.thinFraction, 3)}`,
      )
    }
  }
}

// 11. Modelos reales con Draco: número exacto de triángulos, caja envolvente razonable y
// tiempo de decodificación del X-57.
{
  const RAW = path.join(ROOT, 'catalog', 'raw')
  const cases = [
    { rel: 'objeto-nasa-wrench/Wrench.glb', expectTris: 6310 },
    { rel: 'avion-nasa-x57/X-57.glb', expectTris: 1369522 },
  ]
  for (const { rel, expectTris } of cases) {
    const buf = fs.readFileSync(path.join(RAW, rel))
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    const t0 = performance.now()
    const m = await parseGlb(ab)
    const tParse = performance.now() - t0
    const tris = m.indices.length / 3
    const b = bboxOf(m)
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
    const longest = Math.max(size[0], size[1], size[2])
    const boxOk =
      Number.isFinite(b.min[0]) && Number.isFinite(b.min[1]) && Number.isFinite(b.min[2]) &&
      Number.isFinite(b.max[0]) && Number.isFinite(b.max[1]) && Number.isFinite(b.max[2]) &&
      longest > 0 && longest < 1000
    check(
      `Draco ${rel}: triángulos esperados`,
      tris === expectTris,
      `${tris} triángulos (se esperaban ${expectTris})`,
    )
    check(
      `Draco ${rel}: caja envolvente razonable`,
      boxOk,
      `caja ${fmtBox(b)} (dimensión máx ${fmt(longest, 2)})`,
    )
    if (rel.includes('X-57')) {
      console.log(`    X-57 decodificación: ${fmt(tParse / 1000, 2)} s, ${tris} triángulos, ${m.positions.length / 3} vértices`)
    }
  }
}

await server.close()
console.log(`\n${checks - failures}/${checks} comprobaciones correctas`)
process.exit(failures === 0 ? 0 : 1)
