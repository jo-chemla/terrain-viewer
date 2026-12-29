// Client-side Local Relief Model (LRM) tile computation, registered as the `lrm://`
// maplibre custom protocol. Unlike every other mode in this family (slope, aspect,
// TRI, curvature, TPI, roughness — see lib/normal-derived-protocol.ts), LRM isn't a
// per-pixel function of one 3x3 same-zoom window: it's raw elevation minus a
// low-pass "regional trend" surface, which normally means averaging over a much
// wider neighborhood (tens of pixels) than a 3x3 kernel — expensive if done as a
// literal box/Gaussian blur over same-zoom tiles.
//
// Instead this exploits the tile pyramid itself: an ancestor tile `k` zoom levels up
// is already a downsampled, low-pass version of the same ground area at 2^k× coarser
// resolution — for free, since the tile server (or a COG's baked-in overview level)
// already did that averaging. So LRM here is just:
//   LRM = fineElevation(this tile, native zoom) − bilinear(ancestor tile, k levels up)
// The bilinear step (via bilinearSamplePadded) is what avoids the hard "boxy" edges
// a naive nearest-neighbor pyramid upsample would leave at ancestor-pixel boundaries.
// It needs the ancestor's own 3x3-neighbor-stitched grid (fetchPaddedElevationGrid)
// so sampling near this tile's edges still has real neighbor data to interpolate
// against, not a clamped repeat of the ancestor tile's own edge.
//
// Bonus: the ancestor tile is shared (via the same decoded-tile cache every other
// mode uses) across every one of the up-to-4^k fine-resolution sibling tiles that
// fall within its footprint — so panning around within one ancestor's coverage only
// pays for the coarse fetch once, unlike a same-zoom box blur which can't share any
// work between neighboring output tiles.

import { pixelView, writeTerrariumPx } from "./elevation-encoding"
import {
  appDemCore, sharedTileCache, fetchDecodedTile,
  buildProtocolUrl, type UpstreamEncoding, type DecodedTile,
} from "./normal-derived-protocol"
import { toTileImage, type TileImage } from "./tile-image"
import { radiusToLevels } from "@iconem/dem-core"
import { localReliefValues, metricLocalReliefTile } from "@iconem/maplibre-dem-modes/relief"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"

export { radiusToLevels }

// The metric model (lrmMethod=gaussian): radii in metres and their weights
// in place of the pyramid level, as `?g=8,18,35&w=0.45,0.35,0.2`.
const LRM_METRIC_URL_RE = /^lrm:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?g=([\d.,]+)&w=([\d.,]+)$/

/** The metric local relief model's settings: radii in metres and weights. */
export interface LrmMetric { scalesM: number[]; weights: number[] }
export const LRM_METRIC_DEFAULT_SCALES = "8,18,35"
export const LRM_METRIC_DEFAULT_WEIGHTS = "0.45,0.35,0.2"
/** Radii a scale may take, in metres. */
export const LRM_METRIC_MIN_M = 0.5, LRM_METRIC_MAX_M = 500

/** A list of numbers as text ("8,18,35"); what does not parse is left out,
 *  an empty part too (Number("") is 0: an empty list of weights read as one
 *  weight of 0 and silenced the first scale, until 2026-12-25). */
export function parseNumberList(text: string | null | undefined): number[] {
  return String(text ?? "").split(",").map((v) => v.trim()).filter((v) => v !== "").map(Number).filter((v) => Number.isFinite(v))
}

/** The metric settings of a view's state, or undefined when its local
 *  relief model is the pyramid one. Up to six scales, each between 0.5 and
 *  500 m; a missing or negative weight is 1. */
export function lrmMetricOf(state: { lrmMethod?: string | null; lrmScalesM?: string | null; lrmScaleWeights?: string | null }): LrmMetric | undefined {
  if (state.lrmMethod !== "gaussian") return undefined
  let scalesM = parseNumberList(state.lrmScalesM).filter((v) => v > 0).slice(0, 6).map((v) => Math.min(LRM_METRIC_MAX_M, Math.max(LRM_METRIC_MIN_M, v)))
  if (!scalesM.length) scalesM = parseNumberList(LRM_METRIC_DEFAULT_SCALES)
  const given = parseNumberList(state.lrmScaleWeights)
  const weights = scalesM.map((_, i) => (given[i] !== undefined && given[i] >= 0 ? given[i] : 1))
  return { scalesM, weights: weights.some((w) => w > 0) ? weights : scalesM.map(() => 1) }
}

// The end, `&compute=webgl2`, `webgpu` or `auto`, is the beta GPU path
// (lib/relief-compute.ts), for the pyramid model only: the metric model is a
// box mean by running sums, which stays in the workers.
const LRM_URL_RE = new RegExp(String.raw`^lrm:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?k=(\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

// A WMS-raw ("float32dem-bbox://") upstream has no real pre-built overview
// pyramid the way TMS/COG do — each tile is generated on the fly by asking
// the server's GetMap endpoint for whatever bbox+pixel-size is requested.
// For the FINE tile that's a small bbox at native resolution, but for the
// ANCESTOR (k levels up) the bbox is scale× larger per side while this app
// still asked for the SAME n×n pixels — forcing the server to downsample
// scale²× worth of data on its own, by whatever method it defaults to
// (often nearest-neighbor for a WMS GetMap with no explicit INTERPOLATION
// param). That server-side resampling — not this file's own bilinear math —
// is what produces the hard block edges seen on IGN's LidarHD WMS at large
// radii (confirmed absent on Mapterhorn, a real COG/XYZ overview pyramid, at
// the same radius). The fix: ask the WMS for a properly SMALLER image
// (honestly matching how much detail a scale×-coarser area needs) and do
// the upsampling ourselves via bilinear — the same interpolation TMS/COG
// ancestors already get from their own pre-filtered overview levels.
const FLOAT32DEM_BBOX_TEMPLATE_RE = /^float32dem-bbox:\/\/(.+)\/\{z\}\/\{x\}\/\{y\}$/

function rewriteWmsRequestSize(upstreamTemplate: string, size: number): string {
  const match = upstreamTemplate.match(FLOAT32DEM_BBOX_TEMPLATE_RE)
  if (!match) return upstreamTemplate
  const decodedWmsUrl = decodeURIComponent(match[1])
    .replace(/([?&])WIDTH=\d+/i, `$1WIDTH=${size}`)
    .replace(/([?&])HEIGHT=\d+/i, `$1HEIGHT=${size}`)
  return `float32dem-bbox://${encodeURIComponent(decodedWmsUrl)}/{z}/{x}/{y}`
}

/** Bilinear-resizes a decoded tile to targetSize×targetSize — a no-op if
 *  it's already that size (every non-WMS-raw ancestor, and any WMS-raw one
 *  small enough that rewriteWmsRequestSize's clamp left it at full size). */
function upsampleDecodedTile(tile: DecodedTile, targetSize: number): DecodedTile {
  if (tile.width === targetSize && tile.height === targetSize) return tile
  const out = new Float32Array(targetSize * targetSize)
  const scaleX = tile.width / targetSize
  const scaleY = tile.height / targetSize
  for (let ty = 0; ty < targetSize; ty++) {
    const fy = Math.min(tile.height - 1, Math.max(0, (ty + 0.5) * scaleY - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(tile.height - 1, y0 + 1)
    const wy = fy - y0
    for (let tx = 0; tx < targetSize; tx++) {
      const fx = Math.min(tile.width - 1, Math.max(0, (tx + 0.5) * scaleX - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(tile.width - 1, x0 + 1)
      const wx = fx - x0
      const v00 = tile.data[y0 * tile.width + x0]
      const v10 = tile.data[y0 * tile.width + x1]
      const v01 = tile.data[y1 * tile.width + x0]
      const v11 = tile.data[y1 * tile.width + x1]
      out[ty * targetSize + tx] = v00 * (1 - wx) * (1 - wy) + v10 * wx * (1 - wy) + v01 * (1 - wx) * wy + v11 * wx * wy
    }
  }
  return { data: out, width: targetSize, height: targetSize }
}

// `radiusPx` is the user-facing "Smoothing Radius" control (roughly, how many native
// pixels wide the low-pass regional trend should span) — converted here to `k`
// (pyramid levels to go up) since that's what actually determines which ancestor
// tile gets fetched. Clamped to [1, 6]: k=1 is barely more than a 3x3 blur, k=6
// (~64px radius) is already a broad regional trend for a 256px tile.

export function buildLrmProtocolUrl(
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, radiusPx = 16, metric?: LrmMetric,
): string {
  if (metric) return `${buildProtocolUrl("lrm", upstreamTileTemplate, encoding, tileSize)}?g=${metric.scalesM.join(",")}&w=${metric.weights.join(",")}`
  return `${buildProtocolUrl("lrm", upstreamTileTemplate, encoding, tileSize)}?k=${radiusToLevels(radiusPx)}${reliefComputeQuery("&")}`
}

export async function lrmProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const metric = params.url.match(LRM_METRIC_URL_RE)
  if (metric) {
    const n = parseInt(metric[2], 10)
    const pixels = await metricLocalReliefTile(
      { core: appDemCore, tiles: decodeURIComponent(metric[3]), encoding: metric[1] as UpstreamEncoding, tileSize: n },
      parseInt(metric[4], 10), parseInt(metric[5], 10), parseInt(metric[6], 10),
      { scalesM: parseNumberList(metric[7]), weights: parseNumberList(metric[8]) }, abortController.signal,
    )
    return { data: await toTileImage(pixels, n, n) }
  }
  const match = params.url.match(LRM_URL_RE)
  if (!match) throw new Error(`Invalid LRM protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, kStr, computeRaw] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)
  const k = parseInt(kStr, 10)
  const signal = abortController.signal

  // For a WMS-raw upstream, request the ancestor at a genuinely smaller
  // pixel size (honestly matching how much detail a `scale`×-coarser area
  // needs) instead of asking for n×n and trusting the server's own
  // downsampling — see this file's header comment. ×4 oversampling gives
  // bilinear some real neighboring detail to work with rather than the bare
  // theoretical minimum; the 32px floor avoids a degenerate request at very
  // large radii; the n ceiling means a barely-coarser ancestor (small scale)
  // just requests full size as before (upsampleDecodedTile no-ops on it).
  const ancestorOf = (scale: number) => {
    const ancestorRequestSize = Math.max(32, Math.min(n, Math.round((n / scale) * 4)))
    const rewrittenAncestorTemplate = rewriteWmsRequestSize(upstreamTemplate, ancestorRequestSize)
    const ancestorFetchTile = rewrittenAncestorTemplate === upstreamTemplate
      ? undefined
      : async (url: string, tileSignal: AbortSignal) => {
          const tile = await fetchDecodedTile(sharedTileCache, url, encoding, tileSignal)
          return tile ? upsampleDecodedTile(tile, n) : null
        }

    return rewrittenAncestorTemplate === upstreamTemplate ? undefined : { tiles: rewrittenAncestorTemplate, fetchTile: ancestorFetchTile }
  }

  // The tile minus its ancestor `k` zooms up, read back with a bilinear blend
  // recentred by half an ancestor pixel (without it every sample is shifted
  // toward the south-east, which on steep ground reads as relief): the local
  // relief kernel of @iconem/dem-core, through localReliefValues.
  const values = await localReliefValues(
    { core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y,
    { levels: k, ancestor: ancestorOf, compute: reliefComputeOf(computeRaw) }, signal,
  )

  const outData = new Uint8ClampedArray(n * n * 4)
  const out32 = pixelView(outData)
  for (let p = 0; p < n * n; p++) writeTerrariumPx(outData, out32, p, values[p])

  return { data: await toTileImage(outData, n, n) }
}

/** `fetchTileBlob` override for lib/tile-mosaic.ts's `fetchTileMosaic` — calls
 *  `lrmProtocol` directly as a plain function instead of a `fetch()`, since an
 *  `lrm://` URL isn't fetchable outside maplibre's own request pipeline (see
 *  fetchTileMosaic's own `fetchTileBlob` option header). Used by the client-
 *  side LRM point/path sampling in lib/elevation-query.ts. */
export async function lrmFetchTileBlob(url: string, signal?: AbortSignal): Promise<Blob | ImageBitmap> {
  const controller = new AbortController()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener("abort", () => controller.abort())
  }
  const { data } = await lrmProtocol({ url }, controller)
  // lrmProtocol returns a bitmap wherever createImageBitmap exists (lib/tile-
  // image.ts): wrapping that in a Blob gave "[object ImageBitmap]" as text, an
  // undecodable tile, so LRM point and path sampling read nothing.
  return data instanceof Uint8Array ? new Blob([data as BlobPart], { type: "image/png" }) : data
}
