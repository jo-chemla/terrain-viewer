// One tile of each terrain measure, from a DEM address: slope, the measures
// of a 3 x 3 window (aspect, curvatures, TPI, TRI, roughness) and the
// structure tensor's (blobness). Values, one per pixel, neither clamped nor
// rounded.
//
// `compute` (default "cpu") asks a GPU path for the tile: "webgl2", "webgpu"
// or "auto" (WebGPU where it runs, else WebGL 2, else the CPU). One kernel
// serves every measure of this file (the "window" kernel of
// @iconem/dem-core's GPU paths), in 32-bit floats; a path that cannot run
// hands the tile to the CPU functions below, which stay the reference.
import {
  computeSlopeDegrees, computeStructureTensorValues, computeWindowTile, fetchPaddedElevationGrid, tileGroundResolutionM, tileRowToLatRad,
  aspectValue, tpiValue, triValue, roughnessValue, curvatureOfWindow, gpuWindowValues, windowHalo,
  type BlobnessMode, type ComputePath, type CurvatureMode, type ElevationWindow, type WindowMeasure,
} from "@iconem/dem-core"
import type { DemAddress } from "./address.ts"

const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137

/** A measure on a GPU path, times `scale`: null when `compute` is the CPU
 *  or when no GPU path answers (the caller then computes on the CPU). */
async function gpuValues(dem: DemAddress, z: number, x: number, y: number, measure: WindowMeasure, compute: ComputePath | undefined, signal: AbortSignal, scale = 1): Promise<Float64Array | null> {
  if (!compute || compute === "cpu") return null
  const { core, tiles, encoding, tileSize: n } = dem
  const halo = windowHalo(measure)
  const { padded, stride } = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, signal, halo)
  const gpu = await gpuWindowValues(compute, { padded, stride, n, halo, measure, pixelSizeM: tileGroundResolutionM(n, z, y) })
  if (!gpu) return null
  const values = new Float64Array(gpu)
  if (scale !== 1) for (let i = 0; i < values.length; i++) values[i] *= scale
  return values
}

/** Slope in degrees (Horn, as `gdaldem slope`), Mercator-corrected by the
 *  cosine of the tile's central latitude. */
export async function slopeValues(dem: DemAddress, z: number, x: number, y: number, signal: AbortSignal, compute?: ComputePath): Promise<Float64Array> {
  const onGpu = await gpuValues(dem, z, x, y, "slope", compute, signal)
  if (onGpu) return onGpu
  const { core, tiles, encoding, tileSize: n } = dem
  const worldSize = 1 << z
  // Centre tile + 8 neighbours, stitched into a padded (n+2)x(n+2) buffer.
  const { padded, stride } = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, signal)

  // Mercator scale correction: ground distance per pixel shrinks by cos(lat) away
  // from the equator. gdaldem's xscale/yscale are "ratio of vertical to horizontal
  // units" — feeding cos(lat_center) makes the Horn kernel divide by true ground
  // distance instead of the nominal (equator-only) pixel size. Neighbor tiles reuse
  // the center tile's scale (negligible error at the zoom levels this targets).
  const groundResolutionM = EARTH_CIRCUMFERENCE_M / (n * worldSize)
  const latCenterRad = tileRowToLatRad(y + 0.5, z)
  const scale = Math.cos(latCenterRad)
  const invEwresXscale = 1 / (groundResolutionM * scale)
  const invNsresYscale = 1 / (groundResolutionM * scale)

  const degrees = new Float64Array(n * n)
  computeSlopeDegrees(padded, stride, n, n, invEwresXscale, invNsresYscale, degrees)
  return degrees
}

/** A measure of the 3 x 3 window, one value per pixel. */
export function windowValues(dem: DemAddress, z: number, x: number, y: number, computeValue: (window: ElevationWindow) => number, signal: AbortSignal): Promise<Float64Array> {
  return computeWindowTile(dem.core, dem.tiles, dem.encoding, z, x, y, dem.tileSize, signal, computeValue)
}

export const WINDOW_MEASURES = { aspect: aspectValue, tpi: tpiValue, tri: triValue, roughness: roughnessValue } as const

/** Aspect, TPI, TRI or roughness by name: windowValues of its function, or
 *  the same measure on a GPU path. */
export async function measureValues(dem: DemAddress, z: number, x: number, y: number, measure: keyof typeof WINDOW_MEASURES, signal: AbortSignal, compute?: ComputePath): Promise<Float64Array> {
  return (await gpuValues(dem, z, x, y, measure, compute, signal)) ?? windowValues(dem, z, x, y, WINDOW_MEASURES[measure], signal)
}

/** A curvature as its window function times `scale` (the map's tiles carry
 *  the kernels' numbers times 1000, for Terrarium's 1/256 step). */
export async function curvatureValues(dem: DemAddress, z: number, x: number, y: number, mode: CurvatureMode, scale: number, signal: AbortSignal, compute?: ComputePath): Promise<Float64Array> {
  const onGpu = await gpuValues(dem, z, x, y, mode, compute, signal, scale)
  if (onGpu) return onGpu
  const f = curvatureOfWindow(mode)
  return windowValues(dem, z, x, y, (w) => f(w) * scale, signal)
}

/** A measure of the structure tensor (halo of two pixels). */
export async function structureTensorValues(dem: DemAddress, z: number, x: number, y: number, mode: BlobnessMode, signal: AbortSignal, compute?: ComputePath): Promise<Float64Array> {
  const onGpu = await gpuValues(dem, z, x, y, mode, compute, signal)
  if (onGpu) return onGpu
  const { core, tiles, encoding, tileSize: n } = dem
  const HALO = 2
  const { padded, stride } = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, signal, HALO)
  const values = new Float64Array(n * n)
  computeStructureTensorValues(padded, stride, n, n, 1 / tileGroundResolutionM(n, z, y), mode, values)
  return values
}
