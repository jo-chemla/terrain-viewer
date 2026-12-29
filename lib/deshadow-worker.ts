/// <reference lib="webworker" />
// The worker of the shadow removal (lib/deshadow-protocol.ts,
// lib/deshadow-estimate.ts). Two jobs: one image tile fetched, decoded,
// corrected and sent back as a bitmap; and the sun estimate over the view.
// Nothing here touches the page: panning stays smooth while tiles are made.
import {
  correctPixels, directLight, estimateSun, fitSky, fitStats, horizonTan, linearLuminance, makeFitGrid, SKY_DEFAULT, slopeContrast,
  type CorrectionParams, type FitGrid, type SlopeContrast, type Sun, type SunEstimate,
} from "./deshadow"

export interface DeshadowTileJob {
  kind: "tile"
  id: number
  /** An http(s) address fetched here, or a bitmap the page already has. */
  url?: string
  bitmap?: ImageBitmap
  /** The light around the tile (bytes, 0..255) and the tile's window in it:
   *  `x0`, `y0` its corner and `size` its side, in light pixels. */
  light: Uint8Array
  lightWidth: number
  lightHeight: number
  x0: number
  y0: number
  size: number
  params: CorrectionParams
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

export type DeshadowJob = DeshadowTileJob | DeshadowEstimateJob | { kind: "abort"; id: number }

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
  | { id: number; error: string; status?: number }

const scope = self as unknown as DedicatedWorkerGlobalScope
const running = new Map<number, AbortController>()

async function tile(job: DeshadowTileJob, signal: AbortSignal): Promise<{ bitmap: ImageBitmap; ms: number }> {
  let bitmap = job.bitmap
  if (!bitmap) {
    const res = await fetch(job.url!, { signal })
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
    bitmap = await createImageBitmap(await res.blob())
  }
  const t0 = performance.now()
  const w = bitmap.width, h = bitmap.height
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  const img = ctx.getImageData(0, 0, w, h)
  correctPixels(img.data, w, h, { light: job.light, width: job.lightWidth, height: job.lightHeight, x0: job.x0, y0: job.y0, scale: job.size / w }, job.params)
  ctx.putImageData(img, 0, 0)
  return { bitmap: canvas.transferToImageBitmap(), ms: performance.now() - t0 }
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
  const controller = new AbortController()
  running.set(job.id, controller)
  tile(job, controller.signal).then(
    ({ bitmap, ms }) => scope.postMessage({ id: job.id, bitmap, ms } satisfies DeshadowReply, [bitmap]),
    (error) => scope.postMessage({ id: job.id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error), status: (error as { status?: number })?.status } satisfies DeshadowReply),
  ).finally(() => running.delete(job.id))
}
