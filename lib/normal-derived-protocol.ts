// The app's side of the shared elevation core (packages/dem-core,
// @iconem/dem-core): the core itself (decode, the decoded-tile cache, the
// shared fetches, the padded grid, the kernels, the worker pool) lives in the
// package and knows nothing of this app. This file gives it what belongs to
// the app, as hooks:
//  - `loadTile`: any tile address of ours as a bitmap (pmtiles://, the
//    float32dem-bbox:// pseudo-scheme, every scheme of the protocol registry),
//  - `noData`: the mark of the archives we host (lib/hosted-terrain.ts),
//  - `paddedTile`: a WMS read as one GetMap for the tile and its border,
// and keeps the names and signatures the rest of the app and tile-server/
// import (sharedTileCache, fetchDecodedTile(cache, …), …), so they did not
// have to change. The app has ONE core, `appDemCore`; the `cache` argument of
// the functions below is always its cache.
//
// Every derived attribute is re-packed as a Terrarium-encoded pseudo-elevation (see
// NormalDerivedSource's matching encoding="terrarium" in MapSources.tsx) so it drops
// into the existing color-relief layer/ramp machinery unchanged — the paint layer
// never needs to know whether "elevation" means meters, degrees, or a ruggedness
// index. Terrarium's 1/256 (~0.0039) step is used instead of Terrain-RGB's fixed
// 0.1 (what slope-protocol.ts still uses, and what real elevation itself uses) —
// these are curvature/TRI/TPI/roughness/openness/blobness/LRM values, most of which
// are already scaled ×100 or smaller in magnitude, so a 0.1-wide step can eat a
// large fraction of their real dynamic range and show up as visible banding, most
// noticeably on curvature's near-zero (~flat ground) band.
import "./canvas-noise-notice"
import { customScheme, dispatchTile, toBitmap } from "./protocol-registry"
import { isHostedTerrain, isOutsideData } from "./hosted-terrain"
import { PMTiles } from "pmtiles"
import { float32demProtocol, fetchFloat32Raster } from "./float32dem-protocol"
import {
  createDemCore, fetchDecodedTile as coreFetchDecodedTile, fetchPaddedElevationGrid as coreFetchPaddedElevationGrid,
  fetchAncestorGrid as coreFetchAncestorGrid, computeWindowTile, terrariumTile, toTileImage, RAW_BITMAP,
  type DecodedTile, type DecodedTileLoader, type ElevationWindow, type PaddedElevationGrid, type PaddedTileRead,
  type TileImage, type UpstreamEncoding, type AncestorGrid,
} from "@iconem/dem-core"

export type { UpstreamEncoding, DecodedTile, DecodedTileLoader, PaddedElevationGrid, ElevationWindow, AncestorGrid } from "@iconem/dem-core"
export {
  bilinearSamplePadded, bilinearValidPadded, tileRowToLatRad, RAD_TO_DEG, groundResolutionM, tileGroundResolutionM,
  YIELD_EVERY_ROWS, yieldToMainThread, hornGradient,
} from "@iconem/dem-core"

const isOutside = (_r: number, _g: number, b: number) => isOutsideData(b)

/** The app's one core: every mode decodes a tile once, whatever their number. */
export const appDemCore = createDemCore({
  loadTile: (url, signal) => loadTileBitmap(url, signal),
  noData: (url) => (isHostedTerrain(url) ? isOutside : undefined),
  paddedTile: (template, z, x, y, n, halo) => wmsPaddedTile(template, z, x, y, n, halo),
})

/** The decoded tiles of every mode (the core's cache). */
export const sharedTileCache = appDemCore.cache

/** Where decoded tiles come from instead of the core's own fetch, decode
 *  and cache, when set: the tile service (tile-server/dem.mjs) sets it so
 *  that every protocol mode reads the one decoded-tile cache its hillshade,
 *  colour relief and contours read, through its shared fetch. Unset in the
 *  browser. A WMS template then goes tile by tile too (no padded GetMap),
 *  so that the modes share the GetMaps the others made. */
export function setDecodedTileLoader(loader: DecodedTileLoader | null): void {
  appDemCore.decodedTileLoader = loader
}

// Ported from maplibre-gl-js's own `getTileBBox` (the "whoots" WMS-url helper it
// vendors internally to substitute `{bbox-epsg-3857}` for ordinary WMS raster/
// raster-dem Sources) — replicated here because wms-raw's `float32demProtocol` is
// called directly, bypassing maplibre's Source/tile machinery entirely, so nothing
// else performs that substitution for us. Formula: standard Web Mercator tile
// bounds at (x, y, z), XYZ (Google/OSM) scheme.
const MERCATOR_EARTH_RADIUS = 6378137
function tileBBoxEPSG3857(x: number, y: number, z: number): string {
  const size = 1 << z
  const resolution = (2 * Math.PI * MERCATOR_EARTH_RADIUS / 256) / size
  const merc = (px: number) => px * resolution - Math.PI * MERCATOR_EARTH_RADIUS
  const flippedY = size - y - 1
  const minX = merc(x * 256)
  const minY = merc(flippedY * 256)
  const maxX = merc((x + 1) * 256)
  const maxY = merc((flippedY + 1) * 256)
  return `${minX},${minY},${maxX},${maxY}`
}

// COG tiles don't come from a real HTTP endpoint — `cog://` is a maplibre custom
// protocol (see @geomatico/maplibre-cog-protocol, registered via addProtocol in
// TerrainViewer.tsx) that reads GeoTIFF byte ranges directly and renders a
// terrain-rgb-encoded tile in-memory, returned as a ready-to-draw ImageBitmap —
// this is the exact same mechanism the primary elevation/hillshade/hypsometric
// sources use to ingest a COG (see TerrainSources in MapSources.tsx, which also
// registers the per-URL color function this reuses via setColorFunction). Calling
// it directly (instead of only going through maplibre's Source/tile machinery)
// is what lets slope/aspect/TRI/curvature work on COG terrain sources too, not
// just plain terrarium/terrainrgb XYZ tiles.
//
// `float32dem-bbox://` is this file's own pseudo-scheme (not a real maplibre
// protocol) wrapping a wms-raw source's GetMap URL template — since that template
// still has its own unresolved `{bbox-epsg-3857}` placeholder (only ever
// substituted by maplibre itself for ordinary Sources), we substitute it here
// using the tile's own (z, x, y) — encoded as the URL's trailing /{z}/{x}/{y}
// segments by buildWmsRawUpstreamTemplate in MapSources.tsx — before handing the
// resolved GetMap URL to float32demProtocol.
// One PMTiles reader per archive (it caches the directory), for the
// `pmtiles://<archive>/{z}/{x}/{y}` templates the terrainrgb/terrarium
// library entries can carry (e.g. Smart Maps GEL).
const pmtilesReaders = new Map<string, PMTiles>()
async function loadPmtilesBitmap(url: string): Promise<ImageBitmap | null> {
  const m = url.match(/^pmtiles:\/\/(.+)\/(\d+)\/(\d+)\/(\d+)$/)
  if (!m) return null
  const [, archive, z, x, y] = m
  let reader = pmtilesReaders.get(archive)
  if (!reader) { reader = new PMTiles(archive); pmtilesReaders.set(archive, reader) }
  const tile = await reader.getZxy(Number(z), Number(x), Number(y))
  if (!tile?.data) return null
  return createImageBitmap(new Blob([tile.data]), RAW_BITMAP)
}

/** Any upstream tile URL as a bitmap: pmtiles:// and the float32dem-bbox://
 *  pseudo-scheme handled here, every registered scheme through the registry,
 *  the rest fetched. Exported for the contour engine's DEM source over a
 *  measure template (ContoursLayer's registry path). */
export async function loadTileBitmap(url: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  if (url.startsWith("pmtiles://")) return loadPmtilesBitmap(url)
  if (url.startsWith("float32dem-bbox://")) {
    const match = url.match(/^float32dem-bbox:\/\/(.+)\/(\d+)\/(\d+)\/(\d+)$/)
    if (!match) return null
    const [, encodedWmsUrl, zStr, xStr, yStr] = match
    const bbox = tileBBoxEPSG3857(Number(xStr), Number(yStr), Number(zStr))
    const resolvedUrl = decodeURIComponent(encodedWmsUrl).replace("{bbox-epsg-3857}", bbox)
    const result = await float32demProtocol({ url: `float32dem://${resolvedUrl}` }, { signal } as AbortController)
    // float32dem:// hands back a bitmap now (see lib/tile-image.ts), which is
    // exactly what this wants - the round trip through PNG bytes was pure loss
    // on both sides.
    if (result.data instanceof Uint8Array) return createImageBitmap(new Blob([result.data.buffer as ArrayBuffer], { type: "image/png" }), RAW_BITMAP)
    return result.data
  }
  // Every other scheme of ours - cog, lerc, quantized-mesh, vrt, demdiff and
  // whatever is registered next - goes through the protocol registry, so a
  // new protocol or a new consumer cannot miss each other (that happened
  // twice: hillshade fine, every derived mode blank). An unregistered custom
  // scheme throws a message naming the registry instead of the browser's
  // "URL scheme is not supported".
  if (customScheme(url)) return toBitmap(await dispatchTile(url, signal))
  const response = await fetch(url, { signal })
  if (!response.ok) return null
  const blob = await response.blob()
  return createImageBitmap(blob, RAW_BITMAP)
}

/** A tile as metres, through the app's core. `_cache` is the core's cache. */
export function fetchDecodedTile(
  _cache: Map<string, Promise<DecodedTile | null>>,
  url: string,
  encoding: UpstreamEncoding,
  signal: AbortSignal,
): Promise<DecodedTile | null> {
  return coreFetchDecodedTile(appDemCore, url, encoding, signal)
}

/** A computed tile over one of the archives we host (lib/hosted-terrain.ts),
 *  emptied outside the data: RGBA 0, which a raster layer does not draw and a
 *  color-relief one reads as the DEM floor or lower, painted transparent. */
export async function clipToHostedData<T extends { data: Uint8Array | ImageBitmap }>(url: string, result: T, signal: AbortSignal): Promise<T> {
  const m = /\/([^/]*%2Fhosted-terrain%2F[^/]*)\/(?:.*\/)?(\d+)\/(\d+)\/(\d+)(?:\?|$)/i.exec(url)
  if (!m || !(result.data instanceof ImageBitmap)) return result
  const [, template, z, x, y] = m
  const dem = await fetchDecodedTile(sharedTileCache, decodeURIComponent(template).replace("{z}", z).replace("{x}", x).replace("{y}", y), "terrarium", signal)
  if (!dem?.valid) return result
  const { width, height } = result.data
  const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(result.data, 0, 0)
  const image = ctx.getImageData(0, 0, width, height)
  const pixels = new Uint32Array(image.data.buffer)
  for (let j = 0, p = 0; j < height; j++) {
    const row = Math.floor((j * dem.height) / height) * dem.width
    for (let i = 0; i < width; i++, p++) if (!dem.valid[row + Math.floor((i * dem.width) / width)]) pixels[p] = 0
  }
  return { ...result, data: await toTileImage(image.data as Uint8ClampedArray<ArrayBuffer>, width, height) }
}

const WMS_MAX_GETMAP_PX = 2048

/** The core's "source's own border" hook: a WMS answers any bbox at any
 *  size, so the tile and its halo come in ONE GetMap, the tile's bbox grown
 *  by `halo` pixels a side. Away from the world's edge only (a bbox outside
 *  the CRS extent is an error, not a hole), and up to a size any WMS will
 *  serve. The floats come straight from the GeoTIFF, no Terrarium round
 *  trip; the hole mask becomes the grid's validity. */
function wmsPaddedTile(upstreamTemplate: string, z: number, x: number, y: number, n: number, halo: number): PaddedTileRead | null {
  if (!upstreamTemplate.startsWith("float32dem-bbox://") || n + 2 * halo > WMS_MAX_GETMAP_PX) return null
  const worldSize = 1 << z
  if (!(x > 0 && x < worldSize - 1 && y > 0 && y < worldSize - 1)) return null
  const match = upstreamTemplate.match(/^float32dem-bbox:\/\/(.+)\/\{z\}\/\{x\}\/\{y\}$/)
  if (!match) return null
  const stride = n + 2 * halo
  // The tile's bbox, then `halo` of its own pixels added on every side.
  const size = 1 << z
  const resolution = (2 * Math.PI * MERCATOR_EARTH_RADIUS / 256) / size
  const merc = (px: number) => px * resolution - Math.PI * MERCATOR_EARTH_RADIUS
  const pixel = (256 * resolution) / n
  const flippedY = size - y - 1
  const bbox = [merc(x * 256) - halo * pixel, merc(flippedY * 256) - halo * pixel, merc((x + 1) * 256) + halo * pixel, merc((flippedY + 1) * 256) + halo * pixel].join(",")
  const url = decodeURIComponent(match[1]).replace("{bbox-epsg-3857}", bbox)
    .replace(/([?&]WIDTH=)\d+/i, `$1${stride}`).replace(/([?&]HEIGHT=)\d+/i, `$1${stride}`)
  const read = (signal: AbortSignal): Promise<DecodedTile | null> => (async (): Promise<DecodedTile | null> => {
    const r = await fetchFloat32Raster(`float32dem://${url}`, signal)
    let data: Float32Array, valid: Uint8Array | undefined
    if (r.width === stride && r.height === stride) {
      data = r.data instanceof Float32Array ? r.data : Float32Array.from(r.data as ArrayLike<number>)
      if (r.hole) { valid = new Uint8Array(stride * stride); for (let i = 0; i < valid.length; i++) valid[i] = r.hole[i] ? 0 : 1 }
    } else {
      // A server that answered at another size: nearest-resample onto the grid.
      data = new Float32Array(stride * stride)
      if (r.hole) valid = new Uint8Array(stride * stride)
      for (let row = 0; row < stride; row++) {
        const sr = Math.min(r.height - 1, Math.floor(((row + 0.5) * r.height) / stride))
        for (let col = 0; col < stride; col++) {
          const sc = Math.min(r.width - 1, Math.floor(((col + 0.5) * r.width) / stride))
          data[row * stride + col] = r.data[sr * r.width + sc]
          if (valid) valid[row * stride + col] = r.hole![sr * r.width + sc] ? 0 : 1
        }
      }
    }
    return valid ? { data, width: stride, height: stride, valid } : { data, width: stride, height: stride }
  })()
  return { key: url, read }
}

/** A tile and its border of `halo` pixels (the core's fetchPaddedElevationGrid:
 *  see it for where the border comes from), through the app's core. */
export function fetchPaddedElevationGrid(
  _cache: Map<string, Promise<DecodedTile | null>>,
  upstreamTemplate: string,
  encoding: UpstreamEncoding,
  z: number,
  x: number,
  y: number,
  n: number,
  abortSignal: AbortSignal,
  halo = 1,
  fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null>,
): Promise<PaddedElevationGrid> {
  return coreFetchPaddedElevationGrid(appDemCore, upstreamTemplate, encoding, z, x, y, n, abortSignal, halo, fetchTile)
}

/** The ancestor `levels` zooms above a tile, padded by one pixel: the coarse
 *  level the local relief model, local dominance and the fast sky view read
 *  (the core's fetchAncestorGrid), through the app's core. */
export function fetchAncestorGrid(
  upstreamTemplate: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number, levels: number, signal: AbortSignal,
  fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null>,
): Promise<AncestorGrid> {
  return coreFetchAncestorGrid(appDemCore, upstreamTemplate, encoding, z, x, y, n, levels, signal, fetchTile)
}

export interface RunNormalDerivedProtocolParams {
  url: string
  urlRegex: RegExp
  abortController: AbortController
  cache: Map<string, Promise<DecodedTile | null>>
  computeValue: (window: ElevationWindow) => number
}

/** Parses a `{proto}://{encoding}/{tileSize}/{encodedTemplate}/{z}/{x}/{y}` URL (the
 *  same scheme buildSlopeProtocolUrl uses), fetches the center tile + 8 neighbors,
 *  and calls `computeValue` once per output pixel (the core's computeWindowTile). */
export async function runNormalDerivedProtocol(
  params: RunNormalDerivedProtocolParams,
): Promise<{ data: TileImage; values: Float64Array }> {
  const { url, urlRegex, abortController, computeValue } = params
  const match = url.match(urlRegex)
  if (!match) throw new Error(`Invalid normal-derived protocol URL: ${url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)

  const values = await computeWindowTile(appDemCore, upstreamTemplate, encoding, z, x, y, n, abortController.signal, computeValue)

  // `values` rides along unencoded: the map reads only `data`, while the tile
  // service's values endpoints (tile-server/direct.mjs) read these, so they
  // are neither clamped to Terrarium's ±32768 nor rounded to its 1/256 step.
  return { data: await toTileImage(terrariumTile(values), n, n), values }
}

export function buildProtocolUrl(
  scheme: string,
  upstreamTileTemplate: string,
  encoding: UpstreamEncoding,
  tileSize: number,
): string {
  return `${scheme}://${encoding}/${tileSize}/${encodeURIComponent(upstreamTileTemplate)}/{z}/{x}/{y}`
}

// Plain template-literal interpolation of a number (`${n}`) uses
// Number.prototype.toString(), which switches to exponential notation
// ("8.5e-7") for magnitudes below 1e-6 — e.g. a light-altitude value that
// rounds to just above zero via the on-map XY pad's trig. A protocol URL's
// own regex (e.g. PHONG_URL_RE) only ever expects plain decimal digits, so an
// exponential value fails to match and the whole tile request throws
// "Invalid protocol URL" instead of silently treating it as ~0. Fixed
// decimal notation has no such cutover, so this is always safe for URL params.
export function formatUrlNumber(n: number): string {
  return n.toFixed(6)
}
