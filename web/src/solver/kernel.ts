import { CX, CY, CZ, MIRROR_Y, MIRROR_Z, OPP, W } from './lattice'

const list = (v: number[]) => v.join(', ')

/** Factor de punto fijo para acumular la fuerza sobre el sólido. */
export const FORCE_SCALE = 1e4

const PARAMS_WGSL = /* wgsl */ `
struct Params {
  nx: u32,
  ny: u32,
  nz: u32,
  mode: u32,
  tau: f32,
  uIn: f32,
  spongeCells: f32,
  spongeSigma: f32,
  wallMode: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
};
`

// Un paso de LBM: pull + colisión BGK.
// Disposición SoA: f[q] vive en [q·N, (q+1)·N), con N = nx·ny·nz.
// mode = 0: caja periódica.
// mode = 1: túnel de viento (flujo en +x).
// mode = 2: cavidad cerrada con tapa móvil en +x (z = nz); paredes fijas en x y en el suelo; y periódico.
// wallMode = 0: rebote simple. wallMode = 1: rebote interpolado con el campo de distancias.
export const STEP_WGSL = /* wgsl */ `
${PARAMS_WGSL}

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> fIn: array<f32>;
@group(0) @binding(2) var<storage, read_write> fOut: array<f32>;
@group(0) @binding(3) var<storage, read> mat: array<u32>;
@group(0) @binding(4) var<storage, read_write> force: array<atomic<i32>>;
@group(0) @binding(5) var<storage, read> sdf: array<f32>;

const FORCE_SCALE: f32 = ${FORCE_SCALE};
var<workgroup> wgForce: array<atomic<i32>, 3>;

const CX = array<i32, 19>(${list(CX)});
const CY = array<i32, 19>(${list(CY)});
const CZ = array<i32, 19>(${list(CZ)});
const OPP = array<u32, 19>(${list(OPP)});
const MIRROR_Y = array<u32, 19>(${list(MIRROR_Y)});
const MIRROR_Z = array<u32, 19>(${list(MIRROR_Z)});
const W = array<f32, 19>(${list(W.map((w) => +w.toFixed(10)))});

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_index) lid: u32) {
  let nx = i32(P.nx);
  let ny = i32(P.ny);
  let nz = i32(P.nz);
  let N = u32(nx * ny * nz);
  let x = i32(gid.x);
  let y = i32(gid.y);
  let z = i32(gid.z);
  let n = u32(x + nx * (y + ny * z));
  let inRange = gid.x < P.nx && gid.y < P.ny && gid.z < P.nz;

  var fx = 0.0;
  var fy = 0.0;
  var fz = 0.0;
  var rhoWall = -1.0;

  // Las celdas sólidas no se procesan: nadie lee sus poblaciones y no deben sumar fuerza.
  if (inRange && mat[n] == 0u) {
    // Pull: cada población viene de x - c_i, con el contorno resuelto al pedirla.
    var f: array<f32, 19>;
    var rho = 0.0;
    var mx = 0.0;
    var my = 0.0;
    var mz = 0.0;
    for (var i = 0u; i < 19u; i = i + 1u) {
      let sx = x - CX[i];
      let sy = y - CY[i];
      let sz = z - CZ[i];
      let outY = sy < 0 || sy >= ny;
      let outZ = sz < 0 || sz >= nz;
      var v: f32;
      var handled = false;
      if (P.mode == 0u) {
        let px = (sx + nx) % nx;
        let py = (sy + ny) % ny;
        let pz = (sz + nz) % nz;
        v = fIn[i * N + u32(px + nx * (py + ny * pz))];
        handled = true;
      } else if (P.mode == 1u) {
        if (sx < 0) {
          // Entrada: equilibrio del flujo libre.
          let cu = f32(CX[i]) * P.uIn;
          v = W[i] * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * P.uIn * P.uIn);
          handled = true;
        } else if (sx >= nx) {
          // Salida: gradiente nulo.
          v = fIn[i * N + n];
          handled = true;
        } else if (outY || outZ) {
          // Laterales, techo y suelo: deslizamiento libre (reflexión especular).
          var m = i;
          if (outY) { m = MIRROR_Y[m]; }
          if (outZ) { m = MIRROR_Z[m]; }
          v = fIn[m * N + n];
          handled = true;
        }
      } else {
        if (sz >= nz) {
          // Tapa móvil: rebote con velocidad de pared (con ρ de pared ≈ 1). Las diagonales de las
          // esquinas superiores también van por aquí: si una se trata como pared fija, la corrección
          // de la otra no se compensa y aparece una fuente/sumidero de masa en cada esquina.
          v = fIn[OPP[i] * N + n] + 6.0 * W[i] * f32(CX[i]) * P.uIn;
          handled = true;
        } else if (sx < 0 || sx >= nx || sz < 0) {
          // Paredes fijas.
          v = fIn[OPP[i] * N + n];
          handled = true;
        } else if (outY) {
          // Laterales periódicos: la cavidad es 2D en el plano x-z. La fuente es (sx, sy, sz) con sy envuelto.
          let py = (sy + ny) % ny;
          v = fIn[i * N + u32(sx + nx * (py + ny * sz))];
          handled = true;
        }
      }
      if (!handled) {
        let s = u32(sx + nx * (sy + ny * sz));
        if (mat[s] != 0u) {
          // Sólido. La fuerza sobre el sólido es -(f_i + f_opp(i)) c_i.
          let fb = fIn[OPP[i] * N + n];
          v = fb;
          if (P.wallMode == 1u) {
            // Rebote interpolado. El muro está a δ del nodo fluido, δ = sdf(x) / (sdf(x) - sdf(x - c_i)).
            // δ ≤ ½: la población que llega a x en t+1 estaba en t entre x y x + c_i.
            // δ > ½: estaba entre x y el muro; en el muro vale el equilibrio con velocidad de pared nula.
            let delta = sdf[n] / (sdf[n] - sdf[s]);
            if (delta <= 0.5) {
              let qx = x + CX[i];
              let qy = y + CY[i];
              let qz = z + CZ[i];
              if (qx >= 0 && qx < nx && qy >= 0 && qy < ny && qz >= 0 && qz < nz) {
                let q = u32(qx + nx * (qy + ny * qz));
                if (mat[q] == 0u) {
                  v = 2.0 * delta * fb + (1.0 - 2.0 * delta) * fIn[OPP[i] * N + q];
                }
              }
            } else {
              if (rhoWall < 0.0) {
                rhoWall = 0.0;
                for (var j = 0u; j < 19u; j = j + 1u) {
                  rhoWall += fIn[j * N + n];
                }
              }
              let w = (2.0 * delta - 1.0) / delta;
              v = (1.0 - w) * fb + w * W[i] * rhoWall;
            }
          }
          let p = v + fb;
          fx -= p * f32(CX[i]);
          fy -= p * f32(CY[i]);
          fz -= p * f32(CZ[i]);
        } else {
          v = fIn[i * N + s];
        }
      }
      f[i] = v;
      rho += v;
      mx += f32(CX[i]) * v;
      my += f32(CY[i]) * v;
      mz += f32(CZ[i]) * v;
    }

    // Colisión BGK.
    let ux = mx / rho;
    let uy = my / rho;
    let uz = mz / rho;
    let u2 = 1.5 * (ux * ux + uy * uy + uz * uz);
    let omega = 1.0 / P.tau;

    // Zona de amortiguación antes de la salida: relaja hacia el flujo libre.
    var sigma = 0.0;
    let s0 = nx - i32(P.spongeCells);
    if (P.mode == 1u && P.spongeCells > 0.0 && x >= s0) {
      let t = f32(x - s0) / P.spongeCells;
      sigma = P.spongeSigma * t * t;
    }

    for (var i = 0u; i < 19u; i = i + 1u) {
      let cu = f32(CX[i]) * ux + f32(CY[i]) * uy + f32(CZ[i]) * uz;
      let feq = W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - u2);
      var out = f[i] - omega * (f[i] - feq);
      if (sigma > 0.0) {
        let cu0 = f32(CX[i]) * P.uIn;
        let feq0 = W[i] * (1.0 + 3.0 * cu0 + 4.5 * cu0 * cu0 - 1.5 * P.uIn * P.uIn);
        out = out + sigma * (feq0 - out);
      }
      fOut[i * N + n] = out;
    }
  }

  // Fuerza: reducción dentro del workgroup y un solo atomic global por grupo.
  if (fx != 0.0 || fy != 0.0 || fz != 0.0) {
    atomicAdd(&wgForce[0], i32(fx * FORCE_SCALE));
    atomicAdd(&wgForce[1], i32(fy * FORCE_SCALE));
    atomicAdd(&wgForce[2], i32(fz * FORCE_SCALE));
  }
  workgroupBarrier();
  if (lid == 0u) {
    let gx = atomicLoad(&wgForce[0]);
    let gy = atomicLoad(&wgForce[1]);
    let gz = atomicLoad(&wgForce[2]);
    if (gx != 0) { atomicAdd(&force[0], gx); }
    if (gy != 0) { atomicAdd(&force[1], gy); }
    if (gz != 0) { atomicAdd(&force[2], gz); }
  }
}
`

// Inicialización: escribe el equilibrio del flujo libre en fOut.
// Va en un shader aparte y con las 19 poblaciones desplegadas a mano: dentro del kernel principal,
// el bucle que indexaba los arrays constantes con un retorno temprano escribía el mismo valor
// (el de la última población) en las 19.
export const INIT_WGSL = /* wgsl */ `
${PARAMS_WGSL}
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> fOut: array<f32>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x < P.nx && gid.y < P.ny && gid.z < P.nz) {
    let N = P.nx * P.ny * P.nz;
    let n = gid.x + P.nx * (gid.y + P.ny * gid.z);
    let u = P.uIn;
${W.map(
  (w, i) =>
    `    fOut[${i}u * N + n] = ${w.toFixed(10)} * (1.0 + ${(3 * CX[i]).toFixed(1)} * u + ${(4.5 * CX[i] * CX[i]).toFixed(1)} * u * u - 1.5 * u * u);`,
).join('\n')}
  }
}
`
