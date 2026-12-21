// The kernels as WebGPU compute shaders: one invocation a pixel of the tile,
// one float written to a buffer. The arithmetic is that of ./reference.ts
// and ./glsl.ts, line for line; the indices of `P` are those of P in
// ./jobs.ts. Everything is a storage buffer (no texture): the grids are read
// by index, as the CPU kernels read them.
import { P as I, type GpuKernel } from "./jobs.ts"

const COMMON = /* wgsl */ `
@group(0) @binding(0) var<storage, read> P: array<f32>;
@group(0) @binding(1) var<storage, read> G: array<f32>;
@group(0) @binding(2) var<storage, read> A: array<vec4f>;
@group(0) @binding(3) var<storage, read> L: array<f32>;
@group(0) @binding(4) var<storage, read_write> O: array<f32>;

const RAD_TO_DEG: f32 = 57.29577951308232;

fn grid(x: i32, y: i32) -> f32 { return G[y * i32(P[${I.GRID_W}]) + x]; }
fn aux(x: i32, y: i32) -> vec4f { return A[y * i32(P[${I.AUX_W}]) + x]; }
fn level(layer: i32, x: i32, y: i32) -> f32 {
  let w = i32(P[${I.LEVEL_W}]);
  return L[(layer * i32(P[${I.LEVEL_H}]) + y) * w + x];
}

// Cephes atanf: the same angle on every GPU, within about 2e-7 radians.
fn atanf(x: f32) -> f32 {
  var a = abs(x);
  var y = 0.0;
  if (a > 2.414213562373095) { y = 1.5707963267948966; a = -1.0 / a; }
  else if (a > 0.4142135623730950) { y = 0.7853981633974483; a = (a - 1.0) / (a + 1.0); }
  let z = a * a;
  let p = (((0.0805374449538 * z - 0.138776856032) * z + 0.199777106478) * z - 0.333329491539) * z * a + a;
  let r = y + p;
  if (x < 0.0) { return -r; }
  return r;
}

// The bilinear blend of (level - c) around a position of the level: a base
// coordinate (levelCoord, exact) plus an offset given as its whole part and
// its fraction, per axis (ox, oy). The cell and the weights come from the
// fractions alone and the differences are exact on Terrarium heights: the
// blend loses no bits to the size of the level nor to the height of the ground.
fn bilinearDiff(layer: i32, bx: f32, ox: vec2f, by: f32, oy: vec2f, c: f32) -> f32 {
  let maxX = i32(P[${I.LEVEL_W}]) - 1;
  let maxY = i32(P[${I.LEVEL_H}]) - 1;
  let bxi = floor(bx);
  let byi = floor(by);
  let sx = (bx - bxi) + ox.y;
  let sy = (by - byi) + oy.y;
  let cx = floor(sx);
  let cy = floor(sy);
  let fx = sx - cx;
  let fy = sy - cy;
  let ix = i32(bxi + ox.x + cx);
  let iy = i32(byi + oy.x + cy);
  let x0 = clamp(ix, 0, maxX);
  let x1 = clamp(ix + 1, 0, maxX);
  let y0 = clamp(iy, 0, maxY);
  let y1 = clamp(iy + 1, 0, maxY);
  let ux = 1.0 - fx;
  let uy = 1.0 - fy;
  let a = (level(layer, x0, y0) - c) * ux * uy;
  let b = (level(layer, x1, y0) - c) * fx * uy;
  let d = (level(layer, x0, y1) - c) * ux * fy;
  let e = (level(layer, x1, y1) - c) * fx * fy;
  return a + b + d + e;
}

// Pixel i of the tile in a level's padded pixels (a coarse pixel j is the
// mean of the fine pixels centred at j + 0.5; plus 1 for the border).
fn levelCoord(base: i32, offset: i32, i: i32) -> f32 {
  return (P[base + offset] + f32(i) + 0.5) / P[base] + 0.5;
}
`

const main = (body: string) => /* wgsl */ `${COMMON}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = i32(P[${I.N}]);
  let row = i32(id.y);
  let col = i32(id.x);
  if (row >= n || col >= n) { return; }
${body}
}
`

const HORIZON = main(`
  let halo = i32(P[${I.HALO}]);
  let D = i32(P[${I.DIRS}]);
  let rings = i32(P[${I.LEVELS}]);
  let svf = P[${I.SVF}] > 0.5;
  let sgn = P[${I.SIGN}];
  let px = col + halo;
  let py = row + halo;
  let c = grid(px, py);
  var sum = 0.0;
  for (var d = 0; d < D; d++) {
    var best = -3.0e38;
    let count = i32(P[${I.COUNTS} + d]);
    for (var j = 0; j < count; j++) {
      let ray = aux(j, d);
      best = max(best, (grid(px + i32(ray.x), py + i32(ray.y)) - c) * ray.z);
    }
    var t = best;
    if (best < -1.0e38) { t = 0.0; }
    for (var r = 0; r < rings; r++) {
      let lb = ${I.LEVEL} + 4 * r;
      let ax = levelCoord(lb, 1, col);
      let ay = levelCoord(lb, 2, row);
      var md = -3.0e38;
      for (var s = 0; s < 3; s++) {
        let sub = aux(s, D + d);
        md = max(md, bilinearDiff(r, ax, sub.xy, ay, sub.zw, c) * sgn);
      }
      t = max(t, md / P[lb + 3]);
    }
    if (svf) { if (t > 0.0) { sum += t / sqrt(1.0 + t * t); } }
    else { sum += atanf(t); }
  }
  var value = -(sum / f32(D)) * RAD_TO_DEG;
  if (svf) { value = (1.0 - sum / f32(D)) * 100.0; }
  O[row * n + col] = value;`)

const LOCAL_DOMINANCE = main(`
  let D = i32(P[${I.DIRS}]);
  let count = i32(P[${I.LEVELS}]);
  let c = grid(col, row);
  var sum = 0.0;
  for (var li = 0; li < count; li++) {
    let lb = ${I.LEVEL} + 4 * li;
    let pcx = levelCoord(lb, 1, col);
    let pcy = levelCoord(lb, 2, row);
    for (var d = 0; d < D; d++) {
      let dir = aux(d, 0);
      let diff = bilinearDiff(li, pcx, dir.xy, pcy, dir.zw, c);
      // The observer stands 1.6 m above the pixel.
      sum += atanf((1.6 - diff) * P[lb + 3]);
    }
  }
  O[row * n + col] = sum / f32(count * D) * RAD_TO_DEG;`)

const LOCAL_RELIEF = main(`
  let gx = levelCoord(${I.LEVEL}, 1, col);
  let gy = levelCoord(${I.LEVEL}, 2, row);
  O[row * n + col] = -bilinearDiff(0, gx, vec2f(0.0), gy, vec2f(0.0), grid(col, row));`)

const SHADOW = main(`
  let halo = i32(P[${I.HALO}]);
  let J = i32(P[${I.STEPS}]);
  let last = i32(P[${I.GRID_W}]) - 1;
  let rowMajor = P[${I.ROW_MAJOR}] > 0.5;
  let sa = i32(P[${I.MAJOR_SIGN}]);
  let b = P[${I.MINOR_STEP}];
  let drop = P[${I.DROP}];
  let top = P[${I.TOP}];
  let h = grid(col + halo, row + halo);
  var major = halo + col;
  var minor = halo + row;
  if (rowMajor) { major = halo + row; minor = halo + col; }
  var shadow = 0.0;
  for (var k = 1; k <= J; k++) {
    let line = h + f32(k) * drop;
    // Nothing is higher than the line to the sun from here on.
    if (line >= top) { break; }
    let s = f32(minor) + b * f32(k);
    let s0 = floor(s);
    let w = s - s0;
    let m0 = clamp(i32(s0), 0, last);
    let m1 = clamp(i32(s0) + 1, 0, last);
    let mj = major + sa * k;
    var h0 = grid(mj, m0);
    var h1 = grid(mj, m1);
    if (rowMajor) { h0 = grid(m0, mj); h1 = grid(m1, mj); }
    if (h0 + (h1 - h0) * w > line) { shadow = 1.0; break; }
  }
  O[row * n + col] = shadow;`)

export const COMPUTE_WGSL: Record<GpuKernel, string> = {
  horizon: HORIZON,
  localDominance: LOCAL_DOMINANCE,
  localRelief: LOCAL_RELIEF,
  shadow: SHADOW,
}
