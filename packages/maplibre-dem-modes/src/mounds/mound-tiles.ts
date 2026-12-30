// Client-side archaeological "tell mound" candidate detector: the tile function
// of @iconem/maplibre-dem-modes/mounds (the app registers it as its `tells://`
// protocol, lib/tells-protocol.ts). Ported from a standalone Python/GPU
// tell-detection pipeline (AI-AFG-tells-detection), reusing the existing
// terrain-derivative building blocks rather than re-implementing any of them:
//
//  - A (primary detector): a raster blob detector built as a Difference-of-Gaussians
//    over two Local Relief Model low-pass scales — reuses the local relief model's
//    ancestor-fetch/bilinear-resample machinery, called twice (kSmall, kLarge), no
//    new low-pass code needed. A tell mound is small relative to its surroundings,
//    so its elevation survives a small-radius low-pass (kSmall) but gets smoothed
//    away by a much larger-radius one (kLarge):
//      A = lowpass(kSmall) − lowpass(kLarge)
//    is positive and locally maximal right at a mound's summit — the same
//    bump-positive sign convention as a classic DoG blob detector (e.g. SIFT).
//    Note this is the *negative* of LRM(kSmall) − LRM(kLarge), since
//    LRM(k) = z − lowpass(k) makes the raw-elevation term cancel either way; the
//    lowpass-difference form is used directly here so local *maxima* (not minima)
//    are the candidates, matching the non-max-suppression pass below. kSmall is
//    fixed at 1 pyramid level (the finest denoise-only scale, never raw z, to avoid
//    amplifying per-pixel GLO-30 stripe/quantization noise) rather than derived from
//    tellSizeMeters — so A is effectively just the same LRM(kLarge) signal already
//    on screen, and growing Tell Size (the NMS merge radius below) can never also
//    shrink A's amplitude and erase a visibly obvious LRM peak.
//  - D: structure-tensor "blobness" (dem-core, kernels/structure-tensor.ts) — high for round,
//    dome-like bumps, near-zero for elongated ridges/scarps. Used only as a veto:
//    an A-maximum sitting on a ridge rather than a rounded mound is rejected.
//  - C: plan curvature (dem-core, kernels/curvature.ts, Zevenbergen & Thorne 1987),
//    clipped to positive — positive plan curvature means flow diverges outward
//    across contours, i.e. a convex summit. Used only as a veto.
//  - F: determinant of the Hessian (kernels/curvature.ts) — positive at
//    bowl/dome-shaped extrema, negative at saddles. Used only as a veto, cross-
//    confirming the point is a true dome rather than a saddle (which A's DoG
//    alone can look like a local maximum on one axis but not the other).
//
// Candidates are found by non-maximum suppression over A (a 3x3-strict-local-max
// pass, thresholded, then greedy point-wise NMS by a tell-size-derived radius) —
// D/C/F are evaluated only at surviving candidates as independent pass/reject
// filters, never blended into a weighted score, per the explicit design decision
// that A's local maxima are the primary signal and the other three only remove
// false positives.
//
// Output is an MVT (Mapbox Vector Tile) — the only way a maplibre custom protocol
// can deliver point features to a `{z}/{x}/{y}` vector source, the same mechanism
// this app's maplibre-contour dependency uses for the (also vector) contours layer.
// See components/LayersAndSources/ContoursLayer.tsx.
//
// Known limitation: since every tile is computed independently, a mound whose
// summit sits within one NMS radius of a tile boundary can be (rarely) detected
// once in each of the two neighboring tiles, or missed by both if the true peak
// falls just outside one tile's own fetched neighborhood — acceptable for this
// exploratory feature, not worth the cost of a cross-tile dedup pass.
//
// Since 2026-12-29 this file reads the grids and writes the vector tile; the
// detection between the two (described above) is computeMoundLrm and
// detectDogBlobs of @iconem/dem-core, run in the core's worker pool.

import vtpbf from "vt-pbf"
import {
  fetchPaddedElevationGrid, tileRowToLatRad, groundResolutionM, RAD_TO_DEG, radiusToLevels,
  runRasterKernel, kernelNumbers, moundDogBlobs, yieldToMainThread, MOUND_LRM_FIELDS,
  type ComputePath, type MoundScaleGrid, type RasterKernelInputs,
} from "@iconem/dem-core"
import type { DemAddress } from "../address.ts"
import { dogHaloPx, dogLadder, sigmaForDiameter } from "./dog-blobs.ts"


/** Which extrema the detector reports: local maxima of the DoG relief
 *  (mounds), local minima (pits), or both from the same single pass, tagged
 *  `pit: 0|1`. */
export type MoundPolarity = "mounds" | "pits" | "both"

/** Which detector computes the candidates: "lrm", the first one (one DoG of
 *  two pyramid levels of the LRM, local maxima merged by Tell Size, three
 *  shape vetoes), or "dog", the scale-space blob detector of dog-blobs.ts
 *  (2026-12-06): a ladder of true Gaussian σ in meters from a diameter range,
 *  extrema in position and scale, so each candidate carries its own size. */
export type MoundMethod = "lrm" | "dog"

export interface MoundOptions {
  polarity: MoundPolarity
  method: MoundMethod
  /** method "dog": the smallest and largest mound diameter (meters) searched,
   *  i.e. the σ range (σ = d / 2√2). */
  dogMinDiameterM: number
  dogMaxDiameterM: number
  /** method "dog": least relief (meters, twice the scale-normalised DoG) a
   *  candidate must stand above (or a pit sink below) its surroundings. */
  dogThresholdM: number
  /** method "dog": largest ratio of the response's two principal curvatures
   *  (SIFT's edge test); lower rejects more elongated shapes. */
  dogEdgeRatio: number
  /** Real-world diameter (meters) of the mound size to search for — sets only the
   *  non-max-suppression merge radius (half this value): nearby local maxima of A
   *  within one mound-radius of each other collapse to the single strongest one.
   *  Deliberately does NOT affect the DoG kSmall scale (see A's header comment) —
   *  raising this should only ever merge nearby detections into fewer points, never
   *  shrink A's amplitude and suppress a real peak down to zero candidates. */
  tellSizeMeters: number
  /** Smoothing radius (in the same native-pixel units, and using the same
   *  radiusToLevels conversion, as the LRM layer's own "Smoothing Radius" control)
   *  used for kLarge, the DoG's regional-trend/background scale. Exposed directly
   *  so it can be set to match — or deliberately diverge from — whatever radius
   *  the LRM layer is currently displaying. */
  radiusPx: number
  /** Minimum A (DoG) value, in meters of relief, for a local maximum to even be
   *  considered a candidate — filters out flat-ground noise before any of the
   *  D/C/F veto filters run. */
  minReliefMeters: number
  /** Veto: reject candidates whose structure-tensor blobness (D) is below this —
   *  i.e. require a round, dome-like bump rather than an elongated ridge/scarp. */
  blobnessMin: number
  /** Veto: reject candidates whose plan curvature (C) is at or above -this (i.e.
   *  whose outward convexity, -plan clipped to positive, is at or below this) —
   *  i.e. require a genuinely convex, outward-diverging summit. Sign note: per
   *  the curvature kernel's convention (positive=concave/valley, negative=
   *  convex/ridge), any point on the flank of a real mound — elevation
   *  decreasing outward from a peak — has plan <= 0 by construction (see that
   *  file's computeProfileAndPlan: for a radially-symmetric bump, plan is
   *  proportional to f'(x)/x, negative whenever f decreases outward). So the
   *  veto must threshold on -plan, not plan itself, or every real candidate is
   *  rejected the instant this is set above 0. */
  planMin: number
  /** Veto: reject candidates whose determinant-of-Hessian (F) is at or below this —
   *  i.e. require a true dome/bowl extremum rather than a saddle. */
  detHessianMin: number
  /** When true, each accepted candidate additionally gets a `scaleM` tag: the
   *  mound's estimated diameter in meters, measured by marching 8 rays outward
   *  from the peak through the already-computed DoG grid (A) until the value
   *  drops below half the peak — the median crossing distance is the mound's
   *  half-prominence radius. Purely in-memory over data the detector already
   *  built (no extra tile fetches), but off by default since it's extra
   *  per-candidate work with no effect on detection itself. Two caveats: rays
   *  clip at the tile edge (candidates near borders measure from fewer rays),
   *  and the measurable maximum is bounded by the kLarge background scale —
   *  anything wider was already subtracted out of A. */
  measureScale: boolean
  /** Which elevation grid the D/C/F veto filters sample: "fine" reads the raw,
   *  native-resolution grid (nativeGrid) at the candidate's own pixel; "coarse"
   *  bilinearly resamples the same ancestorSmall grid A's own kSmall lowpass
   *  already used, at the candidate's position. A is a local maximum of a
   *  DoG-of-lowpass signal, so it never sees per-pixel native noise — computing
   *  the vetoes on raw pixels instead means their much larger second-derivative
   *  sensitivity picks up noise the primary detector never had to deal with,
   *  which is what makes any veto threshold above the smallest values reject
   *  almost every candidate. "coarse" samples the same already-smoothed data A
   *  itself is built from, so the veto values stay well-behaved at the same
   *  positions A already found. Defaults to "coarse". */
  vetoResolution: "fine" | "coarse"
  /** Where the detector's first step is computed: the blurs of method "dog",
   *  the first grid of method "lrm". "cpu" (the default): all of it by the CPU
   *  kernels. A GPU path is used only where moundGpuPath says it pays; the
   *  extrema, the vetoes and the tags are the CPU's code on every path. */
  compute?: ComputePath
}

/** The cases a GPU path is used for, measured on 2026-12-30 (docs:
 *  dev/performance, "The mound detector on the GPU"). Everything else is
 *  computed by the CPU kernels whatever `compute` says.
 *
 *  Method "dog": by the size of the tile's work, the cells of its working
 *  grid times its blur levels (dogWork). On 512 px tiles at zoom 12 that is
 *  0.6 million for 100 to 600 m, 2.2 for 10 to 60 m, 4.6 for 30 to 200 m.
 *  WebGPU was 2 to 4 times faster than four workers at the three; WebGL 2
 *  3.6 times at the largest, 1.4 at the middle one, and within the noise of a
 *  pan at the smallest. Nothing smaller was measured.
 *
 *  Method "lrm": no. Its points are the CPU's exactly and a screen of tiles
 *  takes 135 ms against 189, but a pan shows no gain (the wait is for the
 *  ancestor tiles). */
export const MOUND_GPU_POLICY: { dogMinWork: Record<Exclude<ComputePath, "cpu">, number>; lrm: boolean } = {
  dogMinWork: { webgpu: 500000, auto: 500000, webgl2: 2000000 },
  lrm: false,
}

/** The path a mound tile is computed on: `compute` where the policy keeps it,
 *  else "cpu". `work` is dogWork (method "dog"). */
export function moundGpuPath(compute: ComputePath | undefined, method: MoundMethod, work = 0): ComputePath {
  if (!compute || compute === "cpu") return "cpu"
  if (method === "lrm") return MOUND_GPU_POLICY.lrm ? compute : "cpu"
  return work >= MOUND_GPU_POLICY.dogMinWork[compute] ? compute : "cpu"
}

export const MOUND_DOG_DEFAULTS = { minDiameterM: 10, maxDiameterM: 60, thresholdM: 0.5, edgeRatio: 6 } as const

export const MOUND_DEFAULTS: MoundOptions = {
  polarity: "mounds",
  method: "lrm",
  dogMinDiameterM: MOUND_DOG_DEFAULTS.minDiameterM,
  dogMaxDiameterM: MOUND_DOG_DEFAULTS.maxDiameterM,
  dogThresholdM: MOUND_DOG_DEFAULTS.thresholdM,
  dogEdgeRatio: MOUND_DOG_DEFAULTS.edgeRatio,
  tellSizeMeters: 100,
  radiusPx: 4,
  minReliefMeters: 1.5,
  blobnessMin: 0,
  planMin: 0,
  detHessianMin: 0,
  measureScale: false,
  vetoResolution: "coarse",
  compute: "cpu",
}

async function fetchAncestorScale(
  dem: DemAddress, n: number,
  z: number, x: number, y: number, k: number, signal: AbortSignal,
): Promise<MoundScaleGrid> {
  const levels = Math.min(k, z)
  const scale = 1 << levels
  const ancestorZ = z - levels
  const ancestorX = x >> levels
  const ancestorY = y >> levels
  const xOffsetTiles = x - (ancestorX << levels)
  const yOffsetTiles = y - (ancestorY << levels)
  const grid = await fetchPaddedElevationGrid(dem.core, dem.tiles, dem.encoding, ancestorZ, ancestorX, ancestorY, n, signal)
  return { padded: grid.padded, stride: grid.stride, paddedValid: grid.paddedValid, scale, xOffsetTiles, yOffsetTiles }
}

/** One tile of a mound kernel: in the core's worker pool where there is one
 *  (four tiles at once, the page free), else here after the caller's turn.
 *  As for the relief modes, the compute is not dropped on abort: the grids
 *  are in hand, and a dropped tile would never reach a result cache. */
async function runMoundKernel<K extends "moundLrm" | "moundDog">(dem: DemAddress, kind: K, input: RasterKernelInputs[K]): Promise<Uint8ClampedArray<ArrayBuffer>> {
  if (dem.core.pool.inWorker()) return dem.core.pool.compute(kind, input)
  // No worker: the CPU kernel, here. A GPU path is the workers' only (its
  // reads would hold this thread).
  await yieldToMainThread()
  return runRasterKernel({ kind, input } as Parameters<typeof runRasterKernel>[0])
}

/** method "dog": the tile and a halo of 3σ of the largest blur (at most two
 *  tiles), dog-blobs.ts on it, one point per blob. Tags as the LRM
 *  method's where they mean the same: `a` the relief (m), `scaleM` the
 *  diameter (m), `pit`; plus `sigmaM` and `round` (0 a line, 1 a disc). */
async function dogTile(
  dem: DemAddress, n: number, z: number, x: number, y: number,
  opts: MoundOptions, signal: AbortSignal, layer: string,
): Promise<Uint8Array> {
  const latDeg = tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG
  const groundResM = groundResolutionM(latDeg, z, n)
  const dogOpts = {
    minDiameterM: Math.max(1, opts.dogMinDiameterM),
    maxDiameterM: Math.max(1, opts.dogMaxDiameterM),
    thresholdM: Math.max(0, opts.dogThresholdM),
    edgeRatio: Math.max(1, opts.dogEdgeRatio),
    polarity: opts.polarity,
  }
  const halo = Math.min(2 * n, dogHaloPx(dogOpts, groundResM))
  const grid = await fetchPaddedElevationGrid(dem.core, dem.tiles, dem.encoding, z, x, y, n, signal, halo)
  const blobs = moundDogBlobs(await runMoundKernel(dem, "moundDog", {
    padded: grid.padded, stride: grid.stride, halo, n, groundResM, options: dogOpts, valid: grid.paddedValid,
    compute: moundGpuPath(opts.compute, "dog", dogWork(grid.stride, dogOpts, groundResM)),
  }))
  const extent = 4096
  const features = blobs.map((b) => ({
    type: 1 as const,
    geometry: [[Math.round((b.col / n) * extent), Math.round((b.row / n) * extent)]] as [[number, number]],
    tags: {
      a: Math.round(b.reliefM * 100) / 100,
      scaleM: Math.round(b.diameterM * 10) / 10,
      sigmaM: Math.round(b.sigmaM * 10) / 10,
      round: Math.round(b.roundness * 100) / 100,
      pit: b.pit ? 1 : 0,
    },
  }))
  const layers = { [layer]: { features } } as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0]
  return new Uint8Array(vtpbf.fromGeojsonVt(layers, { version: 2, extent }))
}
/** What a tile of method "dog" costs: the cells of its working grid times
 *  its blur levels (dogSetup's own numbers, without making the grid). */
export function dogWork(stride: number, opts: { minDiameterM: number; maxDiameterM: number }, groundResM: number): number {
  const ladder = dogLadder(stride, opts, groundResM)
  return ladder.m * ladder.m * ladder.levels
}

/** σ range (meters) the DoG method searches for a diameter range, for the panel. */
export const dogSigmaRangeM = (minDiameterM: number, maxDiameterM: number) =>
  [sigmaForDiameter(minDiameterM), sigmaForDiameter(maxDiameterM)] as const

/** One vector tile of mound (and pit) candidates: a layer of points, named
 *  `layer` ("mounds" unless given), tagged as described at the top of this
 *  file. `options` complete MOUND_DEFAULTS. */
export async function moundTile(
  dem: DemAddress, z: number, x: number, y: number,
  options: Partial<MoundOptions> = {}, signal: AbortSignal = new AbortController().signal, layer = "mounds",
): Promise<Uint8Array> {
  const opts: MoundOptions = { ...MOUND_DEFAULTS, ...options }
  const n = dem.tileSize
  if (opts.method === "dog") return dogTile(dem, n, z, x, y, opts, signal, layer)

  const latDeg = tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG
  const groundResM = groundResolutionM(latDeg, z, n)

  // DoG scale pair: kSmall fixed at the finest pyramid level (denoise floor only,
  // deliberately independent of tellSizeMeters — see MoundOptions.tellSizeMeters
  // and A's header comment for why), kLarge taken directly from opts.radiusPx via
  // the same radiusToLevels conversion the LRM layer itself uses on its own
  // "Smoothing Radius" control — so this can be dialed to match (or deliberately
  // diverge from) whatever radius LRM is showing.
  const kSmall = 1
  const kLargeRaw = radiusToLevels(opts.radiusPx)
  const kLarge = Math.min(6, Math.max(kSmall + 1, kLargeRaw))

  const nativeHalo = 2 // enough for blobness's 5x5 window and curvature's 3x3 one
  // Only fetched for "fine" veto resolution — "coarse" (the default) reuses
  // ancestorSmall instead, so this fetch is skipped entirely in the common case.
  const [ancestorSmall, ancestorLarge, nativeGrid] = await Promise.all([
    fetchAncestorScale(dem, n, z, x, y, kSmall, signal),
    fetchAncestorScale(dem, n, z, x, y, kLarge, signal),
    opts.vetoResolution === "fine"
      ? fetchPaddedElevationGrid(dem.core, dem.tiles, dem.encoding, z, x, y, n, signal, nativeHalo)
      : Promise.resolve(null),
  ])

  // The detection itself (the DoG grid, its extrema, the merge, the vetoes,
  // the measured size) is computeMoundLrm of @iconem/dem-core, run in the
  // worker pool: see runMoundKernel.
  const found = kernelNumbers(await runMoundKernel(dem, "moundLrm", {
    n, groundResM, small: ancestorSmall, large: ancestorLarge,
    native: nativeGrid ? { padded: nativeGrid.padded, paddedValid: nativeGrid.paddedValid } : null,
    polarity: opts.polarity, tellSizeMeters: opts.tellSizeMeters, minReliefMeters: opts.minReliefMeters,
    blobnessMin: opts.blobnessMin, planMin: opts.planMin, detHessianMin: opts.detHessianMin,
    measureScale: opts.measureScale, vetoResolution: opts.vetoResolution,
    compute: moundGpuPath(opts.compute, "lrm"),
  }))

  const geojsonFeatures: { type: 1; geometry: [[number, number]]; tags: Record<string, number> }[] = []
  const extent = 4096
  for (let i = 0; i + MOUND_LRM_FIELDS <= found.length; i += MOUND_LRM_FIELDS) {
    const row = found[i], col = found[i + 1], a = found[i + 2]
    const blobness = found[i + 3], planConvexity = found[i + 4], detHessian = found[i + 5], halfMaxRadiusPx = found[i + 6]
    const tx = Math.round(((col + 0.5) / n) * extent)
    const ty = Math.round(((row + 0.5) / n) * extent)
    const tags: Record<string, number> = {
      // Relief magnitude: a mound's height or a pit's depth above/below its
      // surroundings, positive either way.
      a: Math.round(Math.abs(a) * 100) / 100,
      blobness: Math.round(blobness * 100) / 100,
      plan: Math.round(planConvexity * 100) / 100,
      // 3 decimals (not 2 like the others): the veto slider steps by 0.001, and
      // real candidate values cluster well below 0.05 — 2-decimal rounding would
      // show most of them as 0.00, uncomparable against the threshold.
      detHessian: Math.round(detHessian * 1000) / 1000,
      pit: a < 0 ? 1 : 0,
    }
    // Diameter, not radius — same real-world quantity the Tell Size control is in.
    if (opts.measureScale && !Number.isNaN(halfMaxRadiusPx)) tags.scaleM = Math.round(2 * halfMaxRadiusPx * groundResM)
    geojsonFeatures.push({ type: 1, geometry: [[tx, ty]], tags })
  }

  // @types/vt-pbf types each layer as a whole geojson-vt index; vt-pbf reads
  // a tile ({ features }), which is what this is.
  const layers = { [layer]: { features: geojsonFeatures } } as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0]
  const buffer = vtpbf.fromGeojsonVt(layers, { version: 2, extent })
  return new Uint8Array(buffer)
}
