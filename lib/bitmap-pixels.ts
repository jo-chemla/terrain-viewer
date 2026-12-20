// Reading the pixels of a decoded tile without the browser changing them.
// An elevation tile is numbers packed in colours: one changed bit in the red
// channel is 256 m (Terrarium) or 6,553.6 m (Mapbox).
//
// Two things can change them:
// - Colour management and alpha premultiplying at decode. RAW_BITMAP turns
//   both off.
// - Fingerprinting protection, which changes what a canvas reads back.
//   Measured on 2026-12-20 on a 256 px Terrarium PNG:
//     Chrome 159, Edge 159, Firefox 161 (also in a private window): exact.
//     Brave 148, default shields: 240 of 65,280 pixels off by one, which is
//       up to 256 m. A VideoFrame is read as it is: exact.
//     Firefox 161 with privacy.resistFingerprinting, LibreWolf 151: every
//       pixel random. No VideoFrame and no ImageDecoder there, and WebGL
//       readPixels is random too: nothing in the page can read a decoded
//       picture until the user allows canvas data for the site.
//   So: a VideoFrame where there is one (which is also how MapLibre reads its
//   own DEM tiles, readImageUsingVideoFrame in its util.ts; the idea of doing
//   it in a derived-mode decoder is from FreemapSlovakia/maplibre-gl-shading),
//   a canvas otherwise, and a check that says when that canvas lies.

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

let canvasExact = false
let canvasCheckedAt = -Infinity
/** Whether a canvas gives back the pixels put on it. False under a
 *  fingerprinting protection that randomises the read. A true answer is
 *  kept; a false one is tried again after two seconds, since the user can
 *  allow canvas data for the site at any time. */
export function canvasReadIsExact(now = Date.now()): boolean {
  if (canvasExact || now - canvasCheckedAt < 2000) return canvasExact
  canvasCheckedAt = now
  try {
    const n = 16
    const ctx = new OffscreenCanvas(n, n).getContext("2d", { willReadFrequently: true })!
    const put = ctx.createImageData(n, n)
    for (let i = 0; i < n * n; i++) { put.data[4 * i] = (i * 37) & 255; put.data[4 * i + 1] = (i * 101) & 255; put.data[4 * i + 2] = (i * 173) & 255; put.data[4 * i + 3] = 255 }
    ctx.putImageData(put, 0, 0)
    const got = ctx.getImageData(0, 0, n, n).data
    let same = true
    for (let i = 0; i < got.length; i++) if (got[i] !== put.data[i]) { same = false; break }
    canvasExact = same
  } catch {
    canvasExact = true // no canvas to test: nothing to say
  }
  return canvasExact
}

let onNoisyCanvas: (() => void) | null = null
let noisyCanvasSaid = false
/** Called once, the first time a tile had to be read from a canvas that does not give its pixels back. */
export function setNoisyCanvasListener(listener: (() => void) | null): void { onNoisyCanvas = listener }

/** The bitmap's RGBA, through a VideoFrame where there is one, a canvas otherwise. */
export async function readBitmapPixels(bitmap: ImageBitmap): Promise<BitmapPixels> {
  const frame = await readVideoFrame(bitmap)
  if (frame) return frame
  if (!canvasReadIsExact() && !noisyCanvasSaid) { noisyCanvasSaid = true; onNoisyCanvas?.() }
  return readCanvasPixels(bitmap)
}
