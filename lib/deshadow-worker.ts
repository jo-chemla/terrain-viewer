/// <reference lib="webworker" />
// The worker of the shadow removal and of the sharpening (lib/deshadow-
// protocol.ts, lib/deshadow-estimate.ts). Its jobs: one image tile fetched,
// decoded, corrected (and sharpened) and sent back as a bitmap; the sunlit
// statistics of a wider tile (the reference its neighbours share); the light
// of an elevation tile; and the sun estimate over the view.
// Nothing here touches the page: panning stays smooth while tiles are made.
import {
  correctPixels, directLight, estimateSun, fitSky, fitStats, horizonTan, linearLuminance, litStats, makeFitGrid, paintLight, SKY_DEFAULT, slopeContrast, tileEdges, tileLight, unsharpMask,
  type CorrectionParams, type FitGrid, type LitStats, type SlopeContrast, type Sun, type SunEstimate, type TileEdges,
} from "./deshadow"

export interface DeshadowTileJob {
  kind: "tile"
  id: number
  /** An http(s) address fetched here, or a bitmap the page already has. */
  url?: string
  bitmap?: ImageBitmap
  /** The light around the tile (bytes, 0..255) and the tile's window in it:
   *  `x0`, `y0` its corner and `size` its side, in light pixels. Absent: the
   *  image is not corrected (sharpening alone). */
  light?: Uint8Array
  lightWidth: number
  lightHeight: number
  x0: number
  y0: number
  size: number
  params: CorrectionParams
  /** Draw the modelled light in place of the image. */
  paintLight?: boolean
  /** Unsharp mask, on the image as served and before the correction: amount
   *  (0 is none) and radius, px. */
  sharpen?: number
  sharpenRadius?: number
  /** The addresses of the eight tiles around this one (NW, N, NE, W, E, SW,
   *  S, SE; null where there is none): the sharpening's blur reads their
   *  sides, so it is the same on both sides of a tile edge. */
  around?: (string | null)[]
}

/** The sunlit statistics of one image tile under one light. */
export interface DeshadowStatsJob {
  kind: "stats"
  id: number
  url?: string
  bitmap?: ImageBitmap
  light: Uint8Array
  lightWidth: number
  lightHeight: number
  x0: number
  y0: number
  size: number
  altitudeDeg: number
}

/** The light of an elevation tile: its elevations with one cell around
 *  (`stride` = n + 2) and the shadow kernel's RGBA. */
export interface DeshadowLightJob {
  kind: "light"
  id: number
  padded: Float32Array
  n: number
  cellM: number
  sun: Sun
  shadow: Uint8ClampedArray
}

export interface DeshadowEstimateJob {
  kind: "estimate"
  id: number
  rgba: Uint8ClampedArray
  z: Float32Array
  w: number
  h: number
  cellM: number
  latDeg: number
  dayOfYear?: number
  /** Measure with this sun too (a known true sun), not only the one found. */
  reference?: Sun
}

export type DeshadowJob = DeshadowTileJob | DeshadowStatsJob | DeshadowLightJob | DeshadowEstimateJob | { kind: "abort"; id: number }

/** What a sun does to the view's image: brightness of sunny and shaded slopes
 *  before and after, and what is left of the light in the corrected image. */
export interface SunMeasure {
  sun: Sun
  sky: number
  before: SlopeContrast
  after: SlopeContrast
  /** Correlation of the image with the sun's light, before and after. */
  rBefore: number
  rAfter: number
  /** How much the correction changed the image: mean absolute change in
   *  8-bit levels, and the share of pixels changed by more than 8 levels. */
  meanChange: number
  changedShare: number
}

export interface DeshadowEstimateResult {
  estimate: SunEstimate
  found: SunMeasure | null
  reference: SunMeasure | null
  ms: number
}

export type DeshadowReply =
  | { id: number; bitmap: ImageBitmap; ms: number }
  | { id: number; estimate: DeshadowEstimateResult }
  | { id: number; stats: LitStats }
  | { id: number; light: Uint8Array }
  | { id: number; error: string; status?: number }

const scope = self as unknown as DedicatedWorkerGlobalScope
const running = new Map<number, AbortController>()

async function pixels(job: { url?: string; bitmap?: ImageBitmap }, signal: AbortSignal): Promise<{ canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D; img: ImageData; t0: number }> {
  let bitmap = job.bitmap
  if (!bitmap) {
    const res = await fetch(job.url!, { signal })
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
    bitmap = await createImageBitmap(await res.blob())
  }
  const t0 = performance.now()
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return { canvas, ctx, img: ctx.getImageData(0, 0, canvas.width, canvas.height), t0 }
}

// The sides of the tiles decoded lately, by address: a tile's blur reads
// its neighbours' sides, and each tile is a neighbour of eight.
const EDGES_KEPT = 600
const edgesKept = new Map<string, Promise<TileEdges | null>>()
function keepEdges(url: string, edges: Promise<TileEdges | null>): void {
  edgesKept.delete(url)
  edgesKept.set(url, edges)
  while (edgesKept.size > EDGES_KEPT) edgesKept.delete(edgesKept.keys().next().value!)
}
/** The sides of the tile at an address: kept, or the tile fetched and
 *  decoded for them (the browser's cache holds it: the map asks for it too).
 *  null when there is no such tile. */
function edgesOf(url: string): Promise<TileEdges | null> {
  const hit = edgesKept.get(url)
  if (hit) return hit
  // Its own signal: the tiles that share this neighbour come and go.
  const job = pixels({ url }, new AbortController().signal).then(({ img }) => tileEdges(img.data, img.width, img.height), () => null)
  keepEdges(url, job)
  // A failure is not kept: the tile may answer the next time.
  void job.then((edges) => { if (!edges && edgesKept.get(url) === job) edgesKept.delete(url) })
  return job
}

async function tile(job: DeshadowTileJob, signal: AbortSignal): Promise<{ bitmap: ImageBitmap; ms: number }> {
  const sharpen = !!job.sharpen && !job.paintLight
  // The neighbours are asked for while this tile loads.
  const around = sharpen && job.around ? Promise.all(job.around.map((url) => (url ? edgesOf(url) : null))) : null
  const { canvas, ctx, img, t0 } = await pixels(job, signal)
  const w = img.width, h = img.height
  let waited = 0
  if (sharpen) {
    // Sharpened as served, then corrected: the neighbours' pixels are the
    // served ones, so the blur across an edge is the same seen from both
    // tiles. (Sharpening after the correction would need the neighbours
    // corrected too.)
    if (job.url) keepEdges(job.url, Promise.resolve(tileEdges(img.data, w, h)))
    const tw = performance.now()
    const sides = around ? await around : null
    waited = performance.now() - tw
    unsharpMask(img.data, w, h, job.sharpen!, job.sharpenRadius ?? 1, sides)
  }
  if (job.light) {
    const win = { light: job.light, width: job.lightWidth, height: job.lightHeight, x0: job.x0, y0: job.y0, scale: job.size / w }
    if (job.paintLight) paintLight(img.data, w, h, win, job.params.altitudeDeg)
    else correctPixels(img.data, w, h, win, job.params)
  }
  ctx.putImageData(img, 0, 0)
  return { bitmap: canvas.transferToImageBitmap(), ms: performance.now() - t0 - waited }
}

async function stats(job: DeshadowStatsJob, signal: AbortSignal): Promise<LitStats> {
  const { img } = await pixels(job, signal)
  return litStats(img.data, img.width, img.height, { light: job.light, width: job.lightWidth, height: job.lightHeight, x0: job.x0, y0: job.y0, scale: job.size / img.width }, job.altitudeDeg)
}

function measure(rgba: Uint8ClampedArray, job: DeshadowEstimateJob, sun: Sun, sky?: number): SunMeasure {
  const { z, w, h, cellM } = job
  const grid = makeFitGrid(linearLuminance(rgba), z, w, h, cellM)
  const hz = horizonTan(z, w, h, cellM, sun.azimuthDeg)
  const light = directLight(grid.slopes, sun, hz)
  const c = sky ?? fitSky(grid, light)
  const before = slopeContrast(rgba, grid, light, sun, hz)
  const fixed = rgba.slice()
  correctPixels(fixed, w, h, { light, width: w, height: h, x0: 0, y0: 0, scale: 1 }, { altitudeDeg: sun.altitudeDeg, sky: c, strength: 1 })
  const after = slopeContrast(fixed, grid, light, sun, hz)
  const afterGrid = makeFitGrid(linearLuminance(fixed), z, w, h, cellM)
  let sum = 0, over = 0, count = 0
  for (let p = 0; p < rgba.length; p += 4) {
    if (rgba[p + 3] === 0) continue
    const d = (Math.abs(fixed[p] - rgba[p]) + Math.abs(fixed[p + 1] - rgba[p + 1]) + Math.abs(fixed[p + 2] - rgba[p + 2])) / 3
    sum += d; count++
    if (d > 8) over++
  }
  return { sun, sky: c, before, after, rBefore: fitStats03(grid, light), rAfter: fitStats03(afterGrid, light), meanChange: count ? sum / count : 0, changedShare: count ? over / count : 0 }
}

const fitStats03 = (grid: FitGrid, light: Float32Array) => fitStats(grid, light, 0.3).r

function estimate(job: DeshadowEstimateJob): DeshadowEstimateResult {
  const t0 = performance.now()
  const { rgba, z, w, h, cellM, latDeg, dayOfYear } = job
  const grid = makeFitGrid(linearLuminance(rgba), z, w, h, cellM)
  const est = estimateSun(grid, { latDeg, cellM, z, dayOfYear })
  const flat = est.reason === "flat"
  return {
    estimate: est,
    found: flat ? null : measure(rgba, job, est, est.sky),
    // On flat ground the sky share cannot be fitted: the default stands in.
    reference: job.reference ? measure(rgba, job, job.reference, flat ? SKY_DEFAULT : undefined) : null,
    ms: performance.now() - t0,
  }
}

scope.onmessage = (e: MessageEvent<DeshadowJob>) => {
  const job = e.data
  if (job.kind === "abort") { running.get(job.id)?.abort(); return }
  if (job.kind === "estimate") {
    try { scope.postMessage({ id: job.id, estimate: estimate(job) } satisfies DeshadowReply) }
    catch (error) { scope.postMessage({ id: job.id, error: error instanceof Error ? error.message : String(error) } satisfies DeshadowReply) }
    return
  }
  if (job.kind === "light") {
    try {
      const light = tileLight(job.padded, job.n + 2, job.n, 1, job.cellM, job.sun, job.shadow)
      scope.postMessage({ id: job.id, light } satisfies DeshadowReply, [light.buffer])
    } catch (error) { scope.postMessage({ id: job.id, error: error instanceof Error ? error.message : String(error) } satisfies DeshadowReply) }
    return
  }
  const controller = new AbortController()
  running.set(job.id, controller)
  const failed = (error: unknown) => scope.postMessage({ id: job.id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error), status: (error as { status?: number })?.status } satisfies DeshadowReply)
  if (job.kind === "stats") {
    stats(job, controller.signal).then((st) => scope.postMessage({ id: job.id, stats: st } satisfies DeshadowReply), failed).finally(() => running.delete(job.id))
    return
  }
  tile(job, controller.signal).then(
    ({ bitmap, ms }) => scope.postMessage({ id: job.id, bitmap, ms } satisfies DeshadowReply, [bitmap]),
    failed,
  ).finally(() => running.delete(job.id))
}
