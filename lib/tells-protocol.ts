import type { TileImage } from "./tile-image"
// Client-side archaeological "tell mound" candidate detector, registered as the
// `tells://` maplibre custom protocol. Ported from a standalone Python/GPU
// tell-detection pipeline (AI-AFG-tells-detection), reusing this app's existing
// terrain-derivative building blocks rather than re-implementing any of them:
//
//  - A (primary detector): a raster blob detector built as a Difference-of-Gaussians
//    over two Local Relief Model low-pass scales — reuses lrm-protocol.ts's own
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
//  - D: structure-tensor "blobness" (lib/blobness-protocol.ts) — high for round,
//    dome-like bumps, near-zero for elongated ridges/scarps. Used only as a veto:
//    an A-maximum sitting on a ridge rather than a rounded mound is rejected.
//  - C: plan curvature (lib/curvature-protocol.ts, Zevenbergen & Thorne 1987),
//    clipped to positive — positive plan curvature means flow diverges outward
//    across contours, i.e. a convex summit. Used only as a veto.
//  - F: determinant of the Hessian (lib/curvature-protocol.ts) — positive at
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

import vtpbf from "vt-pbf"
import {
  sharedTileCache, fetchPaddedElevationGrid, bilinearSamplePadded, bilinearValidPadded, buildProtocolUrl,
  tileRowToLatRad, groundResolutionM, RAD_TO_DEG,
  type UpstreamEncoding, type ElevationWindow, type PaddedElevationGrid,
} from "./normal-derived-protocol"
import { radiusToLevels } from "./lrm-protocol"
import { computeProfileAndPlan, computeDetHessian } from "./curvature-protocol"
import { computeBlobness } from "./blobness-protocol"
import { detectDogBlobs, dogHaloPx, sigmaForDiameter } from "./dog-blobs"

const TELLS_PATH_RE = /^tells:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)(?:\?(.*))?$/

/** Which extrema the detector reports: local maxima of the DoG relief
 *  (mounds), local minima (pits), or both from the same single pass, tagged
 *  `pit: 0|1`. */
export type TellsPolarity = "mounds" | "pits" | "both"

/** Which detector computes the candidates: "lrm", the first one (one DoG of
 *  two pyramid levels of the LRM, local maxima merged by Tell Size, three
 *  shape vetoes), or "dog", the scale-space blob detector of lib/dog-blobs.ts
 *  (2026-12-06): a ladder of true Gaussian σ in meters from a diameter range,
 *  extrema in position and scale, so each candidate carries its own size. */
export type TellsMethod = "lrm" | "dog"

export interface TellsOptions {
  polarity: TellsPolarity
  method: TellsMethod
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
   *  curvature-protocol.ts's convention (positive=concave/valley, negative=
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
}

export const TELLS_DOG_DEFAULTS = { minDiameterM: 10, maxDiameterM: 60, thresholdM: 0.3, edgeRatio: 6 } as const

const TELLS_DEFAULTS: TellsOptions = {
  polarity: "mounds",
  method: "lrm",
  dogMinDiameterM: TELLS_DOG_DEFAULTS.minDiameterM,
  dogMaxDiameterM: TELLS_DOG_DEFAULTS.maxDiameterM,
  dogThresholdM: TELLS_DOG_DEFAULTS.thresholdM,
  dogEdgeRatio: TELLS_DOG_DEFAULTS.edgeRatio,
  tellSizeMeters: 100,
  radiusPx: 4,
  minReliefMeters: 1.5,
  blobnessMin: 0,
  planMin: 0,
  detHessianMin: 0,
  measureScale: false,
  vetoResolution: "coarse",
}

/** Drawn marker diameter = this many times the mound's measured diameter
 *  (the tellsScaleMultiplier default; see tellsMeasuredScaleRadius in
 *  components/LayersAndSources/MapLayers.tsx). */
export const TELLS_MEASURED_SCALE_MULTIPLIER_DEFAULT = 10

/** Finest zoom the mound detector computes tiles at; MapLibre overzooms past it.
 *  Until 2026-12-07 this was 15 whatever the source, so on a LiDAR terrain
 *  the detector never saw a pixel finer than ~2.4 m (256 px tiles at 45°)
 *  and barrows under ~7 m were missed. Now the source's own maxzoom, never
 *  below 15 (a coarse source keeps the old behavior, its tiles upsampled)
 *  and at most 18. Per-tile cost does not grow with zoom (the LRM method
 *  reads a fixed set of ancestor tiles, the DoG method averages its grid
 *  down when the largest σ spans more than 8 px, lib/dog-blobs.ts), and a
 *  screen holds the same number of tiles at every zoom, so a finer cap only
 *  costs where you zoom in. */
export const TELLS_MIN_MAXZOOM = 15
export const TELLS_MAX_MAXZOOM = 18
export function tellsSourceMaxzoom(upstreamMaxzoom: number | undefined): number {
  const z = Number.isFinite(upstreamMaxzoom) ? Math.round(upstreamMaxzoom as number) : TELLS_MIN_MAXZOOM
  return Math.max(TELLS_MIN_MAXZOOM, Math.min(TELLS_MAX_MAXZOOM, z))
}

export function buildTellsProtocolUrl(
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, opts: Partial<TellsOptions> = {},
): string {
  const o = { ...TELLS_DEFAULTS, ...opts }
  const base = buildProtocolUrl("tells", upstreamTileTemplate, encoding, tileSize)
  if (o.method === "dog") {
    // Only what the DoG method reads, so changing an LRM-only setting
    // (a veto, Tell Size) never refetches DoG tiles.
    const dog = new URLSearchParams({
      method: "dog",
      dMin: String(o.dogMinDiameterM),
      dMax: String(o.dogMaxDiameterM),
      dThr: String(o.dogThresholdM),
      dEdge: String(o.dogEdgeRatio),
      polarity: o.polarity,
    })
    return `${base}?${dog.toString()}`
  }
  const params = new URLSearchParams({
    tellSize: String(o.tellSizeMeters),
    radius: String(o.radiusPx),
    minRelief: String(o.minReliefMeters),
    blobnessMin: String(o.blobnessMin),
    planMin: String(o.planMin),
    detHessMin: String(o.detHessianMin),
    measureScale: o.measureScale ? "1" : "0",
    polarity: o.polarity,
    vetoRes: o.vetoResolution,
  })
  return `${base}?${params.toString()}`
}

interface AncestorScale {
  grid: PaddedElevationGrid
  scale: number
  xOffsetTiles: number
  yOffsetTiles: number
}

async function fetchAncestorScale(
  upstreamTemplate: string, encoding: UpstreamEncoding, n: number,
  z: number, x: number, y: number, k: number, signal: AbortSignal,
): Promise<AncestorScale> {
  const levels = Math.min(k, z)
  const scale = 1 << levels
  const ancestorZ = z - levels
  const ancestorX = x >> levels
  const ancestorY = y >> levels
  const xOffsetTiles = x - (ancestorX << levels)
  const yOffsetTiles = y - (ancestorY << levels)
  const grid = await fetchPaddedElevationGrid(sharedTileCache, upstreamTemplate, encoding, ancestorZ, ancestorX, ancestorY, n, signal)
  return { grid, scale, xOffsetTiles, yOffsetTiles }
}

// Same half-pixel ancestor-recentering as lrm-protocol.ts's own loop (see that
// file's header comment for why the `+0.5`/`-0.5` matters) — evaluated here at an
// arbitrary (row, col), including positions just outside the tile's own 0..n-1
// range, so the non-max-suppression pass below can compare a border pixel against
// its neighbors just across the tile edge without an extra tile fetch.
function lowpassAt(a: AncestorScale, n: number, row: number, col: number): number {
  const ancestorPxY = (a.yOffsetTiles * n + row + 0.5) / a.scale - 0.5
  const ancestorPxX = (a.xOffsetTiles * n + col + 0.5) / a.scale - 0.5
  return bilinearSamplePadded(a.grid, ancestorPxX, ancestorPxY)
}

interface Candidate { row: number; col: number; a: number }

const RAY_DIRS: [number, number][] = [
  [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1],
]

/** Half-prominence radius (in native pixels) of a candidate mound, by marching
 *  8 rays outward from its peak through the already-computed DoG grid until the
 *  value drops below half the peak, linearly interpolating the crossing for a
 *  sub-pixel distance. Rays that hit the grid edge before crossing are censored
 *  (dropped) rather than counted at their clipped length, which would bias the
 *  estimate low near tile borders; the median of the surviving crossings is
 *  robust to the one or two rays that wander along a connecting ridge. Returns
 *  null if no ray crossed (candidate hard against a corner). */
function measureHalfMaxRadiusPx(
  aGrid: Float32Array, strideA: number, haloA: number, cand: Candidate,
  validA: Uint8Array | null,
): number | null {
  // A pit is measured on the flipped signal, so the same half-max rule reads
  // its rim; `cand.a` is the signed DoG, `peak` its magnitude.
  const sgn = cand.a < 0 ? -1 : 1
  const peak = sgn * cand.a
  const halfMax = peak / 2
  const pr = cand.row + haloA
  const pc = cand.col + haloA
  const crossings: number[] = []
  for (const [dr, dc] of RAY_DIRS) {
    const stepLen = Math.hypot(dr, dc)
    let prev = peak
    for (let s = 1; ; s++) {
      const r = pr + dr * s
      const c = pc + dc * s
      if (r < 0 || r >= strideA || c < 0 || c >= strideA) break
      // A hole censors the ray like the tile edge does: the value there is a
      // drop to sea level, not the mound's flank.
      if (validA && !validA[r * strideA + c]) break
      const v = sgn * aGrid[r * strideA + c]
      if (v < halfMax) {
        crossings.push((s - 1 + (prev - halfMax) / (prev - v)) * stepLen)
        break
      }
      prev = v
    }
  }
  if (crossings.length === 0) return null
  crossings.sort((p, q) => p - q)
  const mid = crossings.length >> 1
  return crossings.length % 2 ? crossings[mid] : (crossings[mid - 1] + crossings[mid]) / 2
}

function num(q: URLSearchParams, key: string, fallback: number): number {
  const v = Number(q.get(key))
  return q.has(key) && Number.isFinite(v) ? v : fallback
}

/** method "dog": the tile and a halo of 3σ of the largest blur (at most two
 *  tiles), lib/dog-blobs.ts on it, one point per blob. Tags as the LRM
 *  method's where they mean the same: `a` the relief (m), `scaleM` the
 *  diameter (m), `pit`; plus `sigmaM` and `round` (0 a line, 1 a disc). */
async function dogTile(
  upstreamTemplate: string, encoding: UpstreamEncoding, n: number, z: number, x: number, y: number,
  opts: TellsOptions, signal: AbortSignal,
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
  const grid = await fetchPaddedElevationGrid(sharedTileCache, upstreamTemplate, encoding, z, x, y, n, signal, halo)
  const blobs = detectDogBlobs(grid.padded, grid.stride, halo, n, groundResM, dogOpts, grid.paddedValid)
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
  const layers = { tells: { features } } as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0]
  return new Uint8Array(vtpbf.fromGeojsonVt(layers, { version: 2, extent }))
}
/** σ range (meters) the DoG method searches for a diameter range, for the panel. */
export const dogSigmaRangeM = (minDiameterM: number, maxDiameterM: number) =>
  [sigmaForDiameter(minDiameterM), sigmaForDiameter(maxDiameterM)] as const

export async function tellsProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(TELLS_PATH_RE)
  if (!match) throw new Error(`Invalid tells protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, query] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)
  const signal = abortController.signal

  const q = new URLSearchParams(query ?? "")
  const opts: TellsOptions = {
    tellSizeMeters: q.has("tellSize") ? Number(q.get("tellSize")) : TELLS_DEFAULTS.tellSizeMeters,
    radiusPx: q.has("radius") ? Number(q.get("radius")) : TELLS_DEFAULTS.radiusPx,
    minReliefMeters: q.has("minRelief") ? Number(q.get("minRelief")) : TELLS_DEFAULTS.minReliefMeters,
    blobnessMin: q.has("blobnessMin") ? Number(q.get("blobnessMin")) : TELLS_DEFAULTS.blobnessMin,
    planMin: q.has("planMin") ? Number(q.get("planMin")) : TELLS_DEFAULTS.planMin,
    detHessianMin: q.has("detHessMin") ? Number(q.get("detHessMin")) : TELLS_DEFAULTS.detHessianMin,
    measureScale: q.get("measureScale") === "1",
    vetoResolution: q.get("vetoRes") === "fine" ? "fine" : TELLS_DEFAULTS.vetoResolution,
    polarity: q.get("polarity") === "pits" ? "pits" : q.get("polarity") === "both" ? "both" : "mounds",
    method: q.get("method") === "dog" ? "dog" : "lrm",
    dogMinDiameterM: num(q, "dMin", TELLS_DEFAULTS.dogMinDiameterM),
    dogMaxDiameterM: num(q, "dMax", TELLS_DEFAULTS.dogMaxDiameterM),
    dogThresholdM: num(q, "dThr", TELLS_DEFAULTS.dogThresholdM),
    dogEdgeRatio: num(q, "dEdge", TELLS_DEFAULTS.dogEdgeRatio),
  }
  if (opts.method === "dog") {
    return { data: await dogTile(upstreamTemplate, encoding, n, z, x, y, opts, signal) }
  }

  const latDeg = tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG
  const groundResM = groundResolutionM(latDeg, z, n)
  const pxForMeters = (m: number) => m / groundResM

  // DoG scale pair: kSmall fixed at the finest pyramid level (denoise floor only,
  // deliberately independent of tellSizeMeters — see TellsOptions.tellSizeMeters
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
    fetchAncestorScale(upstreamTemplate, encoding, n, z, x, y, kSmall, signal),
    fetchAncestorScale(upstreamTemplate, encoding, n, z, x, y, kLarge, signal),
    opts.vetoResolution === "fine"
      ? fetchPaddedElevationGrid(sharedTileCache, upstreamTemplate, encoding, z, x, y, n, signal, nativeHalo)
      : Promise.resolve(null),
  ])

  // ── A: DoG(LRM) over a 1px-haloed grid (n+2 x n+2) — just enough margin for
  // the 3x3 strict-extremum check to see across the tile's own edge. One grid
  // serves both polarities: its local maxima are mounds, its local minima pits.
  const haloA = 1
  const strideA = n + 2 * haloA
  const aGrid = new Float32Array(strideA * strideA)
  // Nodata (a VRT gap, the outside of a LiDAR block) decodes as elevation 0,
  // so a DoG that blends a hole reads the coverage edge as a 30 m cliff and
  // lines every edge with a mound inside and a huge pit outside. A cell is
  // only trusted when every pixel both lowpass samples blend is real.
  const holes = !!(ancestorSmall.grid.paddedValid || ancestorLarge.grid.paddedValid || nativeGrid?.paddedValid)
  const validA = holes ? new Uint8Array(strideA * strideA) : null
  const lowpassValid = (a: AncestorScale, row: number, col: number) => {
    const ancestorPxY = (a.yOffsetTiles * n + row + 0.5) / a.scale - 0.5
    const ancestorPxX = (a.xOffsetTiles * n + col + 0.5) / a.scale - 0.5
    return bilinearValidPadded(a.grid, ancestorPxX, ancestorPxY)
  }
  for (let pr = 0; pr < strideA; pr++) {
    const row = pr - haloA
    for (let pc = 0; pc < strideA; pc++) {
      const col = pc - haloA
      aGrid[pr * strideA + pc] = lowpassAt(ancestorSmall, n, row, col) - lowpassAt(ancestorLarge, n, row, col)
      if (validA) validA[pr * strideA + pc] = lowpassValid(ancestorSmall, row, col) && lowpassValid(ancestorLarge, row, col) ? 1 : 0
    }
  }
  const wantMounds = opts.polarity !== "pits"
  const wantPits = opts.polarity !== "mounds"

  // ── Candidates: strict 3x3 extrema beyond the relief threshold, their whole
  // 3x3 on real data. `a` keeps its sign: negative is a pit. ────────────────
  const MAX_CANDIDATES = 2000 // defensive cap for pathologically noisy input tiles
  const candidates: Candidate[] = []
  for (let row = 0; row < n && candidates.length < MAX_CANDIDATES * 4; row++) {
    const pr = row + haloA
    for (let col = 0; col < n; col++) {
      const pc = col + haloA
      const a = aGrid[pr * strideA + pc]
      const isMoundCandidate = wantMounds && a >= opts.minReliefMeters
      const isPitCandidate = wantPits && a <= -opts.minReliefMeters
      if (!isMoundCandidate && !isPitCandidate) continue
      let isExtremum = true
      for (let dr = -1; dr <= 1 && isExtremum; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (validA && !validA[(pr + dr) * strideA + (pc + dc)]) { isExtremum = false; break }
          if (dr === 0 && dc === 0) continue
          const v = aGrid[(pr + dr) * strideA + (pc + dc)]
          if (isMoundCandidate ? v > a : v < a) { isExtremum = false; break }
        }
      }
      if (isExtremum) candidates.push({ row, col, a })
    }
  }
  // Strongest relief first, whichever its sign.
  candidates.sort((p, q2) => Math.abs(q2.a) - Math.abs(p.a))
  candidates.length = Math.min(candidates.length, MAX_CANDIDATES)

  // ── Greedy point-wise non-max suppression by tell-size-derived radius, one
  // pass over both kinds: a mound and a pit closer than one radius are the
  // two sides of the same feature (a spoil heap beside its quarry), and the
  // stronger one stands for it. ─────────────────────────────────────────────
  const nmsRadiusPx = Math.max(1, pxForMeters(opts.tellSizeMeters * 0.5))
  const nmsRadiusSq = nmsRadiusPx * nmsRadiusPx
  const accepted: Candidate[] = []
  for (const cand of candidates) {
    let tooClose = false
    for (const acc of accepted) {
      const dr = cand.row - acc.row, dc = cand.col - acc.col
      if (dr * dr + dc * dc < nmsRadiusSq) { tooClose = true; break }
    }
    if (!tooClose) accepted.push(cand)
  }

  // ── Veto filters: D (blobness), C (plan curvature, clipped positive), F (det
  // Hessian) — evaluated only at surviving candidates, each independently able to
  // reject (AND, not a weighted score). A pit is vetoed on the flipped surface,
  // where it is a mound: plan curvature flips sign with it, while blobness
  // (quadratic in the gradients) and the Hessian determinant do not. ─────────
  const nativeStride = n + 2 * nativeHalo
  const invGroundRes = 1 / groundResM
  const geojsonFeatures: { type: 1; geometry: [[number, number]]; tags: Record<string, number> }[] = []
  const extent = 4096

  for (const cand of accepted) {
    const sgn = cand.a < 0 ? -1 : 1
    const pr = cand.row + nativeHalo
    const pc = cand.col + nativeHalo
    // The veto kernels reach two pixels out (blobness' 5x5); a hole there
    // would make every one of them read a cliff.
    let touchesHole = false
    if (holes) {
      outer: for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const ok = opts.vetoResolution === "fine"
            ? !nativeGrid?.paddedValid || nativeGrid.paddedValid[(pr + dr) * nativeStride + (pc + dc)] === 1
            : lowpassValid(ancestorSmall, cand.row + dr, cand.col + dc)
          if (!ok) { touchesHole = true; break outer }
        }
      }
    }
    if (touchesHole) continue
    // "fine": raw native-resolution pixels — exact same per-pixel GLO-30 stripe/
    // quantization noise the primary detector (A) was deliberately built to avoid
    // (see kSmall's comment above), which is why D/C/F's second-derivative-based
    // formulas are far noisier here and any veto threshold above ~0 rejects nearly
    // everything. "coarse": bilinearly resample ancestorSmall — the same kSmall
    // lowpass grid A's own "mound survives here" term is built from — at the
    // candidate's position, so the veto quantities see the same denoised mound
    // shape A found, not amplified raw-pixel noise (ancestorLarge, the DoG's
    // *background* term, is deliberately not used here: at that scale the mound
    // itself has already been smoothed away, which would make every veto reject).
    const sample = opts.vetoResolution === "fine"
      ? (dr: number, dc: number) => sgn * nativeGrid!.padded[(pr + dr) * nativeStride + (pc + dc)]
      : (dr: number, dc: number) => sgn * lowpassAt(ancestorSmall, n, cand.row + dr, cand.col + dc)

    const blobness = computeBlobness(sample, groundResM)
    if (blobness < opts.blobnessMin) continue

    const window: ElevationWindow = {
      a0: sample(-1, -1), a1: sample(-1, 0), a2: sample(-1, 1),
      a3: sample(0, -1), a4: sample(0, 0), a5: sample(0, 1),
      a6: sample(1, -1), a7: sample(1, 0), a8: sample(1, 1),
      invEwresXscale: invGroundRes, invNsresYscale: invGroundRes, groundResolutionM: groundResM,
    }
    // See planMin's doc comment: a real mound's flank has plan <= 0 by
    // construction (positive=concave/valley, negative=convex/ridge convention),
    // so the veto quantity is outward convexity = -plan, clipped to positive.
    const { plan } = computeProfileAndPlan(window)
    const planConvexity = Math.max(0, -plan)
    if (planConvexity < opts.planMin) continue

    const detHessian = computeDetHessian(window)
    if (detHessian < opts.detHessianMin) continue

    const tx = Math.round(((cand.col + 0.5) / n) * extent)
    const ty = Math.round(((cand.row + 0.5) / n) * extent)
    const tags: Record<string, number> = {
      // Relief magnitude: a mound's height or a pit's depth above/below its
      // surroundings, positive either way.
      a: Math.round(Math.abs(cand.a) * 100) / 100,
      blobness: Math.round(blobness * 100) / 100,
      plan: Math.round(planConvexity * 100) / 100,
      // 3 decimals (not 2 like the others): the veto slider steps by 0.001, and
      // real candidate values cluster well below 0.05 — 2-decimal rounding would
      // show most of them as 0.00, uncomparable against the threshold.
      detHessian: Math.round(detHessian * 1000) / 1000,
      pit: sgn < 0 ? 1 : 0,
    }
    if (opts.measureScale) {
      const halfMaxRadiusPx = measureHalfMaxRadiusPx(aGrid, strideA, haloA, cand, validA)
      // Diameter, not radius — same real-world quantity the Tell Size control is in.
      if (halfMaxRadiusPx !== null) tags.scaleM = Math.round(2 * halfMaxRadiusPx * groundResM)
    }
    geojsonFeatures.push({
      type: 1,
      geometry: [[tx, ty]],
      tags,
    })
  }

  // @types/vt-pbf types each layer as a whole geojson-vt index; vt-pbf reads
  // a tile ({ features }), which is what this is.
  const layers = { tells: { features: geojsonFeatures } } as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0]
  const buffer = vtpbf.fromGeojsonVt(layers, { version: 2, extent })
  return { data: new Uint8Array(buffer) }
}
