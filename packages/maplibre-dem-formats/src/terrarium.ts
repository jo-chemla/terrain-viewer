// Heights written as Terrarium pixels: height = (R × 256 + G + B / 256) − 32768,
// steps of 1/256 m. A hole keeps its height (MapLibre reads only the colour,
// so the terrain stays level there) with alpha 254: a transparent pixel
// would be premultiplied to black, −32768 m.
import { pixelView, writeTerrariumPx } from "@iconem/dem-core"
import type { ElevationRaster } from "./format.ts"

/** A raster as Terrarium RGBA. A height that is not a number is written 0 m. */
export function terrariumPixels(raster: ElevationRaster): Uint8ClampedArray<ArrayBuffer> {
  const { data, hole } = raster
  const out = new Uint8ClampedArray(raster.width * raster.height * 4)
  const out32 = pixelView(out)
  for (let i = 0; i < data.length; i++) {
    let elevation = data[i]
    if (!isFinite(elevation)) elevation = 0
    writeTerrariumPx(out, out32, i, elevation, hole?.[i] ? 254 : 255)
  }
  return out
}

/** One pixel of Terrarium, byte by byte (LERC and quantized mesh write their tiles so). */
export function writeTerrariumBytes(out: Uint8ClampedArray, at: number, elevation: number, hole: boolean): void {
  const v = (hole ? 0 : elevation) + 32768
  const whole = Math.floor(v)
  out[at] = Math.floor(whole / 256) & 0xff
  out[at + 1] = whole & 0xff
  out[at + 2] = Math.floor((v - whole) * 256) & 0xff
  out[at + 3] = hole ? 254 : 255
}

/** A raster as Terrarium RGBA, a hole written 0 m. */
export function terrariumPixelsHolesAtZero(raster: ElevationRaster): Uint8ClampedArray<ArrayBuffer> {
  const { data, hole } = raster
  const out = new Uint8ClampedArray(raster.width * raster.height * 4)
  for (let i = 0; i < data.length; i++) writeTerrariumBytes(out, i * 4, data[i], !!hole?.[i])
  return out
}
