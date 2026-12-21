// A GeoTIFF file (a COG by address, or bytes already in hand) read tile by
// tile: the overview that suits the zoom, the window the tile covers, and a
// bilinear sample at each pixel of the tile. Web Mercator and geographic
// (degrees) files are read as they are; any other projection needs the
// `project` option (longitude and latitude to the file's coordinates, for
// instance proj4's forward).
import { fromArrayBuffer, fromBlob, fromUrl, type GeoTIFF, type GeoTIFFImage, type Pool } from "geotiff"
import type { ElevationRaster } from "./format.ts"
import { isSentinel, resolveNodata, type NodataConfig } from "./nodata.ts"
import { allowSparseBlocks } from "./geotiff-sparse.ts"

const HALF = Math.PI * 6378137
const MERCATOR_CODES = new Set([3857, 3785, 900913, 102100, 102113])

export interface GeotiffFileOptions extends NodataConfig {
  /** The band that holds the height, from 1. Default 1. */
  band?: number
  /** Longitude and latitude (degrees) to the file's own coordinates, for a
   *  file that is neither Web Mercator nor geographic. */
  project?: (lng: number, lat: number) => [number, number]
  /** geotiff.js's decoder pool (`new Pool()`): blocks are inflated in workers. */
  decoderPool?: Pool
  /** The most source pixels one tile may decode. Default 16 million: a file
   *  with no overviews is refused below the zoom where a tile needs more. */
  maxReadPixels?: number
}

export interface GeotiffFile {
  tiff: GeoTIFF
  /** The full image, then its overviews, largest first. */
  levels: { image: GeoTIFFImage; width: number; height: number }[]
  width: number
  height: number
  /** The top-left corner and the size of a pixel (the y size is negative for a north-up file), in the file's coordinates. */
  origin: [number, number]
  pixel: [number, number]
  crs: "mercator" | "geographic" | "other"
  /** The EPSG code the file names, when it names one. */
  epsg: number | null
  /** The file's own no-data value (GDAL_NODATA), null when it has none or it is NaN. */
  nodata: number | null
}

export interface GeotiffInfo {
  /** [west, south, east, north] in degrees. Absent for a projection only `project` knows. */
  bounds?: [number, number, number, number]
  /** The zoom whose tile pixel is about one pixel of the file. */
  maxzoom?: number
  /** Below this a tile would decode more than the reader allows (a file with no overviews). */
  minzoom?: number
}

const opened = new Map<string, Promise<GeotiffFile>>()

/** Opens a GeoTIFF and reads what a tile read needs of its header. A file
 *  given by address is opened once and kept. */
export function openGeotiff(input: string | ArrayBuffer | Blob): Promise<GeotiffFile> {
  if (typeof input !== "string") return open(input)
  let file = opened.get(input)
  if (!file) {
    file = open(input)
    opened.set(input, file)
    file.catch(() => { if (opened.get(input) === file) opened.delete(input) })
  }
  return file
}

async function open(input: string | ArrayBuffer | Blob): Promise<GeotiffFile> {
  const tiff = typeof input === "string" ? await fromUrl(input) : input instanceof ArrayBuffer ? await fromArrayBuffer(input) : await fromBlob(input)
  const full = await tiff.getImage(0)
  const width = full.getWidth(), height = full.getHeight()
  const levels = [{ image: full, width, height }]
  const count = await tiff.getImageCount()
  for (let i = 1; i < count; i++) {
    const image = await tiff.getImage(i)
    // Bit 2 of NewSubfileType: a transparency mask, not an overview.
    const subfile = Number(image.fileDirectory.getValue("NewSubfileType") ?? 0)
    if (subfile & 4) continue
    if (image.getWidth() < width) levels.push({ image, width: image.getWidth(), height: image.getHeight() })
  }
  levels.sort((a, b) => b.width - a.width)
  const [x0, y0] = full.getOrigin()
  const [dx, dy] = full.getResolution()
  const keys = (full.getGeoKeys() ?? {}) as Record<string, number | undefined>
  const projected = keys.ProjectedCSTypeGeoKey
  const crs = projected !== undefined && MERCATOR_CODES.has(projected) ? "mercator"
    : keys.GTModelTypeGeoKey === 2 || (projected === undefined && keys.GeographicTypeGeoKey !== undefined) ? "geographic"
    : "other"
  const tag = full.getGDALNoData()
  return {
    tiff, levels, width, height, origin: [x0, y0], pixel: [dx, dy], crs,
    epsg: projected !== undefined && projected !== 32767 ? projected : keys.GeographicTypeGeoKey ?? null,
    nodata: tag !== null && Number.isFinite(tag) ? tag : null,
  }
}

const mercToLng = (mx: number) => (mx / HALF) * 180
const mercToLat = (my: number) => (Math.atan(Math.exp((my / HALF) * Math.PI)) * 360) / Math.PI - 90

/** Where a file lies and the zooms worth asking, for the source's `bounds`,
 *  `minzoom` and `maxzoom`. Empty for a projection only `project` knows. */
export function geotiffInfo(file: GeotiffFile, tileSize = 256, maxReadPixels = 16e6): GeotiffInfo {
  if (file.crs === "other") return {}
  const [x0, y0] = file.origin, [dx, dy] = file.pixel
  const x1 = x0 + dx * file.width, y1 = y0 + dy * file.height
  const toLngLat = (x: number, y: number): [number, number] => file.crs === "mercator" ? [mercToLng(x), mercToLat(y)] : [x, y]
  const [lngA, latA] = toLngLat(x0, y0), [lngB, latB] = toLngLat(x1, y1)
  const clampLat = (lat: number) => Math.max(-85.051129, Math.min(85.051129, lat))
  const bounds: [number, number, number, number] = [Math.max(-180, Math.min(lngA, lngB)), clampLat(Math.min(latA, latB)), Math.min(180, Math.max(lngA, lngB)), clampLat(Math.max(latA, latB))]
  // A pixel's width in Web Mercator metres (the unit a zoom is defined in).
  const metres = Math.abs(dx) * (file.crs === "mercator" ? 1 : HALF / 180)
  const zoomOf = (m: number) => Math.log2((2 * HALF) / (tileSize * m))
  const maxzoom = Math.max(0, Math.min(24, Math.round(zoomOf(metres))))
  const coarsest = file.levels[file.levels.length - 1]
  // The zoom where a tile covers as many pixels of the coarsest level as the reader allows.
  const most = Math.sqrt(maxReadPixels) / tileSize
  const minzoom = Math.max(0, Math.min(maxzoom, Math.ceil(zoomOf(metres * (file.width / coarsest.width) * most))))
  return { bounds, maxzoom, minzoom }
}

/** Cells a side of the grid on which `project` is evaluated; between its nodes the position is interpolated. */
const PROJECT_GRID = 16

/** One Web Mercator tile of a file, `n` pixels a side: heights in metres,
 *  and a mask where the file has none (its no-data value, a value that is
 *  not a number, outside the file, at or below `nodataFloor`); a hole is
 *  written `nodataFill` (0 without one). Null when the tile lies outside
 *  the file. */
export async function readGeotiffTile(file: GeotiffFile, z: number, x: number, y: number, n: number, options: GeotiffFileOptions = {}, signal?: AbortSignal): Promise<ElevationRaster | null> {
  const span = (2 * HALF) / 2 ** z
  const minX = -HALF + x * span, maxY = HALF - y * span
  const [x0, y0] = file.origin, [dx, dy] = file.pixel
  // Each pixel centre of the tile, in pixels of the full image.
  const px = new Float64Array(n * n), py = new Float64Array(n * n)
  if (file.crs !== "other") {
    const cols = new Float64Array(n), rows = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const mx = minX + ((i + 0.5) / n) * span, my = maxY - ((i + 0.5) / n) * span
      cols[i] = ((file.crs === "mercator" ? mx : mercToLng(mx)) - x0) / dx
      rows[i] = ((file.crs === "mercator" ? my : mercToLat(my)) - y0) / dy
    }
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { px[r * n + c] = cols[c]; py[r * n + c] = rows[r] }
  } else {
    const project = options.project
    if (!project) throw new Error(`geotiff: the file is in ${file.epsg ? `EPSG:${file.epsg}` : "a projection of its own"}, neither Web Mercator nor degrees: give a \`project\` option (longitude, latitude to the file's coordinates)`)
    const g = Math.min(PROJECT_GRID, n), nodes = g + 1
    const gx = new Float64Array(nodes * nodes), gy = new Float64Array(nodes * nodes)
    for (let j = 0; j < nodes; j++) for (let i = 0; i < nodes; i++) {
      const [sx, sy] = project(mercToLng(minX + (i / g) * span), mercToLat(maxY - (j / g) * span))
      gx[j * nodes + i] = (sx - x0) / dx; gy[j * nodes + i] = (sy - y0) / dy
    }
    for (let r = 0; r < n; r++) {
      const fy = ((r + 0.5) / n) * g, j = Math.min(g - 1, Math.floor(fy)), ty = fy - j
      for (let c = 0; c < n; c++) {
        const fx = ((c + 0.5) / n) * g, i = Math.min(g - 1, Math.floor(fx)), tx = fx - i
        const a = j * nodes + i, b = a + 1, d = a + nodes, e = d + 1
        px[r * n + c] = (gx[a] * (1 - tx) + gx[b] * tx) * (1 - ty) + (gx[d] * (1 - tx) + gx[e] * tx) * ty
        py[r * n + c] = (gy[a] * (1 - tx) + gy[b] * tx) * (1 - ty) + (gy[d] * (1 - tx) + gy[e] * tx) * ty
      }
    }
  }
  let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity
  for (let i = 0; i < px.length; i++) {
    if (!Number.isFinite(px[i]) || !Number.isFinite(py[i])) continue
    if (px[i] < minPx) minPx = px[i]
    if (px[i] > maxPx) maxPx = px[i]
    if (py[i] < minPy) minPy = py[i]
    if (py[i] > maxPy) maxPy = py[i]
  }
  if (!(maxPx >= 0 && maxPy >= 0 && minPx < file.width && minPy < file.height)) return null

  // The coarsest level that is still at least as fine as the tile.
  const ratio = Math.min((maxPx - minPx) / Math.max(1, n - 1), (maxPy - minPy) / Math.max(1, n - 1)) || 1
  let level = file.levels[0]
  for (const candidate of file.levels) if (file.width / candidate.width <= ratio * 1.01) level = candidate
  const sx = level.width / file.width, sy = level.height / file.height
  // The window of the level the tile covers, a pixel wider for the bilinear sample.
  const wx0 = Math.max(0, Math.floor(minPx * sx - 0.5) - 1), wx1 = Math.min(level.width, Math.ceil(maxPx * sx + 0.5) + 1)
  const wy0 = Math.max(0, Math.floor(minPy * sy - 0.5) - 1), wy1 = Math.min(level.height, Math.ceil(maxPy * sy + 0.5) + 1)
  if (wx1 <= wx0 || wy1 <= wy0) return null
  const w = wx1 - wx0, h = wy1 - wy0
  if (w * h > (options.maxReadPixels ?? 16e6)) {
    throw new Error(`geotiff: tile ${z}/${x}/${y} would decode ${Math.round((w * h) / 1e6)} Mpx (the file has no overview for this zoom): zoom in`)
  }
  allowSparseBlocks(level.image)
  const rasters = await level.image.readRasters({ window: [wx0, wy0, wx1, wy1], samples: [(options.band ?? 1) - 1], pool: options.decoderPool, signal })
  const band = (Array.isArray(rasters) ? rasters[0] : rasters) as unknown as ArrayLike<number>

  const nodata = resolveNodata(options)
  const floor = nodata?.floor ?? -Infinity, fill = nodata?.fill ?? 0
  const tag = file.nodata
  const isHole = (v: number) => isSentinel(v) || v === tag || v <= floor
  const data = new Float32Array(n * n)
  let hole: Uint8Array | undefined
  let any = false
  for (let i = 0; i < data.length; i++) {
    const fx = px[i], fy = py[i]
    let value = NaN
    if (fx >= 0 && fy >= 0 && fx < file.width && fy < file.height) {
      // In the window, between pixel centres.
      const u = fx * sx - 0.5 - wx0, v = fy * sy - 0.5 - wy0
      const u0 = Math.floor(u), v0 = Math.floor(v), tu = u - u0, tv = v - v0
      const ca = Math.max(0, Math.min(w - 1, u0)), cb = Math.max(0, Math.min(w - 1, u0 + 1))
      const ra = Math.max(0, Math.min(h - 1, v0)), rb = Math.max(0, Math.min(h - 1, v0 + 1))
      const a = band[ra * w + ca], b = band[ra * w + cb], c = band[rb * w + ca], d = band[rb * w + cb]
      if (isHole(a) || isHole(b) || isHole(c) || isHole(d)) {
        // Beside a hole: the nearest pixel, never a blend with the no-data value.
        const nearest = band[(tv < 0.5 ? ra : rb) * w + (tu < 0.5 ? ca : cb)]
        if (!isHole(nearest)) value = nearest
      } else value = (a * (1 - tu) + b * tu) * (1 - tv) + (c * (1 - tu) + d * tu) * tv
    }
    if (Number.isNaN(value)) { (hole ??= new Uint8Array(n * n))[i] = 1; data[i] = fill } else { data[i] = value; any = true }
  }
  if (!any) return null
  return hole ? { data, width: n, height: n, hole } : { data, width: n, height: n }
}
