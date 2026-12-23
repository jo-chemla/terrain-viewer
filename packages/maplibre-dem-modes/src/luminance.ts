// A colour picture (Phong, a matcap, cast shadows: any RGBA tile) as a
// Terrarium tile of its brightness, 0 to 255, so that a line can be traced
// on a lighting mode as on any measure ("where the shading is brighter
// than"). The lighting tiles are overlays (Phong is black or white with the
// alpha as the strength, the shadow black where shaded), so the pixel is
// composited over a mid grey first: 128 is neutral shading, 0 full shadow,
// 255 the brightest highlight; an opaque picture reads as its luminance.
import { pixelView, writeTerrariumPx } from "@iconem/dem-core"

/** `pixels`: RGBA, width x height, not premultiplied. The result is n x n
 *  (nearest pixel when the sizes differ). */
export function luminanceTile(pixels: Uint8ClampedArray, width: number, height: number, n: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(n * n * 4)
  const out32 = pixelView(out)
  const data = pixels
  for (let i = 0; i < n * n; i++) {
    const sx = Math.min(width - 1, Math.floor(((i % n) + 0.5) * width / n))
    const sy = Math.min(height - 1, Math.floor((Math.floor(i / n) + 0.5) * height / n))
    const j = (sy * width + sx) * 4
    const a = data[j + 3] / 255
    const luma = 128 * (1 - a) + (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]) * a
    // The same bytes as elevationToTerrarium, without its array per pixel.
    writeTerrariumPx(out, out32, i, luma)
  }
  return out
}
