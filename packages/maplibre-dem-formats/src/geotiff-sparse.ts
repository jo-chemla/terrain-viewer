// Reading a GeoTIFF whose blocks are partly missing.
import type { GeoTIFFImage } from "geotiff"

const patched = new WeakSet<GeoTIFFImage>()

/**
 * Makes an image's reads tolerant of SPARSE tiled/stripped files. ArcGIS
 * (WCSServer and ImageServer alike) writes the parts of a window that fall
 * outside the coverage extent as tiles with TileOffsets = TileByteCounts = 0 —
 * GDAL's SPARSE_OK convention — and geotiff.js then throws "Offset is outside
 * the bounds of the DataView" for the whole read. That is every tile that
 * crosses the border, i.e. at country-fit zoom for a small extent like Tirol or
 * Czechia it is every tile there is, so the country rendered blank exactly when
 * the map had just been fenced to it.
 *
 * Missing blocks are synthesised as NaN (float) or the GDAL_NODATA value (int)
 * so the ordinary hole handling downstream (isSentinel treats non-finite as a
 * hole; the Terrarium encoder maps it to 0) does the rest. Files with no empty
 * block go straight through untouched.
 */
export function allowSparseBlocks(image: GeoTIFFImage): void {
  if (patched.has(image)) return
  patched.add(image)
  // geotiff 3 reads the offset/byte-count arrays lazily (ImageFileDirectory
  // deferred arrays) and already synthesises blocks whose byte count is 0, but
  // fills them with GDAL_NODATA || 0: a float hole then reads as 0 m (or as the
  // sentinel) instead of NaN, and a zero OFFSET with a non-zero count still
  // throws. So the block lookup is still shadowed, one index at a time.
  const fd = image.fileDirectory
  const offsetsTag = image.isTiled ? "TileOffsets" : "StripOffsets"
  const countsTag = image.isTiled ? "TileByteCounts" : "StripByteCounts"
  if (!fd.hasTag(offsetsTag) || !fd.hasTag(countsTag)) return

  const tileW = image.getTileWidth()
  const tileH = image.getTileHeight()
  const perRow = Math.ceil(image.getWidth() / tileW)
  const perCol = Math.ceil(image.getHeight() / tileH)
  const bytesPerPixel = image.getBytesPerPixel()
  const bits: number = (fd.getValue("BitsPerSample") ?? [32])[0]
  const isFloat = image.getSampleFormat() === 3
  const nodataTag = image.getGDALNoData() ?? NaN
  const fill = isFloat ? NaN : Number.isFinite(nodataTag) ? nodataTag : 0
  const { littleEndian } = image
  const blank = new ArrayBuffer(tileW * tileH * bytesPerPixel)
  if (fill !== 0) {
    const view = new DataView(blank)
    for (let off = 0; off < blank.byteLength; off += bytesPerPixel) {
      if (isFloat && bits === 32) view.setFloat32(off, fill, littleEndian)
      else if (isFloat && bits === 64) view.setFloat64(off, fill, littleEndian)
      else if (bits === 16) view.setInt16(off, fill, littleEndian)
      else if (bits === 32) view.setInt32(off, fill, littleEndian)
      else if (bits === 8) view.setInt8(off, fill)
    }
  }

  const original = image.getTileOrStrip.bind(image)
  // Instance-level override — geotiff reads through this.getTileOrStrip, so
  // shadowing it on the one image is enough and nothing else is affected.
  ;(image as unknown as { getTileOrStrip: typeof original }).getTileOrStrip = async (x, y, sample, poolOrDecoder, signal) => {
    const index = image.planarConfiguration === 2 ? sample * perRow * perCol + y * perRow + x : y * perRow + x
    const [offset, count] = await Promise.all([fd.loadValueIndexed(offsetsTag, index), fd.loadValueIndexed(countsTag, index)])
    if (!Number(count) || !Number(offset)) {
      return { x, y, sample, data: blank.slice(0) } as Awaited<ReturnType<typeof original>>
    }
    return original(x, y, sample, poolOrDecoder, signal)
  }
}

/** geotiff's readRasters of the whole image, tolerant of sparse files (allowSparseBlocks). */
export async function readRastersSparse(image: GeoTIFFImage) {
  allowSparseBlocks(image)
  return image.readRasters()
}
