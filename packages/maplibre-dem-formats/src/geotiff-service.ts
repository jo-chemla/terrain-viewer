// A Float32 GeoTIFF asked from a service for any box at any size: a WMS
// GetMap, a WCS GetCoverage, an ArcGIS ImageServer exportImage. The answer's
// first band is the height in metres. What servers get wrong is handled
// here: blocks left out of the file, an extent that is not the one asked, a
// no-data value smeared by the server's resampling, a request left hanging.
import { fromArrayBuffer } from "geotiff"
import type { ElevationRaster } from "./format.ts"
import { isSentinel, resolveNodata, type NodataConfig } from "./nodata.ts"
import { readRastersSparse } from "./geotiff-sparse.ts"

export interface Float32RequestOptions extends NodataConfig {
  /** Ask the server for 2, 3 or 4 times the WIDTH and HEIGHT of the address
   *  and average the answer down: for a server that fills a small request by
   *  picking one pixel in many (moiré in a hillshade). Each pixel of the
   *  answer is then the mean of the block, holes left out. Default 1. */
  supersample?: number
  /** The address is written for WMS or WCS 1.0 (BBOX, WIDTH, HEIGHT) and the
   *  service is WCS 2.0: BBOX becomes one `subset=` per axis and WIDTH and
   *  HEIGHT a `scaleSize=`. `x` and `y` are the service's axis labels
   *  (X/Y, x/y, Long/Lat...). `scale` says how scaleSize names its axes:
   *  "ogc" (default) the OGC grid-axis URIs, "axis" the subset labels, "ij"
   *  plain i and j (GeoServer). */
  wcs2?: { x: string; y: string; scale?: "ogc" | "axis" | "ij" }
  signal?: AbortSignal
  /** Told how each request to a host ended, its retries included: an
   *  application can say so when a server is down. */
  onHostResult?: (host: string, ok: boolean) => void
}

const OGC_AXIS = "http://www.opengis.net/def/axis/OGC/1"

// Some WCS servers honour the requested BBOX only approximately: they reproject
// it into their native CRS, snap to their own grid, and hand back a raster whose
// real extent is LARGER than what was asked for — correctly georeferenced, just
// not the rectangle we wanted. Measured on a z12 tile: Finland's Paituli returns
// 10400 m for a 9784 m tile, England's EA 10282 m. Packing those pixels as if
// they covered the tile exactly shifts and scales the terrain by ~3-6%, which
// reads as "the tiles are weird" rather than as an outright failure. (Adding
// RESPONSE_CRS changes nothing — verified both ways.)
//
// So: believe the GeoTIFF's georeferencing over the request, and resample onto
// the grid actually asked for. Servers that already answer with the requested
// extent (Norway, Tirol, Czechia, IGN) skip this entirely.
//
// BILINEAR, not nearest-neighbour. The drift is a non-integer fraction of a
// pixel — TINITALY is off by a steady 5.3% at every zoom — so nearest-neighbour
// duplicates and drops whole rows/columns on a regular beat, which reads as a
// grid of ridges once hillshade amplifies the derivative. Bilinear is only safe
// because the nodata fill has already run by this point (see the call site), so
// there are no sentinels left to smear into their neighbours; the isSentinel
// fallback covers sources that never opted into nodata handling at all.
function resampleToBbox(
  src: ArrayLike<number>, sw: number, sh: number,
  srcBbox: [number, number, number, number], dstBbox: [number, number, number, number],
  dw: number, dh: number,
): Float64Array {
  const [sx0, sy0, sx1, sy1] = srcBbox
  const [dx0, dy0, dx1, dy1] = dstBbox
  const out = new Float64Array(dw * dh)
  const sxSpan = sx1 - sx0, sySpan = sy1 - sy0
  const at = (x: number, y: number) =>
    src[Math.min(sh - 1, Math.max(0, y)) * sw + Math.min(sw - 1, Math.max(0, x))]
  for (let y = 0; y < dh; y++) {
    // Row centre in world coords; raster rows run north -> south.
    const wy = dy1 - ((y + 0.5) * (dy1 - dy0)) / dh
    const fy = ((sy1 - wy) * sh) / sySpan - 0.5
    const y0 = Math.floor(fy), ty = fy - y0
    for (let x = 0; x < dw; x++) {
      const wx = dx0 + ((x + 0.5) * (dx1 - dx0)) / dw
      const fx = ((wx - sx0) * sw) / sxSpan - 0.5
      const x0 = Math.floor(fx), tx = fx - x0
      const v00 = at(x0, y0), v10 = at(x0 + 1, y0), v01 = at(x0, y0 + 1), v11 = at(x0 + 1, y0 + 1)
      out[y * dw + x] = isSentinel(v00) || isSentinel(v10) || isSentinel(v01) || isSentinel(v11)
        ? at(Math.round(fx), Math.round(fy))
        : v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty
    }
  }
  return out
}

function boxDownsample(src: ArrayLike<number>, width: number, height: number, factor: number, holeFloor: number): { data: Float64Array; width: number; height: number } {
  const outW = Math.floor(width / factor)
  const outH = Math.floor(height / factor)
  const out = new Float64Array(outW * outH)
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      let sum = 0
      let count = 0
      for (let dy = 0; dy < factor; dy++) {
        const row = (oy * factor + dy) * width + ox * factor
        for (let dx = 0; dx < factor; dx++) {
          const v = src[row + dx]
          // Average only valid samples — a nodata cell shouldn't drag its whole
          // block down. holeFloor is -Infinity for sources that haven't opted
          // into nodata handling, leaving this a bare finite check as before.
          if (!isSentinel(v) && v > holeFloor) { sum += v; count++ }
        }
      }
      // NaN, not 0, for an all-hole block: it stays flagged as a hole so the
      // fill pass below resolves it, instead of silently becoming sea level.
      out[oy * outW + ox] = count > 0 ? sum / count : NaN
    }
  }
  return { data: out, width: outW, height: outH }
}

/** The hole mask carried through resampleToBbox: a cell is a hole if any of
 *  the four source cells its bilinear sample reads is. */
function resampleMaskToBbox(
  mask: Uint8Array, sw: number, sh: number,
  srcBbox: [number, number, number, number], dstBbox: [number, number, number, number],
  dw: number, dh: number,
): Uint8Array {
  const [sx0, sy0, sx1, sy1] = srcBbox
  const [dx0, dy0, dx1, dy1] = dstBbox
  const out = new Uint8Array(dw * dh)
  const at = (x: number, y: number) => mask[Math.min(sh - 1, Math.max(0, y)) * sw + Math.min(sw - 1, Math.max(0, x))]
  for (let y = 0; y < dh; y++) {
    const fy = ((sy1 - (dy1 - ((y + 0.5) * (dy1 - dy0)) / dh)) * sh) / (sy1 - sy0) - 0.5
    const y0 = Math.floor(fy)
    for (let x = 0; x < dw; x++) {
      const fx = ((dx0 + ((x + 0.5) * (dx1 - dx0)) / dw - sx0) * sw) / (sx1 - sx0) - 0.5
      const x0 = Math.floor(fx)
      out[y * dw + x] = at(x0, y0) | at(x0 + 1, y0) | at(x0, y0 + 1) | at(x0 + 1, y0 + 1)
    }
  }
  return out
}

/** The hole mask carried through boxDownsample: a block is a hole if any cell in it is. */
function downsampleMask(mask: Uint8Array, width: number, height: number, factor: number): Uint8Array {
  const outW = Math.floor(width / factor), outH = Math.floor(height / factor)
  const out = new Uint8Array(outW * outH)
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      let on = 0
      for (let dy = 0; dy < factor && !on; dy++) {
        const row = (oy * factor + dy) * width + ox * factor
        for (let dx = 0; dx < factor && !on; dx++) if (mask[row + dx]) on = 1
      }
      out[oy * outW + ox] = on
    }
  }
  return out
}

// A GetMap that has not answered in this long is asked again. A slow WMS
// (IGN LiDAR HD, whose 1026 px tiles usually take 1 to 5 s) sometimes leaves
// a request hanging for minutes while the same tile, asked again, comes back
// at once: the server has rendered and cached it meanwhile. Waiting on the
// first request is what left tiles missing until a pan re-requested them, and
// the stalled-tiles toast up.
const GETMAP_ATTEMPT_TIMEOUT_MS = 25_000
const GETMAP_ATTEMPTS = 3

// Our own queue, six GetMaps at a time per host: a browser runs at most six
// HTTP/1.1 requests per host (IGN's data.geopf.fr is HTTP/1.1) and queues the
// rest where no timer can see them, so a request that merely waited its turn
// would time out and retry for nothing. The attempt timer starts once a
// request holds one of these slots.
const GETMAP_PER_HOST = 6
// An HTTP/2 or HTTP/3 host multiplexes, and the browser's six-per-host rule
// does not apply: once a host's first answer says so (the Resource Timing
// entry's nextHopProtocol), its limit rises to this.
const GETMAP_PER_HOST_MULTIPLEXED = 24
const hostSlots = new Map<string, { active: number; limit: number; waiting: (() => void)[] }>()
async function acquireSlot(host: string, signal?: AbortSignal): Promise<() => void> {
  let h = hostSlots.get(host)
  if (!h) { h = { active: 0, limit: GETMAP_PER_HOST, waiting: [] }; hostSlots.set(host, h) }
  const slots = h
  if (slots.active >= slots.limit) {
    await new Promise<void>((resolve, reject) => {
      const go = () => { signal?.removeEventListener("abort", cancel); resolve() }
      const cancel = () => { slots.waiting = slots.waiting.filter((w) => w !== go); reject(new DOMException("Aborted", "AbortError")) }
      slots.waiting.push(go)
      signal?.addEventListener("abort", cancel, { once: true })
    })
  }
  slots.active++
  let released = false
  return () => {
    if (released) return
    released = true
    slots.active--
    slots.waiting.shift()?.()
  }
}

/** Reads the protocol the host answered with, once, and widens its slots
 *  when it is not HTTP/1.1. */
function noteHostProtocol(host: string, url: string) {
  const slots = hostSlots.get(host)
  if (!slots || slots.limit !== GETMAP_PER_HOST || typeof performance === "undefined") return
  const entry = performance.getEntriesByName(url).at(-1) as (PerformanceEntry & { nextHopProtocol?: string }) | undefined
  const proto = entry?.nextHopProtocol
  if (!proto) return
  if (proto === "h2" || proto === "h3" || proto.startsWith("h3")) {
    slots.limit = GETMAP_PER_HOST_MULTIPLEXED
    // Let the queue catch up to the new limit (each woken waiter takes its
    // own slot when it resumes).
    let woken = 0
    while (slots.active + woken < slots.limit && slots.waiting.length) { slots.waiting.shift()?.(); woken++ }
  } else {
    slots.limit = GETMAP_PER_HOST + 0.5 // marks "checked": still six, never re-read
  }
}

/** The GetMap body, with a per-attempt timeout and a retry on a hang, a
 *  network error, a 429 or a 5xx. The caller's signal still aborts it all. */
async function fetchGetMapWithRetry(url: string, signal: AbortSignal | undefined, onHostResult: Float32RequestOptions["onHostResult"]): Promise<ArrayBuffer> {
  let lastError: unknown
  const host = new URL(url).host
  for (let attempt = 0; attempt < GETMAP_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError")
    const release = await acquireSlot(host, signal)
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal?.addEventListener("abort", onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), GETMAP_ATTEMPT_TIMEOUT_MS)
    try {
      const response = await fetch(url, { signal: controller.signal })
      if (response.status === 429 || response.status >= 500) throw new Error(`GetMap answered ${response.status}`)
      const body = await response.arrayBuffer()
      noteHostProtocol(host, url)
      onHostResult?.(host, true)
      return body
    } catch (e) {
      if (signal?.aborted) throw e
      lastError = e
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      release()
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
  }
  onHostResult?.(host, false)
  throw lastError instanceof Error ? lastError : new Error("GetMap failed")
}

/** Fetches and decodes one Float32 GeoTIFF answer into heights. `url` is
 *  the full request (https, with BBOX, WIDTH and HEIGHT when the service is
 *  asked that way). With `nodataFloor` or `nodataFill` the holes (a value
 *  that is not a number, a sentinel, anything at or below the floor) are
 *  written as the fill and flagged in `hole`; with neither the data is
 *  returned as the server sent it. */
export async function fetchFloat32Raster(url: string, options: Float32RequestOptions = {}): Promise<ElevationRaster> {
  const { signal } = options
  // Captured before any rewriting, since the WCS 2.0 branch below removes
  // BBOX outright. Used after decode to detect a server that answered with a
  // different extent than we asked for (see resampleToBbox).
  const requestedBboxMatch = url.match(/[?&]BBOX=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/i)
  const requestedBbox: [number, number, number, number] | null = requestedBboxMatch
    ? [parseFloat(requestedBboxMatch[1]), parseFloat(requestedBboxMatch[2]), parseFloat(requestedBboxMatch[3]), parseFloat(requestedBboxMatch[4])]
    : null

  // Supersampling: the request's own WIDTH/HEIGHT scaled up by the factor.
  const supersample = Math.max(1, Math.min(4, Math.round(options.supersample ?? 1) || 1))
  if (supersample > 1) {
    url = url
      .replace(/([?&]WIDTH=)(\d+)/i, (_, k, v) => `${k}${parseInt(v, 10) * supersample}`)
      .replace(/([?&]HEIGHT=)(\d+)/i, (_, k, v) => `${k}${parseInt(v, 10) * supersample}`)
  }

  // WCS 2.0 rewrite. Runs AFTER the supersample block so it converts the
  // already-scaled WIDTH/HEIGHT, not the original.
  if (options.wcs2) {
    const { x: xAxis, y: yAxis, scale: style } = options.wcs2
    const bboxMatch = url.match(/[?&]BBOX=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/i)
    if (bboxMatch) {
      const [, minX, minY, maxX, maxY] = bboxMatch
      url = url.replace(/[?&]BBOX=[^&]*/i, "") +
        `&subset=${xAxis}(${minX},${maxX})&subset=${yAxis}(${minY},${maxY})`
    }
    const wMatch = url.match(/[?&]WIDTH=(\d+)/i)
    const hMatch = url.match(/[?&]HEIGHT=(\d+)/i)
    if (wMatch && hMatch) {
      const scale = style === "axis"
        ? `${xAxis}(${wMatch[1]}),${yAxis}(${hMatch[1]})`
        : style === "ij"
        ? `i(${wMatch[1]}),j(${hMatch[1]})`
        : `${OGC_AXIS}/i(${wMatch[1]}),${OGC_AXIS}/j(${hMatch[1]})`
      url = url.replace(/[?&]WIDTH=\d+/i, "").replace(/[?&]HEIGHT=\d+/i, "") + `&scaleSize=${scale}`
    }
  }

  // resolveNodata applies the "either one implies the other" rule, so a
  // single value is the plain single-knob clamp.
  const nodata = resolveNodata(options)
  const holeFloor = nodata?.floor ?? -Infinity

  const arrayBuffer = await fetchGetMapWithRetry(url, signal, options.onHostResult)

  const tiff = await fromArrayBuffer(arrayBuffer)
  const image = await tiff.getImage()
  const rasters = await readRastersSparse(image)
  let width = image.getWidth()
  let height = image.getHeight()
  let elevationData = rasters[0] as ArrayLike<number>

  // Replace holes + reprojection smear with the fill level, in place. Writable in
  // both branches: geotiff's own Float32Array, or boxDownsample's Float64Array.
  // A substitution rather than a clamp — when floor sits below fill, a valid cell
  // between the two keeps its own value; when they're equal the two are identical.
  //
  // Runs FIRST, before the re-grid below, because that step interpolates: filling
  // here means there is no -9999 left to smear into its valid neighbours. Doing it
  // the other way round would reintroduce exactly the fringe this exists to kill.
  //
  // The holes are also kept as a mask: the tile is encoded with those cells
  // marked as nodata, so a difference or a derived mode skips them instead of
  // reading the fill as ground. (A band grown around the holes to catch smear
  // that lands above the floor was measured unnecessary on IGN LiDAR HD once
  // every reader carries the floor: no cell over 60 m in an nDSM without it.)
  let hole: Uint8Array | undefined
  if (nodata) {
    const out = elevationData as Float32Array | Float64Array
    for (let i = 0; i < out.length; i++) {
      const v = out[i]
      if (isSentinel(v) || v <= nodata.floor) {
        (hole ??= new Uint8Array(out.length))[i] = 1
        out[i] = nodata.fill
      }
    }
  }

  // Re-grid onto the requested extent if the server drifted (see resampleToBbox).
  // Tolerance is 0.5% of the tile span: comfortably above float/grid-snap noise,
  // well below the 3-6% drift that actually causes visible misregistration.
  if (requestedBbox) {
    const got = image.getBoundingBox() as [number, number, number, number]
    const spanX = requestedBbox[2] - requestedBbox[0]
    const spanY = requestedBbox[3] - requestedBbox[1]
    const tol = Math.max(Math.abs(spanX), Math.abs(spanY)) * 0.005
    const drifted = got.some((v, i) => Math.abs(v - requestedBbox[i]) > tol)
    if (drifted && isFinite(got[0]) && got[2] !== got[0] && got[3] !== got[1]) {
      elevationData = resampleToBbox(elevationData, width, height, got, requestedBbox, width, height)
      if (hole) hole = resampleMaskToBbox(hole, width, height, got, requestedBbox, width, height)
    }
  }

  if (supersample > 1) {
    const down = boxDownsample(elevationData, width, height, supersample, holeFloor)
    if (hole) hole = downsampleMask(hole, width, height, supersample)
    elevationData = down.data
    width = down.width
    height = down.height
  }

  // The two steps above blend across a hole's edge, so a hole cell can come out
  // at, say, -0.14 m. Back to the plain fill: at alpha 254 the browser's
  // premultiply turns the red byte 127 into 128, and -0.14 m into +255.86 m
  // (Rijkswaterstaat's WCS, 2026-12-16). A fill of 0 survives it.
  if (hole && nodata) {
    const out = elevationData as Float32Array | Float64Array
    for (let i = 0; i < out.length; i++) if (hole[i]) out[i] = nodata.fill
  }

  return hole ? { data: elevationData, width, height, hole } : { data: elevationData, width, height }
}
