// A ladder of Gaussian blurs of one grid, on the GPU: the levels the mound
// detector's difference of Gaussians is made of (../mounds/dog-blobs.ts,
// dogGaussianBlur). Unlike the kernels of ./jobs.ts it is a chain of passes:
// each level is a pass along the rows into a float32 grid, then a pass along
// the columns of that grid, as the CPU blur does it. Written three times,
// line for line: the plain function here (what Node tests), the fragment
// shader (LADDER_GLSL, run by ./webgl2.ts) and the compute shader
// (LADDER_WGSL, run by ./webgpu.ts).
//
// What makes it the CPU's blur, measured on 2026-12-30:
//  - the same taps: radius ⌈3σ⌉, the sampled Gaussian normalised in 64 bits,
//    each tap read whole (texelFetch, no bilinear filter), the ends repeated;
//  - the same order: rows first, the result stored as float32, then columns;
//  - the sum is of weight × (neighbour − centre), and the centre is added at
//    the end. A plain sum of weight × neighbour is where a first GPU blur
//    went wrong: the weights as float32 no longer add up to one (they are off
//    by about 1e-7, another amount at each σ), so each level scaled the
//    height above the tile's mean (hundreds of metres in mountains) by its
//    own factor, and the difference of two levels, times 5.8, kept an error
//    of a centimetre: 10 % of the points had another tag and 0.3 % existed on
//    one side only. On differences with the centre the weights' sum does not
//    matter and the numbers added are small;
//  - each step kept as written. A shader compiler may fuse the multiply and
//    the add (every WebGL 2 tried) or turn (x1 - c) + (x0 - c) into
//    (x1 + x0) - 2c (Firefox 162, WebGPU), which meets the height again: one
//    cell in eight then had another last bit and the points differed from
//    the CPU's twenty times more often. Each step goes through an XOR with a
//    zero the compiler cannot see (an unset uniform, a spare parameter).
//    With it Chrome 159 and Firefox 162 give ladderReference bit for bit on
//    both paths, and a path is used only after a check of that (ladderError
//    in ./index.ts).
// What is left is the last bit of a float32 sum against the CPU's 64-bit
// sum rounded once: a level is the CPU's within one step of a float32,
// about one point in 500 to 800 has a tag that differs by one unit of its
// last digit, and one point in 5,000 to 10,000 is on one side only, most of
// them in a tile that reached its cap of 2000 (test/gpu-mounds.test.ts).
export const LADDER_MAX_RADIUS = 63

export interface LadderJob {
  /** The grid, w × h, row by row. */
  base: Float32Array
  w: number
  h: number
  /** The blur of each level, in pixels of the grid. */
  sigmas: number[]
}

const f = Math.fround

export const ladderRadius = (sigma: number) => Math.ceil(3 * sigma)

/** The half kernel of dogGaussianBlur as float32: weight of tap ±t at [t],
 *  LADDER_MAX_RADIUS + 1 numbers. */
export function ladderWeights(sigma: number): Float32Array {
  const rad = ladderRadius(sigma)
  const weights = new Float32Array(LADDER_MAX_RADIUS + 1)
  let s = 0
  for (let t = -rad; t <= rad; t++) s += Math.exp(-(t * t) / (2 * sigma * sigma))
  for (let t = 0; t <= Math.min(rad, LADDER_MAX_RADIUS); t++) weights[t] = Math.exp(-(t * t) / (2 * sigma * sigma)) / s
  return weights
}

/** The job of a ladder, or null when it does not fit (a blur wider than the
 *  shaders' table, an empty grid): the caller blurs on the CPU. */
export function ladderJob(base: Float32Array, w: number, h: number, sigmas: number[]): LadderJob | null {
  if (w < 1 || h < 1 || base.length !== w * h || sigmas.length === 0) return null
  for (const sigma of sigmas) if (!(sigma > 0) || ladderRadius(sigma) > LADDER_MAX_RADIUS) return null
  return { base, w, h, sigmas }
}

function pass(src: Float32Array, dst: Float32Array, w: number, h: number, dx: number, dy: number, rad: number, weights: Float32Array): void {
  const maxX = w - 1, maxY = h - 1
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const c = src[row * w + col]
      let a = 0
      for (let t = rad; t >= 1; t--) {
        const x1 = Math.min(maxX, Math.max(0, col + dx * t)), y1 = Math.min(maxY, Math.max(0, row + dy * t))
        const x0 = Math.min(maxX, Math.max(0, col - dx * t)), y0 = Math.min(maxY, Math.max(0, row - dy * t))
        a = f(a + f(weights[t] * f(f(src[y1 * w + x1] - c) + f(src[y0 * w + x0] - c))))
      }
      dst[row * w + col] = f(a + c)
    }
  }
}

/** The levels of a ladder in 32-bit arithmetic, as the shaders compute them. */
export function ladderReference(job: LadderJob): Float32Array[] {
  const { base, w, h } = job
  const tmp = new Float32Array(w * h)
  return job.sigmas.map((sigma) => {
    const weights = ladderWeights(sigma), rad = ladderRadius(sigma), out = new Float32Array(w * h)
    pass(base, tmp, w, h, 1, 0, rad, weights)
    pass(tmp, out, w, h, 0, 1, rad, weights)
    return out
  })
}

/** One pass, WebGL 2: `u_dir` is (1, 0) along the rows, (0, 1) along the columns. */
export const LADDER_GLSL = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_src;
uniform float u_w[${LADDER_MAX_RADIUS + 1}];
uniform int u_rad;
uniform ivec2 u_dir;
uniform ivec2 u_max;
// Never set, so zero, and the compiler cannot see it: each step is kept as
// written (no fused multiply-add, no reordering of the two differences).
uniform uint u_zero;
float kept(float v) { return uintBitsToFloat(floatBitsToUint(v) ^ u_zero); }
out vec4 o_value;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float c = texelFetch(u_src, p, 0).r;
  float a = 0.0;
  for (int t = u_rad; t >= 1; t--) {
    float hi = kept(texelFetch(u_src, clamp(p + u_dir * t, ivec2(0), u_max), 0).r - c);
    float lo = kept(texelFetch(u_src, clamp(p - u_dir * t, ivec2(0), u_max), 0).r - c);
    a = a + kept(u_w[t] * (hi + lo));
  }
  o_value = vec4(a + c, 0.0, 0.0, 1.0);
}
`

/** Floats of one pass's numbers in the WebGPU parameter buffer (a multiple of
 *  the 256 bytes a bound part of a buffer must start on). */
export const LADDER_PARAM_FLOATS = 128
/** Where the weights start in a pass's numbers. Before them: width, height,
 *  step along x, step along y, radius, where the pass writes in the output. */
export const LADDER_WEIGHTS_AT = 8

/** One pass, WebGPU: reads S, writes O from P[5] on. */
export const LADDER_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> P: array<f32>;
@group(0) @binding(1) var<storage, read> S: array<f32>;
@group(0) @binding(2) var<storage, read_write> O: array<f32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let w = i32(P[0]);
  let h = i32(P[1]);
  let row = i32(id.y);
  let col = i32(id.x);
  if (row >= h || col >= w) { return; }
  let dx = i32(P[2]);
  let dy = i32(P[3]);
  let rad = i32(P[4]);
  let c = S[row * w + col];
  // A zero the compiler cannot see: each step below is kept as written.
  let zero = u32(P[6]);
  var a: f32 = 0.0;
  for (var t = rad; t >= 1; t--) {
    let x1 = clamp(col + dx * t, 0, w - 1);
    let y1 = clamp(row + dy * t, 0, h - 1);
    let x0 = clamp(col - dx * t, 0, w - 1);
    let y0 = clamp(row - dy * t, 0, h - 1);
    let hi = bitcast<f32>(bitcast<u32>(S[y1 * w + x1] - c) ^ zero);
    let lo = bitcast<f32>(bitcast<u32>(S[y0 * w + x0] - c) ^ zero);
    let p = bitcast<f32>(bitcast<u32>(P[${LADDER_WEIGHTS_AT} + t] * (hi + lo)) ^ zero);
    a = a + p;
  }
  O[i32(P[5]) + row * w + col] = a + c;
}
`
