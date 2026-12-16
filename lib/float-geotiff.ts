// GeoTIFF encoders for exports: single-band float32 values, 8-bit RGB(A)
// renders. Uncompressed, one strip, little-endian. The georeferencing is
// either a bbox in the CRS (axis-aligned pixels) or a GridGeoref from
// lib/output-crs.ts: an affine fitted in any EPSG code, written as
// ModelTransformation when it carries rotation or shear.
//
// Why not geotiff.js's writeArrayBuffer: its encoder copies the values into
// a Uint8Array whatever BitsPerSample says, so a float32 raster came out as
// one byte per pixel with a header promising four. GDAL refused the file
// ("TIFFReadEncodedStrip ... expected 8192, got 4096"), and every DEM
// GeoTIFF the app exported until 2026-09-25 was unreadable. It is fine for
// 8-bit RGB (lib/rgb-geotiff.ts still uses it).

import { georefFromBbox, geoKeyDirectoryFor, modelTransformationFor, worldFileFor, crsWkt, toMercator, WKT_3857, WKT_4326, type GridGeoref, type GeoBbox } from "./output-crs"

export type { GeoBbox, GridGeoref }
export { WKT_3857, WKT_4326 }

const SHORT = 3, LONG = 4, ASCII = 2, DOUBLE = 12
const TYPE_SIZE: Record<number, number> = { [SHORT]: 2, [LONG]: 4, [ASCII]: 1, [DOUBLE]: 8 }

export type TiffEntry = { tag: number; type: number; values: number[] | string }
type Entry = TiffEntry
/** What a file says about itself (lib/export-origin.ts). */
export type TiffOrigin = { description: string; copyright: string; software: string }
export const TIFF_TYPE = { SHORT, LONG, ASCII, DOUBLE } as const

/** ImageDescription, Software and Copyright: GDAL and QGIS show them as
 *  TIFFTAG_IMAGEDESCRIPTION, TIFFTAG_SOFTWARE and TIFFTAG_COPYRIGHT. No
 *  DateTime (306): the app would offer it as the picture's capture date. */
const originTags = (o: TiffOrigin): Entry[] => [
  { tag: 270, type: ASCII, values: `${o.description}\0` },
  { tag: 305, type: ASCII, values: `${o.software}\0` },
  { tag: 33432, type: ASCII, values: `${o.copyright}\0` },
]

/** Lays out header, one IFD, out-of-line tag values, then the pixel bytes.
 *  `tags` must include StripOffsets (273), whose value is filled in here.
 *  Text goes in as UTF-8: the spec says 7-bit ASCII, but GDAL writes and
 *  reads UTF-8 there, so "©" and accents show right in QGIS. */
export function writeTiff(tags: Entry[], pixels: Uint8Array, origin?: TiffOrigin): ArrayBuffer {
  const utf8 = new TextEncoder()
  const entries: { tag: number; type: number; values: number[] | Uint8Array }[] = [...tags, ...(origin ? originTags(origin) : [])]
    .map((e) => ({ ...e, values: typeof e.values === "string" ? utf8.encode(e.values) : e.values }))
    .sort((a, b) => a.tag - b.tag)
  type Laid = (typeof entries)[number]
  const ifdOffset = 8
  const ifdSize = 2 + entries.length * 12 + 4
  const count = (e: Laid) => e.values.length
  const byteLength = (e: Laid) => count(e) * TYPE_SIZE[e.type]

  let cursor = ifdOffset + ifdSize
  const outOfLine = new Map<Laid, number>()
  for (const e of entries) {
    if (byteLength(e) > 4) {
      cursor += cursor % 2
      outOfLine.set(e, cursor)
      cursor += byteLength(e)
    }
  }
  cursor += (4 - (cursor % 4)) % 4
  const pixelOffset = cursor
  entries.find((e) => e.tag === 273)!.values = [pixelOffset]

  const buffer = new ArrayBuffer(pixelOffset + pixels.byteLength)
  const view = new DataView(buffer)
  view.setUint8(0, 0x49); view.setUint8(1, 0x49) // "II": little-endian
  view.setUint16(2, 42, true)
  view.setUint32(4, ifdOffset, true)

  const writeValues = (e: Laid, at: number) => {
    if (e.values instanceof Uint8Array) { new Uint8Array(buffer, at, e.values.length).set(e.values); return }
    e.values.forEach((v, i) => {
      if (e.type === SHORT) view.setUint16(at + i * 2, v, true)
      else if (e.type === LONG) view.setUint32(at + i * 4, v, true)
      else view.setFloat64(at + i * 8, v, true)
    })
  }

  view.setUint16(ifdOffset, entries.length, true)
  entries.forEach((e, i) => {
    const at = ifdOffset + 2 + i * 12
    view.setUint16(at, e.tag, true)
    view.setUint16(at + 2, e.type, true)
    view.setUint32(at + 4, count(e), true)
    const offset = outOfLine.get(e)
    if (offset != null) { view.setUint32(at + 8, offset, true); writeValues(e, offset) }
    else writeValues(e, at + 8)
  })
  view.setUint32(ifdOffset + 2 + entries.length * 12, 0, true) // no next IFD

  new Uint8Array(buffer, pixelOffset, pixels.byteLength).set(pixels)
  return buffer
}

/** The georeferencing tags of a grid, in tag order: ModelPixelScale +
 *  ModelTiepoint for an axis-aligned grid, ModelTransformation when the
 *  affine has rotation or shear, then the GeoKeyDirectory for the CRS.
 *  Callers splice these between tag 339 and tag 42113. */
export function georefTags(g: GridGeoref): Entry[] {
  const [x0, a, , y0, , e] = g.geoTransform
  const placement: Entry[] = g.rotated
    ? [{ tag: 34264, type: DOUBLE, values: modelTransformationFor(g) }]
    : [
      { tag: 33550, type: DOUBLE, values: [a, -e, 0] },           // ModelPixelScale
      { tag: 33922, type: DOUBLE, values: [0, 0, 0, x0, y0, 0] }, // ModelTiepoint
    ]
  return [...placement, { tag: 34735, type: SHORT, values: geoKeyDirectoryFor(g.epsg, g.geographic) }]
}

/** Single band float32, NaN = nodata. EPSG:3857 (bbox in Web Mercator
 *  metres, the grid of the tiles and of every export in the app) or
 *  EPSG:4326 (bbox in degrees, the titiler DEM path). */
export function encodeFloat32GeoTiff(data: Float32Array, width: number, height: number, bbox: GeoBbox, epsg: 3857 | 4326 = 4326, georef?: GridGeoref, origin?: TiffOrigin): ArrayBuffer {
  if (data.length !== width * height) throw new Error(`encodeFloat32GeoTiff: ${data.length} values for ${width}x${height}`)
  return writeTiff([
    { tag: 256, type: LONG, values: [width] },            // ImageWidth
    { tag: 257, type: LONG, values: [height] },           // ImageLength
    { tag: 258, type: SHORT, values: [32] },              // BitsPerSample
    { tag: 259, type: SHORT, values: [1] },               // Compression: none
    { tag: 262, type: SHORT, values: [1] },               // Photometric: BlackIsZero
    { tag: 273, type: LONG, values: [0] },                // StripOffsets
    { tag: 277, type: SHORT, values: [1] },               // SamplesPerPixel
    { tag: 278, type: LONG, values: [height] },           // RowsPerStrip: one strip
    { tag: 279, type: LONG, values: [width * height * 4] }, // StripByteCounts
    { tag: 284, type: SHORT, values: [1] },               // PlanarConfiguration
    { tag: 339, type: SHORT, values: [3] },               // SampleFormat: IEEE float
    ...georefTags(georef ?? georefFromBbox(bbox, epsg, width, height)),
    { tag: 42113, type: ASCII, values: "nan\0" },         // GDAL_NODATA
  ], new Uint8Array(data.buffer, data.byteOffset, data.byteLength), origin)
}

/** 8-bit RGBA with alpha as a real band, so transparent areas stay
 *  transparent in GIS. EPSG:3857 (bbox in Web Mercator metres) for renders
 *  of the canvas, EPSG:4326 (degrees) for colour-mapped values. */
export function encodeRgbaGeoTiff(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, bbox: GeoBbox, epsg: 3857 | 4326 = 3857, georef?: GridGeoref, origin?: TiffOrigin): ArrayBuffer {
  if (rgba.length !== width * height * 4) throw new Error(`encodeRgbaGeoTiff: ${rgba.length} bytes for ${width}x${height} RGBA`)
  return writeTiff([
    { tag: 256, type: LONG, values: [width] },
    { tag: 257, type: LONG, values: [height] },
    { tag: 258, type: SHORT, values: [8, 8, 8, 8] },
    { tag: 259, type: SHORT, values: [1] },
    { tag: 262, type: SHORT, values: [2] },               // Photometric: RGB
    { tag: 273, type: LONG, values: [0] },
    { tag: 277, type: SHORT, values: [4] },
    { tag: 278, type: LONG, values: [height] },
    { tag: 279, type: LONG, values: [width * height * 4] },
    { tag: 284, type: SHORT, values: [1] },
    { tag: 338, type: SHORT, values: [2] },               // ExtraSamples: unassociated alpha
    { tag: 339, type: SHORT, values: [1, 1, 1, 1] },      // SampleFormat: unsigned
    ...georefTags(georef ?? georefFromBbox(bbox, epsg, width, height)),
  ], new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), origin)
}

/** Image + world file + .prj for RGBA outputs, for tools that prefer them
 *  to a GeoTIFF. The world file holds the six affine coefficients (pixel
 *  size, rotation/shear, the centre of the top-left pixel); JPEG has no
 *  alpha, so transparent pixels become white. A georef in another CRS
 *  brings its .prj from lib/output-crs.ts (epsg.io for unknown codes). */
export async function encodeImageWithWorldFile(
  rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, bbox: GeoBbox, epsg: 3857 | 4326, format: "png" | "jpeg", georef?: GridGeoref,
): Promise<{ image: Blob; worldFile: string; prj: string }> {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")!
  if (format === "jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height) }
  const img = new ImageData(new Uint8ClampedArray(rgba), width, height)
  if (format === "jpeg") {
    const tmp = document.createElement("canvas")
    tmp.width = width; tmp.height = height
    tmp.getContext("2d")!.putImageData(img, 0, 0)
    ctx.drawImage(tmp, 0, 0)
  } else ctx.putImageData(img, 0, 0)
  const image = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("image encoding failed"))), format === "jpeg" ? "image/jpeg" : "image/png", format === "jpeg" ? 0.95 : undefined))
  const g = georef ?? georefFromBbox(bbox, epsg, width, height)
  return { image, worldFile: worldFileFor(g), prj: await crsWkt(g.epsg) }
}

/** A lon/lat bbox as Web Mercator metres, for the EPSG:3857 writers. */
export const toMercatorBbox = toMercator
