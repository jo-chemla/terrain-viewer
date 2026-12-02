// River REM, from a centerline to a trend grid: the heights read along the
// lines, the profile cleaned, and the grid filled. The map's engine
// (components/RiverRem/RiverRemLayers.tsx) and the tile service
// (tile-server/rem.mjs) run these same steps; each decides only the extent
// and the size of the grid (the map from its view, the service from the
// region a tile falls in). Nothing here touches the DOM; the elevation is
// read through the shared decoded-tile cache (lib/river-rem-sample.ts).

import {
  lineLengthM, resampleLine, resolveSpacingM, cleanProfile, rampProfile, smoothProfile, medianFilter, runsUphill,
  sinuosity, estimateNeighbors, fillTrendRows, burnCenterline, labelNearestSeed, refineNearest, refineReach,
  blendTrendByDistance, subSamplePoints, reduceStations, lngToMercX, latToMercY,
  type LngLat, type MonotoneMode, type TrendGrid, type TrendMethod, type TrendPoints,
} from "./river-rem"
import { sampleRiverElevations, pickSampleZoom, samplePixelM, type RiverSampleSource } from "./river-rem-sample"

/** Most readings of the terrain per height along the river. */
export const MAX_READINGS_PER_HEIGHT = 8
/** How far into a long flat reach (a reservoir) the ramp of a step may run. */
export const RAMP_REACH_M = 5000
/** Half width of each of the two box passes that follow the ramps: a lone
 *  step is spread over four times this. */
export const SMOOTH_RADIUS_M = 300
/** Above this share of heights read from a bank (no height on the water), the
 *  profile is median-filtered before it is cleaned. */
export const BANK_SHARE_FOR_MEDIAN = 0.2

export interface RiverSamples {
  perLine: LngLat[][]; elevations: Float64Array; zoom: number; spacingM: number; lengthM: number; lines: LngLat[][]; banks: number
  /** Readings of the terrain behind each height, and the pixel they were read at (m). */
  perStation: number; pixelM: number
  /** Terrain tiles read, and how long the reading took (ms). */
  tiles: number; sampleMs: number
}

/** Step 2: heights along the lines. The zoom is the finest the tile budget
 *  allows; the terrain is then read about once a pixel along the line
 *  (several readings per height, a low quantile of them kept) rather than
 *  once per spacing: a bar the centerline cuts across, a bridge or one pit no
 *  longer decide a height on their own. `spacingSetting` 0: auto. */
export async function sampleRiverLines(
  lines: LngLat[][], source: RiverSampleSource, spacingSetting: number, signal: AbortSignal,
  onProgress?: (done: number, total: number, points: number) => void,
): Promise<RiverSamples> {
  const lengthM = lines.reduce((sum, l) => sum + lineLengthM(l), 0)
  const spacingM = resolveSpacingM(lengthM, spacingSetting)
  const perLine = lines.map((l) => resampleLine(l, spacingM))
  const points = perLine.flat()
  const zoom = pickSampleZoom(points, source)
  const pixelM = samplePixelM(zoom, points[0]?.[1] ?? 0, source.tileSize)
  const perStation = Math.max(1, Math.min(MAX_READINGS_PER_HEIGHT, Math.round(spacingM / pixelM)))
  const readings = perLine.flatMap((l) => subSamplePoints(l, perStation))
  const started = performance.now()
  const read = await sampleRiverElevations(readings, source, signal, (done, total) => onProgress?.(done, total, points.length), zoom)
  return {
    perLine, elevations: reduceStations(read.elevations, perStation), zoom, spacingM, lengthM, lines,
    banks: Math.round(read.banks / perStation), perStation, pixelM, tiles: read.tiles, sampleMs: Math.round(performance.now() - started),
  }
}

export interface ProfileOptions {
  monotone: MonotoneMode
  /** The staircase of rounded heights read as ramps, then smoothed (remSmooth). */
  smooth: boolean
  /** A hand-drawn line can go either way: read from its higher end. */
  drawn: boolean
}

export interface RiverTrendPoints {
  points: TrendPoints
  levelHigh: number; levelLow: number; corrected: number; maxStep: number
  /** The heights read and the levels kept, for a console. */
  levels: number[]; starts: number[]
}

/** Step 3a: the water levels. A DEM with no heights on water was read from
 *  the banks: noisy, with pits a running minimum would latch onto (GEM-15 on
 *  the Mississippi: bank readings from -29 to 36 m around a river at 30 m).
 *  A long running median, then the monotone fit instead of the minimum.
 *  Null when fewer than two heights are known. */
export function riverTrendPoints(samples: RiverSamples, { monotone, smooth, drawn }: ProfileOptions): RiverTrendPoints | null {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [], starts: number[] = []
  let offset = 0, corrected = 0, levelHigh = -Infinity, levelLow = Infinity, maxStep = 0
  const rampReach = Math.max(2, Math.round(RAMP_REACH_M / samples.spacingM))
  const smoothRadius = Math.max(1, Math.round(SMOOTH_RADIUS_M / samples.spacingM))
  const despike = samples.banks > BANK_SHARE_FOR_MEDIAN * samples.elevations.length
  const cleaning: MonotoneMode = despike && monotone === "min" ? "fit" : monotone
  for (const line of samples.perLine) {
    const read = samples.elevations.subarray(offset, offset + line.length)
    const raw = despike ? medianFilter(read, 31) : read
    offset += line.length
    // OpenStreetMap draws a waterway the way it flows; a hand-drawn line
    // can go either way, so it is read from its higher end.
    const reversed = drawn && runsUphill(raw)
    const ordered = reversed ? Float64Array.from(raw).reverse() : raw
    const cleaned = cleanProfile(ordered, cleaning)
    // The staircase left by rounded heights, survey seams and the running
    // minimum, read as ramps: each step would otherwise be printed across
    // the floodplain as a straight line.
    const levels = smooth ? smoothProfile(rampProfile(cleaned, rampReach), smoothRadius) : cleaned
    let first = true, previous = NaN
    for (let i = 0; i < line.length; i++) {
      const level = levels[i]
      if (!Number.isFinite(level)) continue
      const point = line[reversed ? line.length - 1 - i : i]
      xs.push(lngToMercX(point[0])); ys.push(latToMercY(point[1])); zs.push(level); starts.push(first ? 1 : 0)
      first = false
      if (Math.abs(previous - level) > maxStep) maxStep = Math.abs(previous - level)
      previous = level
      if (Math.abs(cleaned[i] - ordered[i]) > 0.1) corrected++
      if (level > levelHigh) levelHigh = level
      if (level < levelLow) levelLow = level
    }
  }
  if (xs.length < 2) return null
  return {
    points: { x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs), starts: Uint8Array.from(starts) },
    levelHigh, levelLow, corrected, maxStep, levels: zs, starts,
  }
}

/** The samples' box in mercator metres with a margin (3 km, or 30 % of the
 *  larger side): beyond it the tiles read the grid's edge. */
export function trendPointsExtent(points: TrendPoints): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < points.x.length; i++) { x0 = Math.min(x0, points.x[i]); x1 = Math.max(x1, points.x[i]); y0 = Math.min(y0, points.y[i]); y1 = Math.max(y1, points.y[i]) }
  const margin = Math.max(3000, 0.3 * Math.max(x1 - x0, y1 - y0))
  return { x0: x0 - margin, y0: y0 - margin, x1: x1 + margin, y1: y1 + margin }
}

export interface FillOptions {
  method: TrendMethod
  /** IDW exponent. */
  power: number
  /** remNeighbors: 0 guesses k from the river's sinuosity, as RiverREM. */
  neighborsSetting: number
  /** remBlend, 0..2 (0 for idw). */
  blend: number
  /** The river's lines, for the sinuosity of the k estimate. */
  lines: LngLat[][]
  /** The jump flood's labels (lib/river-rem-gpu.ts), null when the GPU
   *  cannot: the map passes it, the tile service has none (the distance
   *  transform's labels are the same). */
  gpuLabels?: (seeds: Int32Array, w: number, h: number) => Int32Array | null
  /** Runs one chunk of the work; returns false to stop (a newer trend). The
   *  map yields to the page between chunks; by default each runs at once. */
  step?: (fraction: number, run: () => void) => Promise<boolean> | boolean
}

export interface FillResult {
  neighbors: number; sinuosity: number; fillMs: number; blendMs: number; gpu?: boolean; cellM: number
}

/** Step 3b: the trend grid filled (in place) by the method, then the creases
 *  blended. Null when `step` stopped it. */
export async function fillRiverTrend(grid: TrendGrid, points: TrendPoints, options: FillOptions): Promise<FillResult | null> {
  const { method, power, neighborsSetting, lines, gpuLabels } = options
  const blend = method === "idw" ? 0 : Math.min(2, Math.max(0, options.blend || 0))
  const count = points.x.length
  const riverSinuosity = sinuosity(lines)
  const neighbors = neighborsSetting > 0 ? Math.min(neighborsSetting, count) : estimateNeighbors(count, riverSinuosity)
  let fillMs = 0, blendMs = 0
  let gpu: boolean | undefined
  const step = async (fraction: number, run: () => void) => {
    if (options.step) {
      // Only the computing is timed: the yields between chunks are the page's.
      return options.step(fraction, () => { const a = performance.now(); run(); fillMs += performance.now() - a })
    }
    const t0 = performance.now()
    run()
    fillMs += performance.now() - t0
    return true
  }
  if (method === "edt" || method === "jfa") {
    let seeds!: Int32Array, labels: Int32Array | null = null
    if (!(await step(0.05, () => { seeds = burnCenterline(grid, points) }))) return null
    if (!(await step(0.3, () => {
      // The same labels by either road; the GPU's when it can.
      if (method === "jfa" && gpuLabels) { labels = gpuLabels(seeds, grid.w, grid.h); gpu = labels !== null }
      labels ??= labelNearestSeed(seeds, grid.w, grid.h)
    }))) return null
    const reach = refineReach(grid, points)
    const chunk = Math.max(16, Math.round(120000 / grid.w))
    for (let row = 0; row < grid.h; row += chunk) {
      if (!(await step(0.3 + (0.5 * (row + chunk)) / grid.h, () => refineNearest(grid, points, labels!, row, Math.min(grid.h, row + chunk), reach)))) return null
    }
  } else {
    if (method === "nearest") grid.dist = new Float32Array(grid.w * grid.h)
    const fill = { power, neighbors, method }
    for (let row = 0; row < grid.h; row += 16) {
      if (!(await step(((blend > 0 ? 0.8 : 1) * (row + 16)) / grid.h, () => fillTrendRows(grid, points, fill, row, Math.min(grid.h, row + 16))))) return null
    }
  }
  const cellM = Math.max((grid.x1 - grid.x0) / (grid.w - 1), (grid.y1 - grid.y0) / (grid.h - 1))
  if (blend > 0 && grid.dist) {
    const before = fillMs
    if (!(await step(1, () => blendTrendByDistance(grid.data, grid.dist!, grid.w, grid.h, cellM, blend)))) return null
    blendMs = fillMs - before
  }
  // Only the blending reads the distances: 16 MB at 2048 cells.
  grid.dist = undefined
  return { neighbors, sinuosity: riverSinuosity, fillMs, blendMs, gpu, cellM }
}
