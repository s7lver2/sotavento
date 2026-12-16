#!/usr/bin/env node
// Cliente CDP mínimo para la página de validación del solver.
// Uso: node validate.mjs <url-de-la-página> <http://127.0.0.1:puerto-de-depuración>
// Saca por stdout el texto final de #out y sale con código 0. Si no hay conexión
// con Chrome o se agota la espera, escribe el motivo por stderr y sale con código 2.

const [pageUrl, debugBase] = process.argv.slice(2)
if (!pageUrl || !debugBase) {
  process.stderr.write('uso: node validate.mjs <url> <http://127.0.0.1:puerto>\n', () => process.exit(2))
}

const TIMEOUT_MS = 180_000
const consoleErrors = []

function die(message) {
  process.stderr.write(`${message}\n`, () => process.exit(2))
}

const timer = setTimeout(
  () => die(`Tiempo agotado (${TIMEOUT_MS / 1000} s) esperando a ${pageUrl}`),
  TIMEOUT_MS,
)

// Espera en la página a que #out deje de decir «Ejecutando…» y traiga el resultado.
const WAIT_OUT = `(async () => {
  const el = document.getElementById('out')
  if (!el) throw new Error('No se encuentra #out en la página')
  const limite = Date.now() + ${TIMEOUT_MS}
  while (Date.now() < limite) {
    const t = (el.textContent ?? '').trim()
    if (t !== '' && t !== 'Ejecutando…' && (t.includes('Rendimiento:') || t.includes('Error'))) return t
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('La página no terminó a tiempo')
})()`

async function findPage() {
  const opts = { signal: AbortSignal.timeout(15_000) }
  const list = await (await fetch(`${debugBase}/json/list`, opts)).json()
  const page = list.find((t) => t.type === 'page')
  if (page) return page
  return (await fetch(`${debugBase}/json/new?about:blank`, { ...opts, method: 'PUT' })).json()
}

let ws
try {
  const page = await findPage()
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error('no se pudo abrir el websocket')), { once: true })
  })
} catch (e) {
  die(`Error de conexión con Chrome en ${debugBase}: ${e.message}`)
}

let nextId = 0
let onLoad = null
const pending = new Map()

ws.addEventListener('close', () => die('Chrome cerró la conexión de depuración'))
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== undefined) {
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(msg.error.message))
    else p.resolve(msg.result)
    return
  }
  const { method, params } = msg
  if (method === 'Page.loadEventFired') onLoad?.()
  else if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
    consoleErrors.push(params.args.map((a) => a.value ?? a.description ?? '').join(' '))
  else if (method === 'Runtime.exceptionThrown')
    consoleErrors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
  else if (method === 'Log.entryAdded' && params.entry.level === 'error')
    consoleErrors.push(params.entry.text)
})

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

try {
  const loaded = new Promise((resolve) => {
    onLoad = resolve
  })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  const nav = await send('Page.navigate', { url: pageUrl })
  if (nav.errorText) die(`No se pudo abrir ${pageUrl}: ${nav.errorText}`)
  await loaded

  const res = await send('Runtime.evaluate', {
    expression: WAIT_OUT,
    awaitPromise: true,
    returnByValue: true,
  })
  if (res.exceptionDetails) {
    die(`Error al leer #out: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`)
  }

  let out = res.result.value
  for (const line of consoleErrors) out += `\n[consola] ${line}`
  clearTimeout(timer)
  process.stdout.write(`${out}\n`, () => process.exit(0))
} catch (e) {
  die(`Error al hablar con Chrome: ${e.message}`)
}
