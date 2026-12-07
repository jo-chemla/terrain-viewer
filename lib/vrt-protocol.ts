import { pixelView, writeTerrainrgbPx } from "./elevation-encoding"
import { toTileImage, type TileImage } from "./tile-image"
import { rasterComputeInWorker } from "./raster-compute-pool"
import { sharedTileCache, fetchDecodedTile } from "./normal-derived-protocol"
import { TITILER_CACHE_KEY } from "./titiler-health"

/**
 * `vrt://` — read a GDAL **VRT mosaic** in the browser, with no titiler in the
 * middle.
 *
 * A `.vrt` is an XML index over many real rasters: a virtual raster of
 * `rasterXSize x rasterYSize` pixels with a `GeoTransform`, and a list of
 * sources each saying "this file's `SrcRect` lands at this `DstRect` of the
 * virtual raster". Nothing in it needs GDAL to *read*: the referenced files are
 * ordinary (Cloud-Optimized) GeoTIFFs, and geotiff.js already Range-reads those
 * — it is the same reader the `cog://` path uses. What GDAL does that has to be
 * redone here is the bookkeeping: which sources a requested window touches, and
 * where inside each one to read.
 *
 * How the server does it, for reference: titiler opens `vrt:///vsicurl/<url>`
 * through rasterio, i.e. it hands the whole problem to GDAL's VRT driver, which
 * resolves sources and warps in C. The three steps below — intersect, read,
 * composite — are that same pipeline, minus a server.
 *
 * ### Reprojection
 *
 * A VRT is in whatever CRS its sources are (LAMB93 for the RGE ALTI repack, a
 * UTM zone for the OpenTopography LiDAR mosaics, plain 4326 for AW3D30);
 * maplibre asks for Web Mercator tiles. The `<SRS>` element carries the
 * projection as WKT and `proj4` (already a dependency) turns that into a
 * transform, so an arbitrary projected VRT works rather than only the 4326 and
 * 3857 cases. It is not called per output pixel: like GDAL's warper, the
 * projection is evaluated on a coarse grid and interpolated between the nodes,
 * refined until it is within an eighth of a pixel of the real thing.
 *
 * GDAL's `a_srs=` open option, which some library entries carry in the URL
 * (`...FXX.vrt?a_srs=EPSG:2154`), is honoured as an override.
 *
 * ### What this deliberately does not do
 *
 * - No `ComplexSource` scale/offset and no `<LUT>`; `<NODATA>` is honoured,
 *   which is the part that matters for elevation.
 * - One band per source, the one `<SourceBand>` names (default 1). A VRT that
 *   combined several into one output band would need a policy this has no way
 *   to express.
 * - No recursion into sources that are themselves VRTs.
 * - A tile touching more than `MAX_SOURCES_PER_TILE` files is refused rather
 *   than served: zoomed far out over a global mosaic that is hundreds of
 *   Range-read files for one tile. `getVrtInfo` derives a minzoom from the mean
 *   source footprint so maplibre stops asking before it gets there.
 *
 * ### `gem15://<version>/dtm` and `gem15://<version>/dsm`: a mosaic with no VRT file
 *
 * Google's GEM-15 (15 m DSM and DTM, 60S to 84N) is one COG per 1 x 1 degree
 * cell in the cell's own UTM zone, about 13 500 cells per band, with a STAC
 * item per cell at a path that follows from the coordinates. No single VRT
 * can index that (a VRT has one CRS), so a `gem15://<band>` URL in place of a
 * VRT URL makes this reader build a one-source VRT per cell the tile touches,
 * from the item's `proj:shape`, `proj:transform` and `proj:epsg`, read each
 * through the same pipeline and composite them. The bucket sends no CORS
 * headers on its plain object URLs; the Cloud Storage JSON API media endpoint
 * (`/storage/v1/b/<bucket>/o/<object>?alt=media`) serves the same bytes with
 * CORS and Range, so every GEM-15 read goes through that. A cell that does not
 * exist (ocean, the excluded countries) is a 404 on its item and a hole.
 * The version is a parameter (`latest`, `v1`, `v1.1.0`, or the bucket folder
 * name; GEM15_RE): `latest` lists the bucket once a session and reads the
 * newest release folder, so a new GEM-15 release needs no Library update.
 *
 * ### `openbuildings://<year>`: Google Open Buildings 2.5D, the whole product
 *
 * Google ships each year of Open Buildings 2.5D (2016 to 2023, 0.5 m, band 2
 * is building height, nodata -99) as 1 173 Earth Engine image manifests, one
 * per S2 cell and UTM zone, each listing a few thousand 25 000 px COG tiles
 * with an affine transform: a VRT in all but name, 950 KB of JSON. The whole
 * earth cannot be one VRT (the zones differ), so docs/scripts/
 * build-open-buildings-index.mjs reads every manifest once and writes
 * public/open-buildings/index.json, the manifest names with their lon/lat
 * bounds (60 KB). Per tile this reader picks the one or two manifests of the
 * year that touch it, fetches each through the media endpoint, turns it into
 * a VrtDoc in memory (the same arithmetic the old per-manifest VRT files
 * carried), and reads it like any VRT.
 *
 * The DTM files are single-band and read in the browser (about 1 s a window).
 * The DSM files carry five bands, pixel-interleaved, so every block read for
 * band 1 decodes all five: 3 s a window on a fast machine, minutes for a cold
 * viewport once the tiles contend for the main thread. Both bands are still
 * read in the browser by default; titiler is the user's choice, through the
 * global "COG protocol vs titiler" setting or the source's own "always via
 * titiler" switch. The source builder then appends `#titiler` to the gem15
 * URL and the tile comes from one `/cog/tiles` request per cell (`bidx=1`,
 * GDAL's own warp), composited where the mask says data.
 *
 * ### `metachm://v2`: Meta and WRI canopy height, cells served by titiler
 *
 * Meta's global canopy height maps (CHM v2, 2026) are one COG per Web
 * Mercator quadkey cell on a public S3 bucket: zoom 10 cells at 1.19 m
 * (213 109 files, uint8 metres, internal mask) and a 10 m mean derivative in
 * zoom 7 cells (4 376 files, nodata 255). The cell of a tile follows from its
 * own z/x/y, so there is nothing to reproject and no manifest to read. The
 * bucket answers Range requests but sends no CORS header, on GET or on
 * preflight, so a browser cannot read the files: every tile is asked from
 * titiler, one `/cog/tiles` request per cell, the road the GEM-15 DSM takes
 * when the user picks titiler. Tiles to zoom 14 come from the 10 m cells (one
 * cell from zoom 7 up, four at zoom 6), tiles from zoom 15 from the 1 m cell,
 * or the 10 m one where the 1 m cell does not exist. titiler answers a
 * missing file with a slow 500, so docs/scripts/build-meta-chm-index.mjs
 * lists the bucket once into public/meta-chm/cells.bin, one bit per cell.
 *
 * URL shape: `vrt://<encodeURIComponent(vrt url)>/{z}/{x}/{y}`.
 * Output: Terrain-RGB, matching what titiler's `algorithm=terrainrgb` returns
 * for the same file, so both modes agree with the `encoding: "terrainrgb"` that
 * controls-utils.tsx already declares for a VRT source.
 */

const VRT_URL_RE = /^vrt:\/\/(.+)\/(\d+)\/(-?\d+)\/(-?\d+)$/
const TILE_SIZE = 256
const EARTH = 6378137
const ORIGIN = Math.PI * EARTH
const MAX_SOURCES_PER_TILE = 40
/** What `getVrtInfo` aims for when it derives a minzoom (see there). */
const MINZOOM_TARGET_SOURCES = 4
/** Ceiling on the source pixels one tile may decode from a single file. */
const MAX_READ_PIXELS = 8e6
/** Starting cells per side of the approximate-transformer grid, and the error
 *  it refines down to. 0.125 px is GDAL's own `-et` default.
 *
 *  1 means the grid starts as the tile's four CORNERS and an affine fit
 *  between them, which is all a conformal projection needs over a small tile:
 *  measured over Lambert-93 the corner fit is 0.012 px out at z15 and 0.0002
 *  at z18, so street-level tiles cost exactly four proj4 calls. It only
 *  subdivides where the projection actually curves across the tile - at z12
 *  the corner fit is 0.8 px and it refines to 4 cells, at z3 it goes further
 *  still. Starting at 16 instead, as this first did, spent 289 calls at every
 *  zoom to buy precision that only the lowest few need. */
const APPROX_GRID = 1
const APPROX_MAX_ERR_PX = 0.125

/** `gem15://<version>/<band>` where a VRT URL is expected (see the header),
 *  band `dtm` or `dsm`. Group 1 is the version, group 2 the band:
 *  - `latest` or no version (`gem15://dtm`): the newest release in Google's
 *    bucket, found by listing it once a session (gem15Folder);
 *  - `v1`, `v1.1`, `1.1.0`, `v1.1.0`: that release, padded to three numbers;
 *  - a bucket folder name, `gem-15` (v1) or `gem-15_v1.1.0`.
 *  v1 (October 2026) lives in `gem-15/`; its `gem-15_v1.0.0/` folder holds
 *  only an index page, so 1.0.0 maps to `gem-15/`. v1.1 (2 December 2026) is
 *  `gem-15_v1.1.0/`, the same cell layout and the same file format. */
const GEM15_RE = /^gem15:\/\/(?:(latest|gem-15(?:_v\d+(?:\.\d+){0,2})?|v?\d+(?:\.\d+){0,2})\/)?(dtm|dsm)$/i
const GEM15_BUCKET = "climate-and-sustainability"
/** The release `latest` falls back to when the bucket cannot be listed. */
const GEM15_KNOWN_LATEST = "gem-15_v1.1.0"
/** The bucket folder a version token names, or null for `latest`. */
export function gem15FolderOf(token: string | undefined): string | null {
  const t = (token ?? "latest").toLowerCase()
  if (t === "latest") return null
  if (t === "gem-15") return "gem-15"
  const nums = t.replace(/^gem-15_/, "").replace(/^v/, "").split(".").map(Number)
  while (nums.length < 3) nums.push(0)
  const v = nums.join(".")
  return v === "1.0.0" ? "gem-15" : `gem-15_v${v}`
}
let gem15Latest: Promise<string> | null = null
/** The newest GEM-15 release folder in the bucket: the JSON API lists the
 *  `gem-15_v*` prefixes (public, CORS-open like the media endpoint), newest
 *  version first, and the first that holds STAC items wins (a folder with
 *  only an index page, like gem-15_v1.0.0/, is skipped). One listing a
 *  session; GEM15_KNOWN_LATEST when the bucket cannot be listed. */
export function gem15LatestFolder(): Promise<string> {
  if (gem15Latest) return gem15Latest
  const list = async (prefix: string, extra = "") => {
    const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${GEM15_BUCKET}/o?prefix=${encodeURIComponent(prefix)}&delimiter=%2F&fields=prefixes${extra}`)
    if (!r.ok) throw new Error(`HTTP ${r.status} listing ${prefix}`)
    return ((await r.json())?.prefixes ?? []) as string[]
  }
  gem15Latest = (async () => {
    const folders = (await list("gem-15_v"))
      .map((p) => p.replace(/\/$/, ""))
      .filter((f) => /^gem-15_v\d+(?:\.\d+)*$/.test(f))
      .map((f) => ({ f, v: f.slice("gem-15_v".length).split(".").map(Number) }))
      .sort((a, b) => { for (let i = 0; i < 3; i++) { const d = (b.v[i] ?? 0) - (a.v[i] ?? 0); if (d) return d } return 0 })
    for (const { f } of folders) if ((await list(`${f}/stac/gem-15/`, "&maxResults=1")).length) return f
    return GEM15_KNOWN_LATEST
  })().catch(() => GEM15_KNOWN_LATEST)
  return gem15Latest
}
/** The bucket folder of a version token, `latest` resolved. */
export function gem15Folder(token: string | undefined): Promise<string> {
  const f = gem15FolderOf(token)
  return f ? Promise.resolve(f) : gem15LatestFolder()
}
/** Cells one tile may touch: at minzoom 7 a tile is 2.8 degrees, so 9 to 16. */
const GEM15_CELLS_PER_TILE = 25
/** What getVrtInfo answers for a gem15:// URL: the dataset's extent, 15 m
 *  (one tile pixel per source pixel near z13), and a floor where a tile stays
 *  under GEM15_CELLS_PER_TILE. */
export const GEM15_INFO: VrtInfo = { bounds: [-180, -61, 180, 84], maxzoom: 13, minzoom: 7, sourceCount: 13485 }
export function isGem15Url(url: string): boolean { return GEM15_RE.test(url) }

/** `openbuildings://2023` (any year 2016 to 2023) where a VRT URL is expected. */
const OB_RE = /^openbuildings:\/\/(20\d\d)$/
const OB_BUCKET = "open-buildings-temporal-data"
/** Manifests one tile may touch: a manifest is an S2 cell cut by a UTM zone,
 *  hundreds of km across, so two at a zone or cell edge, four at a corner. */
const OB_MANIFESTS_PER_TILE = 6
/** The 0.5 m tiles are 12.5 km: below z11 one tile is more files than it is
 *  worth (the same floor getVrtInfo derived for the old per-manifest VRTs). */
const OB_MINZOOM = 11, OB_MAXZOOM = 18
/** `metachm://v2` where a VRT URL is expected (see the header). */
const CHM_RE = /^metachm:\/\/v2$/
const CHM_BASE = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global"
/** Cell zoom of the 10 m mean product and of the 1 m maps. */
const CHM_COARSE_Z = 7, CHM_FINE_Z = 10
/** First tile zoom read from the 1 m cells: the 10 m cells are 9.55 m a
 *  pixel, one tile pixel at zoom 14. */
const CHM_FINE_FROM = 15
/** 1.19 m is one tile pixel at zoom 17; at zoom 6 a tile is four 10 m cells,
 *  four titiler requests. */
/** Bounds: the zoom 7 cells of public/meta-chm/cells.bin span rows 6 to 88,
 *  83.36°N to 57.33°S (rounded outward). Until 2026-12-08 they were cut at
 *  80°N and 56°S, leaving out the northern edge of the boreal forest. */
export const CHM_INFO: VrtInfo = { bounds: [-180, -57.33, 180, 83.37], maxzoom: 17, minzoom: 6, sourceCount: 213109 }
export function isCellRoutedUrl(url: string): boolean { return GEM15_RE.test(url) || OB_RE.test(url) || CHM_RE.test(url) }

/** A public Cloud Storage object through the JSON API media endpoint, which
 *  sends CORS headers (origin echoed, Range allowed) where the plain
 *  `storage.googleapis.com/<bucket>/<object>` URL sends none. Same bytes, same
 *  Range support, one hour of cache. */
export function gcsMediaUrl(bucket: string, object: string): string {
  return `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`
}

/** A tile outside the mosaic, which is ordinary rather than an error: maplibre
 *  only keeps a tile failure quiet when `status === 404`. */
/** Whether a source file is really gone (401/403/404/410), asked once per
 *  file with a HEAD request after a read fails: geotiff reports every HTTP
 *  failure as "Error fetching data." with no status, so the message cannot
 *  tell a missing file from a timeout. A HEAD that itself fails is not proof
 *  the file is gone, and is not cached. */
const goneCache = new Map<string, Promise<boolean>>()
function fileIsGone(url: string): Promise<boolean> {
  const hit = goneCache.get(url)
  if (hit) return hit
  const p = fetch(url, { method: "HEAD" })
    .then((r) => [401, 403, 404, 410].includes(r.status))
    .catch(() => { goneCache.delete(url); return false })
  goneCache.set(url, p)
  return p
}

class TileNotFound extends Error {
  status = 404
  constructor(url: string) { super(`404 ${url}`) }
}

interface VrtSource {
  filename: string
  /** 1-based `<SourceBand>`; a mosaic of multi-band files needs it, e.g. the
   *  Open Buildings tiles whose height is band 2 of three. */
  band: number
  srcX: number; srcY: number; srcW: number; srcH: number
  dstX: number; dstY: number; dstW: number; dstH: number
  nodata: number | null
}

interface VrtDoc {
  /** The plain https URL titiler can open, for the GEM-15 DSM route. */
  titilerUrl?: string
  width: number; height: number
  /** GDAL GeoTransform: [originX, pxW, rowRot, originY, colRot, pxH]. */
  gt: number[]
  srs: string | null
  nodata: number | null
  sources: VrtSource[]
  /** Mean source footprint in VRT pixels, for the minzoom estimate. */
  meanSourceSpan: number
}

export interface VrtInfo {
  /** [west, south, east, north] in degrees. */
  bounds: [number, number, number, number]
  /** Zoom at which one tile pixel is roughly one source pixel. */
  maxzoom: number
  /** Below this a tile would touch too many files to be worth reading. */
  minzoom: number
  sourceCount: number
}

// The index itself is fetched and parsed once per URL and kept: a national
// mosaic's VRT is tens of MB of XML over thousands of sources (AW3D30's global
// one is ~10 MB), and re-parsing that per tile would dwarf everything else here.
const docCache = new Map<string, Promise<VrtDoc>>()
// geotiff's own header read is one more round trip per file, and a tile
// commonly revisits the same neighbours as its siblings, so the opened files
// are kept too (geotiff caches decoded strips inside each instance).
// geotiff's own decoder pool: the block decompression of every read runs in
// workers instead of the main thread. Profiled 2026-11-18 (COP30, a tile whose
// file and blocks are already cached): 46 ms per tile, 31 of them inflating
// blocks geotiff does not keep decoded; twelve such tiles at once took 600 ms
// with 23 frames missed, 200 ms and none with the pool. Sized like the raster
// pool and behind the same switch (Settings, Streaming, Raster Compute in a
// Worker).
let geotiffModule: Promise<typeof import("geotiff")> | null = null
let decoderPool: import("geotiff").Pool | null = null
const tiffCache = new Map<string, Promise<import("geotiff").GeoTIFF>>()
// `getImageCount()` walks the whole IFD chain, which for a 7-overview COG is
// seven dependent header reads. Asking once per tile made the first viewport
// spend about a second per tile just re-deciding how many overviews a file it
// already had open has.
const levelCache = new Map<string, Promise<number>>()

function parseVrt(xml: string, vrtUrl: string): VrtDoc {
  const doc = new DOMParser().parseFromString(xml, "application/xml")
  const ds = doc.querySelector("VRTDataset")
  if (!ds || doc.querySelector("parsererror")) throw new Error("not a parsable VRTDataset")

  const gt = (doc.querySelector("GeoTransform")?.textContent ?? "").split(",").map((v) => parseFloat(v.trim()))
  if (gt.length !== 6 || gt.some((v) => !Number.isFinite(v))) throw new Error("VRT has no usable GeoTransform")
  if (gt[2] !== 0 || gt[4] !== 0) throw new Error("rotated VRT GeoTransform is not supported")

  const band = doc.querySelector("VRTRasterBand")
  const bandNodata = band?.querySelector("NoDataValue")?.textContent
  const num = (el: Element | null, attr: string) => Number(el?.getAttribute(attr) ?? NaN)

  const sources: VrtSource[] = []
  let spanSum = 0
  for (const s of Array.from(band?.querySelectorAll("SimpleSource, ComplexSource") ?? [])) {
    const fnEl = s.querySelector("SourceFilename")
    const raw = fnEl?.textContent?.trim()
    const src = s.querySelector("SrcRect"), dst = s.querySelector("DstRect")
    if (!raw || !src || !dst) continue
    // relativeToVRT="1" resolves against the VRT's own directory; anything else
    // is taken as already absolute (an http URL, or a /vsicurl/ path this has
    // no way to reach, which will simply fail its read).
    // `/vsicurl/https://...` is GDAL's own way of saying "this is a URL", and
    // a VRT written for titiler will use it. Strip it and the path is one.
    const bare = raw.replace(/^\/vsicurl\//, "")
    const filename = fnEl?.getAttribute("relativeToVRT") === "1" ? new URL(bare, vrtUrl).toString() : bare
    const nd = s.querySelector("NODATA")?.textContent
    const bandText = s.querySelector("SourceBand")?.textContent?.trim()
    const entry: VrtSource = {
      filename,
      band: bandText && Number(bandText) > 0 ? Number(bandText) : 1,
      srcX: num(src, "xOff"), srcY: num(src, "yOff"), srcW: num(src, "xSize"), srcH: num(src, "ySize"),
      dstX: num(dst, "xOff"), dstY: num(dst, "yOff"), dstW: num(dst, "xSize"), dstH: num(dst, "ySize"),
      nodata: nd != null && nd !== "" ? Number(nd) : null,
    }
    if (!(entry.dstW > 0) || !(entry.dstH > 0) || !(entry.srcW > 0) || !(entry.srcH > 0)) continue
    spanSum += Math.max(entry.dstW, entry.dstH)
    sources.push(entry)
  }
  if (!sources.length) throw new Error("VRT lists no readable sources")

  // `?a_srs=EPSG:2154` in the URL is GDAL's assign-SRS open option, which the
  // library's RGE ALTI entry carries. An explicit override wins over the file.
  const aSrs = new URL(vrtUrl, typeof location === "undefined" ? "https://localhost/" : location.href).searchParams.get("a_srs")
  return {
    width: num(ds, "rasterXSize"), height: num(ds, "rasterYSize"), gt,
    srs: aSrs ?? doc.querySelector("SRS")?.textContent?.trim() ?? null,
    nodata: bandNodata != null && bandNodata !== "" ? Number(bandNodata) : null,
    sources,
    meanSourceSpan: spanSum / sources.length,
  }
}

function loadVrt(vrtUrl: string, signal?: AbortSignal): Promise<VrtDoc> {
  const hit = docCache.get(vrtUrl)
  if (hit) return hit
  const p = fetch(vrtUrl, { signal })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${vrtUrl}`); return r.text() })
    .then((xml) => parseVrt(xml, vrtUrl))
    .catch((e) => { docCache.delete(vrtUrl); throw e })
  docCache.set(vrtUrl, p)
  return p
}

const utmProj4 = (epsg: number) => `+proj=utm +zone=${epsg % 100}${epsg >= 32700 ? " +south" : ""} +datum=WGS84 +units=m +no_defs`

// ---- Open Buildings 2.5D: the manifest index, and a VrtDoc per manifest ----

/** [name, west, south, east, north, tiles] per manifest, see the build script. */
type ObRow = [string, number, number, number, number, number]
let obIndex: Promise<ObRow[]> | null = null
function loadObIndex(signal?: AbortSignal): Promise<ObRow[]> {
  if (obIndex) return obIndex
  const url = `${import.meta.env.BASE_URL}open-buildings/index.json`
  obIndex = fetch(url, { signal })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${url}`); return r.json() })
    .then((j) => j.rows as ObRow[])
    .catch((e) => { obIndex = null; throw e })
  return obIndex
}

/** What is read of an Open Buildings 2.5D manifest: the GeoTIFF tiles of
 *  a UTM zone, each with its affine transform and size. */
interface ObManifest {
  uriPrefix?: string
  tilesets?: { sources?: { uris: string[]; dimensions: { width: number; height: number }; affineTransform: { scaleX: number; scaleY: number; translateX: number; translateY: number } }[] }[]
}
const obDocCache = new Map<string, Promise<VrtDoc>>()
function loadObManifest(name: string, signal?: AbortSignal): Promise<VrtDoc> {
  const hit = obDocCache.get(name)
  if (hit) return hit
  const epsg = Number(/_EPSG_(\d+)_/.exec(name)?.[1])
  const url = gcsMediaUrl(OB_BUCKET, `v1/manifests/${name}.json`)
  const p = fetch(url, { signal })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${url}`); return r.json() })
    .then((manifest: ObManifest | null) => {
      const list = manifest?.tilesets?.[0]?.sources ?? []
      if (!list.length || !Number.isFinite(epsg)) throw new Error(`Open Buildings manifest ${name} lists no tiles`)
      // uriPrefix ends mid-token (".../geotiffs/00") and each uri starts with
      // the rest of it: they concatenate with no separator.
      const prefix = String(manifest?.uriPrefix).replace(`gs://${OB_BUCKET}/`, "")
      let minX = Infinity, maxY = -Infinity, maxX = -Infinity, minY = Infinity, scale = 0
      for (const t of list) {
        const a = t.affineTransform, d = t.dimensions
        scale = a.scaleX
        minX = Math.min(minX, a.translateX); maxY = Math.max(maxY, a.translateY)
        maxX = Math.max(maxX, a.translateX + d.width * a.scaleX); minY = Math.min(minY, a.translateY + d.height * a.scaleY)
      }
      const sources: VrtSource[] = list.map((t) => {
        const a = t.affineTransform, d = t.dimensions
        return {
          filename: gcsMediaUrl(OB_BUCKET, `${prefix}${t.uris[0]}`),
          band: 2, // building_height; band 1 is fractional count, band 3 presence
          srcX: 0, srcY: 0, srcW: d.width, srcH: d.height,
          dstX: Math.round((a.translateX - minX) / scale), dstY: Math.round((maxY - a.translateY) / scale), dstW: d.width, dstH: d.height,
          nodata: -99,
        }
      })
      return {
        width: Math.round((maxX - minX) / scale), height: Math.round((maxY - minY) / scale),
        gt: [minX, scale, 0, maxY, 0, -scale], srs: utmProj4(epsg), nodata: -99, sources,
        meanSourceSpan: sources.reduce((acc, t) => acc + Math.max(t.dstW, t.dstH), 0) / sources.length,
      } as VrtDoc
    })
    .catch((e) => { obDocCache.delete(name); throw e })
  obDocCache.set(name, p)
  return p
}

/** The manifests of one year that touch a Web Mercator window, as VrtDocs. */
async function loadObDocs(year: string, minX: number, maxY: number, spanX: number, spanY: number, signal: AbortSignal, label: string): Promise<VrtDoc[]> {
  const [west, north] = mercToLngLat(minX, maxY)
  const [east, south] = mercToLngLat(minX + spanX, maxY - spanY)
  const rows = (await loadObIndex(signal)).filter((r) => r[0].includes(`_${year}_`) && r[1] < east && r[3] > west && r[2] < north && r[4] > south)
  if (rows.length > OB_MANIFESTS_PER_TILE) {
    throw new Error(`vrt://: ${label} spans ${rows.length} Open Buildings manifests (limit ${OB_MANIFESTS_PER_TILE}) - zoom in`)
  }
  return Promise.all(rows.map((r) => loadObManifest(r[0], signal)))
}

async function obInfo(year: string, signal?: AbortSignal): Promise<VrtInfo> {
  const rows = (await loadObIndex(signal)).filter((r) => r[0].includes(`_${year}_`))
  let west = 180, south = 90, east = -180, north = -90, tiles = 0
  for (const r of rows) { west = Math.min(west, r[1]); south = Math.min(south, r[2]); east = Math.max(east, r[3]); north = Math.max(north, r[4]); tiles += r[5] }
  if (!rows.length) throw new Error(`no Open Buildings manifests for ${year}`)
  return { bounds: [west, south, east, north], maxzoom: OB_MAXZOOM, minzoom: OB_MINZOOM, sourceCount: tiles }
}

// GEM-15 cell naming: `w<lon>s<lat>` is the cell's west and south edge, `m`
// for a negative number (wm91sm1 is 91W to 90W, 1S to 0); the group folder is
// the 10 degree square, `p40_p0` for 40N..50N x 0..10E, `m10_m100` for
// 10S..0 x 100W..90W. The STAC item sits at
// <prefix>/stac/gem-15/<group>/<cell>/<cell>.json, the COGs at
// <prefix>/<group>/<cell>/<band>/zall/mosaic.tif, <prefix> being the release
// folder (gem-15 for v1, gem-15_v1.1.0 for v1.1; see GEM15_RE).
const gemNum = (n: number) => (n < 0 ? `m${-n}` : String(n))
const gemGroupNum = (n: number) => (n < 0 ? `m${-n}` : `p${n}`)
const gemCellCache = new Map<string, Promise<VrtDoc | null>>()
function loadGem15Cell(prefix: string, band: string, lon: number, lat: number, signal?: AbortSignal): Promise<VrtDoc | null> {
  const cell = `w${gemNum(lon)}s${gemNum(lat)}`
  const key = `${prefix}/${band}/${cell}`
  const hit = gemCellCache.get(key)
  if (hit) return hit
  const group = `${gemGroupNum(Math.floor(lat / 10) * 10)}_${gemGroupNum(Math.floor(lon / 10) * 10)}`
  const itemUrl = gcsMediaUrl(GEM15_BUCKET, `${prefix}/stac/gem-15/${group}/${cell}/${cell}.json`)
  const p = fetch(itemUrl, { signal })
    .then(async (r) => {
      // No item, no cell: the sea, Russia, China, Mongolia, Greenland,
      // Antarctica. Remembered, so a tile over the sea costs one request per
      // cell per session, not per tile.
      if (r.status === 404) return null
      if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${itemUrl}`)
      const item = await r.json()
      const a = item?.assets?.[band]
      const shape = a?.["proj:shape"], t = a?.["proj:transform"], epsg = Number(a?.["proj:epsg"])
      if (!Array.isArray(shape) || !Array.isArray(t) || t.length < 6 || !Number.isFinite(epsg)) return null
      const [rows, cols] = shape as [number, number]
      const object = String(a.href).replace(/^https:\/\/storage\.googleapis\.com\/climate-and-sustainability\//, "")
      // The STAC transform is [a, b, c, d, e, f] (rasterio order); a GDAL
      // GeoTransform is [c, a, b, f, d, e]. A UTM zone needs no epsg.io
      // lookup: its proj4 string follows from the code.
      return {
        titilerUrl: String(a.href),
        width: cols, height: rows,
        gt: [t[2], t[0], t[1], t[5], t[3], t[4]],
        srs: utmProj4(epsg),
        nodata: null, // NaN in the file, which isHole already treats as a hole
        sources: [{ filename: gcsMediaUrl(GEM15_BUCKET, object), band: 1, srcX: 0, srcY: 0, srcW: cols, srcH: rows, dstX: 0, dstY: 0, dstW: cols, dstH: rows, nodata: null }],
        meanSourceSpan: Math.max(cols, rows),
      } as VrtDoc
    })
    .catch((e) => { gemCellCache.delete(key); throw e })
  gemCellCache.set(key, p)
  return p
}

/** The one-cell VRTs of every GEM-15 cell a Web Mercator window touches. */
async function loadGem15Docs(version: string | undefined, band: string, minX: number, maxY: number, spanX: number, spanY: number, signal: AbortSignal, label: string): Promise<VrtDoc[]> {
  const [west, north] = mercToLngLat(minX, maxY)
  const [east, south] = mercToLngLat(minX + spanX, maxY - spanY)
  const lon0 = Math.floor(west), lon1 = Math.floor(east - 1e-9)
  const lat0 = Math.max(GEM15_INFO.bounds[1], Math.floor(south)), lat1 = Math.min(GEM15_INFO.bounds[3] - 1, Math.floor(north - 1e-9))
  const cells: [number, number][] = []
  for (let lon = lon0; lon <= lon1; lon++) for (let lat = lat0; lat <= lat1; lat++) cells.push([lon, lat])
  if (cells.length > GEM15_CELLS_PER_TILE) {
    throw new Error(`vrt://: ${label} spans ${cells.length} GEM-15 cells (limit ${GEM15_CELLS_PER_TILE}) - zoom in`)
  }
  const prefix = await gem15Folder(version)
  const docs = await Promise.all(cells.map(([lon, lat]) => loadGem15Cell(prefix, band.toLowerCase(), lon, lat, signal)))
  return docs.filter((d): d is VrtDoc => !!d)
}

/** The titiler endpoint the Settings keep (jotai atomWithStorage, a JSON
 *  string), read directly: this module has no atom access. */
function titilerEndpoint(): string {
  try {
    const raw = localStorage.getItem("titilerEndpoint")
    const v = raw ? JSON.parse(raw) : null
    if (typeof v === "string" && /^https?:\/\//.test(v)) return v.replace(/\/$/, "")
  } catch { /* no storage, or not JSON */ }
  return "https://titiler.xyz"
}

/** A GEM-15 map tile through titiler, one request per cell (see the header
 *  for why the DSM takes this road): Terrain-RGB with titiler's nodata mask
 *  kept, decoded by the same helper the difference protocol uses, composited
 *  where a cell has data. */
async function readGem15TitilerTile(version: string | undefined, band: string, z: number, x: number, y: number, signal: AbortSignal): Promise<Float32Array | null> {
  const span = (2 * ORIGIN) / 2 ** z
  const docs = await loadGem15Docs(version, band, -ORIGIN + x * span, ORIGIN - y * span, span, span, signal, `tile z${z}/${x}/${y}`)
  const base = titilerEndpoint()
  const tiles = await Promise.all(docs.map((d) => d.titilerUrl
    ? fetchDecodedTile(sharedTileCache, `${base}/cog/tiles/WebMercatorQuad/${z}/${x}/${y}.png?${TITILER_CACHE_KEY}&bidx=1&nodata=nan&resampling=bilinear&reproject=bilinear&algorithm=terrainrgb&url=${encodeURIComponent(d.titilerUrl)}`, "mapbox", signal)
    : null))
  let grid: Float32Array | null = null
  for (const t of tiles) {
    if (!t || t.width !== TILE_SIZE || t.height !== TILE_SIZE) continue
    if (!grid) grid = new Float32Array(TILE_SIZE * TILE_SIZE).fill(NaN)
    for (let i = 0; i < grid.length; i++) {
      if (Number.isFinite(grid[i])) continue
      if (t.valid && t.valid[i] === 0) continue
      grid[i] = t.data[i]
    }
  }
  return grid
}

// ---- Meta canopy height: which cells exist, and a tile through titiler ----

let chmCells: Promise<Uint8Array> | null = null
function loadChmCells(signal?: AbortSignal): Promise<Uint8Array> {
  if (chmCells) return chmCells
  const url = `${import.meta.env.BASE_URL}meta-chm/cells.bin`
  chmCells = fetch(url, { signal })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${url}`); return r.arrayBuffer() })
    .then((b) => {
      if (b.byteLength !== 2048 + 131072) throw new Error(`${url} is not the canopy height cell index`)
      return new Uint8Array(b)
    })
    .catch((e) => { chmCells = null; throw e })
  return chmCells
}

/** Whether the cell exists: two bitmaps, zoom 7 then zoom 10, see
 *  docs/scripts/build-meta-chm-index.mjs. */
function chmHasCell(cells: Uint8Array, z: number, x: number, y: number): boolean {
  const n = 2 ** z
  if (x < 0 || y < 0 || x >= n || y >= n) return false
  const bit = y * n + x
  return (cells[(z === CHM_COARSE_Z ? 0 : 2048) + (bit >> 3)] & (1 << (bit & 7))) !== 0
}

function chmCellUrl(z: number, x: number, y: number): string {
  let q = ""
  for (let i = z; i > 0; i--) q += ((x >> (i - 1)) & 1) + 2 * ((y >> (i - 1)) & 1)
  return `${CHM_BASE}/${z === CHM_COARSE_Z ? "dinov3_global_chm_v2_ml3_10m_mean" : "dinov3_global_chm_v2_ml3"}/chm/${q}.tif`
}

/** The files one tile is made of: its 1 m cell from zoom 15 where there is
 *  one, else its 10 m cell, or the 10 m cells under it below zoom 7. */
function chmFilesOfTile(cells: Uint8Array, z: number, x: number, y: number): string[] {
  if (z >= CHM_FINE_FROM) {
    const s = z - CHM_FINE_Z
    if (chmHasCell(cells, CHM_FINE_Z, x >> s, y >> s)) return [chmCellUrl(CHM_FINE_Z, x >> s, y >> s)]
  }
  if (z >= CHM_COARSE_Z) {
    const s = z - CHM_COARSE_Z
    return chmHasCell(cells, CHM_COARSE_Z, x >> s, y >> s) ? [chmCellUrl(CHM_COARSE_Z, x >> s, y >> s)] : []
  }
  const k = 2 ** (CHM_COARSE_Z - z), files: string[] = []
  for (let cy = y * k; cy < (y + 1) * k; cy++) {
    for (let cx = x * k; cx < (x + 1) * k; cx++) if (chmHasCell(cells, CHM_COARSE_Z, cx, cy)) files.push(chmCellUrl(CHM_COARSE_Z, cx, cy))
  }
  return files
}

/** A canopy height map tile through titiler, composited where a cell has
 *  data; null where no cell exists. */
async function readChmTile(z: number, x: number, y: number, signal: AbortSignal): Promise<Float32Array | null> {
  const files = chmFilesOfTile(await loadChmCells(signal), z, x, y)
  if (!files.length) return null
  if (files.length > 16) throw new Error(`vrt://: tile z${z}/${x}/${y} spans ${files.length} canopy height cells - zoom in`)
  const base = titilerEndpoint()
  const tiles = await Promise.all(files.map((f) =>
    fetchDecodedTile(sharedTileCache, `${base}/cog/tiles/WebMercatorQuad/${z}/${x}/${y}.png?${TITILER_CACHE_KEY}&resampling=bilinear&reproject=bilinear&algorithm=terrainrgb&url=${encodeURIComponent(f)}`, "mapbox", signal)))
  // Every file is known to exist, so a tile that did not come back is a
  // failed request, not a hole: failing the tile keeps it out of the result
  // cache and MapLibre asks again.
  if (tiles.some((t) => !t) && !signal.aborted) throw new Error(`vrt://: titiler did not answer for canopy height tile z${z}/${x}/${y}`)
  let grid: Float32Array | null = null
  for (const t of tiles) {
    if (!t || t.width !== TILE_SIZE || t.height !== TILE_SIZE) continue
    if (!grid) grid = new Float32Array(TILE_SIZE * TILE_SIZE).fill(NaN)
    for (let i = 0; i < grid.length; i++) {
      if (Number.isFinite(grid[i])) continue
      if (t.valid && t.valid[i] === 0) continue
      grid[i] = t.data[i]
    }
  }
  return grid
}

/** The canopy height over any Web Mercator window (the export's road),
 *  sampled from the titiler tiles of the zoom that matches the output. */
async function readChmWindow(minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number, signal: AbortSignal, label: string): Promise<Float32Array | null> {
  const z = Math.max(CHM_INFO.minzoom, Math.min(CHM_INFO.maxzoom, Math.ceil(Math.log2((2 * ORIGIN * W) / (TILE_SIZE * spanX)))))
  const span = (2 * ORIGIN) / 2 ** z
  const x0 = Math.floor((minX + ORIGIN) / span), x1 = Math.floor((minX + spanX + ORIGIN - 1e-6) / span)
  const y0 = Math.floor((ORIGIN - maxY) / span), y1 = Math.floor((ORIGIN - maxY + spanY - 1e-6) / span)
  const count = (x1 - x0 + 1) * (y1 - y0 + 1)
  if (count > 400) throw new Error(`vrt://: ${label} spans ${count} canopy height tiles (limit 400) - reduce the area or the resolution`)
  const out = new Float32Array(W * H).fill(NaN)
  let any = false
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const tile = await readChmTile(z, tx, ty, signal)
      if (!tile) continue
      any = true
      const left = -ORIGIN + tx * span, top = ORIGIN - ty * span
      const c0 = Math.max(0, Math.floor(((left - minX) / spanX) * W)), c1 = Math.min(W, Math.ceil(((left + span - minX) / spanX) * W))
      const r0 = Math.max(0, Math.floor(((maxY - top) / spanY) * H)), r1 = Math.min(H, Math.ceil(((maxY - top + span) / spanY) * H))
      for (let r = r0; r < r1; r++) {
        const v = Math.floor(((top - (maxY - ((r + 0.5) / H) * spanY)) / span) * TILE_SIZE)
        if (v < 0 || v >= TILE_SIZE) continue
        for (let c = c0; c < c1; c++) {
          const u = Math.floor(((minX + ((c + 0.5) / W) * spanX - left) / span) * TILE_SIZE)
          if (u < 0 || u >= TILE_SIZE) continue
          out[r * W + c] = tile[v * TILE_SIZE + u]
        }
      }
    }
  }
  return any ? out : null
}

type Transform = (x: number, y: number) => [number, number]

const IS_MERCATOR = /Pseudo-Mercator|EPSG["':,\s]*(?:3857|3785|900913)\b/i
const EPSG_CODE = /^(?:EPSG:|urn:ogc:def:crs:EPSG(?:::|:[^:]*:))(\d+)$/i

// proj4 ships definitions for WGS84, 4326, 3857 and a handful more; anything
// else has to be looked up. epsg.io serves a plain proj4 string per code, which
// is the same lookup TerraDrawSystem.tsx already does for a GeoPackage's SRS.
const defCache = new Map<string, Promise<string>>()
// Codes the library's VRTs use, spelled with a Helmert shift proj4js can
// apply. epsg.io's own string for 27700 says `+nadgrids=uk_os_OSTN15...tif`,
// a grid file proj4js cannot load: every transform then came back undefined
// and the Scotland VRTs never drew (getVrtInfo died on "reading 'x'").
const KNOWN_SRS: Record<string, string> = {
  "27700": "+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs",
  "2154": "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  "3035": "+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  "2056": "+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs",
  "25832": "+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  "25833": "+proj=utm +zone=33 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  "28992": "+proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +towgs84=565.4171,50.3319,465.5524,1.9342,-1.6677,9.1019,4.0725 +units=m +no_defs",
  "2193": "+proj=tmerc +lat_0=0 +lon_0=173 +k=0.9996 +x_0=1600000 +y_0=10000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  "4674": "+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs",
}
export function resolveSrs(srs: string): Promise<string> {
  const code = EPSG_CODE.exec(srs.trim())
  if (!code) return Promise.resolve(srs)            // already WKT or a proj4 string
  const id = code[1]
  if (id === "4326") return Promise.resolve("WGS84")
  if (id === "3857") return Promise.resolve("EPSG:3857")
  if (KNOWN_SRS[id]) return Promise.resolve(KNOWN_SRS[id])
  const n = Number(id)
  if ((n >= 32601 && n <= 32660) || (n >= 32701 && n <= 32760)) return Promise.resolve(utmProj4(n))
  const hit = defCache.get(id)
  if (hit) return hit
  // The whole EPSG registry as WKT2, 309 KB gzipped, bundled
  // (@developmentseed/epsg) and loaded on the first code the table above does
  // not know: no network, so it works offline and in the desktop app. proj4js
  // reads WKT2 and knows the common datums by name (OSGB36 comes out the same
  // as the Helmert string above, to the decimetre); a datum it does not know
  // is taken as its ellipsoid alone, which is why RD New (28992, 169 m off
  // that way) stays in the table. epsg.io is the last resort.
  const p = loadEpsgDb()
    .then((db) => db.get(n))
    .catch(() => undefined)
    .then((wkt) => wkt ?? fetch(`https://epsg.io/${id}.proj4`)
      .then((r) => { if (!r.ok) throw new Error(`no proj4 definition for EPSG:${id}`); return r.text() })
      // A grid-shift file is nothing proj4js can fetch, and `+type=crs` is
      // noise to it: drop both, which leaves the datum as the ellipsoid.
      .then((t) => t.trim().replace(/\s\+nadgrids=\S+/g, "").replace(/\s\+type=crs\b/g, "")))
    .catch((e) => { defCache.delete(id); throw e })
  defCache.set(id, p)
  return p
}

let epsgDb: Promise<Map<number, string>> | null = null
function loadEpsgDb(): Promise<Map<number, string>> {
  if (!epsgDb) {
    epsgDb = Promise.all([import("@developmentseed/epsg/all"), import("@developmentseed/epsg/all.csv.gz?url")])
      .then(([mod, asset]) => mod.default(asset.default))
      .catch((e) => { epsgDb = null; throw e })
  }
  return epsgDb
}

/** Web Mercator metres <-> the VRT's own CRS. One converter per CRS string,
 *  kept: the GEM-15 path asks for the same UTM zone on every tile. */
const transformCache = new Map<string, Promise<{ toVrt: Transform; toMerc: Transform }>>()
function makeTransforms(srs: string | null): Promise<{ toVrt: Transform; toMerc: Transform }> {
  const identity: Transform = (x, y) => [x, y]
  if (!srs || IS_MERCATOR.test(srs)) return Promise.resolve({ toVrt: identity, toMerc: identity })
  const hit = transformCache.get(srs)
  if (hit) return hit
  const p = Promise.all([import("proj4").then((m) => m.default), resolveSrs(srs)]).then(([proj4, def]) => {
    const conv = proj4("EPSG:3857", def)
    return {
      toVrt: ((x, y) => conv.forward([x, y]) as [number, number]) as Transform,
      toMerc: ((x, y) => conv.inverse([x, y]) as [number, number]) as Transform,
    }
  }).catch((e) => { transformCache.delete(srs); throw e })
  transformCache.set(srs, p)
  return p
}

const mercToLngLat = (x: number, y: number): [number, number] => [
  (x / ORIGIN) * 180,
  (Math.atan(Math.exp((y / ORIGIN) * Math.PI)) * 360) / Math.PI - 90,
]

/**
 * Geographic bounds and a usable zoom range for a VRT, read from the same
 * parsed index the protocol uses. Feeds the max-bounds fence and the source's
 * minzoom/maxzoom: a VRT has no COG header for `useCogMetadata` to detect
 * either from, so without this it falls back to a flat 0-20.
 */
export async function getVrtInfo(vrtUrl: string, signal?: AbortSignal): Promise<VrtInfo> {
  if (isGem15Url(vrtUrl)) return GEM15_INFO
  if (CHM_RE.test(vrtUrl)) return CHM_INFO
  const ob = OB_RE.exec(vrtUrl)
  if (ob) return obInfo(ob[1], signal)
  const vrt = await loadVrt(vrtUrl, signal)
  const { toMerc } = await makeTransforms(vrt.srs)
  const [ox, pxW, , oy, , pxH] = vrt.gt

  // For a projected CRS the edges bow, so the extremes are taken over a coarse
  // sample of the whole boundary rather than the four corners alone.
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity
  const N = 16
  for (let i = 0; i <= N; i++) {
    for (const [px, py] of [
      [(i / N) * vrt.width, 0], [(i / N) * vrt.width, vrt.height],
      [0, (i / N) * vrt.height], [vrt.width, (i / N) * vrt.height],
    ]) {
      const [mx, my] = toMerc(ox + px * pxW, oy + py * pxH)
      const [lng, lat] = mercToLngLat(mx, my)
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
      west = Math.min(west, lng); east = Math.max(east, lng)
      south = Math.min(south, lat); north = Math.max(north, lat)
    }
  }

  // Resolution, measured over a short step at the raster CENTRE rather than
  // across the full width. The full-width version silently collapsed on a
  // global mosaic: proj4 normalises longitude 180 to -180, so AW3D30's two
  // edges projected to the same mercator x and the whole 30 m grid read as
  // zero metres per pixel (maxzoom 22, minzoom 22, every tile refused).
  const cx = vrt.width / 2, cy = vrt.height / 2
  const step = Math.max(1, Math.round(vrt.width / 100))
  const a = toMerc(ox + cx * pxW, oy + cy * pxH)
  const b = toMerc(ox + (cx + step) * pxW, oy + cy * pxH)
  // Mercator metres, not ground metres: that is the unit maplibre's zoom is
  // defined in, so the comparison against a tile's span is apples to apples.
  const metresPerPixel = Math.abs(b[0] - a[0]) / step

  // maxzoom: the zoom whose 256 px tile is about as fine as one source pixel.
  const maxzoom = Math.max(0, Math.min(22, Math.round(Math.log2((2 * ORIGIN) / (TILE_SIZE * metresPerPixel)))))

  // The same normalisation understates the east edge of a whole-world mosaic
  // by one sample step, so a raster that spans the full mercator width is
  // taken at its word.
  if (metresPerPixel * vrt.width >= 2 * ORIGIN * 0.999) { west = -180; east = 180 }
  // A projection that failed on every sample would leave +-Infinity here and
  // a fence the size of a point; the whole world is the safer wrong answer.
  if (![west, south, east, north].every(Number.isFinite) || east <= west || north <= south) { west = -180; south = -85; east = 180; north = 85 }

  // minzoom: below the zoom where a tile spans a handful of source footprints,
  // one tile is more Range-reads than it is worth. The target here is well
  // under MAX_SOURCES_PER_TILE — that is the hard refusal, this is the zoom
  // where browsing stays comfortable.
  const tileSpanPx = vrt.meanSourceSpan * Math.sqrt(MINZOOM_TARGET_SOURCES)
  const minzoom = Math.max(0, Math.min(maxzoom, Math.ceil(Math.log2((2 * ORIGIN) / (tileSpanPx * metresPerPixel)))))

  return { bounds: [west, south, east, north], maxzoom, minzoom, sourceCount: vrt.sources.length }
}

/**
 * Every pixel of a 256 tile, in VRT pixel space, via an approximating
 * transformer refined until it is within `APPROX_MAX_ERR_PX` of the real
 * projection. See the caller for why.
 */
function projectTilePixels(
  toPixel: (mercX: number, mercY: number) => [number, number],
  minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number,
) {
  const at = (col: number, row: number) =>
    toPixel(minX + (col / W) * spanX, maxY - (row / H) * spanY)

  let cells = APPROX_GRID
  let nodes = cells + 1
  let gx = new Float64Array(0), gy = new Float64Array(0)
  const maxCells = Math.max(W, H)
  for (;;) {
    nodes = cells + 1
    gx = new Float64Array(nodes * nodes)
    gy = new Float64Array(nodes * nodes)
    const stepX = W / cells, stepY = H / cells
    for (let r = 0; r < nodes; r++) {
      for (let c = 0; c < nodes; c++) {
        const [px, py] = at(c * stepX, r * stepY)
        gx[r * nodes + c] = px
        gy[r * nodes + c] = py
      }
    }
    if (cells >= maxCells) break                 // a node per pixel: exact
    // The tolerance is in OUTPUT pixels, like GDAL's -et, so it has to be
    // scaled by how many source pixels one output pixel covers. Getting this
    // wrong is not academic: an error of 3.5 source pixels sounds alarming and
    // is 0.011 of an output pixel at z9, while the same 3.5 at z18 would be a
    // visible smear. The span of the corner grid gives the scale directly.
    const sourcePxPerOutputPx = Math.max(
      Math.hypot(gx[nodes - 1] - gx[0], gy[nodes - 1] - gy[0]) / W,
      Math.hypot(gx[nodes * (nodes - 1)] - gx[0], gy[nodes * (nodes - 1)] - gy[0]) / H,
    ) || 1
    const tolerance = APPROX_MAX_ERR_PX * sourcePxPerOutputPx

    // Bilinear error over a cell is not reliably worst at its centre - for a
    // conic projection the centre can sit near a zero of the error while the
    // edges do not - so each probed cell is sampled at its centre AND its four
    // edge midpoints. Probing the centre alone accepted a single-quad fit that
    // was really 0.89 px out.
    let worst = 0
    const stride = Math.max(1, cells >> 2)
    for (let r = 0; r < cells; r += stride) {
      for (let c = 0; c < cells; c += stride) {
        const a = r * nodes + c, b = a + 1, d = a + nodes, e = d + 1
        for (const [fx, fy] of [[0.5, 0.5], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]]) {
          const ix = (gx[a] * (1 - fx) + gx[b] * fx) * (1 - fy) + (gx[d] * (1 - fx) + gx[e] * fx) * fy
          const iy = (gy[a] * (1 - fx) + gy[b] * fx) * (1 - fy) + (gy[d] * (1 - fx) + gy[e] * fx) * fy
          const [ex, ey] = at((c + fx) * stepX, (r + fy) * stepY)
          if (!Number.isFinite(ex) || !Number.isFinite(ey)) continue
          worst = Math.max(worst, Math.hypot(ix - ex, iy - ey))
        }
      }
    }
    if (worst <= tolerance) break
    cells *= 2
  }

  const vx = new Float64Array(W * H)
  const vy = new Float64Array(W * H)
  let minVX = Infinity, minVY = Infinity, maxVX = -Infinity, maxVY = -Infinity
  const cellX = W / cells, cellY = H / cells
  for (let row = 0; row < H; row++) {
    const fy = (row + 0.5) / cellY
    const r0 = Math.min(cells - 1, Math.floor(fy)), ty = fy - r0
    for (let col = 0; col < W; col++) {
      const fx = (col + 0.5) / cellX
      const c0 = Math.min(cells - 1, Math.floor(fx)), tx = fx - c0
      const a = r0 * nodes + c0, b = a + 1, d = a + nodes, e = d + 1
      const px = (gx[a] * (1 - tx) + gx[b] * tx) * (1 - ty) + (gx[d] * (1 - tx) + gx[e] * tx) * ty
      const py = (gy[a] * (1 - tx) + gy[b] * tx) * (1 - ty) + (gy[d] * (1 - tx) + gy[e] * tx) * ty
      const i = row * W + col
      vx[i] = px; vy[i] = py
      if (Number.isFinite(px) && Number.isFinite(py)) {
        if (px < minVX) minVX = px
        if (px > maxVX) maxVX = px
        if (py < minVY) minVY = py
        if (py > maxVY) maxVY = py
      }
    }
  }
  return { vx, vy, minVX, minVY, maxVX, maxVY }
}

/** The VRT's values over a Web Mercator window (minX, maxY, spans in
 *  metres) at W x H pixels, NaN where no source has data; null when no source
 *  file touches the window. Shared by the tile handler (256 x 256) and the
 *  region reader the export uses (readVrtRegion). */
async function readVrtGrid(
  vrtUrl: string, minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number,
  signal: AbortSignal, label: string, maxSources: number, maxReadPixels: number,
): Promise<Float32Array | null> {
  if (CHM_RE.test(vrtUrl)) return readChmWindow(minX, maxY, spanX, spanY, W, H, signal, label)
  const gem = GEM15_RE.exec(vrtUrl), ob = OB_RE.exec(vrtUrl)
  const docs = gem
    ? await loadGem15Docs(gem[1], gem[2], minX, maxY, spanX, spanY, signal, label)
    : ob
      ? await loadObDocs(ob[1], minX, maxY, spanX, spanY, signal, label)
      : [await loadVrt(vrtUrl, signal)]
  // One VRT is the usual case. Several (the GEM-15 cells, each in its own UTM
  // zone) are read at once and composited where the earlier ones have no
  // data; the cells do not overlap, so the order does not matter.
  const grids = await Promise.all(docs.map((doc) => readDocGrid(doc, minX, maxY, spanX, spanY, W, H, signal, label, maxSources, maxReadPixels)))
  let grid: Float32Array | null = null
  for (const g of grids) {
    if (!g) continue
    if (!grid) { grid = g; continue }
    for (let i = 0; i < g.length; i++) if (!Number.isFinite(grid[i]) && Number.isFinite(g[i])) grid[i] = g[i]
  }
  return grid
}

async function readDocGrid(
  vrt: VrtDoc, minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number,
  signal: AbortSignal, label: string, maxSources: number, maxReadPixels: number,
): Promise<Float32Array | null> {
  const { toVrt } = await makeTransforms(vrt.srs)
  const [ox, pxW, , oy, , pxH] = vrt.gt


  // Every output pixel's position in VRT pixel space, computed once up front
  // rather than once per source: a tile commonly straddles several.
  //
  // Not one proj4 call per pixel. GDAL's warper does not do that either: it
  // builds an *approximate* transformer, evaluating the real projection on a
  // coarse grid and interpolating between the nodes, subdividing while the
  // error is above a threshold (`-et`, 0.125 px by default). Same idea here.
  // 65 536 proj4 calls per tile measured 21 ms of main-thread time each, and
  // 16 tiles of that in a viewport is a third of a second of jank; the grid is
  // well under 1 ms.
  //
  // The grid starts at APPROX_GRID cells and doubles while a probe says the
  // error is too big, because the error is quadratic in cell size and so
  // depends entirely on zoom: over LAMB93, a 16-cell grid is 930 px out at z3,
  // 0.2 px at z9 and 5e-5 px at z15. Every mosaic's own derived minzoom keeps
  // it in the harmless end of that range, but a source with a hand-set minzoom
  // should not have to know that.
  const { vx, vy, minVX, minVY, maxVX, maxVY } = projectTilePixels(
    (mx, my) => { const [wx, wy] = toVrt(mx, my); return [(wx - ox) / pxW, (wy - oy) / pxH] },
    minX, maxY, spanX, spanY, W, H,
  )
  if (!Number.isFinite(minVX) || maxVX <= 0 || maxVY <= 0 || minVX >= vrt.width || minVY >= vrt.height) {
    return null
  }

  const touched = vrt.sources.filter((s) =>
    s.dstX < maxVX && s.dstX + s.dstW > minVX && s.dstY < maxVY && s.dstY + s.dstH > minVY)
  if (!touched.length) return null
  if (touched.length > maxSources) {
    throw new Error(`vrt://: ${label} spans ${touched.length} source files (limit ${maxSources}) - zoom in, or serve this source through titiler`)
  }

  // Kept: a dynamic import costs about 2 ms each time, even once loaded.
  const { fromUrl, Pool } = await (geotiffModule ??= import("geotiff"))
  if (rasterComputeInWorker() && !decoderPool) {
    decoderPool = new Pool(Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2)))
  }
  const pool = rasterComputeInWorker() ? decoderPool ?? undefined : undefined
  const openTiff = (url: string) => {
    const hit = tiffCache.get(url)
    if (hit) return hit
    const p = fromUrl(url).catch((e: unknown) => { tiffCache.delete(url); throw e })
    tiffCache.set(url, p)
    return p
  }

  // Read each touched source once, over just the window this tile needs and at
  // roughly the tile's own resolution: geotiff picks an overview for the
  // requested width/height, which is what keeps a coarse zoom affordable.
  const reads = await Promise.all(touched.map(async (s) => {
    // One pixel of margin, so the bilinear step below has both neighbours at
    // a tile's edge and adjacent tiles agree there.
    const x0 = Math.max(s.dstX, Math.floor(minVX) - 1), x1 = Math.min(s.dstX + s.dstW, Math.ceil(maxVX) + 1)
    const y0 = Math.max(s.dstY, Math.floor(minVY) - 1), y1 = Math.min(s.dstY + s.dstH, Math.ceil(maxVY) + 1)
    if (x1 <= x0 || y1 <= y0) return null
    // Virtual-raster window -> this source's own pixel window.
    const sx = s.srcW / s.dstW, sy = s.srcH / s.dstH
    const win: [number, number, number, number] = [
      Math.max(0, Math.floor(s.srcX + (x0 - s.dstX) * sx)),
      Math.max(0, Math.floor(s.srcY + (y0 - s.dstY) * sy)),
      Math.min(s.srcX + s.srcW, Math.ceil(s.srcX + (x1 - s.dstX) * sx)),
      Math.min(s.srcY + s.srcH, Math.ceil(s.srcY + (y1 - s.dstY) * sy)),
    ]
    if (win[2] <= win[0] || win[3] <= win[1]) return null
    const outW = Math.max(1, Math.min(W, win[2] - win[0]))
    const outH = Math.max(1, Math.min(H, win[3] - win[1]))
    try {
      const tiff = await openTiff(s.filename)
      // A file with no overviews has to decode its full-resolution window
      // however small the output is - Haiti's 1.5 m mosaic took 15 s for one
      // z11 tile that way (12 500 x 12 400 source pixels for a 256 x 256
      // output). Refusing beats a stalled map: the zoom range getVrtInfo
      // derives normally keeps maplibre above this, and titiler, which has
      // GDAL's own overview handling, is one switch away.
      if (!levelCache.has(s.filename)) {
        levelCache.set(s.filename, (tiff.getImageCount() as Promise<number>)
          .catch((e: unknown) => { levelCache.delete(s.filename); throw e }))
      }
      const levels = await levelCache.get(s.filename)!
      const decoded = Math.max(outW * outH, ((win[2] - win[0]) * (win[3] - win[1])) / 4 ** (levels - 1))
      if (decoded > maxReadPixels) return { tooLarge: Math.round(decoded / 1e6) }
      // Nearest, NOT bilinear: these mosaics carry a nodata sentinel in the
      // same band (-99999 for RGE ALTI), and interpolating across its edge
      // produced values like -11 650 m - inside every sane guard, and a
      // kilometres-deep gash along every source boundary.
      const read = () => tiff.readRasters({ window: win, width: outW, height: outH, resampleMethod: "nearest", fillValue: NaN, samples: [s.band - 1], signal, pool })
      // Up to five attempts, 0.4, 0.8, 1.6 then 3.2 s apart: under a busy
      // tile queue a range read times out or drops far more often than a file
      // is really gone, and a tile that fails stays blank until MapLibre asks
      // for it again (the next pan or zoom).
      let rasters
      for (let attempt = 0; ; attempt++) {
        try {
          rasters = await read()
          break
        } catch (e) {
          if (attempt >= 4 || signal.aborted || await fileIsGone(s.filename)) throw e
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt))
        }
      }
      const band = (Array.isArray(rasters) ? rasters[0] : rasters) as unknown as ArrayLike<number>
      return { s, win, outW, outH, band }
    } catch (e) {
      if (signal.aborted) throw e
      // A file that is really not there (403, 404, 410) is a hole, as it
      // would be in GDAL: a mosaic of thousands routinely has a few. Anything
      // else - a timeout, a dropped connection, a 5xx - fails the whole
      // tile. It used to draw a hole too, and the result cache then kept that
      // hole for the session: blank bands in every derived mode and straight
      // "0 m" contour edges that never healed. A failed tile is not cached,
      // and MapLibre asks again the next time the tile is needed.
      if (await fileIsGone(s.filename)) return null
      throw e
    }
  }))
  const tooLarge = reads.find((r): r is { tooLarge: number } => !!r && "tooLarge" in r)
  const usable = reads.filter((r): r is Exclude<typeof r, null | { tooLarge: number }> => !!r && !("tooLarge" in r))
  // A partial composite would draw the refused file's area as a hole, which
  // reads as "no data here" rather than "too expensive to read" - so one
  // oversized source fails the tile outright.
  if (tooLarge) {
    throw new Error(`vrt://: ${label} would decode ~${tooLarge.tooLarge} Mpx from one source file - zoom in, or serve this source through titiler`)
  }
  if (!usable.length) return null

  // The range guards are the usual DEM sentinels: OpenTopography's LiDAR
  // mosaics carry +1.70141e38 (the float32 max GDAL writes as nodata), which
  // would otherwise encode as ground somewhere past the top of the ramp.
  const isHole = (v: number, nd: number | null) =>
    !Number.isFinite(v) || (nd != null && v === nd) || v < -12000 || v > 9000

  const grid = new Float32Array(W * H)
  for (let row = 0; row < H; row++) {
    for (let col = 0; col < W; col++) {
      const i = row * W + col
      const px = vx[i], py = vy[i]
      let value = NaN
      // Last source wins where two overlap, which is GDAL's own z-order: a VRT
      // lists its sources in painting order.
      for (const r of usable) {
        if (!r) continue
        const { s, win, outW, outH, band } = r
        if (px < s.dstX || px >= s.dstX + s.dstW || py < s.dstY || py >= s.dstY + s.dstH) continue
        const sxPix = s.srcX + (px - s.dstX) * (s.srcW / s.dstW)
        const syPix = s.srcY + (py - s.dstY) * (s.srcH / s.dstH)
        const fu = ((sxPix - win[0]) / (win[2] - win[0])) * outW
        const fv = ((syPix - win[1]) / (win[3] - win[1])) * outH
        const u = Math.floor(fu), v = Math.floor(fv)
        if (u < 0 || v < 0 || u >= outW || v >= outH) continue
        const nd = s.nodata ?? vrt.nodata
        const sample = band[v * outW + u]
        if (isHole(sample, nd)) continue
        value = sample
        // Bilinear between the four nearest pixel centres when the tile is
        // finer than the read (zoomed past the source, GEM-15's 15 m cells at
        // z13 looked like a staircase in every hillshade). In the composite,
        // not in readRasters: the read stays nearest so it never blends a
        // nodata sentinel (see above), and here a neighbour that is a hole,
        // or off the window, keeps the nearest value instead.
        if (outW < W || outH < H) {
          const gx = fu - 0.5, gy = fv - 0.5
          const x0 = Math.floor(gx), y0 = Math.floor(gy)
          if (x0 >= 0 && y0 >= 0 && x0 + 1 < outW && y0 + 1 < outH) {
            const a = band[y0 * outW + x0], b = band[y0 * outW + x0 + 1]
            const c = band[(y0 + 1) * outW + x0], d = band[(y0 + 1) * outW + x0 + 1]
            if (!isHole(a, nd) && !isHole(b, nd) && !isHole(c, nd) && !isHole(d, nd)) {
              const tx = gx - x0, ty = gy - y0
              value = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
            }
          }
        }
      }
      grid[i] = value
    }
  }
  return grid
}

/** Marker the source builder appends to a gem15:// URL when the user has
 *  chosen titiler for the source (see the header). */
const VIA_TITILER = "#titiler"

export async function vrtProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const m = params.url.match(VRT_URL_RE)
  if (!m) throw new Error(`Invalid vrt protocol URL: ${params.url}`)
  const [, encoded, zS, xS, yS] = m
  const decoded = decodeURIComponent(encoded)
  const viaTitiler = decoded.endsWith(VIA_TITILER)
  const vrtUrl = viaTitiler ? decoded.slice(0, -VIA_TITILER.length) : decoded
  const z = parseInt(zS, 10), x = parseInt(xS, 10), y = parseInt(yS, 10)
  const signal = abortController.signal

  const span = (2 * ORIGIN) / 2 ** z
  const gem = GEM15_RE.exec(vrtUrl)
  const grid = CHM_RE.test(vrtUrl)
    ? await readChmTile(z, x, y, signal)
    : gem && viaTitiler
    ? await readGem15TitilerTile(gem[1], gem[2], z, x, y, signal)
    : await readVrtGrid(vrtUrl, -ORIGIN + x * span, ORIGIN - y * span, span, span, TILE_SIZE, TILE_SIZE,
      signal, `tile z${z}/${x}/${y}`, MAX_SOURCES_PER_TILE, MAX_READ_PIXELS)
  if (!grid) throw new TileNotFound(params.url)

  const out = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4)
  const out32 = pixelView(out)
  for (let i = 0; i < grid.length; i++) {
    const value = grid[i]
    const hole = !Number.isFinite(value)
    // Same alpha-254 hole convention as demdiff:// and the COG reader: a
    // transparent pixel premultiplies to RGB 0, which in Terrain-RGB is
    // -10 000 m, so a nodata edge would draw a 10 km cliff. See
    // /docs/dev/demdiff-protocol.
    writeTerrainrgbPx(out, out32, i, hole ? 0 : value, hole ? 254 : 255)
  }
  return { data: await toTileImage(out, TILE_SIZE, TILE_SIZE) }
}

const REGION_CHUNK = 2048
const mercXOf = (lon: number) => (EARTH * lon * Math.PI) / 180
const mercYOf = (lat: number) => EARTH * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))

/** An export's whole area in one pass per source file instead of one per
 *  tile: W x H pixels over a lon/lat bbox, rows spaced in Web Mercator (the
 *  export resamples to its own grid). Read in chunks of REGION_CHUNK so the
 *  per-pixel coordinate arrays stay small; a source file is range-read once
 *  per chunk it touches, with geotiff's block cache in between. */
export async function readVrtRegion(
  vrtUrl: string, bbox: [number, number, number, number], W: number, H: number, signal: AbortSignal,
): Promise<Float32Array> {
  const [w, s, e, n] = bbox
  const minX = mercXOf(w), maxX = mercXOf(e), maxY = mercYOf(n), minY = mercYOf(s)
  const out = new Float32Array(W * H).fill(NaN)
  for (let cy = 0; cy < H; cy += REGION_CHUNK) {
    for (let cx = 0; cx < W; cx += REGION_CHUNK) {
      if (signal.aborted) throw new DOMException("aborted", "AbortError")
      const cw = Math.min(REGION_CHUNK, W - cx), ch = Math.min(REGION_CHUNK, H - cy)
      const x0 = minX + ((maxX - minX) * cx) / W, y0 = maxY - ((maxY - minY) * cy) / H
      const grid = await readVrtGrid(vrtUrl, x0, y0, ((maxX - minX) * cw) / W, ((maxY - minY) * ch) / H, cw, ch,
        signal, "this export", 400, 256e6)
      if (!grid) continue
      for (let r = 0; r < ch; r++) out.set(grid.subarray(r * cw, (r + 1) * cw), (cy + r) * W + cx)
    }
  }
  return out
}

/** The tile template for a VRT read in-browser: `vrt://<url>/{z}/{x}/{y}`.
 *  `viaTitiler` only means something for a gem15:// URL, whose cells titiler
 *  can serve one by one; an openbuildings:// URL has no titiler road and a
 *  metachm:// URL has no other. */
export function buildVrtUrl(vrtUrl: string, viaTitiler = false): string {
  return `vrt://${encodeURIComponent(viaTitiler && GEM15_RE.test(vrtUrl) ? vrtUrl + VIA_TITILER : vrtUrl)}/{z}/{x}/{y}`
}
