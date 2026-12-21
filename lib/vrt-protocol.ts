import { pixelView, writeTerrainrgbPx } from "./elevation-encoding"
import { toTileImage, type TileImage } from "./tile-image"
import { rasterComputeInWorker } from "./raster-compute-pool"
import { sharedTileCache, fetchDecodedTile } from "./normal-derived-protocol"
import { TITILER_CACHE_KEY } from "./titiler-health"
// The VRT reader itself (the index, the projection, the source reads, the
// composite) is @iconem/maplibre-dem-formats/vrt (packages/maplibre-dem-formats).
// This file keeps the vrt:// address, the Terrain-RGB tile, and the sources
// that are not one VRT file: GEM-15, Open Buildings 2.5D and the canopy
// height maps, which build their indexes per tile (below).
import {
  getVrtInfo as getPlainVrtInfo, loadVrt, mercToLngLat, readRegion, readVrtDocsGrid, resolveSrs, setEpsgLookup, setVrtDecoderPool, utmProj4,
  type VrtDoc, type VrtInfo, type VrtSource,
} from "@iconem/maplibre-dem-formats/vrt"
import { TileNotFound } from "@iconem/maplibre-dem-formats"

export { resolveSrs, type VrtInfo }
// geotiff's decoder pool for the VRT reads, behind the same switch as the raster pool.
setVrtDecoderPool(() => rasterComputeInWorker())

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
/** Ceiling on the source pixels one tile may decode from a single file. */
const MAX_READ_PIXELS = 8e6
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

// The whole EPSG registry as WKT2, 309 KB gzipped, bundled
// (@developmentseed/epsg) and loaded on the first code the package's own
// table does not know: no network, so it works offline and in the desktop
// app. The package's resolveSrs asks it before epsg.io.
let epsgDb: Promise<Map<number, string>> | null = null
function loadEpsgDb(): Promise<Map<number, string>> {
  if (!epsgDb) {
    epsgDb = Promise.all([import("@developmentseed/epsg/all"), import("@developmentseed/epsg/all.csv.gz?url")])
      .then(([mod, asset]) => mod.default(asset.default))
      .catch((e) => { epsgDb = null; throw e })
  }
  return epsgDb
}
setEpsgLookup((code) => loadEpsgDb().then((db) => db.get(code)))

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
  return getPlainVrtInfo(vrtUrl, signal)
}

/** The VRT's values over a Web Mercator window (minX, maxY, spans in
 *  metres) at W x H pixels, NaN where no source has data; null when no source
 *  file touches the window. Shared by the tile handler (256 x 256) and the
 *  region reader the export uses (readVrtRegion). The cell-routed addresses
 *  are resolved here; the reading is the package's. */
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
  return readVrtDocsGrid(docs, minX, maxY, spanX, spanY, W, H, signal, label, maxSources, maxReadPixels)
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

/** An export's whole area in one pass per source file instead of one per
 *  tile: W x H pixels over a lon/lat bbox, rows spaced in Web Mercator (the
 *  export resamples to its own grid). The package's readRegion, in chunks. */
export function readVrtRegion(
  vrtUrl: string, bbox: [number, number, number, number], W: number, H: number, signal: AbortSignal,
): Promise<Float32Array> {
  return readRegion((minX, maxY, spanX, spanY, w, h) => readVrtGrid(vrtUrl, minX, maxY, spanX, spanY, w, h, signal, "this export", 400, 256e6), bbox, W, H, signal)
}

/** The tile template for a VRT read in-browser: `vrt://<url>/{z}/{x}/{y}`.
 *  `viaTitiler` only means something for a gem15:// URL, whose cells titiler
 *  can serve one by one; an openbuildings:// URL has no titiler road and a
 *  metachm:// URL has no other. */
export function buildVrtUrl(vrtUrl: string, viaTitiler = false): string {
  return `vrt://${encodeURIComponent(viaTitiler && GEM15_RE.test(vrtUrl) ? vrtUrl + VIA_TITILER : vrtUrl)}/{z}/{x}/{y}`
}
