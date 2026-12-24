// One tile of each relief measure, from a DEM address: sky view factor and
// openness (the horizon angle), local dominance, the local relief model.
// What the modes of ./relief.ts serve, and what an app with tile URLs of its
// own calls directly. The pixels are the measure as Terrarium (RGBA).
import {
  fetchAncestorGrid, fetchDecodedTile, fetchPaddedElevationGrid, groundResolutionM as groundResolutionAtLat, tileRowToLatRad,
  RAD_TO_DEG, YIELD_EVERY_ROWS, yieldToMainThread, computeHorizonRows, computeLocalDominanceRows, computeLocalRelief,
  computeGaussianRelief, gaussianReliefPlan, type GaussianReliefPlan,
  gpuHorizonValues, gpuLocalDominanceValues, gpuLocalReliefValues, terrariumTile,
  type ComputePath, type DecodedTile, type HorizonAggregate, type HorizonDirections, type HorizonFarRing, type HorizonKernelInput, type LocalDominanceKernelInput,
} from "@iconem/dem-core"
import type { DemAddress } from "./address.ts"

// Shared "horizon angle" ray-marching core behind sky view factor and
// (positive/negative) openness — both are built from the same underlying
// quantity (Yokoyama et al. 2002; Zakšek et al. 2011 for SVF): in each of
// several compass directions, march outward from the center pixel and find the
// steepest elevation angle to any point along that ray — the "horizon angle"
// in that direction. SVF and Openness then just apply different formulas to
// the same set of per-direction angles.
//
// Deliberately the *simplest* viable version, not the literature's full accuracy:
// - Fixed 8 compass directions (not the 16-32 RVT typically uses).
// - Integer-pixel ray steps (round to nearest same-zoom pixel each step) rather
//   than bilinear-sampling fractional points along the ray.
// - No anisotropic/weighted sky-sector integration for SVF — the common
//   simplified estimator (mean of sin(angle) across directions) instead of the
//   literature's per-sector solid-angle weighting.
//
// PERFORMANCE — "fast" precision. The precise path fetches a native-resolution
// halo `radiusPx` wide around the tile — fine at small radii, but at a large
// one (32-64px) that's a lot of same-zoom neighbor-tile data to fetch and
// march through, per output tile. Local dominance sidesteps the equivalent
// cost via the tile pyramid: one coarse ancestor pixel per octave instead of
// marching every native pixel. That trick is NOT safely portable here as-is,
// though — it works for local dominance because that's a MEAN across many
// samples (a coarse per-octave sample is a legitimate low-pass proxy for an
// average), whereas horizon angle is a MAX: the single steepest obstruction
// along each ray. Coarsening the search risks silently skipping past a
// narrow, nearby ridge that dominates the true horizon angle — a systematic
// *underestimate* of occlusion.
//
// The compromise "fast" precision takes: within FAST_NATIVE_RADIUS_PX, only
// visit powers-of-two radii (1, 2, 4, 8, ...) instead of every native pixel,
// so near-field cost grows with log2(radius) instead of radius. r=1 is always
// visited, and the exact requested radius too even if the doubling sequence
// overshoots it. Beyond that radius, it falls back to local dominance's
// one-ancestor-pixel-per-octave trick for the far field, where a given ring's
// angular contribution is small anyway and a missed peak costs less. Each far
// ring samples 3 angular sub-offsets and takes their max. Neither trick
// recovers genuine sub-sample detail the way native marching does — both are
// an approximation offered as an opt-in speed/precision tradeoff.

export type HorizonPrecision = "precise" | "fast"

/** Beyond this native-pixel radius, "fast" precision switches from marching
 *  every pixel to sampling one coarse pyramid ancestor ring per octave. Fixed
 *  rather than radius-dependent so the near field's accuracy guarantee doesn't
 *  shrink as the radius grows. */
const FAST_NATIVE_RADIUS_PX = 8

/** Nearest power-of-two octave exponent for a pixel radius: 2..64 px map to
 *  octaves 1..6. */
export function radiusToOctave(radiusPx: number): number {
  return Math.min(6, Math.max(1, Math.round(Math.log2(Math.max(2, radiusPx)))))
}

export interface HorizonTileOptions {
  radiusPx: number
  precision: HorizonPrecision
  /** -1 mirrors the surface: negative openness. */
  sign: 1 | -1
  /** "svf": `(1 - mean(sin(clamp(angle, >=0)))) * 100`; "openness":
   *  `-mean(angle)` in degrees (openness minus 90). */
  aggregate: HorizonAggregate
  /** Compass directions searched: 8 (default) or 16. */
  directions?: HorizonDirections
  /** Where the tile is computed (default "cpu"). A GPU path computes in
   *  32-bit floats: the values are the CPU's within the tolerance stated in
   *  the package's README, not its bytes. */
  compute?: ComputePath
}

/** How many pixels beyond the tile the horizon needs at its own zoom. */
export function horizonHalo(options: Pick<HorizonTileOptions, "radiusPx" | "precision">): number {
  return options.precision === "fast" ? Math.min(options.radiusPx, FAST_NATIVE_RADIUS_PX) : options.radiusPx
}

/** What the horizon kernel is given for one tile: the near grid with its
 *  halo and, in "fast" precision, the far rings. The CPU kernel and the GPU
 *  paths take the same input. */
export async function horizonInput(dem: DemAddress, z: number, x: number, y: number, options: HorizonTileOptions, signal: AbortSignal): Promise<HorizonKernelInput> {
  const { core, tiles: upstreamTemplate, encoding, tileSize: n } = dem
  const { radiusPx, precision, sign, aggregate } = options

  const nearRadiusPx = horizonHalo(options)

  const nearGridPromise = fetchPaddedElevationGrid(core, upstreamTemplate, encoding, z, x, y, n, signal, nearRadiusPx)

  // Far rings only exist in "fast" precision, and only once the radius actually
  // reaches past the near field — a small radius stays exactly the same as
  // "precise" (just the one native grid, no ancestor fetches at all).
  const farRingPromises: Promise<HorizonFarRing>[] = []
  if (precision === "fast" && radiusPx > nearRadiusPx) {
    const latDeg = tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG
    const nativeGroundRes = groundResolutionAtLat(latDeg, z, n)
    const octaveMin = radiusToOctave(nearRadiusPx) + 1
    const octaveMax = Math.max(octaveMin, radiusToOctave(radiusPx))
    for (let L = octaveMin; L <= octaveMax; L++) {
      farRingPromises.push(
        fetchAncestorGrid(core, upstreamTemplate, encoding, z, x, y, n, L, signal)
          .then(({ grid, scale, xOffsetTiles, yOffsetTiles }) => ({
            padded: grid.padded,
            stride: grid.stride,
            scale,
            xOffsetTiles,
            yOffsetTiles,
            distM: scale * nativeGroundRes,
          })),
      )
    }
  }

  const [nearGrid, farRings] = await Promise.all([nearGridPromise, Promise.all(farRingPromises)])

  // Same Mercator-corrected per-tile ground resolution tileGroundResolutionM computes.
  const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137
  const worldSize = 1 << z
  const groundResolutionM = (EARTH_CIRCUMFERENCE_M / (n * worldSize)) * Math.cos(tileRowToLatRad(y + 0.5, z))

  return {
    padded: nearGrid.padded, stride: nearGrid.stride, n, nearRadiusPx, groundResolutionM,
    sign, fast: precision === "fast", aggregate, farRings, directions: options.directions,
  }
}

export async function horizonTile(dem: DemAddress, z: number, x: number, y: number, options: HorizonTileOptions, signal: AbortSignal): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { core, tileSize: n } = dem
  const input = await horizonInput(dem, z, x, y, options, signal)

  // A GPU path, when asked for and when it runs here; else the CPU below.
  if (options.compute && options.compute !== "cpu") {
    const values = await gpuHorizonValues(options.compute, input)
    if (values) return terrariumTile(values)
  }

  // The whole tile in the worker pool, where there is one.
  if (core.pool.inWorker()) return core.pool.compute("horizon", input)

  // Deliberately NOT bailing out on signal.aborted below (unlike the fetch
  // phase above, which still honors it): by this point the upstream fetch is
  // already done, so all that's left is bounded CPU work over data already in
  // hand. Throwing it away on abort made a result cache look like it was not
  // caching these modes at all: a rejected promise is never cached, and a
  // toggle-off routinely landed mid-tile. Still yields every YIELD_EVERY_ROWS
  // rows for responsiveness.
  const outData = new Uint8ClampedArray(n * n * 4)
  for (let row = 0; row < n; row += YIELD_EVERY_ROWS) {
    if (row > 0) await yieldToMainThread()
    computeHorizonRows(input, row, Math.min(n, row + YIELD_EVERY_ROWS), outData)
  }
  return outData
}

// Local Dominance (Hesse 2016; also RVT's "Local dominance"): place a virtual
// observer of eye height `oh` at each pixel and measure the angle DOWNWARD at
// which it sees the surrounding terrain, in several compass directions and at
// several distances, then average those angles. It isolates closed mounds
// and pits, complementing Openness's general sky-exposure read.
//
// PERFORMANCE — pyramid octave sampling. A naive version samples every integer
// radius from minRadius to maxRadius at native resolution. Instead this snaps
// the annulus to powers of two and samples ONE ring per octave from the
// matching pyramid level: a ring at native radius 2^L is a single 1-pixel
// step on the tile L levels up (already downsampled 2^L×, fetched once and
// shared across all 4^L fine sibling tiles). The observer's own elevation is
// still read at full (native) resolution so local highs/lows aren't washed out.

export interface LocalDominanceTileOptions {
  /** Inner and outer edges of the viewing ring in native pixels; only their
   *  power-of-two octaves matter. */
  minRadiusPx: number
  maxRadiusPx: number
  /** Where the tile is computed (default "cpu"): see HorizonTileOptions. */
  compute?: ComputePath
}

/** What the local dominance kernel is given for one tile: the tile itself
 *  and one ancestor per octave. */
export async function localDominanceInput(dem: DemAddress, z: number, x: number, y: number, options: LocalDominanceTileOptions, signal: AbortSignal): Promise<LocalDominanceKernelInput> {
  const { core, tiles: upstreamTemplate, encoding, tileSize: n } = dem
  const octaveMin = radiusToOctave(options.minRadiusPx)
  const octaveMax = Math.max(octaveMin, radiusToOctave(options.maxRadiusPx))

  const upstreamUrl = (tz: number, tx: number, ty: number) =>
    upstreamTemplate.replace("{z}", String(tz)).replace("{x}", String(tx)).replace("{y}", String(ty))

  // Mercator-corrected ground size of one native pixel — one 1-pixel step at
  // octave L covers 2^L of these.
  const latDeg = tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG
  const nativeGroundRes = groundResolutionAtLat(latDeg, z, n)

  // Observer elevation is read at full native resolution (its own tile only).
  const centerTilePromise = fetchDecodedTile(core, upstreamUrl(z, x, y), encoding, signal)

  // One coarse ancestor grid per octave level (capped at the world root).
  // Each is fetched once via the shared cache and reused across every fine
  // sibling tile that falls within its footprint.
  const levelPromises = []
  for (let L = octaveMin; L <= octaveMax; L++) {
    levelPromises.push(
      fetchAncestorGrid(core, upstreamTemplate, encoding, z, x, y, n, L, signal)
        .then((ancestor) => ({
          ...ancestor,
          // Ground distance of a 1-coarse-pixel step at this level.
          dist: ancestor.scale * nativeGroundRes,
        })),
    )
  }

  // Awaited together: a cancelled tile rejects every read, and one left
  // un-awaited would surface as an unhandled rejection in the page.
  const [centerTile, levels] = await Promise.all([centerTilePromise, Promise.all(levelPromises)])
  if (!centerTile) throw new Error(`Failed to fetch Local Dominance center tile at ${z}/${x}/${y}`)
  return {
    center: centerTile.data, centerWidth: centerTile.width, n,
    levels: levels.map((level) => ({
      padded: level.grid.padded, stride: level.grid.stride, scale: level.scale,
      xOffsetTiles: level.xOffsetTiles, yOffsetTiles: level.yOffsetTiles, invDist: 1 / level.dist,
    })),
  }
}

export async function localDominanceTile(dem: DemAddress, z: number, x: number, y: number, options: LocalDominanceTileOptions, signal: AbortSignal): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { core, tileSize: n } = dem
  const input = await localDominanceInput(dem, z, x, y, options, signal)

  if (options.compute && options.compute !== "cpu") {
    const values = await gpuLocalDominanceValues(options.compute, input)
    if (values) return terrariumTile(values)
  }

  // The whole tile in the worker pool, where there is one.
  if (core.pool.inWorker()) return core.pool.compute("localDominance", input)

  const outData = new Uint8ClampedArray(n * n * 4)
  for (let row = 0; row < n; row += YIELD_EVERY_ROWS) {
    if (row > 0) {
      if (signal.aborted) throw new Error("Aborted")
      await yieldToMainThread()
    }
    computeLocalDominanceRows(input, row, Math.min(n, row + YIELD_EVERY_ROWS), outData)
  }
  return outData
}

export interface LocalReliefTileOptions {
  /** Pyramid levels of the smoothing: the ancestor `levels` zooms up is the
   *  smoothed ground (radiusToLevels of a radius in pixels). */
  levels: number
  /** Reads the ancestor another way than the tile: its own address and
   *  per-tile fetch (an app asking a WMS for a smaller picture). */
  ancestor?: (scale: number) => { tiles: string; fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null> } | undefined
  /** Where the tile is computed (default "cpu"): see HorizonTileOptions. */
  compute?: ComputePath
}

/** The local relief model of one tile, in metres: the tile minus its
 *  ancestor `levels` zooms up (capped at the world's root), read back with a
 *  bilinear blend. */
export async function localReliefValues(dem: DemAddress, z: number, x: number, y: number, options: LocalReliefTileOptions, signal: AbortSignal): Promise<Float64Array> {
  const { core, tiles: upstreamTemplate, encoding, tileSize: n } = dem
  const upstreamUrl = upstreamTemplate.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  // Can't go higher in the pyramid than the world's own root (z=0).
  const scale = 1 << Math.min(options.levels, z)
  const other = options.ancestor?.(scale)
  const [centerTile, ancestor] = await Promise.all([
    fetchDecodedTile(core, upstreamUrl, encoding, signal),
    fetchAncestorGrid(core, other?.tiles ?? upstreamTemplate, encoding, z, x, y, n, options.levels, signal, other?.fetchTile),
  ])
  if (!centerTile) throw new Error(`Failed to fetch LRM center tile at ${z}/${x}/${y}`)
  const { padded, stride } = ancestor.grid
  if (options.compute && options.compute !== "cpu") {
    const gpu = await gpuLocalReliefValues(options.compute, {
      fine: centerTile.data, fineWidth: centerTile.width, n, coarse: padded, coarseStride: stride, coarseRows: stride,
      scale: ancestor.scale, xOffsetPx: ancestor.xOffsetTiles * n, yOffsetPx: ancestor.yOffsetTiles * n,
    })
    if (gpu) return new Float64Array(gpu)
  }
  const values = new Float64Array(n * n)
  computeLocalRelief(centerTile.data, centerTile.width, n, n, padded, stride, stride, ancestor.scale, ancestor.xOffsetTiles * n, ancestor.yOffsetTiles * n, values)
  return values
}

export interface MetricLocalReliefTileOptions {
  /** Radii of the smoothing in metres, one per scale (the Gaussian's sigma is
   *  half a radius). */
  scalesM: number[]
  /** Weight of each scale (default: equal). */
  weights?: number[]
}

/** What the metric local relief model computes for a tile: the size of its
 *  pixels on the ground, the sigmas in pixels, the border it reads, and
 *  whether a scale had to be narrowed to keep that border within 256 pixels
 *  (one ring of neighbour tiles). */
export function metricLocalReliefPlan(z: number, y: number, tileSize: number, options: MetricLocalReliefTileOptions): GaussianReliefPlan & { pixelM: number } {
  const pixelM = groundResolutionAtLat(tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG, z, tileSize)
  return { ...gaussianReliefPlan(options.scalesM, options.weights, pixelM, tileSize), pixelM }
}

/** The same plan at a place: the latitude and the source's tile zoom. */
export function metricLocalReliefPlanAt(latDeg: number, tileZoom: number, tileSize: number, options: MetricLocalReliefTileOptions): GaussianReliefPlan & { pixelM: number } {
  const pixelM = groundResolutionAtLat(latDeg, tileZoom, tileSize)
  return { ...gaussianReliefPlan(options.scalesM, options.weights, pixelM, tileSize), pixelM }
}

/** The metric local relief model of one tile, as Terrarium RGBA of metres:
 *  the tile minus a Gaussian blur of itself whose width is given in metres,
 *  at several scales mixed by weight. The blur reads the tile's own zoom,
 *  with a border from the neighbour tiles (or from the source's own border). */
export async function metricLocalReliefTile(dem: DemAddress, z: number, x: number, y: number, options: MetricLocalReliefTileOptions, signal: AbortSignal): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { core, tiles, encoding, tileSize: n } = dem
  const plan = metricLocalReliefPlan(z, y, n, options)
  const grid = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, signal, plan.haloPx)
  const input = { padded: grid.padded, stride: grid.stride, n, halo: plan.haloPx, sigmasPx: plan.sigmasPx, weights: plan.weights, valid: grid.paddedValid }
  if (core.pool.inWorker()) return core.pool.compute("gaussianRelief", input)
  await yieldToMainThread()
  return terrariumTile(computeGaussianRelief(input))
}
