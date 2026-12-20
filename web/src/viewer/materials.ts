// Materiales de superficie para el modelo 3D. La paleta (fondo, rejilla, humo, colormaps) no se toca.

export interface SurfaceMaterial {
  id: string
  name: string // nombre visible en la interfaz
  color: string // '#rrggbb'
  metalness: number // 0 = dieléctrico, 1 = metal
  roughness: number // 0 = espejo, 1 = mate
  opacity: number // 1 = opaco; menos = translúcido
}

/** Material neutro: el que se usa cuando falta un material de pieza. */
export const NEUTRAL_MATERIAL: SurfaceMaterial = {
  id: 'neutral',
  name: 'Neutral',
  color: '#b9bec6',
  metalness: 0,
  roughness: 0.6,
  opacity: 1,
}

/** Presets disponibles. */
export const MATERIAL_PRESETS: SurfaceMaterial[] = [
  { id: 'pintura', name: 'Paint', color: '#e5484d', metalness: 0.05, roughness: 0.35, opacity: 1 },
  { id: 'carbono', name: 'Carbon', color: '#2b2a29', metalness: 0.1, roughness: 0.55, opacity: 1 },
  { id: 'aluminio', name: 'Aluminum', color: '#c9d2d9', metalness: 0.85, roughness: 0.25, opacity: 1 },
  { id: 'acero', name: 'Steel', color: '#8d99a5', metalness: 0.9, roughness: 0.3, opacity: 1 },
  { id: 'cobre', name: 'Copper', color: '#b87333', metalness: 0.95, roughness: 0.2, opacity: 1 },
  { id: 'goma', name: 'Rubber', color: '#3a3a3a', metalness: 0, roughness: 0.95, opacity: 1 },
  { id: 'vidrio', name: 'Glass', color: '#a8c8e8', metalness: 0, roughness: 0.1, opacity: 0.45 },
  { id: 'mate-negro', name: 'Matte black', color: '#111316', metalness: 0, roughness: 0.9, opacity: 1 },
  { id: 'madera', name: 'Wood', color: '#8b5a2b', metalness: 0, roughness: 0.85, opacity: 1 },
  { id: 'plastico', name: 'Plastic', color: '#5b8cff', metalness: 0, roughness: 0.5, opacity: 1 },
]

/** Busca un preset por id; devuelve el neutro si no existe. */
export function materialOf(id: string | undefined): SurfaceMaterial {
  if (!id) return NEUTRAL_MATERIAL
  const m = MATERIAL_PRESETS.find((x) => x.id === id)
  return m ?? NEUTRAL_MATERIAL
}

/** Componentes en 0-1 de un color '#rrggbb'. (Misma conversión que colormaps.rgbOf, duplicada a propósito para no acoplar.) */
export function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
