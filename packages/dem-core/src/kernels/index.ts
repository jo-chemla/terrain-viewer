// The kernels as plain functions: a raw elevation buffer and the ground size
// of a pixel in, one value per pixel out, in the unit of the measure. No
// tiles, no MapLibre, no fetch.
//
//   const degrees = slope({ data: heights, width, height, pixelSizeM: 5 })
//   const svf = skyViewFactor({ data: heights, width, height, pixelSizeM: 5 }, { radius: 32 })
//
// A lone buffer has no neighbours: its edge is repeated outward by the
// kernel's `halo(options)` pixels, so the values of that outer band are
// approximate; `exactMask(grid, kernel.halo(options))` says which are exact.
// On tiles the same loops run on a grid padded from the neighbouring tiles
// (the functions named compute…, in the files beside this one).
import { defineKernel, padGrid, coarseLevel, type DemGrid } from "./grid.ts"
import { computeWindowValues, type ElevationWindow } from "./window.ts"
import { computeSlopeDegrees } from "./slope.ts"
import { aspectValue, tpiValue, triValue, roughnessValue } from "./terrain.ts"
import { curvatureOfWindow, type CurvatureMode } from "./curvature.ts"
import { computeStructureTensorValues, type BlobnessMode } from "./structure-tensor.ts"
import { computeHorizonValues, type HorizonDirections } from "./horizon.ts"
import { computeLocalDominanceValues, type LocalDominanceLevel } from "./local-dominance.ts"
import { computeLocalRelief, radiusToLevels, computeGaussianRelief, gaussianReliefPlan } from "./local-relief.ts"
import { computeNormalRows } from "./normals.ts"
import { computeShadowTile } from "./shadow.ts"

export * from "./grid.ts"
export * from "./window.ts"
export { computeSlopeDegrees } from "./slope.ts"
export * from "./terrain.ts"
export * from "./curvature.ts"
export * from "./structure-tensor.ts"
export * from "./local-relief.ts"
export { computeNormalRows } from "./normals.ts"
export * from "./horizon.ts"
export * from "./local-dominance.ts"
export * from "./shadow.ts"

function windowKernel(computeValue: (w: ElevationWindow) => number, scale = 1) {
  return (grid: DemGrid): Float32Array => {
    const { padded, stride } = padGrid(grid, 1)
    const out = new Float32Array(grid.width * grid.height)
    computeWindowValues(padded, stride, grid.width, grid.height, grid.pixelSizeM, computeValue, out)
    if (scale !== 1) for (let i = 0; i < out.length; i++) out[i] *= scale
    return out
  }
}

/** Slope in degrees (Horn, as `gdaldem slope`). */
export const slope = defineKernel<Record<string, never>>((grid) => {
  const { padded, stride } = padGrid(grid, 1)
  const out = new Float32Array(grid.width * grid.height)
  computeSlopeDegrees(padded, stride, grid.width, grid.height, 1 / grid.pixelSizeM, 1 / grid.pixelSizeM, out)
  return out
}, { halo: () => 1, unit: "degrees", range: [0, 60] })

/** The compass bearing the slope faces, 0 to 360 clockwise from north (as
 *  `gdaldem aspect`); flat ground reads 0. */
export const aspect = defineKernel<Record<string, never>>(windowKernel(aspectValue), { halo: () => 1, unit: "degrees clockwise from north", range: [0, 360] })

/** Topographic position index: a pixel's height minus the mean of its eight
 *  neighbours, metres (as `gdaldem TPI`). */
export const tpi = defineKernel<Record<string, never>>(windowKernel(tpiValue), { halo: () => 1, unit: "m", range: [-5, 5] })

/** Terrain ruggedness index (Riley 1999): the root of the summed squared
 *  differences with the eight neighbours, metres (as `gdaldem TRI`). */
export const tri = defineKernel<Record<string, never>>(windowKernel(triValue), { halo: () => 1, unit: "m", range: [0, 30] })

/** Roughness: highest minus lowest of the 3 x 3 window, metres (as
 *  `gdaldem roughness`). */
export const roughness = defineKernel<Record<string, never>>(windowKernel(roughnessValue), { halo: () => 1, unit: "m", range: [0, 30] })

export interface CurvatureOptions {
  /** Default "combined" (the Laplacian). */
  type?: CurvatureMode
}
/** A curvature, in 1/m ("det-hessian": 1/m²; "shape-index": -1 to 1, no
 *  unit). Positive is concave (a valley, a bowl) for "combined", "profile"
 *  and "plan"; the shape index has Koenderink and van Doorn's signs, +1 on a
 *  dome, +0.5 on a ridge, 0 on a saddle, -0.5 in a valley, -1 in a bowl.
 *  The tiles of the map carry the same numbers times 100
 *  (det-hessian: times 10000). */
export const curvature = defineKernel<CurvatureOptions>((grid, options) => {
  const type = options?.type ?? "combined"
  return windowKernel(curvatureOfWindow(type), type === "shape-index" ? 1 : type === "det-hessian" ? 1 / 10000 : 1 / 100)(grid)
}, { halo: () => 1, unit: "1/m", range: [-0.02, 0.02] })

export interface BlobnessOptions {
  /** Default "blobness". */
  type?: BlobnessMode
}
/** A measure of the structure tensor of the gradient: "blobness"
 *  (det / trace, scaled by 100 / 64), "eigen-ratio" (0 to 100: 0 an edge,
 *  100 a blob) or "orientation" (the axis a linear feature runs along, 0 to
 *  180 degrees from north). */
export const blobness = defineKernel<BlobnessOptions>((grid, options) => {
  const { padded, stride } = padGrid(grid, 2)
  const out = new Float32Array(grid.width * grid.height)
  computeStructureTensorValues(padded, stride, grid.width, grid.height, 1 / grid.pixelSizeM, options?.type ?? "blobness", out)
  return out
}, { halo: () => 2, unit: "index", range: [0, 100] })

export interface HorizonOptions {
  /** Search radius in pixels. Default 8. */
  radius?: number
  /** "precise" (default) marches every pixel of the radius; "fast" only the
   *  powers of two (1, 2, 4, …) and the radius itself. */
  precision?: "precise" | "fast"
  /** Compass directions searched: 8 (default) or 16. */
  directions?: HorizonDirections
}
function horizon(grid: DemGrid, options: HorizonOptions | undefined, aggregate: "svf" | "openness", sign: 1 | -1): Float64Array {
  const radius = Math.max(0, Math.round(options?.radius ?? 8))
  const { padded, stride } = padGrid(grid, radius)
  const values = new Float64Array(grid.width * grid.height)
  computeHorizonValues({
    padded, stride, n: grid.width, nearRadiusPx: radius, groundResolutionM: grid.pixelSizeM,
    sign, fast: options?.precision === "fast", aggregate, farRings: [], directions: options?.directions,
  }, 0, grid.height, values)
  return values
}

/** Sky view factor, 0 (closed in) to 1 (open sky): one minus the mean sine
 *  of the horizon angle in eight directions (or sixteen). */
export const skyViewFactor = defineKernel<HorizonOptions>((grid, options) => {
  const values = horizon(grid, options, "svf", 1)
  const out = new Float32Array(values.length)
  for (let i = 0; i < out.length; i++) out[i] = values[i] / 100
  return out
}, { halo: (options) => Math.max(0, Math.round(options?.radius ?? 8)), unit: "fraction of the sky", range: [0.6, 1] })

export interface OpennessOptions extends HorizonOptions {
  /** Negative openness: the same measure on the ground turned upside down. */
  negative?: boolean
}
/** Openness (Yokoyama et al. 2002) in degrees: 90 minus the mean horizon
 *  angle in eight directions. Flat ground reads 90, a summit above, a pit
 *  below. The tiles of the map carry it minus 90. */
export const openness = defineKernel<OpennessOptions>((grid, options) => {
  const values = horizon(grid, options, "openness", options?.negative ? -1 : 1)
  const out = new Float32Array(values.length)
  for (let i = 0; i < out.length; i++) out[i] = 90 + values[i]
  return out
}, { halo: (options) => Math.max(0, Math.round(options?.radius ?? 8)), unit: "degrees", range: [60, 120] })

/** The octave (power of two) of a radius in pixels, 1 to 6. */
const octaveOf = radiusToLevels

export interface LocalDominanceOptions {
  /** Inner and outer radius of the ring looked at, in pixels; snapped to
   *  powers of two. Defaults 8 and 32. */
  minRadius?: number
  maxRadius?: number
}
/** Local dominance (Hesse 2016) in degrees: the mean angle at which an
 *  observer 1.6 m above each pixel looks down on the ground around it, one
 *  ring per octave between the two radii. High on mounds, low in pits. */
export const localDominance = defineKernel<LocalDominanceOptions>((grid, options) => {
  const octaveMin = octaveOf(options?.minRadius ?? 8)
  const octaveMax = Math.max(octaveMin, octaveOf(options?.maxRadius ?? 32))
  // No level coarser than the buffer itself.
  const cap = Math.max(0, Math.floor(Math.log2(Math.min(grid.width, grid.height))))
  const levels: LocalDominanceLevel[] = []
  for (let L = octaveMin; L <= octaveMax; L++) {
    const level = coarseLevel(grid, Math.min(L, cap))
    levels.push({ padded: level.padded, stride: level.stride, rows: level.rows, scale: level.scale, xOffsetTiles: 0, yOffsetTiles: 0, invDist: 1 / (level.scale * grid.pixelSizeM) })
  }
  const values = new Float64Array(grid.width * grid.height)
  computeLocalDominanceValues({ center: grid.data, centerWidth: grid.width, n: grid.width, levels }, 0, grid.height, values)
  return Float32Array.from(values)
}, { halo: (options) => 2 << Math.max(octaveOf(options?.minRadius ?? 8), octaveOf(options?.maxRadius ?? 32)), unit: "degrees", range: [0, 5] })

export interface LocalReliefOptions {
  /** Radius of the smoothing in pixels; snapped to a power of two between 2
   *  and 64. Default 16. */
  radius?: number
}
/** Local relief model in metres: a pixel's height minus the smoothed ground
 *  around it (the buffer averaged down by the radius, read back with a
 *  bilinear blend). Positive on a bump, negative in a hollow. */
export const localReliefModel = defineKernel<LocalReliefOptions>((grid, options) => {
  const cap = Math.max(0, Math.floor(Math.log2(Math.min(grid.width, grid.height))))
  const level = coarseLevel(grid, Math.min(radiusToLevels(options?.radius ?? 16), cap))
  const out = new Float32Array(grid.width * grid.height)
  computeLocalRelief(grid.data, grid.width, grid.width, grid.height, level.padded, level.stride, level.rows, level.scale, 0, 0, out)
  return out
}, { halo: (options) => 2 << radiusToLevels(options?.radius ?? 16), unit: "m", range: [-2, 2] })

export interface GaussianLocalReliefOptions {
  /** Radii of the smoothing in metres, one per scale. Default 8, 18 and 35. */
  scalesM?: number[]
  /** Weight of each scale. Default 0.45, 0.35 and 0.20. */
  weights?: number[]
}
export const GAUSSIAN_RELIEF_SCALES_M = [8, 18, 35] as const
export const GAUSSIAN_RELIEF_WEIGHTS = [0.45, 0.35, 0.2] as const
/** Local relief model in metres with a radius in metres: the heights minus
 *  a Gaussian blur of themselves (sigma: half the radius), at several scales
 *  mixed by weight. The same picture at every pixel size, as long as a pixel
 *  is smaller than the scale. A scale wider than the buffer allows is
 *  narrowed (`gaussianReliefPlan` says to what). */
export const gaussianLocalReliefModel = defineKernel<GaussianLocalReliefOptions>((grid, options) => {
  const plan = gaussianReliefPlan(options?.scalesM ?? GAUSSIAN_RELIEF_SCALES_M, options?.weights ?? (options?.scalesM ? undefined : GAUSSIAN_RELIEF_WEIGHTS), grid.pixelSizeM, Math.min(grid.width, grid.height))
  const halo = plan.haloPx
  const { padded, stride } = padGrid(grid, halo)
  let valid: Uint8Array | undefined
  if (grid.valid) valid = Uint8Array.from(padGrid({ ...grid, data: Float32Array.from(grid.valid) }, halo).padded)
  // One tile-shaped kernel: run on the square that holds the buffer.
  if (grid.width === grid.height) return Float32Array.from(computeGaussianRelief({ padded, stride, n: grid.width, halo, sigmasPx: plan.sigmasPx, weights: plan.weights, valid }))
  const n = Math.max(grid.width, grid.height)
  const square = new Float32Array((n + 2 * halo) * (n + 2 * halo)), squareValid = valid ? new Uint8Array(square.length) : undefined
  const rows = grid.height + 2 * halo, side = n + 2 * halo
  for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) {
    const from = Math.min(rows - 1, r) * stride + Math.min(stride - 1, c)
    square[r * side + c] = padded[from]
    if (squareValid) squareValid[r * side + c] = valid![from] ? 1 : 0
  }
  const all = computeGaussianRelief({ padded: square, stride: side, n, halo, sigmasPx: plan.sigmasPx, weights: plan.weights, valid: squareValid })
  const out = new Float32Array(grid.width * grid.height)
  for (let r = 0; r < grid.height; r++) for (let c = 0; c < grid.width; c++) out[r * grid.width + c] = all[r * n + c]
  return out
}, { halo: () => 256, unit: "m", range: [-1, 1] })

export interface NormalsOptions {
  /** Multiplies the gradient before the normal is taken. Default 1: the
   *  geometric normal. The map's normal tiles use 8 (Horn's sum without its
   *  1/8), which the Phong and matcap shading are tuned on. */
  gradientScale?: number
}
/** Unit surface normals: three numbers per pixel, `3 * width * height` in
 *  all. The axes are those of the map's normal tiles: x toward the west, y
 *  toward the south (down the rows), z up. A slope rising to the east leans
 *  its normal west: x positive. */
export const normals = defineKernel<NormalsOptions>((grid, options) => {
  const { padded, stride } = padGrid(grid, 1)
  const out = new Float32Array(grid.width * grid.height * 3)
  computeNormalRows(padded, stride, grid.width, 0, grid.height, (options?.gradientScale ?? 1) / 8 / grid.pixelSizeM, out)
  return out
}, { halo: () => 1, unit: "unit vector (x, y, z)", range: [-1, 1] })

export interface ShadowOptions {
  /** Where the sun is, degrees clockwise from north. Default 315. */
  azimuthDeg?: number
  /** Height of the sun above the horizon, degrees. Default 45. */
  altitudeDeg?: number
  /** How far toward the sun an obstacle is looked for, in pixels. Default 256. */
  radius?: number
}
/** Cast shadows: 1 where the ground is in shadow, 0 where it is lit. */
export const castShadow = defineKernel<ShadowOptions>((grid, options) => {
  const { width, height } = grid
  const radius = Math.max(0, Math.round(options?.radius ?? 256))
  // The sweep works on a square: the buffer's edge is repeated to one.
  const n = Math.max(width, height)
  let square = grid
  if (width !== height) {
    const data = new Float32Array(n * n)
    for (let r = 0; r < n; r++) {
      const row = Math.min(height - 1, r) * width
      data.set(grid.data.subarray(row, row + width), r * n)
      data.fill(grid.data[row + width - 1], r * n + width, (r + 1) * n)
    }
    square = { data, width: n, height: n, pixelSizeM: grid.pixelSizeM }
  }
  const { padded, stride } = padGrid(square, radius)
  const azimuthRad = ((options?.azimuthDeg ?? 315) * Math.PI) / 180
  const pixels = new Uint8ClampedArray(n * n * 4)
  computeShadowTile({
    padded, stride, n, radiusPx: radius, dRow: -Math.cos(azimuthRad), dCol: Math.sin(azimuthRad),
    groundResM: grid.pixelSizeM, altitudeRad: ((options?.altitudeDeg ?? 45) * Math.PI) / 180,
  }, pixels)
  const out = new Float32Array(width * height)
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) out[r * width + c] = pixels[(r * n + c) * 4 + 3] ? 1 : 0
  return out
}, { halo: (options) => Math.max(0, Math.round(options?.radius ?? 256)), unit: "1 in shadow, 0 lit", range: [0, 1] })

/** Every kernel by name, for a caller that lists them. */
export const KERNELS = { slope, aspect, tpi, tri, roughness, curvature, blobness, skyViewFactor, openness, localDominance, localReliefModel, gaussianLocalReliefModel, normals, castShadow } as const
