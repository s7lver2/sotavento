// Tipos públicos del visor.

/** Campo que se colorea en el plano de corte. */
export type FieldKind = 'speed' | 'pressure' | 'vorticity'

export type SmokeMode = 'rake' | 'volume' | 'off'

export type Axis = 'x' | 'y' | 'z'

/** Configuración del peine de toberas (rake). */
export interface RakeConfig {
  /** Número de columnas verticales (1..MAX_RAKE_COLUMNS). */
  columns: number
  /** Rayos (toberas) por columna (1..MAX_RAKE_LINES). */
  lines: number
  /** Posición lateral del grupo (0..1 del ancho; 0,5 = centrado). */
  offset: number
  /** Altura de las toberas (0..1 del alto del túnel). */
  height: number
}

/** Máximo de columnas del peine de humo. */
export const MAX_RAKE_COLUMNS = 15
/** Máximo de rayos (toberas verticales) por columna. */
export const MAX_RAKE_LINES = 128

/** Tamaño del túnel en metros: la caja [0, length] × [0, width] × [0, height]. */
export interface Tunnel {
  length: number
  width: number
  height: number
}
