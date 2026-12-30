// What a GPU path is given: one "job" per tile, the same for WebGL 2
// (./webgl2.ts), WebGPU (./webgpu.ts) and the plain-function copy of the
// shader maths (./reference.ts, what Node tests). A job is made from the
// input of the CPU kernel, with the CPU kernel's own sampling pattern
// (buildHorizonRays, the direction tables): the paths differ from the CPU
// only by their 32-bit arithmetic.
//
// A job holds:
//  - `grid`: the main elevation grid (the padded tile, or the tile itself);
//  - `aux`: a small table of four floats a cell (the steps of the rays, the
//    directions);
//  - `levels`: coarser levels of the pyramid, all of one size;
//  - `params`: 64 floats (sizes, counts and per-level numbers; integers are
//    exact in a float up to 2^24).
import { buildHorizonRays, horizonDirections, FAR_SUB_ANGLES, type HorizonKernelInput } from "../kernels/horizon.ts"
import type { LocalDominanceKernelInput } from "../kernels/local-dominance.ts"
import type { ShadowKernelInput } from "../kernels/shadow.ts"

export type GpuKernel = "horizon" | "localDominance" | "localRelief" | "shadow" | "window" | "moundLrm"

/** The measures of the "window" kernel: one pixel and its neighbours, 3 × 3
 *  (slope to shape-index) or, for the structure tensor's three, 5 × 5. The
 *  shaders know a measure by its place in this list. */
export const GPU_WINDOW_MEASURES = [
  "slope", "aspect", "tpi", "tri", "roughness",
  "combined", "profile", "plan", "det-hessian", "casorati", "shape-index",
  "blobness", "eigen-ratio", "orientation",
] as const
export type WindowMeasure = (typeof GPU_WINDOW_MEASURES)[number]
/** The first measure of the structure tensor (a halo of two pixels). */
export const WINDOW_TENSOR = GPU_WINDOW_MEASURES.indexOf("blobness")
/** Pixels a measure reads around the tile. */
export function windowHalo(measure: WindowMeasure): number {
  return GPU_WINDOW_MEASURES.indexOf(measure) >= WINDOW_TENSOR ? 2 : 1
}

export interface GpuJob {
  kind: GpuKernel
  /** The output is n × n values, row by row from the north-west. */
  n: number
  params: Float32Array
  grid: Float32Array
  gridW: number
  gridH: number
  /** auxW × auxH cells of four floats. */
  aux: Float32Array
  auxW: number
  auxH: number
  /** Coarser levels, each levelW × levelH (none: an empty list). */
  levels: Float32Array[]
  levelW: number
  levelH: number
}

export const PARAM_COUNT = 64
/** Levels (far rings, octaves) a job can carry. */
export const MAX_LEVELS = 6
/** Directions at most (the per-direction step counts sit in params). */
export const MAX_DIRECTIONS = 16

// Where each number sits in `params`. The shaders read the same indices.
export const P = {
  N: 0,
  /** horizon, shadow, window: width of a padded row. localDominance, localRelief: width of the tile's own grid. */
  STRIDE: 1,
  /** horizon, shadow, window: the halo of the padded grid. */
  HALO: 2,
  /** horizon: directions. localDominance: directions (8). */
  DIRS: 3,
  /** horizon: 1 for sky view factor, 0 for openness. */
  SVF: 4,
  /** horizon: 1, or -1 for negative openness. */
  SIGN: 5,
  /** Levels in `levels`. */
  LEVELS: 6,
  /** horizon: steps of direction d at COUNTS + d (16 slots). */
  COUNTS: 8,
  /** Level i at LEVEL + 4 i: scale, x offset (pixels), y offset (pixels),
   *  then the distance in metres (horizon) or its inverse (localDominance). */
  LEVEL: 24,
  /** shadow: 1 when rows are the major axis. */
  ROW_MAJOR: 48,
  /** shadow: +1 or -1, the way the major index grows toward the sun. */
  MAJOR_SIGN: 49,
  /** shadow: minor pixels a major step. */
  MINOR_STEP: 50,
  /** shadow: the sun's rise over one step, metres. */
  DROP: 51,
  /** shadow: steps marched at most. */
  STEPS: 52,
  /** shadow: the highest point a step can meet. */
  TOP: 53,
  /** window: which measure, its place in GPU_WINDOW_MEASURES. */
  MEASURE: 54,
  /** window: 1 / the size of a pixel on the ground, metres. */
  INV_RES: 55,
  GRID_W: 60,
  AUX_W: 61,
  LEVEL_W: 62,
  LEVEL_H: 63,
} as const

const EMPTY = new Float32Array(4)

/** An offset in a level's pixels (columns, rows) as four floats: the whole
 *  part and the fraction of each. A position in a level is a few hundred
 *  pixels: added whole in 32 bits, its fraction would keep 1e-5 of a pixel,
 *  which on steep ground is a visible part of a metre. The shaders add the
 *  whole parts and the fractions apart and keep 1e-7. */
function splitOffset(aux: Float32Array, at: number, dCol: number, dRow: number): void {
  aux[at] = Math.floor(dCol)
  aux[at + 1] = dCol - Math.floor(dCol)
  aux[at + 2] = Math.floor(dRow)
  aux[at + 3] = dRow - Math.floor(dRow)
}

function baseParams(n: number, gridW: number, auxW: number, levelW: number, levelH: number): Float32Array {
  const params = new Float32Array(PARAM_COUNT)
  params[P.N] = n
  params[P.GRID_W] = gridW
  params[P.AUX_W] = auxW
  params[P.LEVEL_W] = levelW
  params[P.LEVEL_H] = levelH
  return params
}

/** Sky view factor or openness. Null when the input does not fit a job (far
 *  rings of different sizes, more than six of them): the caller computes on
 *  the CPU. */
export function horizonJob(input: HorizonKernelInput): GpuJob | null {
  const { padded, stride, n, nearRadiusPx, groundResolutionM, sign, fast, aggregate, farRings } = input
  const directions = input.directions ?? 8
  if (directions > MAX_DIRECTIONS || farRings.length > MAX_LEVELS) return null
  const levelW = farRings[0]?.stride ?? 1
  for (const ring of farRings) if (ring.stride !== levelW || ring.padded.length !== levelW * levelW) return null
  if (padded.length % stride !== 0) return null

  const rays = buildHorizonRays(stride, nearRadiusPx, fast, groundResolutionM, directions)
  const table = horizonDirections(directions)
  const S = FAR_SUB_ANGLES.length
  const auxW = Math.max(S, 1, ...rays.map((ray) => ray.offsets.length))
  // Rows 0 to D - 1: the steps of each ray (columns, rows, signed 1/distance).
  // Rows D to 2 D - 1: the three spread directions of the far rings, each
  // offset as its whole part and its fraction (see splitOffset).
  const aux = new Float32Array(auxW * directions * 2 * 4)
  const params = baseParams(n, stride, auxW, levelW, levelW)
  for (let d = 0; d < directions; d++) {
    const ray = rays[d]
    params[P.COUNTS + d] = ray.offsets.length
    for (let j = 0; j < ray.offsets.length; j++) {
      const p = (d * auxW + j) * 4
      aux[p] = ray.dCols[j]
      aux[p + 1] = ray.dRows[j]
      aux[p + 2] = sign * ray.invDist[j]
    }
    for (let s = 0; s < S; s++) {
      splitOffset(aux, ((directions + d) * auxW + s) * 4, table.farOffsets[d][s][1], table.farOffsets[d][s][0])
    }
  }
  params[P.STRIDE] = stride
  params[P.HALO] = nearRadiusPx
  params[P.DIRS] = directions
  params[P.SVF] = aggregate === "svf" ? 1 : 0
  params[P.SIGN] = sign
  params[P.LEVELS] = farRings.length
  farRings.forEach((ring, i) => {
    params[P.LEVEL + 4 * i] = ring.scale
    params[P.LEVEL + 4 * i + 1] = ring.xOffsetTiles * n
    params[P.LEVEL + 4 * i + 2] = ring.yOffsetTiles * n
    params[P.LEVEL + 4 * i + 3] = ring.distM
  })
  return {
    kind: "horizon", n, params, grid: padded, gridW: stride, gridH: padded.length / stride,
    aux, auxW, auxH: directions * 2, levels: farRings.map((ring) => ring.padded), levelW, levelH: levelW,
  }
}

const LD_DIRECTIONS = 8

/** Local dominance. Null when the levels are not all of one size. */
export function localDominanceJob(input: LocalDominanceKernelInput): GpuJob | null {
  const { center, centerWidth, n, levels } = input
  if (levels.length > MAX_LEVELS || levels.length === 0) return null
  const levelW = levels[0].stride, levelH = levels[0].rows ?? levels[0].stride
  for (const level of levels) if (level.stride !== levelW || (level.rows ?? level.stride) !== levelH) return null
  if (center.length % centerWidth !== 0) return null
  const aux = new Float32Array(LD_DIRECTIONS * 4)
  for (let d = 0; d < LD_DIRECTIONS; d++) {
    // The kernel's DIR_COLS and DIR_ROWS.
    splitOffset(aux, d * 4, Math.cos((2 * Math.PI * d) / LD_DIRECTIONS), Math.sin((2 * Math.PI * d) / LD_DIRECTIONS))
  }
  const params = baseParams(n, centerWidth, LD_DIRECTIONS, levelW, levelH)
  params[P.STRIDE] = centerWidth
  params[P.DIRS] = LD_DIRECTIONS
  params[P.LEVELS] = levels.length
  levels.forEach((level, i) => {
    params[P.LEVEL + 4 * i] = level.scale
    params[P.LEVEL + 4 * i + 1] = level.xOffsetTiles * n
    params[P.LEVEL + 4 * i + 2] = level.yOffsetTiles * n
    params[P.LEVEL + 4 * i + 3] = level.invDist
  })
  return {
    kind: "localDominance", n, params, grid: center, gridW: centerWidth, gridH: center.length / centerWidth,
    aux, auxW: LD_DIRECTIONS, auxH: 1, levels: levels.map((level) => level.padded), levelW, levelH,
  }
}

export interface LocalReliefGpuInput {
  /** The tile's own heights, `fineWidth` a row, at least n rows of n. */
  fine: Float32Array
  fineWidth: number
  n: number
  /** The coarse level padded by one pixel. */
  coarse: Float32Array
  coarseStride: number
  coarseRows: number
  scale: number
  xOffsetPx: number
  yOffsetPx: number
}

/** The local relief model: the arguments of computeLocalRelief. */
export function localReliefJob(input: LocalReliefGpuInput): GpuJob | null {
  const { fine, fineWidth, n, coarse, coarseStride, coarseRows, scale, xOffsetPx, yOffsetPx } = input
  if (fine.length % fineWidth !== 0) return null
  const params = baseParams(n, fineWidth, 1, coarseStride, coarseRows)
  params[P.STRIDE] = fineWidth
  params[P.LEVELS] = 1
  params[P.LEVEL] = scale
  params[P.LEVEL + 1] = xOffsetPx
  params[P.LEVEL + 2] = yOffsetPx
  return {
    kind: "localRelief", n, params, grid: fine, gridW: fineWidth, gridH: fine.length / fineWidth,
    aux: EMPTY, auxW: 1, auxH: 1, levels: [coarse], levelW: coarseStride, levelH: coarseRows,
  }
}

export interface WindowGpuInput {
  /** The tile and `halo` pixels around it (windowHalo of the measure, or
   *  more): `stride` a row. */
  padded: Float32Array
  stride: number
  n: number
  halo: number
  measure: WindowMeasure
  /** The size of a pixel on the ground, metres (Mercator-corrected). */
  pixelSizeM: number
}

/** A measure of the 3 × 3 window (slope, aspect, TPI, TRI, roughness, the
 *  curvatures) or of the structure tensor (blobness, eigenvalue ratio,
 *  orientation): the numbers of the kernels in ../kernels (slope.ts,
 *  terrain.ts, curvature.ts, structure-tensor.ts), before any tile scale.
 *  Null when the grid is not what the measure reads. */
export function windowJob(input: WindowGpuInput): GpuJob | null {
  const { padded, stride, n, halo, measure, pixelSizeM } = input
  const index = GPU_WINDOW_MEASURES.indexOf(measure)
  if (index < 0 || halo < windowHalo(measure) || stride < n + 2 * halo || padded.length % stride !== 0 || padded.length / stride < n + 2 * halo) return null
  if (!(pixelSizeM > 0)) return null
  const params = baseParams(n, stride, 1, 1, 1)
  params[P.STRIDE] = stride
  params[P.HALO] = halo
  params[P.MEASURE] = index
  params[P.INV_RES] = 1 / pixelSizeM
  return { kind: "window", n, params, grid: padded, gridW: stride, gridH: padded.length / stride, aux: EMPTY, auxW: 1, auxH: 1, levels: [], levelW: 1, levelH: 1 }
}

/** One of the two smoothed grounds of the mound detector's local relief
 *  method (MoundScaleGrid of ../mounds/mound-lrm.ts). */
export interface MoundLrmGpuLevel { padded: Float32Array; stride: number; scale: number; xOffsetTiles: number; yOffsetTiles: number }

/** The first grid of the mound detector's local relief method: the small
 *  smoothed ground minus the large one, on the tile and one pixel around it
 *  ((n + 2)² values, the `aGrid` of computeMoundLrm). Null when the two
 *  levels are not of one size. */
export function moundLrmJob(input: { n: number; small: MoundLrmGpuLevel; large: MoundLrmGpuLevel }): GpuJob | null {
  const { n, small, large } = input
  const levelW = small.stride
  if (large.stride !== levelW || large.padded.length !== small.padded.length || small.padded.length % levelW !== 0) return null
  const levelH = small.padded.length / levelW
  const params = baseParams(n + 2, 1, 1, levelW, levelH)
  params[P.HALO] = 1
  params[P.LEVELS] = 2
  ;[small, large].forEach((level, i) => {
    params[P.LEVEL + 4 * i] = level.scale
    params[P.LEVEL + 4 * i + 1] = level.xOffsetTiles * n
    params[P.LEVEL + 4 * i + 2] = level.yOffsetTiles * n
  })
  return { kind: "moundLrm", n: n + 2, params, grid: EMPTY, gridW: 1, gridH: 1, aux: EMPTY, auxW: 1, auxH: 1, levels: [small.padded, large.padded], levelW, levelH }
}

/** Cast shadows, as a march of each pixel toward the sun: 1 in shadow, 0
 *  lit. It reads the line toward the sun where computeShadowTile reads it
 *  (one major pixel a step, the height linear between two minor pixels) but
 *  follows each pixel's own line, where the sweep blends the answers of the
 *  two sheared lines a pixel lies between: shadow edges can differ by about
 *  a pixel (see kernels/shadow.ts).
 *  `constant`: the whole tile is lit (0) or in shadow (1) and nothing needs
 *  computing; `job`: the march. */
export function shadowJob(input: ShadowKernelInput): { constant: 0 | 1 } | { job: GpuJob } {
  const { padded, stride, n, radiusPx: halo, dRow, dCol, groundResM, altitudeRad } = input
  if (altitudeRad >= Math.PI / 2) return { constant: 0 }
  const rowMajor = Math.abs(dRow) >= Math.abs(dCol)
  const a = rowMajor ? dRow : dCol
  if (a === 0) return { constant: 0 }
  const b = (rowMajor ? dCol : dRow) / Math.abs(a)
  const stepLen = Math.hypot(1, b)
  const drop = stepLen * groundResM * Math.tan(altitudeRad)
  let J = Math.floor(halo / stepLen + 1e-9)
  let top = 3e38
  // The kernel's early exit: nothing farther than (top - low) / drop can be
  // above the line to the sun.
  if (drop > 0) {
    top = -Infinity
    let low = Infinity
    const reachR = Math.ceil(halo * Math.abs(dRow)), reachC = Math.ceil(halo * Math.abs(dCol))
    const r0 = dRow < 0 ? halo - reachR : halo, r1 = dRow < 0 ? halo + n : halo + n + reachR
    const c0 = dCol < 0 ? halo - reachC : halo, c1 = dCol < 0 ? halo + n : halo + n + reachC
    for (let r = Math.max(0, r0 - 1); r < Math.min(stride, r1 + 1); r++) {
      for (let i = r * stride + Math.max(0, c0 - 1), e = r * stride + Math.min(stride, c1 + 1); i < e; i++) { const v = padded[i]; if (v > top) top = v }
    }
    for (let r = 0; r < n; r++) {
      for (let i = (r + halo) * stride + halo, e = i + n; i < e; i++) { const v = padded[i]; if (v < low) low = v }
    }
    if (!(top > low)) return { constant: 0 }
    J = Math.min(J, Math.floor((top - low) / drop))
  }
  if (J <= 0) return { constant: altitudeRad < 0 ? 1 : 0 }
  const params = baseParams(n, stride, 1, 1, 1)
  params[P.STRIDE] = stride
  params[P.HALO] = halo
  params[P.ROW_MAJOR] = rowMajor ? 1 : 0
  params[P.MAJOR_SIGN] = a > 0 ? 1 : -1
  params[P.MINOR_STEP] = b
  params[P.DROP] = drop
  params[P.STEPS] = J
  params[P.TOP] = top
  return { job: { kind: "shadow", n, params, grid: padded, gridW: stride, gridH: padded.length / stride, aux: EMPTY, auxW: 1, auxH: 1, levels: [], levelW: 1, levelH: 1 } }
}
