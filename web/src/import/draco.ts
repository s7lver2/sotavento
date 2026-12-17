// @ts-nocheck: `draco_decoder_nodejs.js` es un módulo CommonJS vendorizado sin declaraciones
// de TypeScript, y se importan builtins de Node de forma dinámica.
// Cargador del decodificador Draco (vendorizado, sin CDN ni descarga en runtime).
// Lee `draco_decoder.wasm` de la carpeta local y lo pasa al módulo oficial de Google,
// así funciona igual en el navegador (Vite) y en Node (vite.ssrLoadModule).
// El módulo se inicializa una sola vez y se reusa para todas las primitivas.

let module_: any = null
let initPromise: Promise<any> | null = null

async function loadWasm(): Promise<Uint8Array> {
  const url = import.meta.url
  if (url.startsWith('file://')) {
    // Node (vite.ssrLoadModule): lee el wasm del disco.
    const path = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const fs = await import('node:fs')
    const dir = path.dirname(fileURLToPath(url))
    return new Uint8Array(fs.readFileSync(path.join(dir, 'draco', 'draco_decoder.wasm')))
  }
  // Navegador: fetch público relativo al módulo.
  const res = await fetch(new URL('./draco/draco_decoder.wasm', import.meta.url))
  if (!res.ok) throw new Error(`Draco: no se pudo cargar el decodificador wasm (${res.status} ${res.statusText})`)
  return new Uint8Array(await res.arrayBuffer())
}

async function loadWrapper(): Promise<any> {
  const url = import.meta.url
  if (url.startsWith('file://')) {
    // Node (vite.ssrLoadModule): require directo del wrapper CJS devuelve la función
    // del módulo (no un namespace vacío como el `import()` del runner).
    const { createRequire } = await import('node:module')
    const require = createRequire(url)
    return require('./draco/draco_decoder_nodejs.js')
  }
  // Navegador: el wrapper es un script clásico que define el global DracoDecoderModule (su
  // exportación CommonJS no existe como módulo ES). Se carga con una etiqueta <script>.
  const src = new URL('./draco/draco_decoder_nodejs.js', import.meta.url).href
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('Draco: no se pudo cargar el wrapper del decodificador'))
    document.head.appendChild(s)
  })
  const factory = (globalThis as any).DracoDecoderModule
  if (typeof factory !== 'function') throw new Error('Draco: el wrapper no define DracoDecoderModule')
  return factory
}

/** Devuelve el módulo Draco inicializado (una sola vez). */
export async function loadDraco(): Promise<any> {
  if (module_) return module_
  if (!initPromise) {
    initPromise = (async () => {
      const createDecoderModule = await loadWrapper()
      const wasm = await loadWasm()
      module_ = await createDecoderModule({ wasmBinary: wasm })
      return module_
    })()
  }
  return initPromise
}

/**
 * Decodifica un flujo de bytes codificado con Draco (malla triangular).
 * Devuelve posiciones (Float64, xyz por vértice) e índices (Uint32, 3 por triángulo).
 */
export async function decodeDracoMesh(bytes: Uint8Array): Promise<{
  positions: Float64Array
  indices: Uint32Array
}> {
  const Module = await loadDraco()

  const decoder = new Module.Decoder()
  const buffer = new Module.DecoderBuffer()
  buffer.Init(bytes, bytes.length)

  const geomType = decoder.GetEncodedGeometryType(buffer)
  if (geomType !== Module.TRIANGULAR_MESH) {
    throw new Error('Draco: la geometría codificada no es una malla triangular')
  }

  const mesh = new Module.Mesh()
  const status = decoder.DecodeBufferToMesh(buffer, mesh)
  if (!status.ok()) {
    throw new Error(`Draco: ${status.error_msg()}`)
  }

  // Posición: GetAttribute devuelve el objeto PointAttribute (no el id numérico).
  const posId = decoder.GetAttributeId(mesh, Module.POSITION)
  if (posId < 0) {
    throw new Error('Draco: la malla no tiene el atributo POSITION')
  }
  const posAttr = decoder.GetAttribute(mesh, posId)
  const nv = posAttr.size()
  const posArr = new Module.DracoFloat32Array()
  decoder.GetAttributeFloatForAllPoints(mesh, posAttr, posArr)
  const positions = new Float64Array(nv * 3)
  for (let i = 0; i < posArr.size(); i++) positions[i] = posArr.GetValue(i)

  // Índices de triángulos: una cara a la vez (forma oficial del ejemplo de Draco).
  const numFaces = mesh.num_faces()
  const indices = new Uint32Array(numFaces * 3)
  const ia = new Module.DracoInt32Array()
  for (let i = 0; i < numFaces; i++) {
    if (!decoder.GetFaceFromMesh(mesh, i, ia)) {
      throw new Error('Draco: no se pudo leer la cara ' + i)
    }
    indices[i * 3] = ia.GetValue(0)
    indices[i * 3 + 1] = ia.GetValue(1)
    indices[i * 3 + 2] = ia.GetValue(2)
  }

  return { positions, indices }
}
