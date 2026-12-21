// Lighting as MapLibre sources: cast shadows for a sun position, the normal
// map, Phong shading and a matcap. Pictures, for `raster` layers; computed
// on the CPU (the shadows in workers).
//
//   import { lightingMode } from "@iconem/maplibre-dem-modes/lighting"
//   const shadow = lightingMode(maplibregl, dem, { type: "shadow", azimuth: 300, altitude: 20 })
//   shadow.addTo(map, "shadow")
//   map.addLayer({ id: "shadow", type: "raster", source: "shadow", paint: { "raster-opacity": 0.5 } })
//   shadow.set({ azimuth: 250 })
import type { ComputePath, DemSource } from "@iconem/dem-core"
import { createMode, type CommonModeOptions, type DemMode, type MapLibreProtocols } from "./mode.ts"
import { lightVector, normalPixels, shadeMatcap, shadePhong, shadowTile, type PhongFresnel } from "./lighting-tiles.ts"

export interface LightingOptions extends CommonModeOptions {
  type: "shadow" | "normals" | "phong" | "matcap"
  /** Shadow, Phong: where the light is, degrees clockwise from north. Default 315. */
  azimuth?: number
  /** Shadow, Phong: its height above the horizon, degrees. Default 45. */
  altitude?: number
  /** Shadow: how far toward the sun an obstacle is looked for, in tile
   *  pixels. Default 256, at most two tiles and 512. */
  radius?: number
  /** Phong: strengths of the diffuse and specular terms. Defaults 0.8, 0.3. */
  diffuse?: number
  specular?: number
  /** Phong: a rim that darkens or whitens grazing slopes. */
  fresnel?: PhongFresnel
  /** Phong, matcap: multiplies the slopes. Default 1. */
  exaggeration?: number
  /** Matcap: the picture's address (a lit sphere), and its rotation in degrees. */
  texture?: string
  rotation?: number
  /** Shadow: where the tiles are computed, "cpu" (default), "webgl2",
   *  "webgpu" or "auto". Beta: see ReliefOptions. A GPU path marches each
   *  pixel toward the sun; shadow edges can differ from the CPU's by about
   *  a pixel. */
  compute?: ComputePath
}

/** One tile of a lighting mode, RGBA. */
export async function lightingTile(dem: DemSource, z: number, x: number, y: number, options: LightingOptions, signal: AbortSignal): Promise<Uint8ClampedArray> {
  const n = dem.tileSize
  switch (options.type) {
    case "shadow":
      return shadowTile(dem, z, x, y, {
        azimuthDeg: options.azimuth ?? 315, altitudeDeg: options.altitude ?? 45,
        radiusPx: Math.min(Math.round(options.radius ?? 256), 512, 2 * n), compute: options.compute,
      }, signal)
    case "normals": return (await normalPixels(dem, z, x, y, signal)).pixels
    case "phong": {
      const { pixels } = await normalPixels(dem, z, x, y, signal)
      return shadePhong(pixels, n, options.diffuse ?? 0.8, options.specular ?? 0.3, lightVector(options.azimuth ?? 315, options.altitude ?? 45), options.exaggeration ?? 1, options.fresnel)
    }
    case "matcap": {
      if (!options.texture) throw new Error("lightingMode: a matcap needs `texture`, the address of its picture")
      const { pixels } = await normalPixels(dem, z, x, y, signal)
      return shadeMatcap(pixels, n, options.texture, ((options.rotation ?? 0) * Math.PI) / 180, options.exaggeration ?? 1)
    }
    default: throw new Error(`lightingMode: unknown type "${(options as { type: string }).type}"`)
  }
}

export function lightingMode(maplibregl: MapLibreProtocols, dem: DemSource, options: LightingOptions): DemMode<LightingOptions> {
  if (!["shadow", "normals", "phong", "matcap"].includes(options.type)) throw new Error(`lightingMode: unknown type "${options.type}"`)
  return createMode(maplibregl, dem, { kind: "lighting", tile: lightingTile, measure: () => null }, options)
}

export * from "./lighting-tiles.ts"
export type { DemMode, ModeSource, MapLibreProtocols, CommonModeOptions } from "./mode.ts"
