// Elevation tiles read in Node, without a browser, for every terrain source
// the app reads: the app's own tile spec (lib/terrain-tile-spec.ts) says
// what a source's tiles are, and the app's own readers fetch them
// (app-sources.ts: COG, VRT, WMS / WCS, LERC, quantized mesh, nDSM
// difference, PMTiles, ...). A plain https pyramid is fetched and decoded by
// sharp (PNG or WebP, the decoder a browser has built in and Node has not).
// The base of the MCP server's elevation tools (mcp/data-tools.mjs) and of the
// tile service's direct engine (direct.mjs).
import { readFileSync } from "node:fs"
import sharp from "sharp"
import { installBrowserShim, pixelsOf } from "./browser-shim.mjs"
import { fileSourceEntry, installFileFetch, SOURCE_RE } from "./files.mjs"

// The registered local files' tvfile:// addresses, answered in this thread
// (the server's, or a direct-engine worker's) for the app's VRT reader.
installFileFetch()

const UA = "terrain-viewer-mcp/0.3 (+https://terrain-viewer.iconem.com)"

let libraryCache
/** The app's terrain sources, as written by build.mjs: the Worldwide
 *  Defaults (built-ins, `section: "defaults"`) and the library, entries of
 *  the shared schema (lib/source-schema.ts). */
export function library() {
  if (!libraryCache) libraryCache = JSON.parse(readFileSync(new URL("./generated/library.json", import.meta.url), "utf8"))
  return libraryCache
}

/** The current id of a Library id that was renamed or removed
 *  (lib/library-id-aliases.json, carried by library.json); any other id as
 *  it is. */
export function currentLibraryId(id) {
  const aliases = library().aliases ?? {}
  let cur = id
  for (let i = 0; i < 8 && Object.hasOwn(aliases, cur); i++) cur = aliases[cur]
  return cur
}

// The parameters and path forms that name a Library id, as the app's
// lib/library-id-aliases.ts reads them (plus the service's terrainSource).
const SINGLE_ID_PARAM = /^((terrain)?[sS]ource[A-H]?|basemapSource[A-H]?|terrainUrl|basemapUrl)$/
const LIST_ID_PARAM = /^(overlayBasemapIds[B-H]?|addSources|coverageOverlays)$/
const ID_IN_PATH = /^\/(terrain-tiles|basemap-tiles|raster-tiles|raster-sources|terrain-sources|quantized-mesh)\/([^/]+)(\/.*)?$/

/** Rewrites, in place, the old Library ids a request URL names (path and
 *  query), so an address written before an entry was renamed or removed
 *  still answers, with its replacement. */
export function rewriteAliasedIds(u) {
  const m = u.pathname.match(ID_IN_PATH)
  if (m) {
    const id = decodeURIComponent(m[2]), to = currentLibraryId(id)
    if (to !== id) u.pathname = `/${m[1]}/${encodeURIComponent(to)}${m[3] ?? ""}`
  }
  for (const [k, v] of [...u.searchParams.entries()]) {
    if (SINGLE_ID_PARAM.test(k)) { const to = currentLibraryId(v); if (to !== v) u.searchParams.set(k, to) }
    else if (LIST_ID_PARAM.test(k)) {
      const next = v.split(",").map((x) => (x.trim() ? currentLibraryId(x.trim()) : x)).join(",")
      if (next !== v) u.searchParams.set(k, next)
    }
  }
  return u
}

let appPromise
/** The app's readers, registered once (generated/app-render.mjs). */
export const warmUp = () => app()
const app = () => (appPromise ??= (installBrowserShim(), import("./generated/app-render.mjs").then((A) => {
  A.registerSourceProtocols()
  // Every protocol mode reads its elevation from this file's cache.
  A.setDecodedTileLoader(protocolTileLoader)
  return A
})))

/** Mapterhorn declares z18 but most places stop at z15-17: the map probes
 *  each place (lib/tile-max-zoom.ts), the ceiling here stays z17. */
const CEILING = { mapterhorn: 17 }
/** The provider named in a refusal, by the entry's `apiKey`. */
const KEY_PROVIDER = { mapboxKey: "Mapbox", maptilerKey: "MapTiler", cesiumIonKey: "Cesium ion" }
/** The API key parameters, by the app's setting names. */
export const KEY_PARAMS = ["mapboxKey", "maptilerKey", "cesiumIonKey"]
/** The keys of a request, the operator's (TV_MAPBOX_KEY, TV_MAPTILER_KEY,
 *  TV_CESIUM_ION_KEY) where it gives none. */
export function keysOf(given = {}) {
  const env = { mapboxKey: process.env.TV_MAPBOX_KEY, maptilerKey: process.env.TV_MAPTILER_KEY, cesiumIonKey: process.env.TV_CESIUM_ION_KEY }
  return Object.fromEntries(KEY_PARAMS.map((k) => [k, given[k] || env[k] || undefined]).filter(([, v]) => v))
}
/** The default ceiling of a source with no pyramid of its own (a WMS): the
 *  app's fallback range (zoomRangeFromMetadata in lib/cog-metadata.ts). */
const DEFAULT_MAXZOOM = 20

const isHttps = (u) => /^https:\/\//i.test(u)
// A library url may leave out https:// (wms-raw, quantized mesh) or carry one
// of the app's prefixes before it (pmtiles://, epsg3395://).
const bareUrl = (u) => (u ?? "").replace(/^(pmtiles|epsg3395|epsg4326):\/\//i, "")
// gem15://, openbuildings://, metachm://: the VRT reader's cell-routed mosaics.
const schemeOk = (u) => isHttps(u) || /^(gem15|openbuildings|metachm):\/\//i.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u)
const hostOf = (u) => { try { const b = bareUrl(u); return new URL(isHttps(b) ? b : `https://${b}`).hostname } catch { return undefined } }

/** `[provider, parameter]` when the source is read with an API key. */
export function needsKey(entry) {
  const key = entry?.apiKey ?? (entry?.type === "quantized-mesh" && /^ion\//.test(entry.url ?? "") ? "cesiumIonKey" : null)
  return key ? [KEY_PROVIDER[key], key] : null
}

/** Why a source, by its entry, cannot be read here; null when it can. Read
 *  from the entry alone (no request), for listings (/terrain-sources). */
export function whyNotDirect(entry, keys = keysOf()) {
  if (!entry) return "unknown terrain source: see /terrain-sources"
  const need = needsKey(entry)
  if (need && !keys[need[1]]) return `${need[0]} needs an API key: give yours as ${need[1]}`
  if (entry.type === "stac" || entry.type === "mosaicjson") return "STAC and MosaicJSON sources are read by the app alone"
  if (entry.type === "cog-local") return "a local file exists only in the browser that opened it"
  // A file registered with this service (files.mjs), read back over loopback.
  if (entry.local) return null
  if (entry.type !== "dem-diff" && entry.url != null && !schemeOk(bareUrl(entry.url))) return "the source's address is not https"
  return null
}

/** The entry of an id (a Worldwide Default or a library entry), or a
 *  configuration as an entry. */
function entryOf(source) {
  if (!source) return entryOf("mapterhorn")
  // file:<id>: a local file registered with this service (POST /files).
  if (typeof source === "string" && SOURCE_RE.test(source)) return fileSourceEntry(source)
  if (typeof source === "object") {
    const url = String(source.url ?? "")
    const type = source.type ?? (/\.tiff?(\?|$)/i.test(url) ? "cog" : /\.vrt(\?|$)/i.test(url) ? "vrt" : /\{z\}/.test(url) ? "terrarium" : null)
    return { ...source, id: source.id ?? url, name: source.name, url, type, external: true }
  }
  const lib = library().terrain.find((s) => s.id === source)
  if (lib) return lib
  // A tile address: a Terrarium pyramid unless it says otherwise (a COG or a VRT).
  if (isHttps(source)) return entryOf({ url: source })
  return null
}

/** A source as `{ dem }` (`{ id, name, tiles, encoding, tileSize, minzoom?,
 *  maxzoom, bounds?, customEncoding? }`, tiles being the template the
 *  app's decoders read, possibly one of its schemes) or `{ why }`. `source`:
 *  a built-in or library id, a tile address (https, with {z}/{x}/{y}; a .tif
 *  is a COG, a .vrt a VRT), or a configuration `{ url, type, ... }` with
 *  the fields of a library entry. */
export async function resolveDemOrWhy(source, settings = {}) {
  const entry = entryOf(source)
  if (!entry) return { why: `unknown terrain source "${String(source).slice(0, 80)}": see /terrain-sources` }
  settings = { ...settings, ...keysOf(settings) }
  const why = whyNotDirect(entry, settings)
  if (why) return { why }
  if (!entry.type) return { why: "a source configuration needs a type" }
  const A = await app()
  const lookup = (id) => entryOf(id) ?? undefined
  let spec
  try {
    spec = await A.resolveTerrainTiles(entry.id, entry, lookup, settings)
  } catch (e) {
    return { why: `this source could not be read here: ${e.message}` }
  }
  if (!spec) {
    return { why: entry.type === "cog" ? "this COG could not be read here (not Web Mercator, or no answer): the browser reads it through titiler"
      : entry.type === "dem-diff" ? "an operand of this difference cannot be read here"
      : "this source could not be read here" }
  }
  return {
    dem: {
      id: entry.id,
      name: entry.name ?? hostOf(entry.url),
      tiles: spec.template,
      encoding: spec.encoding,
      tileSize: spec.tileSize,
      ...(spec.minzoom != null ? { minzoom: spec.minzoom } : {}),
      // A tile address given without a maxzoom keeps the z14 it always had here.
      maxzoom: CEILING[entry.id] ?? spec.maxzoom ?? (entry.external && /\{z\}/.test(spec.template) && isHttps(spec.template) ? 14 : DEFAULT_MAXZOOM),
      ...(spec.bounds ? { bounds: spec.bounds } : {}),
      ...(spec.customEncoding ? { customEncoding: spec.customEncoding } : {}),
      ...(entry.external ? { external: true } : {}),
      // Vertical datum: unset is orthometric (lib/source-schema.ts).
      ...(entry.datum ? { datum: entry.datum } : {}),
    },
  }
}

/** A source as tiles that can be decoded here, or null (see resolveDemOrWhy). */
export async function resolveDem(source, settings) {
  return (await resolveDemOrWhy(source, settings)).dem ?? null
}

// Decoded tiles, newest last, by address and packing: `{ width, height,
// data }`, a Float32 grid each (NaN where there is no data), at the size the
// source answered. The one cache of the elevation every mode reads: the
// hillshade, colour relief and values (window), the contours (contours.mjs)
// and, through the app's protocols (setDecodedTileLoader, set below), slope,
// aspect, curvature, SVF, openness, LRM, REM, the lighting modes and the
// rest. Bounded in bytes: TV_DEM_CACHE_MB (192) per thread.
const tiles = new Map()
const DEM_CACHE_BYTES = Math.max(16, Number(process.env.TV_DEM_CACHE_MB ?? 192)) * 1024 * 1024
let tileBytes = 0
const demStats = { loads: 0, hits: 0 }
/** The decoded-tile cache: tiles decoded, tiles answered from it, entries,
 *  bytes (test.mjs, the timing in the docs). */
export const demCacheStats = () => ({ ...demStats, entries: tiles.size, bytes: tileBytes })
const ORIGIN = 20037508.342789244

/** The tile's address: {z}/{x}/{y}, and the bbox of a WMS template. */
function tileUrl(template, z, x, y) {
  const span = (2 * ORIGIN) / 2 ** z
  return template.replace("{z}", z).replace("{x}", x).replace("{y}", y)
    .replace("{bbox-epsg-3857}", [-ORIGIN + x * span, ORIGIN - (y + 1) * span, -ORIGIN + (x + 1) * span, ORIGIN - y * span].join(","))
}

/** RGBA to elevations, with the source's packing. `holeBelow`: alpha under
 *  which a pixel is a hole (the app's protocols write holes with 254). */
function decode(data, n, dem, holeBelow) {
  const out = new Float32Array(n)
  const c = dem.customEncoding, mapbox = dem.encoding === "mapbox"
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = data[o], g = data[o + 1], b = data[o + 2]
    const v = c ? r * c.redFactor + g * c.greenFactor + b * c.blueFactor - c.baseShift
      : mapbox ? -10000 + (r * 65536 + g * 256 + b) * 0.1 : r * 256 + g + b / 256 - 32768
    out[i] = data[o + 3] < holeBelow || v < -12000 ? NaN : v
  }
  return out
}

/** A grid resampled to `side` over the same extent (a 514 px WMS answer for
 *  a 512 px tile, a 512 px PMTiles tile declared 256), bilinear where the
 *  four neighbours have data, nearest otherwise. */
function resampleTo(src, w, h, side) {
  const out = new Float32Array(side * side)
  for (let j = 0; j < side; j++) {
    const fy = Math.min(h - 1, Math.max(0, ((j + 0.5) * h) / side - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0
    for (let i = 0; i < side; i++) {
      const fx = Math.min(w - 1, Math.max(0, ((i + 0.5) * w) / side - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0
      const a = src[y0 * w + x0], b = src[y0 * w + x1], c = src[y1 * w + x0], d = src[y1 * w + x1]
      const v = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
      out[j * side + i] = Number.isNaN(v) ? src[Math.round(fy) * w + Math.round(fx)] : v
    }
  }
  return out
}

// Templates whose server said 401 or 403: a key refused, not a place
// without data.
const refused = new Map()
/** The HTTP status of the source's last refusal (401, 403), if any. */
export const refusalOf = (dem) => refused.get(dem.tiles)

/** An HTTP tile's bytes: `{ status, bytes }`, bytes null unless 2xx. */
export async function fetchTileBytes(url) {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) })
  return { status: res.status, bytes: res.ok ? new Uint8Array(await res.arrayBuffer()) : null }
}
let fetchTile = fetchTileBytes
/** Replaces how HTTP tiles are fetched: the direct engine's workers ask the
 *  server's thread, which keeps one cache of tile bytes for all of them
 *  (direct-pool.mjs), so neighbouring tiles drawn by different workers
 *  fetch a source tile once. */
export const setTileFetcher = (fn) => { fetchTile = fn }
/** An HTTP tile's bytes through the same fetcher (in a worker: the
 *  server's shared cache), for other readers of plain tiles (raster.mjs). */
export const fetchSharedTile = (url) => fetchTile(url)

/** The packing of a source, as a cache key. */
const packingOf = (enc) => (enc.customEncoding ? `c${JSON.stringify(enc.customEncoding)}` : enc.encoding === "mapbox" ? "mapbox" : "terrarium")

/** One tile by its address, decoded with the source's packing (`{ encoding,
 *  customEncoding }`): `{ width, height, data }`, or null when there is no
 *  tile. A plain https tile through the shared fetcher, one of the app's
 *  schemes through its own reader. */
export function loadTileUrl(url, enc) {
  const key = `${url}|${packingOf(enc)}`
  const have = tiles.get(key)
  if (have) { demStats.hits++; tiles.delete(key); tiles.set(key, have); return have.promise }
  demStats.loads++
  const promise = (async () => {
    let data, width, height, holeBelow
    if (/^https?:\/\//.test(url)) {
      const res = await fetchTile(url)
      if (res.status === 401 || res.status === 403) refused.set(enc.tiles ?? url, res.status)
      if (!res.bytes) return null
      const r = await sharp(Buffer.from(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      data = r.data; width = r.info.width; height = r.info.height; holeBelow = 1
    } else {
      // One of the app's schemes, through its own reader (lib/normal-derived-protocol.ts).
      const A = await app()
      const bitmap = await A.loadTileBitmap(url, AbortSignal.timeout(60000))
      if (!bitmap) return null
      const px = await pixelsOf({ data: bitmap })
      data = px.data; width = px.width; height = px.height; holeBelow = 255
    }
    return { width, height, data: decode(data, width * height, enc, holeBelow) }
  })().catch(() => null)
  const entry = { promise, bytes: 0 }
  tiles.set(key, entry)
  promise.then((t) => {
    if (tiles.get(key) !== entry) return
    if (!t) { tiles.delete(key); return }
    entry.bytes = t.data.byteLength
    tileBytes += entry.bytes
    while (tileBytes > DEM_CACHE_BYTES && tiles.size > 1) {
      const [k, e] = tiles.entries().next().value
      tiles.delete(k)
      tileBytes -= e.bytes
    }
  })
  return promise
}

// A decoded tile as the app's protocols read it (DecodedTile: holes as 0
// with a validity mask), and resampled to a pyramid's declared side, made
// once per cached tile.
const asProtocolTile = new WeakMap()
const asSide = new WeakMap()

/** The app's protocols' tiles from this cache (lib/normal-derived-protocol.ts
 *  setDecodedTileLoader): the same decoded grid the raster modes read. */
async function protocolTileLoader(url, encoding) {
  const t = await loadTileUrl(url, { encoding })
  if (!t) return null
  let out = asProtocolTile.get(t)
  if (!out) {
    const n = t.width * t.height
    let valid
    let data = t.data
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(t.data[i])) {
        if (!valid) { valid = new Uint8Array(n).fill(1); data = Float32Array.from(t.data) }
        valid[i] = 0; data[i] = 0
      }
    }
    out = valid ? { data, width: t.width, height: t.height, valid } : { data, width: t.width, height: t.height }
    asProtocolTile.set(t, out)
  }
  return out
}

/** One tile as elevations: `{ side, data: Float32Array }`, side being the
 *  source's tile size, or null when the tile does not exist. */
export async function loadTile(dem, z, x, y) {
  const n = 2 ** z
  if (y < 0 || y >= n || z < 0) return null
  x = ((x % n) + n) % n
  const t = await loadTileUrl(tileUrl(dem.tiles, z, x, y), dem)
  if (!t) return null
  const side = dem.tileSize ?? t.width
  if (t.width === side && t.height === side) return { side, data: t.data }
  let bySide = asSide.get(t)
  if (!bySide) asSide.set(t, (bySide = new Map()))
  let data = bySide.get(side)
  if (!data) bySide.set(side, (data = resampleTo(t.data, t.width, t.height, side)))
  return { side, data }
}

/** The elevations of a rectangle of the pyramid's own pixels at zoom `z`:
 *  columns x0 .. x0+w-1 and rows y0 .. y0+h-1 of the world grid, where a
 *  tile is `side` pixels. NaN where there is no data. */
export async function window(dem, z, side, x0, y0, w, h) {
  const out = new Float32Array(w * h).fill(NaN)
  const jobs = []
  for (let ty = Math.floor(y0 / side); ty <= Math.floor((y0 + h - 1) / side); ty++) for (let tx = Math.floor(x0 / side); tx <= Math.floor((x0 + w - 1) / side); tx++) {
    jobs.push(loadTile(dem, z, tx, ty).then((t) => {
      if (!t || t.side !== side) return
      const j0 = Math.max(y0, ty * side), j1 = Math.min(y0 + h, (ty + 1) * side), i0 = Math.max(x0, tx * side), i1 = Math.min(x0 + w, (tx + 1) * side)
      for (let j = j0; j < j1; j++) out.set(t.data.subarray((j - ty * side) * side + (i0 - tx * side), (j - ty * side) * side + (i1 - tx * side)), (j - y0) * w + (i0 - x0))
    }))
  }
  await Promise.all(jobs)
  return out
}

/** The side of the pyramid's tiles, from a first tile at or above `z` over
 *  the given world position (0..1): `{ z, side }`, or null. */
export async function probe(dem, z, wx, wy) {
  for (; z >= 0; z--) {
    const n = 2 ** z
    const t = await loadTile(dem, z, Math.floor(wx * n), Math.floor(wy * n))
    if (t) return { z, side: t.side }
  }
  return null
}
