// The River REM as tiles: the elevation tile minus the trend surface that
// follows the river (./river-rem.ts and ./pipeline.ts build it), written as
// Terrarium, so the layer is an ordinary raster-dem source drawn with a
// color-relief ramp. With no trend the tile is the terrain's own heights
// through the same kernel (and the same smoothing of a rounded DEM).
import {
  fetchDecodedTile, fetchPaddedElevationGrid, pixelView, writeTerrariumPx, yieldToMainThread,
  type DemCore, type UpstreamEncoding,
} from "@iconem/dem-core"
import type { DemAddress } from "../address.ts"
import { MERCATOR_HALF, quantizationStep, dequantizeDem, type TrendGrid } from "./river-rem.ts"

/** Box-blur radii of the smoothing of a rounded DEM, and their sum: the halo
 *  read around the tile so two neighbors compute the same edge. */
const DEQUANTIZE_RADII = [24, 16, 8] as const
const DEQUANTIZE_HALO = 48

/** Up to 16 x 16 heights of a tile, holes left out. */
export function sampleHeights(dem: Float32Array, width: number, height: number, valid: Uint8Array | undefined): Float32Array {
  const out = new Float32Array(256)
  let count = 0
  for (let j = 0; j < 16; j++) {
    const row = Math.min(height - 1, Math.floor(((j + 0.5) * height) / 16)) * width
    for (let i = 0; i < 16; i++) {
      const at = row + Math.min(width - 1, Math.floor(((i + 0.5) * width) / 16))
      const v = dem[at]
      if ((valid !== undefined && valid[at] === 0) || !(v === v) || v === Infinity || v === -Infinity) continue
      out[count++] = v
    }
  }
  return out.subarray(0, count)
}

/** The kernel: `out` (RGBA, n x n) gets elevation minus trend as Terrarium
 *  (the elevation itself when `grid` is null). A pixel's place in the trend
 *  grid depends on its column or its row alone, so the two cells and the
 *  weight are worked out once per column and once per row
 *  (kernel-performance-rules: nothing allocated per pixel). Nodata (`valid`
 *  0, or a non-finite height) is written 0 with alpha 254, the hole marker of
 *  the other derived sources. Returns the lowest and highest value written. */
export function riverRemKernel(
  dem: Float32Array, demWidth: number, demHeight: number, valid: Uint8Array | undefined,
  n: number, z: number, x: number, y: number, grid: TrendGrid | null, out: Uint8ClampedArray,
): { min: number; max: number } {
  const trend = grid ? grid.data : null
  const w = grid ? grid.w : 1, h = grid ? grid.h : 1
  const x0 = grid ? grid.x0 : 0, x1 = grid ? grid.x1 : 1, y0 = grid ? grid.y0 : 0, y1 = grid ? grid.y1 : 1
  const tiles = 2 ** z
  const scaleX = (w - 1) / (x1 - x0), scaleY = (h - 1) / (y1 - y0)
  const colA = new Int32Array(n), colB = new Int32Array(n), colF = new Float64Array(n), colSrc = new Int32Array(n)
  for (let col = 0; col < n; col++) {
    const mx = (((x + (col + 0.5) / n) / tiles) * 2 - 1) * MERCATOR_HALF
    const gx = Math.min(w - 1, Math.max(0, (mx - x0) * scaleX))
    const a = Math.floor(gx)
    colA[col] = a; colB[col] = Math.min(w - 1, a + 1); colF[col] = gx - a
    colSrc[col] = demWidth === n ? col : Math.min(demWidth - 1, Math.floor(((col + 0.5) * demWidth) / n))
  }
  const out32 = pixelView(out)
  let min = Infinity, max = -Infinity
  for (let row = 0; row < n; row++) {
    const my = (1 - ((y + (row + 0.5) / n) / tiles) * 2) * MERCATOR_HALF
    const gy = Math.min(h - 1, Math.max(0, (y1 - my) * scaleY))
    const rowA = Math.floor(gy)
    const fy = gy - rowA
    const top = rowA * w, bottom = Math.min(h - 1, rowA + 1) * w
    const srcRow = (demHeight === n ? row : Math.min(demHeight - 1, Math.floor(((row + 0.5) * demHeight) / n))) * demWidth
    for (let col = 0; col < n; col++) {
      const source = srcRow + colSrc[col]
      let value = dem[source]
      if (trend !== null) {
        const a = colA[col], b = colB[col], fx = colF[col]
        value -= (trend[top + a] * (1 - fx) + trend[top + b] * fx) * (1 - fy) + (trend[bottom + a] * (1 - fx) + trend[bottom + b] * fx) * fy
      }
      if ((valid !== undefined && valid[source] === 0) || !(value === value) || value === Infinity || value === -Infinity) writeTerrariumPx(out, out32, row * n + col, 0, 254)
      else {
        writeTerrariumPx(out, out32, row * n + col, value)
        if (value < min) min = value
        if (value > max) max = value
      }
    }
  }
  return { min, max }
}

/** The tile's heights with the staircase of a rounded DEM smoothed, or null
 *  when the tile is not rounded (the caller keeps the tile as decoded). The
 *  tile is read again with a halo from its eight neighbors (shared, cached
 *  reads) so the smoothing has no seam at the tile's edge. */
async function dequantizedHeights(
  core: DemCore, template: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number,
  center: { data: Float32Array; valid?: Uint8Array }, signal: AbortSignal,
): Promise<{ data: Float32Array; valid?: Uint8Array; step: number; ms: number } | null> {
  const t0 = performance.now()
  const step = quantizationStep(center.data, center.valid)
  if (!(step > 0)) return null
  const detectMs = performance.now() - t0
  const grid = await fetchPaddedElevationGrid(core, template, encoding, z, x, y, n, signal, DEQUANTIZE_HALO)
  // Timed without the wait for the neighbors: the statistics are about the
  // computing, the network is the terrain source's.
  const t1 = performance.now()
  const stride = grid.stride
  const padded = grid.padded.slice()
  dequantizeDem(padded, stride, stride, step, DEQUANTIZE_RADII)
  const data = new Float32Array(n * n)
  const valid = grid.paddedValid ? new Uint8Array(n * n) : undefined
  for (let row = 0; row < n; row++) {
    const from = (row + DEQUANTIZE_HALO) * stride + DEQUANTIZE_HALO
    data.set(padded.subarray(from, from + n), row * n)
    if (valid) valid.set(grid.paddedValid!.subarray(from, from + n), row * n)
  }
  return { data, valid, step, ms: detectMs + performance.now() - t1 }
}

/** The tile's heights. `padded`: read through the padded grid (the tile and
 *  a one-pixel border in one request where the source can, a WMS read as
 *  floats) instead of as a plain z/x/y tile. */
async function readTile(
  core: DemCore, template: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number, signal: AbortSignal, padded: boolean,
): Promise<{ data: Float32Array; width: number; height: number; valid?: Uint8Array } | null> {
  if (padded) {
    const grid = await fetchPaddedElevationGrid(core, template, encoding, z, x, y, n, signal, 1)
    const stride = grid.stride
    const data = new Float32Array(n * n)
    const valid = grid.paddedValid ? new Uint8Array(n * n) : undefined
    for (let row = 0; row < n; row++) {
      const from = (row + 1) * stride + 1
      data.set(grid.padded.subarray(from, from + n), row * n)
      if (valid) valid.set(grid.paddedValid!.subarray(from, from + n), row * n)
    }
    return { data, width: n, height: n, valid }
  }
  const url = template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  return fetchDecodedTile(core, url, encoding, signal)
}

export interface RiverRemTileOptions {
  /** The trend surface; null for the terrain's own heights. */
  trend: TrendGrid | null
  /** Read the tile through the padded grid (see readTile). Default false. */
  paddedRead?: boolean
}

export interface RiverRemTile {
  /** Terrarium RGBA, n x n: metres above the river (or the heights). A
   *  pixel without data is 0 with alpha 254. */
  pixels: Uint8ClampedArray<ArrayBuffer>
  /** The lowest and highest value written. */
  min: number
  max: number
  /** The heights the tile was computed from (smoothed when the DEM is rounded). */
  heights: { data: Float32Array; width: number; height: number; valid?: Uint8Array }
  /** The vertical step of a rounded DEM that was smoothed; 0 when it was not. */
  step: number
  /** Time spent computing, without the waits for the tiles (ms). */
  ms: number
}

/** One tile of the River REM. Throws when the source has no tile there. */
export async function riverRemTile(dem: DemAddress, z: number, x: number, y: number, options: RiverRemTileOptions, signal: AbortSignal): Promise<RiverRemTile> {
  const { core, tiles: template, encoding, tileSize: n } = dem
  const grid = options.trend
  const tile = await readTile(core, template, encoding, z, x, y, n, signal, options.paddedRead === true)
  if (!tile) throw new Error(`Failed to fetch River REM elevation tile at ${z}/${x}/${y}`)
  const out = new Uint8ClampedArray(n * n * 4)
  // A halo read that fails (a neighbor off the source's edge, a cancelled
  // pan) must not cost the tile: it is drawn as decoded.
  const smooth = await dequantizedHeights(core, template, encoding, z, x, y, n, tile, signal).catch(() => null)
  // The tiles of a new trend all arrive at once (their DEM is cached): a
  // breath between two of them keeps the page answering.
  await yieldToMainThread()
  const started = performance.now()
  const range = smooth
    ? riverRemKernel(smooth.data, n, n, smooth.valid, n, z, x, y, grid, out)
    : riverRemKernel(tile.data, tile.width, tile.height, tile.valid, n, z, x, y, grid, out)
  return {
    pixels: out, min: range.min, max: range.max,
    heights: smooth ? { data: smooth.data, width: n, height: n, valid: smooth.valid } : tile,
    step: smooth ? smooth.step : 0,
    ms: performance.now() - started + (smooth ? smooth.ms : 0),
  }
}
