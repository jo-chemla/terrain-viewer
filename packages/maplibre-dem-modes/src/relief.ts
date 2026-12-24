// Relief visualisation for archaeology, as MapLibre sources: sky-view
// factor, positive and negative openness, local dominance, the local relief
// model.
//
//   import * as maplibregl from "maplibre-gl"   // before MapLibre 6: import maplibregl from "maplibre-gl"
//   import { demSource } from "@iconem/dem-core"
//   import { reliefMode } from "@iconem/maplibre-dem-modes/relief"
//
//   const dem = demSource({ tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", tileSize: 512, maxzoom: 12 })
//   const svf = reliefMode(maplibregl, dem, { type: "sky-view-factor", radius: 32 })
//   svf.addTo(map, "svf")
//   map.addLayer({ id: "svf", type: "color-relief", source: "svf", paint: { "color-relief-color": svf.ramp("greys") } })
//   svf.set({ radius: 64 })
import { terrariumTile, radiusToLevels, type ComputePath, type DemSource, type HorizonDirections } from "@iconem/dem-core"
import { createMode, type CommonModeOptions, type DemMode, type MapLibreProtocols, type Measure } from "./mode.ts"
import { horizonTile, localDominanceTile, localReliefValues, metricLocalReliefTile, type HorizonPrecision } from "./relief-tiles.ts"

export interface ReliefOptions extends CommonModeOptions {
  type: "sky-view-factor" | "openness" | "local-dominance" | "local-relief-model"
  /** Sky-view factor, openness: the search radius in tile pixels (default
   *  8). Local relief model: the radius of the smoothing, snapped to a power
   *  of two between 2 and 64 (default 16). */
  radius?: number
  /** Local relief model: radii of the smoothing in metres, one per scale
   *  (for instance [8, 18, 35]). When given, the model is the metric one: the
   *  tile minus a Gaussian blur of itself (sigma: half a radius) at each
   *  scale, mixed by `weights`; `radius` is not read. The blur reads at most
   *  256 pixels beyond a tile, so a radius above about 170 pixels is narrowed. */
  scalesM?: number[]
  /** Local relief model with `scalesM`: the weight of each scale (default: equal). */
  weights?: number[]
  /** Sky-view factor, openness: "precise" marches every pixel of the radius;
   *  "fast" (default) marches powers of two up to 8 pixels and reads coarser
   *  tiles beyond. */
  precision?: HorizonPrecision
  /** Openness: negative openness (the ground turned upside down). */
  negative?: boolean
  /** Local dominance: inner and outer radius of the ring, in tile pixels,
   *  snapped to powers of two. Defaults 8 and 32. */
  minRadius?: number
  maxRadius?: number
  /** Sky-view factor, openness: compass directions searched, 8 (default) or 16. */
  directions?: HorizonDirections
  /** Where the tiles are computed: "cpu" (default, in workers), "webgl2",
   *  "webgpu", or "auto" (WebGL 2 where it runs, else WebGPU, else the CPU).
   *  Beta. A GPU path that cannot run in this browser falls back on the CPU.
   *  It computes in 32-bit floats: the same values within 1/256 of a tile
   *  unit, not the same bytes. */
  compute?: ComputePath
}

const MEASURES: Record<ReliefOptions["type"], Measure> = {
  // Tiles carry 0 to 100.
  "sky-view-factor": { unit: "fraction of the sky", range: [0.6, 1], scale: 100, offset: 0, ramp: "greys" },
  // Tiles carry the openness minus 90 degrees (flat ground: 0).
  openness: { unit: "degrees", range: [75, 100], scale: 1, offset: 90, ramp: "greys" },
  "local-dominance": { unit: "degrees", range: [0, 6], scale: 1, offset: 0, ramp: "greys" },
  "local-relief-model": { unit: "m", range: [-3, 3], scale: 1, offset: 0, ramp: "rdbu" },
}

/** One tile of a relief measure, as Terrarium RGBA. */
export function reliefTile(dem: DemSource, z: number, x: number, y: number, options: ReliefOptions, signal: AbortSignal): Promise<Uint8ClampedArray> {
  switch (options.type) {
    case "sky-view-factor":
      return horizonTile(dem, z, x, y, { radiusPx: Math.round(options.radius ?? 8), precision: options.precision ?? "fast", sign: 1, aggregate: "svf", directions: options.directions, compute: options.compute }, signal)
    case "openness":
      return horizonTile(dem, z, x, y, { radiusPx: Math.round(options.radius ?? 8), precision: options.precision ?? "fast", sign: options.negative ? -1 : 1, aggregate: "openness", directions: options.directions, compute: options.compute }, signal)
    case "local-dominance":
      return localDominanceTile(dem, z, x, y, { minRadiusPx: options.minRadius ?? 8, maxRadiusPx: options.maxRadius ?? 32, compute: options.compute }, signal)
    case "local-relief-model":
      if (options.scalesM?.length) return metricLocalReliefTile(dem, z, x, y, { scalesM: options.scalesM, weights: options.weights }, signal)
      return localReliefValues(dem, z, x, y, { levels: radiusToLevels(options.radius ?? 16), compute: options.compute }, signal).then(terrariumTile)
    default:
      throw new Error(`reliefMode: unknown type "${(options as { type: string }).type}"`)
  }
}

export function reliefMode(maplibregl: MapLibreProtocols, dem: DemSource, options: ReliefOptions): DemMode<ReliefOptions> {
  if (!MEASURES[options.type]) throw new Error(`reliefMode: unknown type "${options.type}"`)
  return createMode(maplibregl, dem, { kind: "relief", tile: reliefTile, measure: (o) => MEASURES[o.type] }, options)
}

export * from "./relief-tiles.ts"
export type { DemMode, Measure, ModeSource, RampExpression, MapLibreProtocols, CommonModeOptions, ColoredOptions } from "./mode.ts"
export { RAMPS, type RampName, type RampOptions } from "./ramps.ts"
