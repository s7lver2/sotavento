import { runSphere } from './solver/sphere'
import { runTaylorGreen } from './solver/taylorGreen'

const out = document.getElementById('out')!

// Parámetros opcionales: ?d=12 (diámetro de la esfera en celdas), ?sphere=0 (omitir la esfera),
// ?wall=bounce (rebote simple en vez de interpolado), ?re=10 (número de Reynolds),
// ?nx=&ny=&nz= (tamaño del túnel en celdas), ?u= (velocidad de entrada en unidades de malla)
// y ?ft= (tiempos de paso del flujo por el dominio).
const q = new URLSearchParams(location.search)
const d = Number(q.get('d') ?? 24)
const re = Number(q.get('re') ?? 100)
const nx = Number(q.get('nx') ?? 9 * d)
const ny = Number(q.get('ny') ?? 6 * d)
const nz = Number(q.get('nz') ?? 6 * d)
const u = Number(q.get('u') ?? 0.1)
const ft = Number(q.get('ft') ?? 12)
const withSphere = q.get('sphere') !== '0'
const wall = q.get('wall') === 'interpolated' ? 'interpolated' : 'bounce'

async function main() {
  const lines: string[] = []
  try {
    const tg = await runTaylorGreen()
    lines.push(
      `Taylor-Green 64³, ${tg.steps} pasos: ν objetivo ${tg.nuTarget}, medida ${tg.nuMeasured.toFixed(5)}, ` +
        `error ${(tg.relError * 100).toFixed(2)} % → ${tg.ok ? 'OK' : 'FALLO'}`,
    )
    lines.push(`Rendimiento: ${tg.msPerStep.toFixed(3)} ms/paso, ${tg.mlups.toFixed(0)} MLUPS`)

    if (withSphere) {
      const s = await runSphere({
        diameter: d,
        nx,
        ny,
        nz,
        u,
        re,
        flowThroughs: ft,
        warmup: 0.6,
        wall,
      })
      lines.push(
        `Esfera Re ${s.re}, D=${s.diameter}, ${s.steps} pasos: Cd ${s.cd.toFixed(3)} (ref ${s.cdRef}), ` +
          `error ${(s.relError * 100).toFixed(2)} % → ${s.ok ? 'OK' : 'FALLO'}`,
      )
      lines.push(`Rendimiento: ${s.msPerStep.toFixed(3)} ms/paso, ${s.mlups.toFixed(0)} MLUPS`)
    }
  } catch (e) {
    lines.push(`Error: ${e instanceof Error ? e.message : String(e)}`)
  }
  out.textContent = lines.join('\n')
}

main()
