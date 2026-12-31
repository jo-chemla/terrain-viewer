// "Estimate from the image": the view's image and its elevations put on one
// grid (at most 512 cells a side), sent to the worker, which searches the
// sun that explains the image's brightness (lib/deshadow.ts, estimateSun)
// and measures what the correction does there.
//
// The image is read at the zoom the map draws, not a coarser one: a basemap's
// low zooms are often another picture, taken under another sun.
import { appDemCore, type UpstreamEncoding } from "./normal-derived-protocol"
import { fetchDecodedTile } from "@iconem/dem-core"
import { fetchTileBitmap } from "./protocol-registry"
import { estimateInWorker, expandTileTemplate, type DeshadowDem } from "./deshadow-protocol"
import type { DeshadowEstimateResult } from "./deshadow-worker"
import { imageZoomFor, type Sun } from "./deshadow"

const GRID_MAX = 512
const MAX_IMAGE_TILES = 48
const EARTH_M = 40075016.686

export interface DeshadowImage { template: string; scheme?: "xyz" | "tms"; tileSize: number; maxzoom?: number }

export interface EstimateRequest {
  /** The view: west, south, east, north, and its zoom (MapLibre's). */
  bounds: [number, number, number, number]
  zoom: number
  image: DeshadowImage
  dem: DeshadowDem
  /** A known day of the year: the search stays on that day's sun path. */
  dayOfYear?: number
  /** A known true sun, measured beside the one found. */
  reference?: Sun
  signal?: AbortSignal
}

export interface EstimateOutcome extends DeshadowEstimateResult {
  /** The grid the estimate ran on. */
  width: number
  height: number
  cellM: number
  imageZoom: number
  demZoom: number
  imageTiles: number
}

const mercX = (lng: number) => (lng + 180) / 360
const mercY = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) }

/** The view's image and elevations on one grid: what the estimate reads. */
export interface ViewGrid { rgba: Uint8ClampedArray; z: Float32Array; w: number; h: number; cellM: number; latDeg: number; imageZoom: number; demZoom: number; imageTiles: number }

export async function viewGrid(req: EstimateRequest): Promise<ViewGrid> {
  const signal = req.signal ?? new AbortController().signal
  const [west, south, east, north] = req.bounds
  let x0 = mercX(west), x1 = mercX(east), y0 = mercY(Math.min(85, north)), y1 = mercY(Math.max(-85, south))
  // The zoom the map draws this image at (MapLibre takes the floor of the
  // view's zoom, one more for 256 px tiles); a view too wide for it (a
  // pitched view reaches the horizon) is cut to its middle.
  const zi = imageZoomFor(req.zoom, req.image.tileSize, req.image.maxzoom)
  const maxSpan = Math.sqrt(MAX_IMAGE_TILES) / 2 ** zi
  const cut = (a: number, b: number): [number, number] => (b - a > maxSpan ? [(a + b) / 2 - maxSpan / 2, (a + b) / 2 + maxSpan / 2] : [a, b])
  ;[x0, x1] = cut(x0, x1); [y0, y1] = cut(y0, y1)
  const cell = Math.max(x1 - x0, y1 - y0) / GRID_MAX
  const w = Math.max(16, Math.round((x1 - x0) / cell)), h = Math.max(16, Math.round((y1 - y0) / cell))
  const latDeg = (Math.atan(Math.sinh(Math.PI * (1 - (y0 + y1)))) * 180) / Math.PI
  const cellM = cell * EARTH_M * Math.cos((latDeg * Math.PI) / 180)

  // The image: its tiles drawn, scaled, on one canvas.
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  const ni = 2 ** zi
  const jobs: Promise<void>[] = []
  let imageTiles = 0, drawn = 0
  for (let ty = Math.floor(y0 * ni); ty <= Math.floor(y1 * ni - 1e-9); ty++) for (let tx = Math.floor(x0 * ni); tx <= Math.floor(x1 * ni - 1e-9); tx++) {
    if (ty < 0 || ty >= ni) continue
    imageTiles++
    const url = expandTileTemplate(req.image.template, zi, ((tx % ni) + ni) % ni, ty, req.image.scheme === "tms")
    jobs.push(fetchTileBitmap(url, signal).then((bmp) => {
      if (!bmp) return
      ctx.drawImage(bmp, (tx / ni - x0) / cell, (ty / ni - y0) / cell, 1 / ni / cell, 1 / ni / cell)
      bmp.close(); drawn++
    }))
  }
  const results = await Promise.allSettled(jobs)
  if (!drawn) {
    const failure = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined
    throw new Error(failure ? `The image tiles could not be read (${failure.reason instanceof Error ? failure.reason.message : failure.reason})` : "No image tiles in this view")
  }
  const rgba = ctx.getImageData(0, 0, w, h).data

  // The elevations: the DEM zoom nearest the grid's cell, sampled bilinearly.
  const n = req.dem.tileSize
  const zd = Math.max(req.dem.minzoom ?? 0, Math.min(req.dem.maxzoom ?? 22, Math.ceil(Math.log2(1 / (cell * n)))))
  const nd = 2 ** zd
  const tx0 = Math.floor(x0 * nd), tx1 = Math.floor(x1 * nd - 1e-9), ty0 = Math.max(0, Math.floor(y0 * nd)), ty1 = Math.min(nd - 1, Math.floor(y1 * nd - 1e-9))
  const cols = tx1 - tx0 + 1, rows = ty1 - ty0 + 1
  if (cols * rows > 64) throw new Error("The view is too wide for the elevation source")
  const mosaic = new Float32Array(cols * n * rows * n)
  const mw = cols * n, mh = rows * n
  let demTiles = 0
  await Promise.all(Array.from({ length: cols * rows }, async (_, k) => {
    const cx = k % cols, cy = (k / cols) | 0
    const url = req.dem.template.replace("{z}", String(zd)).replace("{x}", String((((tx0 + cx) % nd) + nd) % nd)).replace("{y}", String(ty0 + cy))
    const tile = await fetchDecodedTile(appDemCore, url, req.dem.encoding as UpstreamEncoding, signal).catch(() => null)
    if (!tile) return
    demTiles++
    const f = tile.width / n
    for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
      mosaic[(cy * n + row) * mw + cx * n + col] = tile.data[Math.min(tile.height - 1, (row * f) | 0) * tile.width + Math.min(tile.width - 1, (col * f) | 0)]
    }
  }))
  if (!demTiles) throw new Error("No elevation tiles in this view")
  const z = new Float32Array(w * h)
  for (let j = 0; j < h; j++) {
    const gy = Math.min(mh - 1, Math.max(0, ((y0 + (j + 0.5) * cell) * nd - ty0) * n - 0.5))
    const ya = Math.floor(gy), yb = Math.min(mh - 1, ya + 1), fy = gy - ya
    for (let i = 0; i < w; i++) {
      const gx = Math.min(mw - 1, Math.max(0, ((x0 + (i + 0.5) * cell) * nd - tx0) * n - 0.5))
      const xa = Math.floor(gx), xb = Math.min(mw - 1, xa + 1), fx = gx - xa
      const top = mosaic[ya * mw + xa] * (1 - fx) + mosaic[ya * mw + xb] * fx
      const bottom = mosaic[yb * mw + xa] * (1 - fx) + mosaic[yb * mw + xb] * fx
      z[j * w + i] = top * (1 - fy) + bottom * fy
    }
  }

  return { rgba, z, w, h, cellM, latDeg, imageZoom: zi, demZoom: zd, imageTiles }
}

export async function estimateSunForView(req: EstimateRequest): Promise<EstimateOutcome> {
  const { rgba, z, w, h, cellM, latDeg, imageZoom, demZoom, imageTiles } = await viewGrid(req)
  const result = await estimateInWorker({ rgba, z, w, h, cellM, latDeg, dayOfYear: req.dayOfYear, reference: req.reference })
  return { ...result, width: w, height: h, cellM, imageZoom, demZoom, imageTiles }
}
