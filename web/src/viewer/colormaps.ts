// Paleta del visor, en un solo sitio para que la leyenda de la página (HTML/CSS) coincida con lo que se pinta.
//
// Cada colormap tiene tres paradas (0, 0,5 y 1) interpoladas linealmente en RGB, igual que un
// `linear-gradient` de CSS. La escala de presión es simétrica: el Cp = 0 queda en el centro.

import type { FieldKind } from './types'

export const PALETTE = {
  /** Fondo de la lámina. */
  background: '#060708',
  /** Rejilla del suelo y aristas del túnel. */
  grid: '#1d2024',
  /** Humo. */
  smoke: '#ffffff',
  /** Modelo sin datos. */
  neutral: '#b9bec6',
  /** Celdas de sólido en el plano de corte. */
  solid: '#111316',
} as const

/**
 * Paradas de cada colormap, de menor a mayor valor: en presión, azul (baja/succión) → blanco (0) → rojo (alta/estancamiento).
 */
export const COLORMAPS: Record<FieldKind, readonly [string, string, string]> = {
  speed: ['#0b0d10', '#5d7f9c', '#eef3f8'],
  pressure: ['#2f6fed', '#f4f5f7', '#e5484d'],
  vorticity: ['#0b0d10', '#a8561a', '#ffc46b'],
}

/** `linear-gradient` de CSS de la escala de color de un campo, de menor a mayor valor (izquierda a derecha). */
export function cssGradient(field: FieldKind): string {
  const [a, b, c] = COLORMAPS[field]
  return `linear-gradient(to right, ${a} 0%, ${b} 50%, ${c} 100%)`
}

export type Rgb = readonly [number, number, number]

/** Componentes en 0-1 de un color `#rrggbb`. */
export function rgbOf(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

const RGB: Record<FieldKind, readonly [Rgb, Rgb, Rgb]> = {
  speed: COLORMAPS.speed.map(rgbOf) as [Rgb, Rgb, Rgb],
  pressure: COLORMAPS.pressure.map(rgbOf) as [Rgb, Rgb, Rgb],
  vorticity: COLORMAPS.vorticity.map(rgbOf) as [Rgb, Rgb, Rgb],
}

/** Color del colormap de un campo en t ∈ [0, 1], escrito en out[o..o+2]. */
export function colorAt(field: FieldKind, t: number, out: Float32Array | number[], o = 0): void {
  const [a, b, c] = RGB[field]
  const k = t < 0 ? 0 : t > 1 ? 1 : t
  const from = k < 0.5 ? a : b
  const to = k < 0.5 ? b : c
  const f = k < 0.5 ? k * 2 : k * 2 - 1
  for (let i = 0; i < 3; i++) out[o + i] = from[i] + (to[i] - from[i]) * f
}

const glsl3 = (hex: string) => {
  const [r, g, b] = rgbOf(hex)
  return `vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)})`
}

/** Las mismas escalas en GLSL, generadas de las mismas paradas. */
export const COLORMAP_GLSL = `
vec3 ramp(vec3 a, vec3 b, vec3 c, float t) {
  return t < 0.5 ? mix(a, b, t * 2.0) : mix(b, c, t * 2.0 - 1.0);
}
vec3 speedRamp(float t) {
  return ramp(${COLORMAPS.speed.map(glsl3).join(', ')}, clamp(t, 0.0, 1.0));
}
vec3 pressureRamp(float t) {
  return ramp(${COLORMAPS.pressure.map(glsl3).join(', ')}, clamp(t, 0.0, 1.0));
}
vec3 vorticityRamp(float t) {
  return ramp(${COLORMAPS.vorticity.map(glsl3).join(', ')}, clamp(t, 0.0, 1.0));
}
`
