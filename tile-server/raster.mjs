// The imagery retiler: any raster the app reads as a basemap or an overlay,
// cut into Web Mercator XYZ tiles (PNG, JPEG or WebP) in Node, without the
// browser engine. What titiler does for the app's COGs, here for every
// transport:
//
//   cog       a GeoTIFF, 8-bit RGB / RGBA / grey / palette / YCbCr, any CRS,
//             read by Range requests (geotiff.js), the overview that fits
//   vrt       a GDAL VRT mosaic of such files (each source read through its
//             own georeferencing; VRT-level resampling and scaling ignored)
//   wms       a GetMap template ({bbox-epsg-3857}, or BBOX= in the CRS of its
//             CRS/SRS parameter), an ArcGIS MapServer/export or
//             ImageServer/exportImage, a WCS GetCoverage (1.0 BBOX, or 2.0
//             with the app's __wcs2subset marker) answering 8-bit GeoTIFF
//   wmts      a GetTile template on the Web Mercator grid, or any WMTS
//             (capabilities read, any matrix set, any CRS)
//   tms/xyz   a {z}/{x}/{y} template ({-y} or scheme "tms" for TMS rows;
//             epsg3395:// World Mercator and epsg4326:// geographic grids)
//   pmtiles   a raster PMTiles archive (pmtiles://https://..., or .pmtiles)
//   tilejson  a TileJSON's first template
//   gliht     NASA G-LiHT's DTM KMZs as their grey picture (the app's
//             gliht://<campaign>/{z}/{x}/{y} scheme, lib/gliht-kmz.ts), read
//             from NASA's host by Range (no CORS to work around in Node)
//   iiif      a georeferenced IIIF map: its Georeference Annotation (Allmaps),
//             the IIIF image warped by the annotation's transformation
//             (iiif.mjs; type "allmaps" is the same)
//   pcmosaic  Planetary Computer's mosaic of a date window (the app's
//             pcmosaic:// scheme), stacday a STAC catalog's day of items
//             mosaicked (dated-mosaics.mjs)
//
// One path for all of them: a reader answers the pixels of a rectangle in
// its own CRS (`read(bbox, w, h)`); the output tile's pixel centres are
// projected to that CRS on a 17 x 17 grid (proj4 and the app's CRS table,
// lib/vrt-protocol.ts resolveSrs), interpolated in between, and sampled
// bilinearly. A reader in Web Mercator asked for exactly the tile skips the
// resampling.
import sharp from "sharp"
import { fromUrl, fromArrayBuffer } from "geotiff"
import { installBrowserShim } from "./browser-shim.mjs"
import { fetchSharedTile, library } from "./dem.mjs"
import { iiifReader } from "./iiif.mjs"
import { pcMosaicReader, stacDayReader, parsePcMosaic, parseStacDay } from "./dated-mosaics.mjs"

const ORIGIN = 20037508.342789244
const UA = "terrain-viewer-tiles/0.3 (+https://terrain-viewer.iconem.com)"
let appPromise
const app = () => (appPromise ??= (installBrowserShim(), import("./generated/app-render.mjs")))

/** The transports this file retiles (a source's `type`). */
export const RASTER_TYPES = ["cog", "vrt", "wms", "wcs", "arcgis", "wmts", "tms", "xyz", "pmtiles", "tilejson", "iiif", "gliht", "pcmosaic", "stacday"]

const status = (code, message) => Object.assign(new Error(message), { status: code })
const isTemplate = (u) => /\{z\}/.test(u) && /\{x\}/.test(u) && /\{-?y\}/.test(u)

/** The type of an address given without one. */
export function guessType(url) {
  const u = String(url ?? "")
  if (/^gliht:\/\//i.test(u)) return "gliht"
  if (/^pcmosaic:\/\//i.test(u)) return "pcmosaic"
  if (/^stacday:\/\//i.test(u)) return "stacday"
  if (/^(iiif|allmaps):\/\//i.test(u) || /^https?:\/\/(annotations|viewer|editor)\.allmaps\.org\//i.test(u)) return "iiif"
  if (/^pmtiles:\/\//i.test(u) || /\.pmtiles(\?|$)/i.test(u)) return "pmtiles"
  if (/\.vrt(\?|$)/i.test(u) || /^vrt:\/\//i.test(u)) return "vrt"
  if (/\.tiff?(\?|$)/i.test(u)) return "cog"
  if (/\/(ImageServer\/exportImage|MapServer\/export)\b/i.test(u)) return "arcgis"
  if (/[?&]service=wcs\b|[?&]request=getcoverage\b/i.test(u)) return "wcs"
  if (/[?&]service=wmts\b|wmtscapabilities\.xml/i.test(u)) return "wmts"
  if (/[?&](service=wms|request=getmap)\b|\{bbox-epsg-3857\}/i.test(u)) return "wms"
  if (isTemplate(u)) return "xyz"
  if (/\.json(\?|$)/i.test(u)) return "tilejson"
  return null
}

/** The raster sources of the app's Library (lib/custom-sources.json
 *  SAMPLE_BASEMAPS_SOURCES, written by build.mjs), each with `retile`: null
 *  when this file can draw it, else why not. */
export function rasterSources() {
  return (library().raster ?? []).map((s) => ({ ...s, retile: whyNotRetile(s) }))
}

/** Why a source cannot be retiled here; null when it can. */
export function whyNotRetile(s, keys = {}) {
  if (!s) return "unknown raster source: see /raster-sources"
  const url = String(s.url ?? "")
  if (s.type === "image" || s.type === "image-local" || s.type === "cog-local") return "a picture placed by its corners or a local file is drawn by the app alone"
  if (/\{API_KEY\}|\{key\}|\$\{/.test(url) && !keys.apiKey) return "this source needs an API key in its address"
  if (s.apiKey && !keys[s.apiKey]) return `this source needs ${s.apiKey}`
  if (s.domainLocked) return "the provider authorizes the app's own sites by domain (401 from here)"
  const type = typeOf(s)
  if (type === "pcmosaic") return parsePcMosaic(url) ? null : "a Planetary Computer mosaic is pcmosaic://<collection>/{z}/{x}/{y}?from=YYYY-MM-DD&to=YYYY-MM-DD"
  if (type === "stacday") return parseStacDay(url) ? null : "a STAC day is stacday://<catalog>/{z}/{x}/{y}?date=YYYY-MM-DD"
  if (type === "gliht") return /^gliht:\/\/[^/?]+\//i.test(url) ? null : "a G-LiHT address is gliht://<campaign>/{z}/{x}/{y}"
  if (!type) return "unknown transport: give type (cog, vrt, wms, wcs, arcgis, wmts, xyz, tms, pmtiles, tilejson, iiif)"
  const bare = stripPrefix(url)
  if (!bare || (/^[a-z][a-z0-9+.-]*:\/\//i.test(bare) && !/^https?:\/\//i.test(bare))) return "the address is not http(s)"
  return null
}

/** The transport of an entry: its `type` refined by its address (a Library
 *  "wms" may be an ArcGIS export or a WCS; a "tms" a PMTiles archive; a
 *  "cog" a VRT). */
export function typeOf(s) {
  const url = String(s.url ?? "")
  const guess = guessType(url)
  if (s.type === "iiif" || s.type === "allmaps") return "iiif"
  if (guess === "gliht" || guess === "pcmosaic" || guess === "stacday") return guess
  if (s.type === "tms" || s.type === "xyz") return guess === "pmtiles" ? "pmtiles" : "xyz"
  if (s.type === "wms" || s.type === "wcs" || s.type === "arcgis") return guess === "arcgis" || guess === "wcs" ? guess : s.type
  if (s.type === "cog") return guess === "vrt" ? "vrt" : "cog"
  if (RASTER_TYPES.includes(s.type)) return s.type
  return guess
}

const stripPrefix = (u) => String(u).replace(/^(pmtiles|epsg3395|epsg4326|iiif|allmaps):\/\//i, "").replace(/^vrt:\/\/(\/vsicurl\/)?/i, "").replace(/^\/vsicurl\//i, "")
/** A Library address may leave out https:// (as the terrain WMS entries do). */
const httpsOf = (u) => { const b = stripPrefix(u); return /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(b) ? b : `https://${b}` }

async function getBytes(url) {
  const r = await fetchSharedTile(url)
  return r.bytes ? Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength) : null
}
async function getText(url) {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw status(502, `${new URL(url).host} answered ${res.status}`)
  return res.text()
}

// ── Pixels ────────────────────────────────────────────────────────────────

/** An image's bytes as RGBA: PNG, JPEG, WebP, GIF by sharp; a GeoTIFF
 *  (a WCS answer) by geotiff.js. */
async function decodeImage(bytes) {
  // Pixels already (a reader that draws its own tiles, G-LiHT's).
  if (bytes?.data && bytes.width) return bytes
  if (!bytes || !bytes.length) return null
  const tiff = (bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)
  if (tiff) {
    const t = await fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    const img = await t.getImage(0)
    const w = img.getWidth(), h = img.getHeight()
    return { width: w, height: h, data: await rgbaOf(img, { width: w, height: h }) }
  }
  // An XML or HTML error page is not an image.
  if (bytes[0] === 0x3c) return null
  try {
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) }
  } catch { return null }
}

/** A rectangle of fractional source pixels [x0, y0, x1, y1) of an RGBA
 *  image, resampled to w x h, bilinear (nearest where a neighbour is
 *  transparent, so edges do not darken). */
function resample(src, sw, sh, [x0, y0, x1, y1], w, h, out = new Uint8ClampedArray(w * h * 4), ox = 0, oy = 0, ow = w) {
  const kx = (x1 - x0) / w, ky = (y1 - y0) / h
  for (let j = 0; j < h; j++) {
    const fy = y0 + (j + 0.5) * ky - 0.5
    for (let i = 0; i < w; i++) {
      const fx = x0 + (i + 0.5) * kx - 0.5
      sampleInto(src, sw, sh, fx, fy, out, ((oy + j) * ow + ox + i) * 4)
    }
  }
  return out
}

function sampleInto(src, sw, sh, fx, fy, out, o) {
  if (fx < -0.5 || fy < -0.5 || fx > sw - 0.5 || fy > sh - 0.5) return
  const xa = Math.max(0, Math.min(sw - 1, Math.floor(fx))), ya = Math.max(0, Math.min(sh - 1, Math.floor(fy)))
  const xb = Math.min(sw - 1, xa + 1), yb = Math.min(sh - 1, ya + 1)
  const tx = Math.max(0, Math.min(1, fx - xa)), ty = Math.max(0, Math.min(1, fy - ya))
  const a = (ya * sw + xa) * 4, b = (ya * sw + xb) * 4, c = (yb * sw + xa) * 4, d = (yb * sw + xb) * 4
  if (src[a + 3] === 255 && src[b + 3] === 255 && src[c + 3] === 255 && src[d + 3] === 255) {
    for (let k = 0; k < 4; k++) out[o + k] = (src[a + k] * (1 - tx) + src[b + k] * tx) * (1 - ty) + (src[c + k] * (1 - tx) + src[d + k] * tx) * ty
  } else {
    const n = ((ty < 0.5 ? ya : yb) * sw + (tx < 0.5 ? xa : xb)) * 4
    for (let k = 0; k < 4; k++) out[o + k] = src[n + k]
  }
}

/** A GeoTIFF image's pixels as RGBA, read from `window` (pixels of this
 *  image) to width x height. RGB(A) and grey(+alpha) as they are, 16-bit
 *  scaled down, floats clamped; palette, YCbCr and CMYK by geotiff.js's
 *  readRGB; `nodata` (GDAL_NODATA) transparent. */
async function rgbaOf(img, { window, width, height }) {
  const fd = img.fileDirectory
  const pi = fd.getValue("PhotometricInterpretation")
  const spp = img.getSamplesPerPixel()
  const bits = (fd.getValue("BitsPerSample") ?? [8])[0]
  const fmt = (fd.getValue("SampleFormat") ?? [1])[0]
  const nodata = img.getGDALNoData()
  const n = width * height, out = new Uint8ClampedArray(n * 4)
  const scale = fmt === 3 ? 1 : bits > 8 ? 255 / (2 ** bits - 1) : 1
  if (pi === 3 || pi === 5 || pi === 6 || pi === 8) {
    const rgb = await img.readRGB({ window, width, height, interleave: true, enableAlpha: true })
    const c = rgb.length / n
    for (let i = 0; i < n; i++) {
      out[i * 4] = rgb[i * c]; out[i * 4 + 1] = rgb[i * c + 1]; out[i * 4 + 2] = rgb[i * c + 2]
      out[i * 4 + 3] = c > 3 ? rgb[i * c + 3] : 255
    }
    return out
  }
  const samples = spp >= 4 ? [0, 1, 2, 3] : spp === 3 ? [0, 1, 2] : spp === 2 ? [0, 1] : [0]
  const r = await img.readRasters({ window, width, height, samples, interleave: true, resampleMethod: "bilinear" })
  const c = samples.length
  for (let i = 0; i < n; i++) {
    const v = (k) => r[i * c + k]
    const isNodata = nodata != null && (c >= 3 ? v(0) === nodata && v(1) === nodata && v(2) === nodata : v(0) === nodata)
    if (isNodata || (fmt === 3 && Number.isNaN(v(0)))) continue
    if (c >= 3) { out[i * 4] = v(0) * scale; out[i * 4 + 1] = v(1) * scale; out[i * 4 + 2] = v(2) * scale; out[i * 4 + 3] = c === 4 ? v(3) * scale : 255 }
    else { const g = v(0) * scale; out[i * 4] = g; out[i * 4 + 1] = g; out[i * 4 + 2] = g; out[i * 4 + 3] = c === 2 ? v(1) * scale : 255 }
  }
  return out
}

// ── CRS ───────────────────────────────────────────────────────────────────

const IS_MERCATOR = (srs) => !srs || /^EPSG:(3857|900913|3785|102100)$/i.test(srs)
const transforms = new Map()
/** Web Mercator metres -> the CRS, and back; `srs` is "EPSG:n", a proj4
 *  string or WKT. Identity for Web Mercator. */
async function transformTo(srs) {
  if (IS_MERCATOR(srs)) return null
  let t = transforms.get(srs)
  if (!t) {
    t = (async () => {
      const A = await app()
      const def = await A.resolveSrs(srs)
      const conv = A.proj4("EPSG:3857", def)
      return { fwd: (x, y) => conv.forward([x, y]), inv: (x, y) => conv.inverse([x, y]) }
    })()
    t.catch(() => transforms.delete(srs))
    transforms.set(srs, t)
  }
  return t
}
/** Axis order lat, lon in WMS 1.3.0 for the geographic CRSs it names. */
const latLonFirst = (srs) => /^EPSG:(4326|4258|4269|4674|4283|4617)$/i.test(srs)

// ── Readers: read(bbox in the reader's CRS, w, h) -> RGBA w x h, or null ──

const cogs = new Map()
function openTiff(url) {
  let p = cogs.get(url)
  if (!p) {
    p = fromUrl(url, { headers: { "user-agent": UA }, allowFullFile: false, cacheSize: 256 })
    p.catch(() => cogs.delete(url))
    cogs.set(url, p)
    if (cogs.size > 64) cogs.delete(cogs.keys().next().value)
  }
  return p
}

/** The CRS of a GeoTIFF from its geokeys: "EPSG:n", or null if undeclared. */
function tiffSrs(img) {
  const k = img.getGeoKeys() ?? {}
  const code = k.ProjectedCSTypeGeoKey ?? k.GeographicTypeGeoKey
  if (code && code !== 32767) return `EPSG:${code}`
  return null
}

/** A GeoTIFF (with its overviews) as a reader. */
async function tiffReader(url, srsOverride) {
  const tiff = await openTiff(url)
  const count = await tiff.getImageCount()
  const base = await tiff.getImage(0)
  const [ox, oy] = base.getOrigin(), [rx, ry] = base.getResolution()
  const W = base.getWidth(), H = base.getHeight()
  // The full images (the overviews), not the masks, largest first.
  const levels = []
  for (let i = 0; i < count; i++) {
    const img = i === 0 ? base : await tiff.getImage(i)
    const sub = img.fileDirectory.getValue("NewSubfileType") ?? 0
    if (i > 0 && sub & 4) continue
    levels.push({ img, scale: W / img.getWidth() })
  }
  const srs = srsOverride ?? tiffSrs(base) ?? "EPSG:4326"
  const bounds = [ox, oy + ry * H, ox + rx * W, oy].map(Number)
  if (bounds[1] > bounds[3]) [bounds[1], bounds[3]] = [bounds[3], bounds[1]]
  return {
    srs, bounds,
    async read([x0, y0, x1, y1], w, h) {
      // Base pixels of the rectangle.
      const px0 = (x0 - ox) / rx, px1 = (x1 - ox) / rx, py0 = (y1 - oy) / ry, py1 = (y0 - oy) / ry
      const perOut = (px1 - px0) / w
      // The coarsest level still at least as fine as the output.
      let lv = levels[0]
      for (const l of levels) if (l.scale <= perOut * 1.01 && l.scale > lv.scale) lv = l
      const iw = lv.img.getWidth(), ih = lv.img.getHeight()
      const lx0 = px0 / lv.scale, lx1 = px1 / lv.scale, ly0 = py0 / lv.scale, ly1 = py1 / lv.scale
      const wx0 = Math.max(0, Math.floor(lx0)), wy0 = Math.max(0, Math.floor(ly0)), wx1 = Math.min(iw, Math.ceil(lx1)), wy1 = Math.min(ih, Math.ceil(ly1))
      if (wx1 <= wx0 || wy1 <= wy0) return null
      const ww = wx1 - wx0, wh = wy1 - wy0
      // Read at its own resolution (never more than 2 x the output), then
      // place in the asked rectangle.
      const rw = Math.max(1, Math.min(ww, Math.ceil((ww / (lx1 - lx0)) * w * 2))), rh = Math.max(1, Math.min(wh, Math.ceil((wh / (ly1 - ly0)) * h * 2)))
      const px = await rgbaOf(lv.img, { window: [wx0, wy0, wx1, wy1], width: rw, height: rh })
      const sx = rw / ww, sy = rh / wh
      return resample(px, rw, rh, [(lx0 - wx0) * sx, (ly0 - wy0) * sy, (lx1 - wx0) * sx, (ly1 - wy0) * sy], w, h)
    },
  }
}

/** A GDAL VRT as a reader: its CRS and geotransform, its sources read
 *  through their own georeferencing (a mosaic of COGs), one band each into
 *  red, green, blue, alpha by the bands' ColorInterp. */
async function vrtReader(url) {
  installBrowserShim()
  const xml = await getText(url)
  const doc = new DOMParser().parseFromString(xml)
  const root = doc.querySelector("VRTDataset")
  if (!root) throw status(400, "not a VRT")
  const srsText = doc.querySelector("SRS")?.textContent?.trim()
  const aSrs = /[?&]a_srs=([^&]+)/i.exec(url)?.[1]
  const srs = aSrs ? decodeURIComponent(aSrs) : srsText ? (/AUTHORITY\["EPSG","(\d+)"\]\]\s*$/.exec(srsText) ? `EPSG:${/AUTHORITY\["EPSG","(\d+)"\]\]\s*$/.exec(srsText)[1]}` : srsText) : "EPSG:4326"
  const gt = (doc.querySelector("GeoTransform")?.textContent ?? "").split(",").map(Number)
  const W = Number(root.getAttribute("rasterXSize")), H = Number(root.getAttribute("rasterYSize"))
  const resolve = (f, rel) => {
    f = f.replace(/^\/vsicurl\//, "")
    if (rel === "1" || !/^[a-z]+:\/\//i.test(f)) return new URL(f, url).href
    return f
  }
  const bands = doc.querySelectorAll("VRTRasterBand").map((b) => ({
    color: (b.querySelector("ColorInterp")?.textContent ?? "").trim().toLowerCase(),
    nodata: b.querySelector("NoDataValue") ? Number(b.querySelector("NoDataValue").textContent) : null,
    sources: b.querySelectorAll("SimpleSource, ComplexSource").map((s) => {
      const fn = s.querySelector("SourceFilename")
      const dst = s.querySelector("DstRect")
      return {
        file: resolve(fn.textContent.trim(), fn.getAttribute("relativeToVRT")),
        band: Number(s.querySelector("SourceBand")?.textContent ?? 1) || 1,
        dst: dst ? ["xOff", "yOff", "xSize", "ySize"].map((k) => Number(dst.getAttribute(k))) : [0, 0, W, H],
      }
    }),
  }))
  const slot = (b, i) => ({ red: 0, green: 1, blue: 2, alpha: 3, gray: -1, grey: -1, palette: -1 })[b.color] ?? (bands.length >= 3 ? i : -1)
  const geo = (px, py) => [gt[0] + px * gt[1] + py * gt[2], gt[3] + px * gt[4] + py * gt[5]]
  const [bx0, by1] = geo(0, 0), [bx1, by0] = geo(W, H)
  return {
    srs, bounds: [Math.min(bx0, bx1), Math.min(by0, by1), Math.max(bx0, bx1), Math.max(by0, by1)],
    async read(bbox, w, h) {
      const [x0, y0, x1, y1] = bbox
      const out = new Uint8ClampedArray(w * h * 4)
      const covered = new Uint8Array(w * h)
      const hasAlpha = bands.some((b, i) => slot(b, i) === 3)
      let any = false
      await Promise.all(bands.map(async (b, bi) => {
        const k = slot(b, bi)
        if (k > 3 || bi > 3) return
        for (const s of b.sources) {
          const [sx0, sy1] = geo(s.dst[0], s.dst[1]), [sx1, sy0] = geo(s.dst[0] + s.dst[2], s.dst[1] + s.dst[3])
          const ix0 = Math.max(x0, Math.min(sx0, sx1)), ix1 = Math.min(x1, Math.max(sx0, sx1)), iy0 = Math.max(y0, Math.min(sy0, sy1)), iy1 = Math.min(y1, Math.max(sy0, sy1))
          if (ix1 <= ix0 || iy1 <= iy0) continue
          // The output pixels the source covers.
          const i0 = Math.floor(((ix0 - x0) / (x1 - x0)) * w), i1 = Math.ceil(((ix1 - x0) / (x1 - x0)) * w)
          const j0 = Math.floor(((y1 - iy1) / (y1 - y0)) * h), j1 = Math.ceil(((y1 - iy0) / (y1 - y0)) * h)
          const cw = i1 - i0, ch = j1 - j0
          if (cw <= 0 || ch <= 0) continue
          const cb = [x0 + (i0 / w) * (x1 - x0), y1 - (j1 / h) * (y1 - y0), x0 + (i1 / w) * (x1 - x0), y1 - (j0 / h) * (y1 - y0)]
          let r
          try {
            const tiff = await openTiff(s.file)
            r = await tiff.readRasters({ bbox: cb, width: cw, height: ch, samples: [s.band - 1], resampleMethod: "bilinear" })
          } catch { continue }
          const plane = r[0]
          any = true
          for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
            const v = plane[j * cw + i]
            if (b.nodata != null && v === b.nodata) continue
            const o = (j0 + j) * w + i0 + i
            if (o < 0 || o >= w * h || i0 + i < 0 || i0 + i >= w) continue
            if (k < 0) { out[o * 4] = out[o * 4 + 1] = out[o * 4 + 2] = v } else out[o * 4 + k] = v
            covered[o] = 1
          }
        }
      }))
      if (!any) return null
      if (!hasAlpha) for (let o = 0; o < w * h; o++) out[o * 4 + 3] = covered[o] ? 255 : 0
      return out
    },
  }
}

/** A GetMap-like request as a reader: WMS GetMap, WCS 1.0 GetCoverage
 *  (BBOX, WIDTH, HEIGHT), WCS 2.0 (the app's __wcs2subset marker), ArcGIS
 *  export / exportImage (bbox, size, bboxSR/imageSR). The CRS is the
 *  request's own (CRS, SRS, RESPONSE_CRS, bboxSR); a {bbox-epsg-3857}
 *  template is Web Mercator. */
function getMapReader(template, type) {
  const url = httpsOf(template)
  const param = (k) => new RegExp(`[?&]${k}=([^&]*)`, "i").exec(url)?.[1]
  const arcgis = type === "arcgis" || /\/(ImageServer\/exportImage|MapServer\/export)\b/i.test(url)
  let srs = "EPSG:3857"
  if (!/\{bbox-epsg-3857\}/.test(url)) {
    const sr = arcgis ? param("imageSR") ?? param("bboxSR") : param("CRS") ?? param("SRS") ?? param("RESPONSE_CRS")
    if (sr) srs = /^\d+$/.test(decodeURIComponent(sr)) ? `EPSG:${decodeURIComponent(sr)}` : decodeURIComponent(sr).replace(/^urn:ogc:def:crs:EPSG::/i, "EPSG:")
    if (/^CRS:84$/i.test(srs)) srs = "EPSG:4326"
    if (arcgis && srs === "EPSG:102100") srs = "EPSG:3857"
  }
  const v13 = /[?&]version=1\.3/i.test(url)
  const set = (u, k, v) => (new RegExp(`([?&])${k}=[^&]*`, "i").test(u) ? u.replace(new RegExp(`([?&])${k}=[^&]*`, "i"), `$1${k}=${v}`) : `${u}${u.includes("?") ? "&" : "?"}${k}=${v}`)
  const wcs2 = /[?&]__wcs2subset=([A-Za-z]+),([A-Za-z]+)(?:,(ogc|axis|ij))?/i.exec(url)
  return {
    srs,
    async read([x0, y0, x1, y1], w, h) {
      let bbox = [x0, y0, x1, y1]
      if (!arcgis && v13 && latLonFirst(srs)) bbox = [y0, x0, y1, x1]
      let u = url.replace("{bbox-epsg-3857}", bbox.join(","))
      if (arcgis) {
        u = set(u, "bbox", bbox.join(",")); u = set(u, "size", `${w},${h}`)
        if (!/[?&]f=/i.test(u)) u = set(u, "f", "image")
      } else if (wcs2) {
        const [, xa, ya, style] = wcs2
        const OGC = "http://www.opengis.net/def/axis/OGC/1"
        u = u.replace(wcs2[0], "").replace(/[?&]BBOX=[^&]*/i, "").replace(/[?&]WIDTH=\d+/i, "").replace(/[?&]HEIGHT=\d+/i, "")
        const scale = style === "axis" ? `${xa}(${w}),${ya}(${h})` : style === "ij" ? `i(${w}),j(${h})` : `${OGC}/i(${w}),${OGC}/j(${h})`
        u += `${u.includes("?") ? "&" : "?"}subset=${xa}(${x0},${x1})&subset=${ya}(${y0},${y1})&scaleSize=${scale}`
      } else {
        u = set(u, "BBOX", bbox.join(",")); u = set(u, "WIDTH", w); u = set(u, "HEIGHT", h)
      }
      const img = await decodeImage(await getBytes(u))
      if (!img) return null
      return img.width === w && img.height === h ? img.data : resample(img.data, img.width, img.height, [0, 0, img.width, img.height], w, h)
    },
  }
}

/** A tile pyramid as a reader: `matrices` [{ res (units per pixel), x0, y0
 *  (top left), tw, th (tile pixels), cols, rows, tile(col, row) -> bytes
 *  promise }], finest last. */
function gridReader(srs, matrices, { bounds } = {}) {
  return {
    srs, bounds,
    async read([x0, y0, x1, y1], w, h) {
      const res = Math.min((x1 - x0) / w, (y1 - y0) / h)
      // The coarsest level about as fine as the output (within 30 %: a
      // reprojected tile's resolution varies across it), else the finest.
      let m = matrices[matrices.length - 1]
      for (let i = matrices.length - 1; i >= 0; i--) if (matrices[i].res <= res * 1.3) m = matrices[i]; else break
      const c0 = Math.max(0, Math.floor((x0 - m.x0) / (m.res * m.tw))), c1 = Math.min(m.cols - 1, Math.floor((x1 - m.x0) / (m.res * m.tw) - 1e-9))
      const r0 = Math.max(0, Math.floor((m.y0 - y1) / (m.res * m.th))), r1 = Math.min(m.rows - 1, Math.floor((m.y0 - y0) / (m.res * m.th) - 1e-9))
      if (c1 < c0 || r1 < r0) return null
      // An overview the source does not have: refuse a mosaic of too many tiles.
      if ((c1 - c0 + 1) * (r1 - r0 + 1) > 36) return null
      const mw = (c1 - c0 + 1) * m.tw, mh = (r1 - r0 + 1) * m.th
      const mosaic = new Uint8ClampedArray(mw * mh * 4)
      let any = false
      const jobs = []
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        jobs.push(m.tile(c, r).then(decodeImage).then((img) => {
          if (!img) return
          any = true
          const t = img.width === m.tw && img.height === m.th ? img.data : resample(img.data, img.width, img.height, [0, 0, img.width, img.height], m.tw, m.th)
          for (let j = 0; j < m.th; j++) mosaic.set(t.subarray(j * m.tw * 4, (j + 1) * m.tw * 4), (((r - r0) * m.th + j) * mw + (c - c0) * m.tw) * 4)
        }).catch(() => { }))
      }
      await Promise.all(jobs)
      if (!any) return null
      const ox = m.x0 + c0 * m.tw * m.res, oy = m.y0 - r0 * m.th * m.res
      const rect = [(x0 - ox) / m.res, (oy - y1) / m.res, (x1 - ox) / m.res, (oy - y0) / m.res]
      if (rect[0] === 0 && rect[1] === 0 && rect[2] === mw && rect[3] === mh && mw === w && mh === h) return mosaic
      return resample(mosaic, mw, mh, rect, w, h)
    },
  }
}

const SUBDOMAINS = ["a", "b", "c"]
/** The Web Mercator grid of an XYZ template, from z `minzoom` to `maxzoom`. */
function xyzMatrices(minzoom, maxzoom, tileSize, tile) {
  const out = []
  for (let z = minzoom; z <= maxzoom; z++) out.push({ z, res: (2 * ORIGIN) / (tileSize * 2 ** z), x0: -ORIGIN, y0: ORIGIN, tw: tileSize, th: tileSize, cols: 2 ** z, rows: 2 ** z, tile: (c, r) => tile(z, c, r) })
  return out
}
function fillXyz(template, z, x, y, tms) {
  const n = 2 ** z
  const quadkey = () => { let q = ""; for (let i = z; i > 0; i--) { let d = 0; const m = 1 << (i - 1); if (x & m) d++; if (y & m) d += 2; q += d } return q }
  return template.replace("{z}", z).replace("{x}", x).replace("{-y}", n - 1 - y).replace("{y}", tms ? n - 1 - y : y)
    .replace("{s}", SUBDOMAINS[(x + y) % 3]).replace("{quadkey}", quadkey)
    .replace("{bbox-epsg-3857}", () => { const s = (2 * ORIGIN) / n; return [-ORIGIN + x * s, ORIGIN - (y + 1) * s, -ORIGIN + (x + 1) * s, ORIGIN - y * s].join(",") })
}

/** An XYZ template: Web Mercator, or with the app's prefixes World
 *  Mercator (epsg3395://, the same square grid in EPSG:3395) or the
 *  geographic grid (epsg4326://: origin -180, 90, level L 2^(L+1) x 2^L
 *  tiles of 180 / 2^L degrees, ArcGIS's WGS84 caches). */
function xyzReader(template, s) {
  const url = httpsOf(template)
  const tms = s.scheme === "tms"
  const get = (z, x, y) => getBytes(fillXyz(url, z, x, y, tms))
  const lo = s.minzoom ?? 0, hi = s.maxzoom ?? 22, ts = s.tileSize ?? 256
  if (/^epsg4326:\/\//i.test(template)) {
    const out = []
    for (let l = Math.max(0, lo - 1); l <= Math.max(0, hi - 1); l++) out.push({ res: 180 / (ts * 2 ** l), x0: -180, y0: 90, tw: ts, th: ts, cols: 2 ** (l + 1), rows: 2 ** l, tile: (c, r) => get(l, c, r) })
    return gridReader("EPSG:4326", out)
  }
  return gridReader(/^epsg3395:\/\//i.test(template) ? "EPSG:3395" : "EPSG:3857", xyzMatrices(lo, hi, ts, get))
}

async function pmtilesReader(url) {
  const A = await app()
  const archive = stripPrefix(url).replace(/\/\{z\}\/\{x\}\/\{y\}$/, "")
  const p = A.pmtilesReader(archive)
  const h = await p.getHeader()
  // tileType: 1 MVT, 2 PNG, 3 JPEG, 4 WebP, 5 AVIF.
  if (h.tileType === 1) throw status(400, "a vector PMTiles archive: not imagery")
  return gridReader("EPSG:3857", xyzMatrices(h.minZoom, h.maxZoom, 256, async (z, x, y) => {
    const t = await p.getZxy(z, x, y)
    return t?.data ? Buffer.from(t.data) : null
  }), { bounds: null })
}

async function tilejsonReader(url, s) {
  const tj = JSON.parse(await getText(httpsOf(url)))
  if (!tj.tiles?.[0]) throw status(400, "the TileJSON lists no tiles")
  return xyzReader(tj.tiles[0], { ...s, minzoom: tj.minzoom ?? s.minzoom, maxzoom: tj.maxzoom ?? s.maxzoom, tileSize: tj.tileSize ?? s.tileSize, scheme: tj.scheme ?? s.scheme })
}

/** A WMTS: a GetTile template on the Web Mercator grid is an XYZ; anything
 *  else reads the capabilities (lib/wmts-client.ts) and takes the layer and
 *  matrix set the address names (LAYER, TILEMATRIXSET), or the first. */
async function wmtsReader(url, s) {
  url = httpsOf(url)
  const q = new Map([...new URL(url.replace(/\{[^}]+\}/g, "0")).searchParams].map(([k, v]) => [k.toUpperCase(), v]))
  const A = await app()
  installBrowserShim()
  const caps = A.parseWmtsCapabilities(await getText(A.wmtsCapabilitiesUrl(url.replace(/[?&](TILEMATRIX|TILEROW|TILECOL)=[^&]*/gi, ""))), url, (x) => new DOMParser().parseFromString(x))
  const layer = caps.layers.find((l) => l.identifier === q.get("LAYER")) ?? caps.layers[0]
  if (!layer) throw status(400, "the WMTS lists no layer")
  const setId = q.get("TILEMATRIXSET") ?? layer.tileMatrixSetLinks[0]?.set
  const set = caps.matrixSets.get(setId)
  if (!set) throw status(400, `no matrix set ${setId}`)
  const code = A.crsCode(set.crs)
  const srs = code ? `EPSG:${code}` : set.crs
  // Units per pixel from the scale (0.28 mm pixels); degrees for a geographic CRS.
  const geographic = code === 4326 || code === 4258 || /CRS:?84/i.test(set.crs)
  const unit = geographic ? (2 * Math.PI * 6378137) / 360 : 1
  // EPSG:4326 lists its corner as lat, lon.
  const flip = geographic && !/CRS:?84/i.test(set.crs)
  const style = q.get("STYLE") ?? layer.styles.find((x) => x.isDefault)?.identifier ?? layer.styles[0]?.identifier ?? "default"
  const format = q.get("FORMAT") ?? layer.formats[0] ?? "image/png"
  const rest = layer.resourceUrls.find((r) => r.resourceType === "tile" && (!q.get("FORMAT") || r.format === format))
  const dims = Object.fromEntries(layer.dimensions.map((d) => [d.identifier, q.get(d.identifier.toUpperCase()) ?? d.default ?? d.values[0]]))
  const tileUrl = (m, c, r) => {
    if (rest && !/[?&]request=gettile/i.test(url)) {
      let t = rest.template.replace(/\{TileMatrixSet\}/gi, set.identifier).replace(/\{TileMatrix\}/gi, m).replace(/\{TileRow\}/gi, r).replace(/\{TileCol\}/gi, c).replace(/\{Style\}/gi, style)
      for (const [k, v] of Object.entries(dims)) t = t.replace(new RegExp(`\\{${k}\\}`, "gi"), v)
      return t
    }
    const base = caps.kvpGetTile ?? url.replace(/\?.*$/, "?")
    return `${base}SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${encodeURIComponent(layer.identifier)}&STYLE=${encodeURIComponent(style)}&TILEMATRIXSET=${encodeURIComponent(set.identifier)}&TILEMATRIX=${encodeURIComponent(m)}&TILEROW=${r}&TILECOL=${c}&FORMAT=${encodeURIComponent(format)}${Object.entries(dims).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join("")}`
  }
  const limits = new Map((layer.tileMatrixSetLinks.find((l) => l.set === set.identifier)?.limits ?? []).map((l) => [l.matrix, l]))
  const matrices = set.matrices.map((m) => {
    const lim = limits.get(m.identifier)
    return {
      res: (m.scaleDenominator * 0.00028) / unit, x0: flip ? m.topLeft[1] : m.topLeft[0], y0: flip ? m.topLeft[0] : m.topLeft[1],
      tw: m.tileWidth, th: m.tileHeight, cols: m.matrixWidth, rows: m.matrixHeight,
      tile: (c, r) => (lim && (r < lim.minRow || r > lim.maxRow || c < lim.minCol || c > lim.maxCol) ? Promise.resolve(null) : getBytes(tileUrl(m.identifier, c, r))),
    }
  }).sort((a, b) => b.res - a.res)
  return gridReader(srs, matrices)
}

/** NASA G-LiHT's DTM KMZs (gliht://<campaign>/{z}/{x}/{y}[?cells=1]): each
 *  Web Mercator tile read by the app's own KMZ reader, as the map's
 *  gliht:// protocol draws it (grey 0..255 the KMZ's stretch, transparent
 *  off the swath), from NASA's host itself. */
async function glihtReader(url, s) {
  const A = await app()
  const t = A.parseGlihtUrl(url.replace(/\{z\}\/\{x\}\/\{y\}/, "0/0/0"))
  if (!t) throw status(400, "a G-LiHT address is gliht://<campaign>/{z}/{x}/{y}")
  const env = {
    fetch: (u, init) => fetch(u, { ...init, headers: { "user-agent": UA, ...(init?.headers ?? {}) } }),
    decodePng: async (bytes) => { const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { width: info.width, height: info.height, data } },
  }
  return gridReader("EPSG:3857", xyzMatrices(s.minzoom ?? 0, s.maxzoom ?? 19, 256, async (z, x, y) => {
    const grey = await A.readGlihtGreyTile(env, t.campaign, "", z, x, y, 256)
    if (!grey) return null
    const data = new Uint8ClampedArray(256 * 256 * 4)
    let any = false
    for (let i = 0; i < grey.length; i++) {
      const g = grey[i]
      if (Number.isNaN(g)) continue
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = g
      data[i * 4 + 3] = 255
      any = true
    }
    return any ? { width: 256, height: 256, data } : null
  }))
}

const readers = new Map()
/** The reader of a source (an entry of the shared schema, or { url, type }),
 *  kept per address. */
export function readerOf(s) {
  const type = typeOf(s)
  const key = `${type}|${s.url}|${s.scheme ?? ""}|${s.minzoom ?? ""}|${s.maxzoom ?? ""}|${s.tileSize ?? ""}`
  let r = readers.get(key)
  if (!r) {
    const url = String(s.url)
    r = (async () => {
      if (type === "cog") return tiffReader(httpsOf(url))
      if (type === "vrt") return vrtReader(httpsOf(url))
      if (type === "wms" || type === "wcs" || type === "arcgis") return getMapReader(url, type)
      if (type === "pmtiles") return pmtilesReader(url)
      if (type === "tilejson") return tilejsonReader(url, s)
      if (type === "wmts") return isTemplate(url) && /TILEMATRIXSET=(PM(_\d+_\d+)?|GoogleMapsCompatible|WebMercatorQuad|EPSG:3857|3857)(&|$)/i.test(url) ? xyzReader(url.replace(/\{TileMatrix\}/i, "{z}").replace(/\{TileRow\}/i, "{y}").replace(/\{TileCol\}/i, "{x}"), s) : wmtsReader(url, s)
      if (type === "xyz") return xyzReader(url, s)
      if (type === "gliht") return glihtReader(url, s)
      if (type === "pcmosaic") return pcMosaicReader(url, { gridReader, xyzMatrices })
      if (type === "stacday") return stacDayReader(url, { readerOf, retileRgba })
      if (type === "iiif") return iiifReader(httpsOf(url), { app, getText, getBytes, decodeImage, resample })
      throw status(400, `cannot retile type ${s.type}`)
    })()
    r.catch(() => readers.delete(key))
    readers.set(key, r)
    if (readers.size > 64) readers.delete(readers.keys().next().value)
  }
  return r
}

// ── The tile ──────────────────────────────────────────────────────────────

const lngLatToMerc = (lng, lat) => [(lng * ORIGIN) / 180, Math.log(Math.tan(((90 + Math.max(-85.0511, Math.min(85.0511, lat))) * Math.PI) / 360)) * (ORIGIN / Math.PI)]

/** RGBA of one Web Mercator tile from a reader, or null where it has nothing. */
export async function retileRgba(reader, z, x, y, size = 256) {
  const span = (2 * ORIGIN) / 2 ** z
  const mx0 = -ORIGIN + x * span, my1 = ORIGIN - y * span, mx1 = mx0 + span, my0 = my1 - span
  // Where the reader lands in Web Mercator, when it knows (a IIIF map).
  const mb = reader.mercBounds
  if (mb && (mx1 <= mb[0] || mx0 >= mb[2] || my1 <= mb[1] || my0 >= mb[3])) return null
  // A reader that draws its own tiles (a STAC day's mosaic).
  if (reader.tileRgba) return reader.tileRgba(z, x, y, size)
  // Several maps (a IIIF annotation page): each drawn over the ones before.
  if (reader.parts) {
    let out = null
    for (const p of reader.parts) {
      const px = await retileRgba(p, z, x, y, size)
      if (!px) continue
      if (!out) { out = px; continue }
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3] / 255
        if (!a) continue
        for (let k = 0; k < 3; k++) out[i + k] = px[i + k] * a + out[i + k] * (1 - a)
        out[i + 3] = Math.max(out[i + 3], px[i + 3])
      }
    }
    return out
  }
  // A reader with its own transformation (a IIIF map's fit): Web Mercator
  // -> its pixels.
  const t = reader.fwd ? { fwd: reader.fwd } : await transformTo(reader.srs)
  if (!t) {
    if (reader.bounds && (mx1 <= reader.bounds[0] || mx0 >= reader.bounds[2] || my1 <= reader.bounds[1] || my0 >= reader.bounds[3])) return null
    return reader.read([mx0, my0, mx1, my1], size, size)
  }
  // Pixel centres on a 17 x 17 grid, projected; bilinear in between.
  const G = 16, pts = new Float64Array((G + 1) * (G + 1) * 2)
  let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    const [px, py] = t.fwd(mx0 + (i / G) * span, my1 - (j / G) * span)
    const o = (j * (G + 1) + i) * 2
    pts[o] = px; pts[o + 1] = py
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue
    sx0 = Math.min(sx0, px); sx1 = Math.max(sx1, px); sy0 = Math.min(sy0, py); sy1 = Math.max(sy1, py)
  }
  if (!(sx1 > sx0 && sy1 > sy0)) return null
  if (reader.bounds) {
    const b = reader.bounds
    if (sx1 <= b[0] || sx0 >= b[2] || sy1 <= b[1] || sy0 >= b[3]) return null
  }
  // The source rectangle at about the output's resolution, a pixel of margin.
  const res = Math.sqrt(((sx1 - sx0) * (sy1 - sy0)) / (size * size))
  sx0 -= res; sy0 -= res; sx1 += res; sy1 += res
  const w = Math.max(1, Math.min(size * 3, Math.round((sx1 - sx0) / res))), h = Math.max(1, Math.min(size * 3, Math.round((sy1 - sy0) / res)))
  const src = await reader.read([sx0, sy0, sx1, sy1], w, h)
  if (!src) return null
  const out = new Uint8ClampedArray(size * size * 4)
  for (let j = 0; j < size; j++) {
    const gy = ((j + 0.5) / size) * G, j0 = Math.min(G - 1, Math.floor(gy)), ty = gy - j0
    for (let i = 0; i < size; i++) {
      const gx = ((i + 0.5) / size) * G, i0 = Math.min(G - 1, Math.floor(gx)), tx = gx - i0
      const a = (j0 * (G + 1) + i0) * 2, b = a + 2, c = a + (G + 1) * 2, d = c + 2
      const px = (pts[a] * (1 - tx) + pts[b] * tx) * (1 - ty) + (pts[c] * (1 - tx) + pts[d] * tx) * ty
      const py = (pts[a + 1] * (1 - tx) + pts[b + 1] * tx) * (1 - ty) + (pts[c + 1] * (1 - tx) + pts[d + 1] * tx) * ty
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue
      sampleInto(src, w, h, ((px - sx0) / (sx1 - sx0)) * w - 0.5, ((sy1 - py) / (sy1 - sy0)) * h - 0.5, out, (j * size + i) * 4)
    }
  }
  return out
}

export const RASTER_FORMATS = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" }

/** One tile of a raster source, encoded: `{ bytes, type }`, or null when the
 *  source has nothing there. `source`: an entry ({ url, type, scheme,
 *  minzoom, maxzoom, tileSize, bounds }); `format` png, jpg or webp. A
 *  JPEG has no transparency: what has no data is black. */
export async function rasterTile(source, { z, x, y, size = 256, format = "png" }) {
  if (source.bounds && Array.isArray(source.bounds)) {
    const [w, s, e, n] = source.bounds, span = (2 * ORIGIN) / 2 ** z
    const [bx0, by0] = lngLatToMerc(w, s), [bx1, by1] = lngLatToMerc(e, n)
    const mx0 = -ORIGIN + x * span, my1 = ORIGIN - y * span
    if (mx0 + span <= bx0 || mx0 >= bx1 || my1 <= by0 || my1 - span >= by1) return null
  }
  let rgba
  try {
    rgba = await retileRgba(await readerOf(source), z, x, y, size)
  } catch (e) {
    throw e.status ? e : status(502, `the source could not be read: ${e.message}`)
  }
  if (!rgba) return null
  let any = false
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) { any = true; break }
  if (!any) return null
  const img = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), { raw: { width: size, height: size, channels: 4 } })
  const bytes = format === "jpg" ? await img.flatten({ background: "#000000" }).jpeg({ quality: 85 }).toBuffer()
    : format === "webp" ? await img.webp({ quality: 85 }).toBuffer()
    : await img.png({ compressionLevel: 6 }).toBuffer()
  return { bytes, type: RASTER_FORMATS[format] }
}
