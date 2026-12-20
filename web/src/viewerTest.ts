// Página de prueba del visor: esfera en túnel 10×3.2×1.6 m con campo sintético.
// Flujo potencial alrededor de una esfera más estela falsa.

import { Viewer, type FieldKind, type SmokeMode } from './viewer/viewer'
import { cssGradient, PALETTE, type Rgb, rgbOf } from './viewer/colormaps'
import { MATERIAL_PRESETS, materialOf, type SurfaceMaterial } from './viewer/materials'
import type { Grid, Mesh } from './import/types'
import type { Snapshot } from './api/client'
import { clamp } from './viewer/math'

const canvas = document.getElementById('canvas') as HTMLCanvasElement
const fieldSel = document.getElementById('field') as HTMLSelectElement
const smokeSel = document.getElementById('smoke') as HTMLSelectElement
const surfaceSel = document.getElementById('surface') as HTMLSelectElement
const sliceEnabled = document.getElementById('sliceEnabled') as HTMLInputElement
const sliceAxisSel = document.getElementById('sliceAxis') as HTMLSelectElement
const slicePos = document.getElementById('slicePos') as HTMLInputElement
const ramp = document.getElementById('ramp') as HTMLDivElement
const minVal = document.getElementById('minVal') as HTMLSpanElement
const maxVal = document.getElementById('maxVal') as HTMLSpanElement
const statsEl = document.getElementById('stats') as HTMLDivElement
const matInfo = document.getElementById('matInfo') as HTMLDivElement

const TUNNEL = { length: 10, width: 3.2, height: 1.6 }
const VOXEL = 0.02 // 2 cm

// Rejilla del túnel
const grid: Grid = {
  nx: Math.ceil(TUNNEL.length / VOXEL),
  ny: Math.ceil(TUNNEL.width / VOXEL),
  nz: Math.ceil(TUNNEL.height / VOXEL),
  voxel: VOXEL,
}

// Esfera en el centro del túnel
const cx = TUNNEL.length / 2
const cy = TUNNEL.width / 2
const cz = TUNNEL.height / 2
const R = 0.3 // radio 30 cm

// Malla de la esfera (generada)
function makeSphereMesh(radius: number, segments = 32): Mesh {
  const positions: number[] = []
  const indices: number[] = []
  for (let lat = 0; lat <= segments; lat++) {
    const theta = (lat * Math.PI) / segments
    const sinTheta = Math.sin(theta)
    const cosTheta = Math.cos(theta)
    for (let lon = 0; lon <= segments; lon++) {
      const phi = (lon * 2 * Math.PI) / segments
      const sinPhi = Math.sin(phi)
      const cosPhi = Math.cos(phi)
      const x = cosPhi * sinTheta
      const y = cosTheta
      const z = sinPhi * sinTheta
      positions.push(cx + x * radius, cy + y * radius, cz + z * radius)
    }
  }
  for (let lat = 0; lat < segments; lat++) {
    for (let lon = 0; lon < segments; lon++) {
      const a = lat * (segments + 1) + lon
      const b = a + segments + 1
      indices.push(a, b, a + 1)
      indices.push(a + 1, b, b + 1)
    }
  }
  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  }
}

// Material: 1 = sólido, 0 = fluido
const material = new Uint8Array(grid.nx * grid.ny * grid.nz)
for (let k = 0; k < grid.nz; k++) {
  for (let j = 0; j < grid.ny; j++) {
    for (let i = 0; i < grid.nx; i++) {
      const x = (i + 0.5) * VOXEL
      const y = (j + 0.5) * VOXEL
      const z = (k + 0.5) * VOXEL
      const dx = x - cx
      const dy = y - cy
      const dz = z - cz
      if (dx * dx + dy * dy + dz * dz < R * R) {
        material[i + grid.nx * (j + grid.ny * k)] = 1
      }
    }
  }
}

// Snapshot sintético: flujo potencial alrededor de esfera + estela
function makeSnapshot(): Snapshot {
  // Factor de reducción s = 1 (misma resolución que la rejilla para la prueba)
  const s = 1
  const nx = grid.nx
  const ny = grid.ny
  const nz = grid.nz
  const n = nx * ny * nz
  const rho = new Float32Array(n)
  const ux = new Float32Array(n)
  const uy = new Float32Array(n)
  const uz = new Float32Array(n)
  const U_INF = 1.0 // velocidad de entrada en unidades de malla

  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const idx = i + nx * (j + ny * k)
        const x = (i + 0.5) * VOXEL * s
        const y = (j + 0.5) * VOXEL * s
        const z = (k + 0.5) * VOXEL * s

        // Dentro de la esfera: estado inicial
        const dx = x - cx
        const dy = y - cy
        const dz = z - cz
        const r2 = dx * dx + dy * dy + dz * dz
        const r = Math.sqrt(r2)

        if (r < R) {
          rho[idx] = 1.0
          ux[idx] = U_INF
          uy[idx] = 0
          uz[idx] = 0
          continue
        }

        // Flujo potencial alrededor de esfera: u = U_inf * (1 + R^3/(2r^3)) * cos(theta) en r, etc.
        // En coordenadas cartesianas con viento en +x:
        const inv_r = 1 / r
        const inv_r3 = inv_r * inv_r * inv_r
        const factor = 1 + 0.5 * R * R * R * inv_r3
        const dipole = 1.5 * R * R * R * inv_r3

        // Velocidad potencial
        let vx = U_INF * (factor - dipole * (dx * dx) * inv_r3)
        let vy = U_INF * (-dipole * dx * dy * inv_r3)
        let vz = U_INF * (-dipole * dx * dz * inv_r3)

        // Estela falsa detrás de la esfera (x > cx): déficit gaussiano
        if (x > cx && r > R) {
          const wakeDist = x - cx
          const wakeRadius = R + 0.15 * wakeDist // estela que se ensancha
          const radialDist = Math.sqrt(dy * dy + dz * dz)
          const deficit = Math.exp(-(radialDist * radialDist) / (2 * wakeRadius * wakeRadius)) * 0.6 * Math.exp(-wakeDist / 2)
          vx *= 1 - deficit
          // Un poco de vorticidad en los bordes de la estela
          const vort = deficit * 0.3 * (radialDist / Math.max(wakeRadius, 1e-6))
          vy += vort * dz * inv_r
          vz -= vort * dy * inv_r
        }

        // Presión de Bernoulli: rho = 1 - 1.5 * u^2 / U_inf^2 (aprox)
        const u2 = vx * vx + vy * vy + vz * vz
        rho[idx] = 1 - 1.5 * u2 / (U_INF * U_INF)

        ux[idx] = vx
        uy[idx] = vy
        uz[idx] = vz
      }
    }
  }

  return { nx, ny, nz, step: 0, rho, ux, uy, uz }
}

// Piezas de la esfera: hemisferio norte (0), hemisferio sur (1), ecuador (2).
function makeSphereParts(segments = 32): Uint16Array {
  const nTris = segments * segments * 2
  const parts = new Uint16Array(nTris)
  const perLat = segments * 2
  for (let t = 0; t < nTris; t++) {
    const lat = (t / perLat) | 0
    if (lat < segments / 2) parts[t] = 0 // norte
    else if (lat > segments / 2) parts[t] = 1 // sur
    else parts[t] = 2 // ecuador
  }
  return parts
}

const parts = makeSphereParts()
const materials: SurfaceMaterial[] = [
  MATERIAL_PRESETS[0], // Pintura (norte)
  MATERIAL_PRESETS[3], // Acero (sur)
  MATERIAL_PRESETS[6], // Vidrio (ecuadro, translúcido)
]

// Visor
const viewer = new Viewer(canvas)
viewer.setTunnel(TUNNEL)
viewer.setMesh(makeSphereMesh(R), parts, materials)
const snapshot = makeSnapshot()
viewer.setField(snapshot, { grid, material, u: 1.0 })
viewer.setSlice('speed', 'y', 0.5, true)
const query = new URLSearchParams(location.search)
const rakes = { columns: Number(query.get('columns') ?? 1), lines: Number(query.get('lines') ?? 48), offset: Number(query.get('offset') ?? 0.5), height: Number(query.get('height') ?? 1) }
viewer.setSmoke('rake', rakes)

// Rangos fijos para la prueba
viewer.setRange('speed', 0, 1.2)
viewer.setRange('pressure', -1.5, 1.5)
viewer.setRange('vorticity', 0, 0.05)

// UI
function updateLegend(field: FieldKind) {
  const range = viewer.getRange(field)
  ramp.style.background = cssGradient(field)
  minVal.textContent = range.min.toFixed(2)
  maxVal.textContent = range.max.toFixed(2)
}

function updateSurface() {
  const mode = surfaceSel.value as 'pressure' | 'material'
  viewer.setSurfaceMode(mode)
  matInfo.style.display = mode === 'material' ? 'block' : 'none'
  matInfo.textContent = `Materiales: ${materials.map(m => m.name).join(' + ')}`
}

fieldSel.addEventListener('change', () => {
  const field = fieldSel.value as FieldKind
  viewer.setSlice(sliceEnabled.checked ? field : null, sliceAxisSel.value as 'x' | 'y' | 'z', Number(slicePos.value), true)
  updateLegend(field)
})

surfaceSel.addEventListener('change', () => {
  updateSurface()
})

smokeSel.addEventListener('change', () => {
  viewer.setSmoke(smokeSel.value as SmokeMode, rakes)
})

sliceEnabled.addEventListener('change', () => {
  const field = sliceEnabled.checked ? (fieldSel.value as FieldKind) : null
  viewer.setSlice(field, sliceAxisSel.value as 'x' | 'y' | 'z', Number(slicePos.value), true)
  updateLegend(fieldSel.value as FieldKind)
})

sliceAxisSel.addEventListener('change', () => {
  if (sliceEnabled.checked) {
    viewer.setSlice(fieldSel.value as FieldKind, sliceAxisSel.value as 'x' | 'y' | 'z', Number(slicePos.value), true)
  }
})

slicePos.addEventListener('input', () => {
  if (sliceEnabled.checked) {
    viewer.setSlice(fieldSel.value as FieldKind, sliceAxisSel.value as 'x' | 'y' | 'z', Number(slicePos.value), true)
  }
})

// Bucle de render
let last = performance.now()
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  viewer.render(dt)
  statsEl.textContent = `Partículas: ${viewer.particleCount} | dt: ${(dt * 1000).toFixed(1)} ms`
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

// Redimensionar
window.addEventListener('resize', () => viewer.resize())

// Inicializar leyenda
updateLegend('speed')
console.log('Visor de prueba listo. Esfera R=0.3m en túnel 10×3.2×1.6m, vóxel 2cm.')
