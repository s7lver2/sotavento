// Contrato de la importación (M3). Lo usan el visor, el worker de voxelización y la herramienta
// de catálogo, que corre este mismo código en Node.
//
// Convenciones de mundo: metros; el viento va en +x (la nariz del modelo mira a -x), y es lateral
// y z es vertical con el suelo en z = 0. El túnel es la caja [0, L] × [0, W] × [0, H] y la celda
// (i, j, k) tiene su centro en ((i + ½), (j + ½), (k + ½)) · voxel. Así no hace falta un origen.

/** Malla triangular. */
export interface Mesh {
  /** xyz por vértice, en metros. */
  positions: Float32Array
  /** Tres índices por triángulo. */
  indices: Uint32Array
}

/** Opciones para colocar un modelo en el túnel. */
export interface Placement {
  /** Longitud real del modelo en metros: su dimensión más larga se escala a este valor. */
  length: number
  /** Eje del fichero que apunta hacia arriba (el extremo positivo es el de arriba). */
  upAxis: 0 | 1 | 2
  /** Eje del fichero que apunta de la cola a la nariz (el extremo positivo es la nariz). */
  noseAxis: 0 | 1 | 2
  /** Tamaño del túnel en metros. */
  tunnel: { length: number; width: number; height: number }
  /** Distancia de la nariz a la entrada, en metros. */
  inletClearance: number
}

/** Rejilla del túnel en celdas. */
export interface Grid {
  nx: number
  ny: number
  nz: number
  /** Tamaño de celda en metros. */
  voxel: number
}

/** Resultado de voxelizar un modelo en una rejilla. */
export interface Voxels {
  /** Un byte por celda: 0 = fluido, 1 = sólido. Índice x + nx·(y + ny·z). */
  material: Uint8Array
  /** Distancia con signo en metros (negativa dentro del sólido), en el mismo orden. */
  sdf: Float32Array
  /** Área frontal proyectada sobre el eje x, en m². */
  frontalArea: number
  /** Número de celdas de sólido. */
  solidCells: number
  /** Fracción de celdas de sólido que solo existen gracias al engordado (0-1). */
  thinFraction: number
}
