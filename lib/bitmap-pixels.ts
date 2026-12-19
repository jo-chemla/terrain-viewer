// Reading the pixels of a decoded tile without the browser changing them.
// An elevation tile is numbers packed in colours: one changed bit in the red
// channel is 256 m (Terrarium) or 6,553.6 m (Mapbox).
//
// Two things can change them:
// - Colour management and alpha premultiplying at decode. RAW_BITMAP turns
//   both off.
// - Fingerprinting protection. Brave, Firefox with resistFingerprinting (and
//   Tor Browser), and Safari's private windows add noise to what a canvas
//   reads back. A VideoFrame is not a canvas and is read as it is, which is
//   also how MapLibre reads its own DEM tiles. The idea of applying it to a
//   derived-mode decoder comes from FreemapSlovakia/maplibre-gl-shading.

export const RAW_BITMAP: ImageBitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" }

export type BitmapPixels = { data: Uint8ClampedArray; width: number; height: number }

/** Undefined where the browser has no VideoFrame, or hands the frame over in a format that is not RGB. */
async function readVideoFrame(bitmap: ImageBitmap): Promise<BitmapPixels | undefined> {
  if (typeof VideoFrame === "undefined") return undefined
  const { width, height } = bitmap
  let frame: VideoFrame
  try { frame = new VideoFrame(bitmap, { timestamp: 0 }) } catch { return undefined }
  try {
    const format = frame.format
    if (!format || !/^(RGB|BGR)[AX]$/.test(format) || frame.codedWidth !== width || frame.codedHeight !== height) return undefined
    const data = new Uint8ClampedArray(width * height * 4)
    await frame.copyTo(data, { rect: { x: 0, y: 0, width, height }, layout: [{ offset: 0, stride: 4 * width }] })
    const swapped = format.startsWith("BGR")
    const opaque = format.endsWith("X")
    if (swapped || opaque) {
      for (let p = 0; p < data.length; p += 4) {
        if (swapped) { const b = data[p]; data[p] = data[p + 2]; data[p + 2] = b }
        if (opaque) data[p + 3] = 255
      }
    }
    return { data, width, height }
  } catch {
    return undefined
  } finally {
    frame.close()
  }
}

export function readCanvasPixels(bitmap: ImageBitmap): BitmapPixels {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  // willReadFrequently keeps the canvas in memory: the pixels are read
  // straight back, and a GPU-backed canvas would upload then download them
  // (4 ms against 2 ms per 512 px tile, 2026-11-17).
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0)
  const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
  return { data, width, height }
}

/** The bitmap's RGBA, through a VideoFrame where there is one, a canvas otherwise. */
export async function readBitmapPixels(bitmap: ImageBitmap): Promise<BitmapPixels> {
  return (await readVideoFrame(bitmap)) ?? readCanvasPixels(bitmap)
}
