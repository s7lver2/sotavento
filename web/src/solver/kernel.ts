import { CX, CY, CZ, W } from './lattice'

const list = (v: number[]) => v.join(', ')

// Un paso de LBM: pull + colisión BGK en una caja periódica.
// Disposición SoA: f[q] vive en [q·N, (q+1)·N), con N = nx·ny·nz.
export const STEP_WGSL = /* wgsl */ `
struct Params {
  nx: u32,
  ny: u32,
  nz: u32,
  pad0: u32,
  tau: f32,
  pad1: f32,
  pad2: f32,
  pad3: f32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> fIn: array<f32>;
@group(0) @binding(2) var<storage, read_write> fOut: array<f32>;

const CX = array<i32, 19>(${list(CX)});
const CY = array<i32, 19>(${list(CY)});
const CZ = array<i32, 19>(${list(CZ)});
const W = array<f32, 19>(${list(W.map((w) => +w.toFixed(10)))});

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= P.nx || gid.y >= P.ny || gid.z >= P.nz) {
    return;
  }
  let nx = i32(P.nx);
  let ny = i32(P.ny);
  let nz = i32(P.nz);
  let N = u32(nx * ny * nz);
  let x = i32(gid.x);
  let y = i32(gid.y);
  let z = i32(gid.z);
  let n = u32(x + nx * (y + ny * z));

  // Pull: se trae cada población de la celda origen x - c_i, con envoltura periódica.
  var f: array<f32, 19>;
  var rho = 0.0;
  var mx = 0.0;
  var my = 0.0;
  var mz = 0.0;
  for (var i = 0u; i < 19u; i = i + 1u) {
    let sx = (x - CX[i] + nx) % nx;
    let sy = (y - CY[i] + ny) % ny;
    let sz = (z - CZ[i] + nz) % nz;
    let v = fIn[i * N + u32(sx + nx * (sy + ny * sz))];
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
  for (var i = 0u; i < 19u; i = i + 1u) {
    let cu = f32(CX[i]) * ux + f32(CY[i]) * uy + f32(CZ[i]) * uz;
    let feq = W[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - u2);
    fOut[i * N + n] = f[i] - omega * (f[i] - feq);
  }
}
`
