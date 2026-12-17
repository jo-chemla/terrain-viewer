import { customScheme, dispatchTile, toBitmap } from "./protocol-registry"
import { terrariumTile } from "./elevation-encoding"
import { isHostedTerrain, isOutsideData } from "./hosted-terrain"
import { PMTiles } from "pmtiles"
import { float32demProtocol, fetchFloat32Raster } from "./float32dem-protocol"
import { toTileImage, type TileImage } from "./tile-image"

// Shared scaffolding behind the `aspect://`, `tri://` and `curvature://` maplibre
// custom protocols — the same tile-fetch/neighbor-stitch/re-encode pipeline
// lib/slope-protocol.ts already implements, factored out so those three (which only
// differ in the per-pixel formula applied to the 3x3 elevation window) don't each
// duplicate ~200 lines of identical plumbing. slope-protocol.ts itself is left
// untouched — it predates this file and is proven in production, not worth the
// regression risk of migrating it onto a shared abstraction after the fact.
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

export type UpstreamEncoding = "terrarium" | "mapbox"

/** `valid` is only present when the tile had transparent pixels (titiler
 *  writes nodata as alpha 0) or the mark of lib/hosted-terrain.ts: 1 where the sample is real, 0 where it is not.
 *  The elevation array itself is left as decoded, so the neighbourhood
 *  kernels keep their edge-replication behaviour; consumers that must not
 *  mix nodata into arithmetic (lib/demdiff-protocol.ts) check the mask. */
export type DecodedTile = { data: Float32Array; width: number; height: number; valid?: Uint8Array }

// -------------------------
// Decoded-tile LRU cache — shared by every normal-derived protocol (slope, aspect,
// TRI, curvature), since with more than one active at once they're all decoding
// the exact same upstream tiles (same terrain source, same z/x/y neighborhoods).
// One cache means the expensive part (fetch + RGBA-to-elevation decode) happens
// once per tile regardless of how many derived layers are turned on — only the
// cheap per-pixel kernel math (Horn gradient, Laplacian, etc.) repeats per mode.
// -------------------------

const TILE_CACHE_MAX = 400

function createTileCache() {
  return new Map<string, Promise<DecodedTile | null>>()
}

/** Single instance shared across slope/aspect/tri/curvature-protocol.ts. */
export const sharedTileCache = createTileCache()

/** Where decoded tiles come from instead of this file's own fetch, decode
 *  and cache, when set: the tile service (tile-server/dem.mjs) sets it so
 *  that every protocol mode reads the one decoded-tile cache its hillshade,
 *  colour relief and contours read, through its shared fetch. Unset in the
 *  browser. A WMS template then goes tile by tile too (no padded GetMap),
 *  so that the modes share the GetMaps the others made. */
export type DecodedTileLoader = (url: string, encoding: UpstreamEncoding, signal: AbortSignal) => Promise<DecodedTile | null>
let decodedTileLoader: DecodedTileLoader | null = null
export function setDecodedTileLoader(loader: DecodedTileLoader | null): void {
  decodedTileLoader = loader
}

function cacheGet(cache: Map<string, Promise<DecodedTile | null>>, key: string) {
  const value = cache.get(key)
  if (value) {
    cache.delete(key)
    cache.set(key, value)
  }
  return value
}

function cacheSet(cache: Map<string, Promise<DecodedTile | null>>, key: string, value: Promise<DecodedTile | null>) {
  if (cache.size >= TILE_CACHE_MAX) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) cache.delete(oldestKey)
  }
  cache.set(key, value)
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
  return createImageBitmap(new Blob([tile.data]))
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
    if (result.data instanceof Uint8Array) return createImageBitmap(new Blob([result.data.buffer as ArrayBuffer], { type: "image/png" }))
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
  return createImageBitmap(blob)
}

export async function fetchDecodedTile(
  cache: Map<string, Promise<DecodedTile | null>>,
  url: string,
  encoding: UpstreamEncoding,
  signal: AbortSignal,
): Promise<DecodedTile | null> {
  if (decodedTileLoader) return decodedTileLoader(url, encoding, signal)
  const cached = cacheGet(cache, url)
  if (cached) {
    joinSharedFetch(cached, signal)
    return cached
  }

  // The fetch is shared by every tile that needs this one (as its own tile or
  // as a neighbour of its halo), so it runs on its own controller, cancelled
  // only once every waiting tile has been cancelled. It used to run on the
  // first requester's signal: panning cancelled that tile, the shared fetch
  // resolved null, and the still-visible tiles awaiting it built their halo
  // from their own edge pixels, a seam as wide as the halo (8 to 32 px in
  // Openness) that the result cache then kept (2026-11-17).
  const controller = new AbortController()
  const fetchSignal = controller.signal
  const decode = async (): Promise<DecodedTile | null> => {
    const bitmap = await loadTileBitmap(url, fetchSignal)
    if (!bitmap) return null
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    // willReadFrequently keeps the canvas in memory: the pixels are read
    // straight back, and a GPU-backed canvas would upload then download them
    // (4 ms against 2 ms per 512 px tile, 2026-11-17).
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!
    ctx.drawImage(bitmap, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)

    const elevations = new Float32Array(width * height)
    let valid: Uint8Array | undefined
    const terrarium = encoding === "terrarium"
    const hosted = isHostedTerrain(url)
    for (let i = 0, j = 0; i < width * height; i++, j += 4) {
      const r = data[j], g = data[j + 1], b = data[j + 2]
      elevations[i] = terrarium
        ? (r * 256 + g + b / 256) - 32768
        : -10000 + (r * 256 * 256 + g * 256 + b) * 0.1
      if (data[j + 3] < 255 || (hosted && isOutsideData(b))) {
        if (!valid) valid = new Uint8Array(width * height).fill(1)
        valid[i] = 0
      }
    }
    return valid ? { data: elevations, width, height, valid } : { data: elevations, width, height }
  }

  const promise = (async (): Promise<DecodedTile | null> => {
    try {
      return await decode()
    } catch {
      // A tile fetch/decode failure is often transient — a rate-limited WMS
      // endpoint (some, like IGN's, cap at 1 req/sec while the Horn kernel fires 9
      // concurrent neighbor requests per output tile) or a momentary COG
      // byte-range read blip. One short-delayed retry clears most of these
      // without letting a single bad tile block the whole neighborhood — the
      // caller (runNormalDerivedProtocol) still falls back gracefully to
      // neighboring/center data if this second attempt also fails.
      if (fetchSignal.aborted) return null
      await new Promise((resolve) => setTimeout(resolve, 400))
      if (fetchSignal.aborted) return null
      try {
        return await decode()
      } catch {
        return null
      }
    }
  })()

  sharedFetches.set(promise, { controller, waiters: 0 })
  joinSharedFetch(promise, signal)
  cacheSet(cache, url, promise)
  promise.then((result) => { if (!result) cache.delete(url) })
  return promise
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

/** Waiting tiles per shared decoded-tile fetch (see fetchDecodedTile). */
const sharedFetches = new WeakMap<Promise<DecodedTile | null>, { controller: AbortController; waiters: number }>()

function joinSharedFetch(promise: Promise<DecodedTile | null>, signal: AbortSignal): void {
  const shared = sharedFetches.get(promise)
  if (!shared) return
  if (signal.aborted) {
    if (shared.waiters === 0) shared.controller.abort()
    return
  }
  shared.waiters++
  signal.addEventListener("abort", () => {
    shared.waiters--
    if (shared.waiters <= 0) shared.controller.abort()
  }, { once: true })
}

// -------------------------
// Tile math helpers
// -------------------------

function wrapTileX(x: number, z: number): number {
  const size = 1 << z
  return ((x % size) + size) % size
}

export function tileRowToLatRad(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / (1 << z)
  return Math.atan(Math.sinh(n))
}

const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137
export const RAD_TO_DEG = 180 / Math.PI

/** Web Mercator meters-per-pixel at a given latitude/zoom — same formula the
 *  protocols use internally, exposed for UI display (e.g. showing a px-based
 *  radius/window control's real-world size at the viewport center). */
export function groundResolutionM(latDeg: number, zoom: number, tileSize = 256): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos(latDeg / RAD_TO_DEG)) / (tileSize * Math.pow(2, zoom))
}

// -------------------------
// Shared 3x3 window passed to each protocol's compute function
// -------------------------

export interface ElevationWindow {
  /** Indexed 0 1 2 / 3 4 5 / 6 7 8, matching GDAL's convention — a4 is the center pixel. */
  a0: number; a1: number; a2: number
  a3: number; a4: number; a5: number
  a6: number; a7: number; a8: number
  /** 1 / (ground resolution in meters, Mercator-corrected) — multiply a raw elevation
   *  difference by this to get "per meter of ground distance". */
  invEwresXscale: number
  invNsresYscale: number
  /** Ground resolution in meters (Mercator-corrected) — the reciprocal of the above,
   *  handed over pre-computed for formulas (e.g. curvature) that want distance
   *  rather than inverse-distance. */
  groundResolutionM: number
}

export interface PaddedElevationGrid {
  /** (n+2*halo)x(n+2*halo) elevation grid: the tile's own n x n pixels plus a
   *  halo-pixel border sampled from its 8 same-zoom neighbors (edge/world-boundary
   *  pixels repeat the nearest neighbor's edge — see sampleElevation's row/col
   *  clamp below). No extra tile fetches are needed for halo > 1 since each
   *  same-zoom neighbor is already fetched in full — a wider halo just reads
   *  further into data that's already resolved. */
  padded: Float32Array
  stride: number
  centerTile: DecodedTile
  /** Same layout as `padded`: 1 where the sample is real data, 0 on a
   *  nodata pixel (a VRT or COG hole, a difference's missing operand).
   *  Only present when one of the nine tiles had a hole; absent means all
   *  valid. Holes decode as elevation 0, so any kernel that spans one sees
   *  a cliff to sea level - detectors check this mask before trusting a
   *  value (lib/tells-protocol.ts). */
  paddedValid?: Uint8Array
}

const WMS_MAX_GETMAP_PX = 2048

/** The tile and its halo as one WMS GetMap (see fetchPaddedElevationGrid).
 *  The floats come straight from the GeoTIFF, no Terrarium round trip; the
 *  hole mask becomes the grid's validity. Cached in the same decoded-tile
 *  cache under the GetMap URL, so the modes sharing a tile share the read. */
async function fetchWmsPaddedGrid(
  cache: Map<string, Promise<DecodedTile | null>>,
  upstreamTemplate: string,
  z: number, x: number, y: number, n: number, halo: number,
  signal: AbortSignal,
): Promise<PaddedElevationGrid | null> {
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
  const cached = cacheGet(cache, url)
  const read = (): Promise<DecodedTile | null> => (async (): Promise<DecodedTile | null> => {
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
  // A read runs on its first requester's signal. When that one is cancelled
  // (a pan, a source whose tiles were reloaded) the read fails, and its
  // rejection used to stay in the cache: every later request for the tile
  // failed at once, for good ("signal is aborted", 0 ms; IGN LiDAR HD under
  // the River REM drew no tile at all, 2026-11-26). A failed read leaves the
  // cache, and a requester that was not itself cancelled reads again.
  const keep = (promise: Promise<DecodedTile | null>) => {
    cacheSet(cache, url, promise)
    promise.catch(() => { if (cache.get(url) === promise) cache.delete(url) })
    return promise
  }
  let tile: DecodedTile | null
  try {
    tile = await (cached ?? keep(read()))
  } catch (error) {
    if (!cached || signal.aborted) throw error
    tile = await keep(read())
  }
  if (!tile) return null
  // The centre tile, cut out of the grid, for callers that read it.
  const center = new Float32Array(n * n)
  const centerValid = tile.valid ? new Uint8Array(n * n) : undefined
  for (let row = 0; row < n; row++) {
    center.set(tile.data.subarray((row + halo) * stride + halo, (row + halo) * stride + halo + n), row * n)
    if (centerValid) centerValid.set(tile.valid!.subarray((row + halo) * stride + halo, (row + halo) * stride + halo + n), row * n)
  }
  const centerTile: DecodedTile = centerValid ? { data: center, width: n, height: n, valid: centerValid } : { data: center, width: n, height: n }
  return tile.valid ? { padded: tile.data, stride, centerTile, paddedValid: tile.valid } : { padded: tile.data, stride, centerTile }
}

/** Fetches a tile's 8 same-zoom neighbors (via the shared decoded-tile cache) and
 *  stitches all 9 into one padded elevation grid — the piece every normal-derived
 *  protocol (slope/aspect/TRI/curvature/TPI/roughness/blobness) needs at the tile's
 *  own zoom, and LRM (lib/lrm-protocol.ts) additionally needs one level further, at
 *  a lower zoom to fetch its already-downsampled ancestor tile as the low-pass
 *  component. `halo` defaults to 1 (a 3x3 window, what every mode except blobness
 *  uses) — blobness-protocol.ts passes 2 for the wider 5x5 window its structure
 *  tensor needs (a 3x3 grid of Horn gradients, each itself needing a 3x3 neighborhood). */
const fittedTiles = new WeakMap<DecodedTile, DecodedTile>()
/** A decoded tile whose side is a whole multiple of the size the caller
 *  works at, averaged down to that size (holes left out of the averages);
 *  any other tile as it is. Kept per tile: nine grids share each one. */
function fitTileToSize(t: DecodedTile, n: number): DecodedTile {
  if (t.width === n || t.width !== t.height || t.width < n || t.width % n !== 0) return t
  const hit = fittedTiles.get(t)
  if (hit && hit.width === n) return hit
  const k = t.width / n
  const data = new Float32Array(n * n)
  const valid = t.valid ? new Uint8Array(n * n) : undefined
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let sum = 0, cnt = 0
      for (let dj = 0; dj < k; dj++) {
        const row = (j * k + dj) * t.width + i * k
        for (let di = 0; di < k; di++) {
          if (t.valid && !t.valid[row + di]) continue
          sum += t.data[row + di]; cnt++
        }
      }
      data[j * n + i] = cnt ? sum / cnt : t.data[j * k * t.width + i * k]
      if (valid) valid[j * n + i] = cnt ? 1 : 0
    }
  }
  const out = { ...t, data, width: n, height: n, valid } as DecodedTile
  fittedTiles.set(t, out)
  return out
}

export async function fetchPaddedElevationGrid(
  cache: Map<string, Promise<DecodedTile | null>>,
  upstreamTemplate: string,
  encoding: UpstreamEncoding,
  z: number,
  x: number,
  y: number,
  n: number,
  abortSignal: AbortSignal,
  halo = 1,
  /** Overrides how each of the 9 same-zoom tiles (center + neighbors) is
   *  fetched+decoded — defaults to the normal cached fetchDecodedTile call.
   *  Used by LRM's ancestor fetch (lib/lrm-protocol.ts) to request a WMS-raw
   *  ancestor at a reduced pixel size and bilinear-upsample the result back
   *  to n×n itself, instead of trusting the upstream WMS server's own
   *  (often nearest-neighbor) downsampling for a large zoom-level jump — see
   *  that file for the full reasoning. Every other caller/upstream type
   *  leaves this at its default. */
  fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null>,
): Promise<PaddedElevationGrid> {
  const worldSize = 1 << z

  // A WMS answers any bbox at any size, so the tile and its halo come in ONE
  // GetMap, the tile's bbox grown by `halo` pixels a side, instead of the
  // tile plus its eight neighbours (nine requests, eight of them for a one
  // pixel border). On IGN LiDAR HD a 2 x 2 view of slope went from 16
  // GetMaps to 4. Only for the plain fetch (LRM's ancestor rewrite passes
  // its own), away from the world's edge (a bbox outside the CRS extent is
  // an error, not a hole), and up to a size any WMS will serve.
  if (!fetchTile && !decodedTileLoader && upstreamTemplate.startsWith("float32dem-bbox://") && n + 2 * halo <= WMS_MAX_GETMAP_PX &&
      x > 0 && x < worldSize - 1 && y > 0 && y < worldSize - 1) {
    const grid = await fetchWmsPaddedGrid(cache, upstreamTemplate, z, x, y, n, halo, abortSignal)
    if (grid) return grid
  }
  const fetchOne = fetchTile ?? ((url: string, signal: AbortSignal) => fetchDecodedTile(cache, url, encoding, signal))

  const upstreamUrl = (tx: number, ty: number) =>
    upstreamTemplate.replace("{z}", String(z)).replace("{x}", String(tx)).replace("{y}", String(ty))

  // Rings of same-zoom neighbours: one for a halo up to a tile, two up to two
  // tiles (Hard Shadows' long radii: 25 tiles, the view's border one ring
  // wider, every tile cached and shared by its neighbours).
  const rings = Math.max(1, Math.ceil(halo / n))
  const tilePromises = new Map<string, Promise<DecodedTile | null>>()
  for (let tdy = -rings; tdy <= rings; tdy++) {
    const ty = y + tdy
    if (ty < 0 || ty >= worldSize) continue
    for (let tdx = -rings; tdx <= rings; tdx++) {
      const tx = wrapTileX(x + tdx, z)
      tilePromises.set(`${tdx},${tdy}`, fetchOne(upstreamUrl(tx, ty), abortSignal))
    }
  }

  const resolved = new Map<string, DecodedTile | null>()
  await Promise.all(
    Array.from(tilePromises.entries()).map(async ([key, promise]) => {
      resolved.set(key, await promise)
    }),
  )

  // A cancelled request may have cancelled the shared neighbour fetches it was
  // the last to wait on: its halo could hold edge-clamped stand-ins, so it must
  // never produce a result (a result cache would keep the seam).
  if (abortSignal.aborted) throw new DOMException("Aborted", "AbortError")
  // A source declared 256 that serves 512 px tiles (Open Waters Seascape, the
  // Spanish IDEE Terrain-RGB, Re:Earth): the grid below copies n columns, so
  // it took the top-left quarter of each tile and every computed mode (and
  // the Iso-line) was drawn at twice its size from the tile's corner.
  for (const [key, t] of resolved) if (t) resolved.set(key, fitTileToSize(t, n))
  const centerTile = resolved.get("0,0")
  if (!centerTile) throw new Error(`Failed to fetch center tile at ${z}/${x}/${y}`)

  // The nine (or 25) sources, a missing neighbour (world edge, failed fetch,
  // the end of a small archive) standing in as the centre tile, whose edge
  // pixels go on into the halo; indexed [tdy + rings][tdx + rings].
  // Resolved once, not per pixel: the per-pixel Map lookup on a
  // template-string key cost ~44 ms of a 512 px tile (2026-11-16), for every
  // derived mode.
  const offsets = Array.from({ length: 2 * rings + 1 }, (_, i) => i - rings)
  const sources: (DecodedTile | null)[][] = offsets.map((tdy) => offsets.map((tdx) => resolved.get(`${tdx},${tdy}`) ?? null))
  const anyHoles = Array.from(resolved.values()).some((t) => t?.valid)

  const stride = n + 2 * halo
  const padded = new Float32Array(stride * stride)
  const paddedValid = anyHoles ? new Uint8Array(stride * stride) : undefined
  // Column spans of the padded row, one per tile column: the left halo, the
  // tile's own n columns, the right halo.
  const spans = offsets
    .map((tdx) => [tdx, Math.max(0, halo + tdx * n), Math.min(stride, halo + (tdx + 1) * n)] as const)
    .filter(([, pc0, pc1]) => pc1 > pc0)
  for (let pr = 0; pr < stride; pr++) {
    const globalRow = pr - halo
    const tdy = Math.min(rings, Math.max(-rings, Math.floor(globalRow / n)))
    const srcRow = globalRow - tdy * n
    const rowBase = pr * stride
    for (const [tdx, pc0, pc1] of spans) {
      const own = sources[tdy + rings][tdx + rings]
      const source = own ?? centerTile
      const r = Math.min(Math.max(own ? srcRow : globalRow, 0), source.height - 1)
      const srcBase = r * source.width
      const maxC = source.width - 1
      const colShift = own ? halo + tdx * n : halo
      // Same clamps as before, row and column, but a straight copy where the
      // whole span lies inside the source row (the tile's own n columns).
      const c0 = pc0 - colShift, c1 = pc1 - colShift
      if (c0 >= 0 && c1 - 1 <= maxC) {
        padded.set(source.data.subarray(srcBase + c0, srcBase + c1), rowBase + pc0)
      } else {
        for (let pc = pc0; pc < pc1; pc++) {
          const c = pc - colShift
          padded[rowBase + pc] = source.data[srcBase + (c < 0 ? 0 : c > maxC ? maxC : c)]
        }
      }
      if (paddedValid) {
        const valid = source.valid
        for (let pc = pc0; pc < pc1; pc++) {
          if (!valid) { paddedValid[rowBase + pc] = 1; continue }
          const c = pc - colShift
          paddedValid[rowBase + pc] = valid[srcBase + (c < 0 ? 0 : c > maxC ? maxC : c)]
        }
      }
    }
  }

  return paddedValid ? { padded, stride, centerTile, paddedValid } : { padded, stride, centerTile }
}

/** Whether every pixel bilinearSamplePadded would blend at (px, py) is real
 *  data. Always true for a grid without holes. */
export function bilinearValidPadded(grid: PaddedElevationGrid, px: number, py: number): boolean {
  const { paddedValid, stride } = grid
  if (!paddedValid) return true
  const gx = px + 1
  const gy = py + 1
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const clamp = (v: number) => Math.min(Math.max(v, 0), stride - 1)
  const x0c = clamp(x0), x1c = clamp(x0 + 1), y0c = clamp(y0), y1c = clamp(y0 + 1)
  return !!(paddedValid[y0c * stride + x0c] && paddedValid[y0c * stride + x1c] && paddedValid[y1c * stride + x0c] && paddedValid[y1c * stride + x1c])
}

/** Bilinearly samples a PaddedElevationGrid at a fractional (px, py) given in the
 *  tile's own *unpadded* pixel space (0..n, y-down) — used by LRM to read the coarse
 *  ancestor grid at a fine-tile pixel's mapped coordinate without boxy edges. */
export function bilinearSamplePadded(grid: PaddedElevationGrid, px: number, py: number): number {
  const { padded, stride } = grid
  const gx = px + 1
  const gy = py + 1
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const fx = gx - x0
  const fy = gy - y0
  const clamp = (v: number) => Math.min(Math.max(v, 0), stride - 1)
  const x0c = clamp(x0), x1c = clamp(x0 + 1), y0c = clamp(y0), y1c = clamp(y0 + 1)
  const v00 = padded[y0c * stride + x0c]
  const v10 = padded[y0c * stride + x1c]
  const v01 = padded[y1c * stride + x0c]
  const v11 = padded[y1c * stride + x1c]
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy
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
 *  and calls `computeValue` once per output pixel. */
export async function runNormalDerivedProtocol(
  params: RunNormalDerivedProtocolParams,
): Promise<{ data: TileImage; values: Float64Array }> {
  const { url, urlRegex, abortController, cache, computeValue } = params
  const match = url.match(urlRegex)
  if (!match) throw new Error(`Invalid normal-derived protocol URL: ${url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)
  const worldSize = 1 << z

  const { padded, stride } = await fetchPaddedElevationGrid(
    cache, upstreamTemplate, encoding, z, x, y, n, abortController.signal,
  )

  const groundResolutionM = EARTH_CIRCUMFERENCE_M / (n * worldSize)
  const latCenterRad = tileRowToLatRad(y + 0.5, z)
  const scale = Math.cos(latCenterRad)
  const scaledGroundResolutionM = groundResolutionM * scale
  const invEwresXscale = 1 / scaledGroundResolutionM
  const invNsresYscale = 1 / scaledGroundResolutionM

  // Values first, pixels after: the encode is then one tight loop on its own
  // (terrariumTile) instead of sitting behind a per-mode callback.
  const values = new Float64Array(n * n)
  // One window object refilled per pixel, not one allocated per pixel:
  // computeValue reads it synchronously and keeps nothing.
  const window: ElevationWindow = {
    a0: 0, a1: 0, a2: 0, a3: 0, a4: 0, a5: 0, a6: 0, a7: 0, a8: 0,
    invEwresXscale,
    invNsresYscale,
    groundResolutionM: scaledGroundResolutionM,
  }
  for (let row = 0; row < n; row++) {
    const pr = row + 1
    for (let col = 0; col < n; col++) {
      const pc = col + 1
      const up = (pr - 1) * stride + pc, mid = pr * stride + pc, down = (pr + 1) * stride + pc
      window.a0 = padded[up - 1]; window.a1 = padded[up]; window.a2 = padded[up + 1]
      window.a3 = padded[mid - 1]; window.a4 = padded[mid]; window.a5 = padded[mid + 1]
      window.a6 = padded[down - 1]; window.a7 = padded[down]; window.a8 = padded[down + 1]
      values[row * n + col] = computeValue(window)
    }
  }

  // `values` rides along unencoded: the map reads only `data`, while the tile
  // service's values endpoints (tile-server/direct.mjs) read these, so they
  // are neither clamped to Terrarium's ±32768 nor rounded to its 1/256 step.
  return { data: await toTileImage(terrariumTile(values), n, n), values }
}

// Hands control back to the browser's main-thread event loop (a macrotask, not
// just a microtask — a plain `await Promise.resolve()` wouldn't let a queued
// click/input event run first). addProtocol handlers execute on the main
// thread, not a worker, so a large enough halo (SVF/Openness's ray-marched
// search radius, an order of magnitude more per-pixel work than every other
// mode's fixed 3x3/5x5 window) can block the thread long enough that a
// checkbox click sits queued behind the whole tile's computation instead of
// registering immediately. Yielding every YIELD_EVERY_ROWS rows interleaves
// this work with the rest of the event loop without changing its total cost.
export const YIELD_EVERY_ROWS = 16
// Not setTimeout(0): browsers clamp nested timeouts to 4 ms, so a 512 px
// tile yielding every 16 rows waited 32 x 4 = about 130 ms doing nothing,
// on top of its compute (Blobness: 315 ms a tile, of which 160 ms of work,
// 2026-11-17). scheduler.yield() where it exists, else a MessageChannel
// task: both are real macrotasks (input and rendering still get their turn)
// with no minimum delay.
const yieldChannel = typeof MessageChannel !== "undefined" ? new MessageChannel() : null
const yieldResolvers: Array<() => void> = []
if (yieldChannel) yieldChannel.port1.onmessage = () => { yieldResolvers.shift()?.() }
export function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (scheduler?.yield) return scheduler.yield()
  if (!yieldChannel) return new Promise((resolve) => setTimeout(resolve, 0))
  return new Promise((resolve) => { yieldResolvers.push(resolve); yieldChannel.port2.postMessage(0) })
}

/** Mercator-corrected ground size of one pixel of an n-px tile at z/x/y, in
 *  metres, at the tile's centre latitude: the figure every kernel divides by. */
export function tileGroundResolutionM(n: number, z: number, y: number): number {
  const groundResolutionM = EARTH_CIRCUMFERENCE_M / (n * (1 << z))
  return groundResolutionM * Math.cos(tileRowToLatRad(y + 0.5, z))
}

/** Ported from lib/slope-protocol.ts's Horn-kernel dx/dy — shared by aspect (which
 *  needs the same gradient, just fed through atan2 instead of atan(sqrt(dx²+dy²))). */
export function hornGradient(w: ElevationWindow): { dx: number; dy: number } {
  const dx = (w.a0 + w.a3 + w.a3 + w.a6 - (w.a2 + w.a5 + w.a5 + w.a8)) * w.invEwresXscale
  const dy = (w.a6 + w.a7 + w.a7 + w.a8 - (w.a0 + w.a1 + w.a1 + w.a2)) * w.invNsresYscale
  return { dx, dy }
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
