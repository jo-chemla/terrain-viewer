// A GDAL VRT mosaic read in the browser: an XML index over many GeoTIFFs
// (usually COGs), each landing on a rectangle of one virtual raster.
//
//   import { vrtDem, getVrtInfo } from "@iconem/maplibre-dem-formats/vrt"
//   const info = await getVrtInfo("https://example.org/mosaic.vrt")
//   const mosaic = vrtDem(maplibregl, { url: "https://example.org/mosaic.vrt", ...info })
//   map.addSource("dem", mosaic.source)
//
// Three steps per tile: which sources the tile touches, a window read of
// each at about the tile's resolution (geotiff.js picks the overview), and a
// composite, last source on top. The VRT's projection (`<SRS>`, or `?a_srs=`
// in the address) is turned into a transform by proj4, evaluated on a coarse
// grid and interpolated, refined to an eighth of a pixel, as GDAL's warper.
//
// What it does not do: a ComplexSource's scale, offset or LUT (its NODATA is
// honoured); several bands combined into one; sources that are themselves
// VRTs; a rotated GeoTransform. A tile that touches more files than
// `maxSourcesPerTile` is refused: getVrtInfo derives a `minzoom` that keeps
// the map above that.
//
// An index is parsed with the page's DOMParser; in Node, give a global
// DOMParser that knows querySelector by tag name.
import { createFormat, type DemFormat, type ElevationRaster, type FormatOptions, type MapLibreProtocols } from "./format.ts"

const TILE_SIZE = 256
const EARTH = 6378137
const ORIGIN = Math.PI * EARTH
/** What `getVrtInfo` aims for when it derives a minzoom (see there). */
const MINZOOM_TARGET_SOURCES = 4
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


export interface VrtSource {
  filename: string
  /** 1-based `<SourceBand>`; a mosaic of multi-band files needs it, e.g. the
   *  Open Buildings tiles whose height is band 2 of three. */
  band: number
  srcX: number; srcY: number; srcW: number; srcH: number
  dstX: number; dstY: number; dstW: number; dstH: number
  nodata: number | null
}

export interface VrtDoc {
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


/** Whether the block decompression of the reads runs in geotiff.js's worker
 *  pool. Off by default (the pool needs the bundler to serve geotiff's
 *  worker); an application turns it on, or gives a function asked at each read. */
let decoderPoolOn: () => boolean = () => false
export function setVrtDecoderPool(on: boolean | (() => boolean)): void {
  decoderPoolOn = typeof on === "function" ? on : () => on
}

/** A table of projections asked before epsg.io for a code this file does not
 *  know: the definition (WKT or a proj4 string) of an EPSG code, or undefined. */
let epsgLookup: ((code: number) => Promise<string | undefined>) | null = null
export function setEpsgLookup(lookup: ((code: number) => Promise<string | undefined>) | null): void {
  epsgLookup = lookup
}

export function parseVrt(xml: string, vrtUrl: string): VrtDoc {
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

export function loadVrt(vrtUrl: string, signal?: AbortSignal): Promise<VrtDoc> {
  const hit = docCache.get(vrtUrl)
  if (hit) return hit
  const p = fetch(vrtUrl, { signal })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${vrtUrl}`); return r.text() })
    .then((xml) => parseVrt(xml, vrtUrl))
    .catch((e) => { docCache.delete(vrtUrl); throw e })
  docCache.set(vrtUrl, p)
  return p
}

export const utmProj4 = (epsg: number) => `+proj=utm +zone=${epsg % 100}${epsg >= 32700 ? " +south" : ""} +datum=WGS84 +units=m +no_defs`


export type Transform = (x: number, y: number) => [number, number]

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
  // The application's own table first (setEpsgLookup: for instance the whole
  // EPSG registry as WKT2, @developmentseed/epsg, bundled: no network). proj4js
  // reads WKT2 and knows the common datums by name (OSGB36 comes out the same
  // as the Helmert string above, to the decimetre); a datum it does not know
  // is taken as its ellipsoid alone, which is why RD New (28992, 169 m off
  // that way) stays in the table. epsg.io is the last resort.
  const p = Promise.resolve()
    .then(() => epsgLookup?.(n))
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


/** Web Mercator metres <-> the VRT's own CRS. One converter per CRS string,
 *  kept: the GEM-15 path asks for the same UTM zone on every tile. */
const transformCache = new Map<string, Promise<{ toVrt: Transform; toMerc: Transform }>>()
export function makeTransforms(srs: string | null): Promise<{ toVrt: Transform; toMerc: Transform }> {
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

export const mercToLngLat = (x: number, y: number): [number, number] => [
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


/** One VRT's values over a Web Mercator window (minX, maxY, spans in metres)
 *  at W x H pixels, NaN where no source has data; null when no source file
 *  touches the window. `label` names the window in an error ("tile z12/3/4"). */
export async function readVrtDocGrid(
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
  if (decoderPoolOn() && !decoderPool) {
    decoderPool = new Pool(Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2)))
  }
  const pool = decoderPoolOn() ? decoderPool ?? undefined : undefined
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


/** Several VRTs over the same window (mosaics in different projections),
 *  read at once and composited where the earlier ones have no data. */
export async function readVrtDocsGrid(
  docs: VrtDoc[], minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number,
  signal: AbortSignal, label: string, maxSources: number, maxReadPixels: number,
): Promise<Float32Array | null> {
  const grids = await Promise.all(docs.map((doc) => readVrtDocGrid(doc, minX, maxY, spanX, spanY, W, H, signal, label, maxSources, maxReadPixels)))
  let grid: Float32Array | null = null
  for (const g of grids) {
    if (!g) continue
    if (!grid) { grid = g; continue }
    for (let i = 0; i < g.length; i++) if (!Number.isFinite(grid[i]) && Number.isFinite(g[i])) grid[i] = g[i]
  }
  return grid
}

/** A VRT by address over a Web Mercator window: readVrtDocGrid of its index. */
export async function readVrtGrid(
  vrtUrl: string, minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number,
  signal: AbortSignal, label: string, maxSources: number, maxReadPixels: number,
): Promise<Float32Array | null> {
  return readVrtDocGrid(await loadVrt(vrtUrl, signal), minX, maxY, spanX, spanY, W, H, signal, label, maxSources, maxReadPixels)
}

/** A window reader: values over (minX, maxY, spanX, spanY) at W x H pixels. */
export type WindowReader = (minX: number, maxY: number, spanX: number, spanY: number, W: number, H: number) => Promise<Float32Array | null>

const REGION_CHUNK = 2048
const mercXOf = (lon: number) => (EARTH * lon * Math.PI) / 180
const mercYOf = (lat: number) => EARTH * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))

/** A whole area in one pass per source file instead of one per tile: W x H
 *  pixels over a lon/lat bbox, rows spaced in Web Mercator, NaN where there
 *  is no data. Read in chunks of 2048 px so the per-pixel coordinate arrays
 *  stay small; a source file is range-read once per chunk it touches, with
 *  geotiff's block cache in between. */
export async function readRegion(read: WindowReader, bbox: [number, number, number, number], W: number, H: number, signal: AbortSignal): Promise<Float32Array> {
  const [w, s, e, n] = bbox
  const minX = mercXOf(w), maxX = mercXOf(e), maxY = mercYOf(n), minY = mercYOf(s)
  const out = new Float32Array(W * H).fill(NaN)
  for (let cy = 0; cy < H; cy += REGION_CHUNK) {
    for (let cx = 0; cx < W; cx += REGION_CHUNK) {
      if (signal.aborted) throw new DOMException("aborted", "AbortError")
      const cw = Math.min(REGION_CHUNK, W - cx), ch = Math.min(REGION_CHUNK, H - cy)
      const x0 = minX + ((maxX - minX) * cx) / W, y0 = maxY - ((maxY - minY) * cy) / H
      const grid = await read(x0, y0, ((maxX - minX) * cw) / W, ((maxY - minY) * ch) / H, cw, ch)
      if (!grid) continue
      for (let r = 0; r < ch; r++) out.set(grid.subarray(r * cw, (r + 1) * cw), (cy + r) * W + cx)
    }
  }
  return out
}

export interface VrtDemOptions extends FormatOptions {
  /** The address of the .vrt file. */
  url: string
  /** A tile that touches more source files is refused. Default 40. */
  maxSourcesPerTile?: number
  /** The most source pixels one tile may decode from one file. Default 8 million. */
  maxReadPixels?: number
}

/** One Web Mercator tile of a VRT as heights, a hole written 0 m; null outside the mosaic. */
export async function readVrtTile(vrtUrl: string, z: number, x: number, y: number, n: number, options: { maxSourcesPerTile?: number; maxReadPixels?: number; signal?: AbortSignal } = {}): Promise<ElevationRaster | null> {
  const span = (2 * ORIGIN) / 2 ** z
  const grid = await readVrtGrid(vrtUrl, -ORIGIN + x * span, ORIGIN - y * span, span, span, n, n,
    options.signal ?? new AbortController().signal, `tile z${z}/${x}/${y}`, options.maxSourcesPerTile ?? 40, options.maxReadPixels ?? 8e6)
  if (!grid) return null
  let hole: Uint8Array | undefined
  for (let i = 0; i < grid.length; i++) if (!Number.isFinite(grid[i])) { (hole ??= new Uint8Array(grid.length))[i] = 1; grid[i] = 0 }
  return hole ? { data: grid, width: n, height: n, hole } : { data: grid, width: n, height: n }
}

/** A VRT mosaic as a `raster-dem` source and a `dem` for the modes. */
export function vrtDem(maplibregl: MapLibreProtocols, options: VrtDemOptions): DemFormat {
  const n = options.tileSize ?? 256
  return createFormat(maplibregl, {
    kind: "vrt",
    read: (z, x, y, signal) => readVrtTile(options.url, z, x, y, n, { ...options, signal }),
  }, options)
}

export type { DemFormat, ElevationRaster, FormatOptions, FormatSource, MapLibreProtocols, MapWithSources } from "./format.ts"
