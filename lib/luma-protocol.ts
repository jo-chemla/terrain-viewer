// `luma://`: a color tile (Phong, Matcap, the hard shadow) re-encoded as a
// Terrarium luminance, so the Iso-line's `isoband://` and the contour
// engine can cut a lighting mode like any other DEM-shaped measure.
import { luminanceTile } from "@iconem/maplibre-dem-modes/isolines"
import { fetchTileBitmap } from "./protocol-registry"
import { toTileImage, type TileImage } from "./tile-image"

const LUMA_URL_RE = /^luma:\/\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

/** `luma://<tileSize>/<encoded colour template>/{z}/{x}/{y}`: a colour tile
 *  (Phong, Matcap, the hard shadow — any RGBA raster) as a Terrarium scalar
 *  of its brightness, 0 to 255, so isoband:// and the contour engine can
 *  trace "where the shading is brighter than" or every 32 levels of it. The
 *  lighting tiles are overlays (Phong is black or white with the alpha as
 *  the strength, the shadow black where shaded), so the pixel is composited
 *  over a mid grey first: 128 is neutral shading, 0 full shadow, 255 the
 *  brightest highlight; an opaque tile (Matcap) reads as its luminance. */
export function buildLumaProtocolUrl(colourTileTemplate: string, tileSize: number): string {
  return `luma://${tileSize}/${encodeURIComponent(colourTileTemplate)}/{z}/{x}/{y}`
}

export async function lumaProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(LUMA_URL_RE)
  if (!match) throw new Error(`Invalid luma protocol URL: ${params.url}`)
  const [, tileSizeStr, encodedTemplate, zStr, xStr, yStr] = match
  const n = parseInt(tileSizeStr, 10)
  const upstreamUrl = decodeURIComponent(encodedTemplate).replace("{z}", zStr).replace("{x}", xStr).replace("{y}", yStr)
  const bitmap = await fetchTileBitmap(upstreamUrl, abortController.signal)
  // The brightness as Terrarium is luminanceTile of
  // @iconem/maplibre-dem-modes/isolines; the read of the colour tile through
  // the registry is this protocol's. No tile: black at 0 (transparent).
  let out: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(n * n * 4)
  if (bitmap) {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!
    ctx.drawImage(bitmap, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
    bitmap.close()
    out = luminanceTile(data, width, height, n)
  }
  return { data: await toTileImage(out, n) }
}
