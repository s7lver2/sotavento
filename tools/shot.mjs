#!/usr/bin/env node
// Captura de pantalla y ejecución de JavaScript en una página con Chrome headless, por el protocolo
// de DevTools (CDP). Sin dependencias: Node 22 ya trae WebSocket y fetch.
//
// Uso:
//   node tools/shot.mjs <url> <salida.png> [--size 1600x900] [--wait 3000] [--pause 600]
//                       [--timeout 60000] [--step "<js>"]...
//
// Cada --step se evalúa en la página (esperando a la promesa si la devuelve) y se imprime su
// resultado; entre pasos se espera --pause ms. La captura se hace al final. También se imprimen
// los errores de consola y las excepciones de la página. Chrome se lanza con WebGL por software
// (SwiftShader) y con un perfil temporal que se borra al terminar.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const [url, out] = args
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : def
}
const steps = args.flatMap((a, i) => (a === '--step' ? [args[i + 1]] : []))
const [width, height] = opt('size', '1600x900').split('x').map(Number)
const wait = Number(opt('wait', '3000'))
const pause = Number(opt('pause', '600'))
const timeout = Number(opt('timeout', '60000'))

if (!url || !out) {
  console.error('uso: node tools/shot.mjs <url> <salida.png> [--size WxH] [--wait ms] [--pause ms] [--step "<js>"]...')
  process.exit(1)
}

const chrome = [
  process.env.CHROME,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && fs.existsSync(p))
if (!chrome) {
  console.error('shot: no se encuentra Chrome (define CHROME con la ruta del ejecutable)')
  process.exit(1)
}

const port = 9300 + Math.floor(Math.random() * 500)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-'))
const proc = spawn(
  chrome,
  [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--mute-audio',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const deadline = Date.now() + timeout

async function target() {
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Chrome todavía no escucha.
    }
    await sleep(200)
  }
  throw new Error('Chrome no arrancó')
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    const listeners = new Map()
    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          const i = ++id
          ws.send(JSON.stringify({ id: i, method, params }))
          return new Promise((res, rej) => pending.set(i, { res, rej, method }))
        },
        on(event, fn) {
          listeners.set(event, fn)
        },
        close() {
          ws.close()
        },
      })
    ws.onerror = () => reject(new Error('no se pudo conectar con Chrome'))
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.rej(new Error(`${p.method}: ${msg.error.message}`))
        else p.res(msg.result)
      } else if (listeners.has(msg.method)) {
        listeners.get(msg.method)(msg.params)
      }
    }
  })
}

let code = 0
try {
  const cdp = await connect(await target())
  const errors = []
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error' || p.type === 'warning') {
      errors.push(`[console.${p.type}] ${p.args.map((a) => a.value ?? a.description ?? '').join(' ')}`)
    }
  })
  cdp.on('Runtime.exceptionThrown', (p) => {
    errors.push(`[excepción] ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`)
  })
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry.level === 'error') errors.push(`[log] ${p.entry.text} ${p.entry.url ?? ''}`)
  })
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const loaded = new Promise((r) => cdp.on('Page.loadEventFired', r))
  await cdp.send('Page.navigate', { url })
  await Promise.race([loaded, sleep(timeout)])
  await sleep(wait)

  for (const js of steps) {
    const r = await cdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) {
      console.log(`paso: EXCEPCIÓN ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    } else {
      console.log(`paso: ${JSON.stringify(r.result.value)}`)
    }
    await sleep(pause)
  }

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'))
  console.log(`captura: ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`)
  for (const e of errors.slice(0, 20)) console.log(e)
  cdp.close()
} catch (e) {
  console.error(`shot: ${e instanceof Error ? e.message : String(e)}`)
  code = 1
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
  else proc.kill()
  await sleep(300)
  // El perfil temporal puede seguir bloqueado un instante mientras Chrome cierra: si no se puede
  // borrar, se queda en la carpeta temporal del sistema.
  try {
    fs.rmSync(profile, { recursive: true, force: true })
  } catch {
    // Sin acción: no es un error del trabajo.
  }
}
process.exit(code)
