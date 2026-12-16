import { runTaylorGreen } from './solver/taylorGreen'

const out = document.getElementById('out')!

async function main() {
  const lines: string[] = []
  try {
    const r = await runTaylorGreen()
    lines.push(
      `Taylor-Green 64³, ${r.steps} pasos: ν objetivo ${r.nuTarget}, medida ${r.nuMeasured.toFixed(5)}, ` +
        `error ${(r.relError * 100).toFixed(2)} % → ${r.ok ? 'OK' : 'FALLO'}`,
    )
    lines.push(`Rendimiento: ${r.msPerStep.toFixed(3)} ms/paso, ${r.mlups.toFixed(0)} MLUPS`)
  } catch (e) {
    lines.push(`Error: ${e instanceof Error ? e.message : String(e)}`)
  }
  out.textContent = lines.join('\n')
}

main()
