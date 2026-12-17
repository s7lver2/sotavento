#!/usr/bin/env node
// Importa un modelo 3D al catálogo de Sotavento (M3).
// Lee STL/OBJ/GLB, escala a longitud real, reorienta (nariz a -x, arriba a +z) y escribe:
//   catalog/models/<id>.bin   (SVMH: magic, versión u32=1, nv u32, ni u32, posiciones f32, índices u32)
//   catalog/models/<id>.json  (id, name, category, license, author, source, length, min, max, triangles, vertices)
// y actualiza catalog/index.json (array con la metadata de todos los modelos).
//
// Uso:
//   node tools/import_model.mjs <entrada.stl|obj|glb> <id> --length <m> --up <x|y|z> --nose <x|y|z>
//       [--name ...] [--category ...] [--license ...] [--author ...] [--source <url>] [--preview]
//
// --preview imprime tres siluetas ASCII (proyecciones ortográficas) y no escribe nada.

import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const MODELS_DIR = path.join(ROOT, 'catalog', 'models')
const INDEX_PATH = path.join(ROOT, 'catalog', 'index.json')

const AXIS_OF = { x: 0, y: 1, z: 2 }

function die(msg) {
  console.error(`import_model: ${msg}`)
  process.exit(1)
}

/** Carga los módulos TypeScript de web/src/import con Vite en modo SSR. */
async function loadImport() {
  const require = createRequire(path.join(WEB, 'package.json'))
  const vitePath = pathToFileURL(require.resolve('vite')).href
  const { createServer } = await import(vitePath)
  const server = await createServer({
    root: WEB,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
  })
  const mod = await server.ssrLoadModule('/src/import/index.ts')
  return {
    parseStl: mod.parseStl,
    parseObj: mod.parseObj,
    parseGlb: mod.parseGlb,
    place: mod.place,
    server,
  }
}

function readFileArrayBuffer(p) {
  const buf = fs.readFileSync(p)
  return buf.buffer.slice(buf.byteOffset, buf.byteLength)
}

let parsers

async function parseInput(ext, absPath) {
  if (!parsers) die('los parsers aún no se han cargado')
  if (ext === '.stl') return { mesh: parsers.parseStl(readFileArrayBuffer(absPath)), text: null }
  if (ext === '.obj') {
    const text = fs.readFileSync(absPath, 'utf8')
    return { mesh: parsers.parseObj(text), text }
  }
  if (ext === '.glb') return { mesh: await parsers.parseGlb(readFileArrayBuffer(absPath)), text: null }
  die(`extensión no soportada: ${ext} (usa .stl, .obj o .glb)`)
}

function bboxOf(mesh) {
  const p = mesh.positions
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let v = 0; v < p.length; v += 3) {
    const x = p[v], y = p[v + 1], z = p[v + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** Solda vértices que coinciden en posición (tol = 1e-6 × diagonal de la caja envolvente),
 *  reasigna los índices, descarta triángulos degenerados y compacta el array de posiciones. */
function weldVertices(mesh) {
  const { positions, indices } = mesh
  const n = positions.length / 3
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let v = 0; v < n; v++) {
    const x = positions[3 * v], y = positions[3 * v + 1], z = positions[3 * v + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const diag = Math.sqrt((maxX - minX) ** 2 + (maxY - minY) ** 2 + (maxZ - minZ) ** 2) || 1
  const tol = 1e-6 * diag
  const scale = 1 / tol
  let cap = 16
  while (cap < n * 2) cap *= 2
  const mask = cap - 1
  const table = new Int32Array(cap).fill(-1)
  const remap = new Uint32Array(n)
  const out = new Float32Array(n * 3)
  let unique = 0
  for (let v = 0; v < n; v++) {
    const x = positions[3 * v], y = positions[3 * v + 1], z = positions[3 * v + 2]
    const hx = Math.round(x * scale), hy = Math.round(y * scale), hz = Math.round(z * scale)
    let h = (Math.imul(hx, 73856093) ^ Math.imul(hy, 19349663) ^ Math.imul(hz, 83492791)) & mask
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
      if (Math.abs(out[3 * r] - x) <= tol && Math.abs(out[3 * r + 1] - y) <= tol && Math.abs(out[3 * r + 2] - z) <= tol) {
        remap[v] = r
        break
      }
      h = (h + 1) & mask
    }
  }
  const weldedPositions = out.slice(0, unique * 3)
  const weldedIndices = []
  for (let t = 0; t < indices.length; t += 3) {
    const a = remap[indices[t]], b = remap[indices[t + 1]], c = remap[indices[t + 2]]
    if (a === b || b === c || a === c) continue // triángulo degenerado
    weldedIndices.push(a, b, c)
  }
  return { positions: weldedPositions, indices: new Uint32Array(weldedIndices) }
}

/** Escribe un fichero .bin SVMH (little-endian). */
function writeBin(outPath, mesh) {
  const { positions, indices } = mesh
  const nv = positions.length / 3
  const ni = indices.length
  const head = 16
  const buf = new ArrayBuffer(head + nv * 12 + ni * 4)
  const view = new DataView(buf)
  const magic = new Uint8Array(buf, 0, 4)
  magic[0] = 0x53; magic[1] = 0x56; magic[2] = 0x4d; magic[3] = 0x48 // 'SVMH'
  view.setUint32(4, 1, true)      // versión
  view.setUint32(8, nv, true)     // nº vértices
  view.setUint32(12, ni, true)    // nº índices
  new Float32Array(buf, head, nv * 3).set(positions)
  new Uint32Array(buf, head + nv * 12, ni).set(indices)
  fs.writeFileSync(outPath, Buffer.from(buf))
}

function writeJson(outPath, meta) {
  fs.writeFileSync(outPath, JSON.stringify(meta, null, 2) + '\n')
}

function loadIndex() {
  if (!fs.existsSync(INDEX_PATH)) return []
  try {
    const arr = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'))
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

function saveIndex(arr) {
  fs.mkdirSync(path.dirname(INDEX_PATH), { recursive: true })
  fs.writeFileSync(INDEX_PATH, JSON.stringify(arr, null, 2) + '\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// Siluetas ASCII para --preview (proyecciones ortográficas, ejes etiquetados)

function projectX(ax, ay) {
  return (v) => [v[ax], v[ay]]
}

/** Rellena un triángulo 2D en la grille por scanline. Los buckets[y] guardan x de intersección. */
function fillTri(buckets, h, x0, y0, x1, y1, x2, y2) {
  const add = (xa, ya, xb, yb) => {
    if (ya === yb) return
    if (ya > yb) { const t = xa; xa = xb; xb = t; const t2 = ya; ya = yb; yb = t2 }
    const y0 = Math.ceil(ya)
    const y1 = Math.floor(yb)
    for (let y = y0; y <= y1; y++) {
      if (y < 0 || y >= h) continue
      const t = (y - ya) / (yb - ya)
      buckets[y].push(xa + t * (xb - xa))
    }
  }
  add(x0, y0, x1, y1)
  add(x1, y1, x2, y2)
  add(x2, y2, x0, y0)
}

function asciiSilhouette(positions, indices, ax, ay, labelX, labelY, w = 68, h = 24) {
  const pts = []
  let min0 = Infinity, min1 = Infinity, max0 = -Infinity, max1 = -Infinity
  for (let v = 0; v < positions.length; v += 3) {
    const p = positions[v]
    const q = positions[v + 1]
    const r = positions[v + 2]
    const a = [p, q, r][ax]
    const b = [p, q, r][ay]
    pts.push(a, b)
    if (a < min0) min0 = a; if (a > max0) max0 = a
    if (b < min1) min1 = b; if (b > max1) max1 = b
  }
  const pad = 0.02
  const r0 = max0 - min0 || 1
  const r1 = max1 - min1 || 1
  min0 -= r0 * pad; max0 += r0 * pad
  min1 -= r1 * pad; max1 += r1 * pad

  const toX = (a) => Math.min(w - 1, Math.max(0, Math.round((a - min0) / (max0 - min0) * (w - 1))))
  const toY = (b) => Math.min(h - 1, Math.max(0, Math.round((b - min1) / (max1 - min1) * (h - 1))))

  // grid[y][x], rellenado de triángulos proyectados
  const grid = Array.from({ length: h }, () => Array(w).fill(' '))
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * 3, ib = indices[t + 1] * 3, ic = indices[t + 2] * 3
    const pa = [positions[ia], positions[ia + 1], positions[ia + 2]]
    const pb = [positions[ib], positions[ib + 1], positions[ib + 2]]
    const pc = [positions[ic], positions[ic + 1], positions[ic + 2]]
    const x0 = toX([pa[0], pa[1], pa[2]][ax])
    const y0 = h - 1 - toY([pa[0], pa[1], pa[2]][ay])
    const x1 = toX([pb[0], pb[1], pb[2]][ax])
    const y1 = h - 1 - toY([pb[0], pb[1], pb[2]][ay])
    const x2 = toX([pc[0], pc[1], pc[2]][ax])
    const y2 = h - 1 - toY([pc[0], pc[1], pc[2]][ay])
    const buckets = Array.from({ length: h }, () => [])
    fillTri(buckets, h, x0, y0, x1, y1, x2, y2)
    for (let y = 0; y < h; y++) {
      const xs = buckets[y].sort((a, b) => a - b)
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const xa = Math.max(0, Math.ceil(xs[s]))
        const xb = Math.min(w - 1, Math.floor(xs[s + 1]))
        const row = grid[y]
        for (let x = xa; x <= xb; x++) row[x] = '#'
      }
    }
  }

  // Eje horizontal etiquetado (abajo) y etiqueta de eje vertical (izquierda)
  const top = ' '.repeat(w + 2)
  const lines = [top]
  for (let y = 0; y < h; y++) {
    const label = y === Math.floor(h / 2) ? labelY : ' '
    lines.push(label + grid[y].join('') + ' ')
  }
  // etiqueta del eje x debajo
  const xLabel = ' ' + labelX + ' '.repeat(w - labelX.length - 1) + ' '
  lines.push(xLabel)
  return lines.join('\n')
}

function previewSilhouettes(mesh) {
  const out = []
  out.push('Vista lateral (viento +x, arriba +z): proyección XZ — nariz a la izquierda (-x)')
  out.push(asciiSilhouette(mesh.positions, mesh.indices, 0, 2, 'x', 'z'))
  out.push('')
  out.push('Vista planta (arriba +z): proyección XY — viento +x a la derecha')
  out.push(asciiSilhouette(mesh.positions, mesh.indices, 0, 1, 'x', 'y'))
  out.push('')
  out.push('Vista frontal: proyección YZ — arriba +z')
  out.push(asciiSilhouette(mesh.positions, mesh.indices, 1, 2, 'y', 'z'))
  return out.join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2)
  const positional = []
  const opts = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith('--')) { opts[key] = next; i++ }
      else opts[key] = true
    } else {
      positional.push(a)
    }
  }

  const [inputPath, id] = positional
  if (!inputPath || !id) die('uso: node tools/import_model.mjs <entrada.stl|obj|glb> <id> --length <m> --up <x|y|z> --nose <x|y|z> [--name ...] [--category ...] [--license ...] [--author ...] [--source <url>] [--preview]')

  const length = Number(opts.length)
  if (!(length > 0) || !Number.isFinite(length)) die('--length debe ser un número positivo (metros)')
  const up = AXIS_OF[String(opts.up).toLowerCase()]
  const nose = AXIS_OF[String(opts.nose).toLowerCase()]
  if (up === undefined || nose === undefined) die('--up y --nose deben ser x, y o z')
  if (up === nose) die('--up y --nose no pueden ser el mismo eje')

  parsers = await loadImport()
  const { place, server } = parsers

  const ext = path.extname(inputPath).toLowerCase()
  const absPath = path.resolve(inputPath)
  if (!fs.existsSync(absPath)) die(`no se encuentra el fichero: ${absPath}`)

  const { mesh } = await parseInput(ext, absPath)
  await server.close()

  const tunnel = { length: 10, width: 3.2, height: 1.6 }
  const placed = place(mesh, { length, upAxis: up, noseAxis: nose, tunnel, inletClearance: 1 })
  const welded = weldVertices(placed)

  const b = bboxOf(welded)
  const meta = {
    id,
    name: opts.name ?? path.basename(inputPath, ext),
    category: opts.category ?? '',
    license: opts.license ?? '',
    author: opts.author ?? '',
    source: opts.source ?? '',
    length,
    min: b.min,
    max: b.max,
    triangles: welded.indices.length / 3,
    vertices: welded.positions.length / 3,
  }

  if (opts.preview) {
    console.log(`Previsualización de ${id} (longitud ${length} m, up=${String(opts.up).toUpperCase()}, nose=${String(opts.nose).toUpperCase()})`)
    console.log(previewSilhouettes(placed))
    console.log(`caja envolvente: [${b.min.map((v) => v.toFixed(3)).join(', ')}] → [${b.max.map((v) => v.toFixed(3)).join(', ')}]`)
    console.log(`triángulos: ${meta.triangles}, vértices: ${meta.vertices}`)
    return
  }

  fs.mkdirSync(MODELS_DIR, { recursive: true })
  const binPath = path.join(MODELS_DIR, `${id}.bin`)
  const jsonPath = path.join(MODELS_DIR, `${id}.json`)
  writeBin(binPath, welded)
  writeJson(jsonPath, meta)

  const index = loadIndex().filter((e) => e.id !== id)
  index.push(meta)
  index.sort((a, b) => a.id.localeCompare(b.id))
  saveIndex(index)

  console.log(`OK  ${id}: ${binPath} (${(fs.statSync(binPath).size / 1024).toFixed(1)} KB), ${jsonPath}, index.json (${index.length} modelos)`)
  console.log(`    triángulos=${meta.triangles} vértices=${meta.vertices} caja=[${b.min.map((v) => v.toFixed(3)).join(', ')}]→[${b.max.map((v) => v.toFixed(3)).join(', ')}]`)
}

main().catch((e) => { console.error(`import_model: ${e instanceof Error ? e.message : String(e)}`); process.exit(1) })
