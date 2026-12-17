// Tipos públicos del visor.

/** Campo que se colorea en el plano de corte. */
export type FieldKind = 'speed' | 'pressure' | 'vorticity'

export type SmokeMode = 'rake' | 'volume' | 'off'

export type Axis = 'x' | 'y' | 'z'

/** Configuración del peine de toberas (rake). */
export interface RakeConfig {
  /** Número de columnas verticales (1..9). */
  columns: number
  /** Posición lateral del grupo (0..1 del ancho; 0,5 = centrado). */
  offset: number
  /** Altura de las toberas (0..1 del alto del túnel). */
  height: number
}

/** Tamaño del túnel en metros: la caja [0, length] × [0, width] × [0, height]. */
export interface Tunnel {
  length: number
  width: number
  height: number
}
