// The difference of two elevation sources as a MapLibre source: a
// normalised height model (surface minus ground), or the change between two
// dates. Values in metres, as Terrarium, for a `color-relief` layer.
//
//   import { demSource } from "@iconem/dem-core"
//   import { differenceMode } from "@iconem/maplibre-dem-modes/difference"
//
//   const surface = demSource({ tiles: "https://example.org/dsm/{z}/{x}/{y}.png", tileSize: 256, maxzoom: 15 })
//   const ground = demSource({ tiles: "https://example.org/dtm/{z}/{x}/{y}.png", tileSize: 256, maxzoom: 12 })
//   const heights = differenceMode(maplibregl, surface, { minus: ground })
//   heights.addTo(map, "heights")
//   map.addLayer({ id: "heights", type: "color-relief", source: "heights", paint: { "color-relief-color": heights.ramp("viridis", { min: 0, max: 40 }) } })
//
// The two sources may stop at different zooms: the coarser one is read from
// its ancestor tile and interpolated. Both are read through the core of the
// first (`dem`), so give them the same core (the default one, unless you
// made your own).
import { pixelView, writeTerrariumPx, type DemSource, type UpstreamEncoding } from "@iconem/dem-core"
import { createMode, type CommonModeOptions, type DemMode, type MapLibreProtocols, type Measure } from "./mode.ts"
import { differenceValues, type DifferenceOperand } from "./difference-tiles.ts"

export interface DifferenceModeOptions extends CommonModeOptions {
  /** What is subtracted: a `demSource(...)`, or its tile address and encoding. */
  minus: { tiles: string; encoding: UpstreamEncoding; tileSize?: number; maxzoom?: number }
  /** Metres added to every difference (two models on different vertical datums). Default 0. */
  offset?: number
  /** Differences smaller than this many metres either way are written as no data. Default 0: off. */
  deadband?: number
  /** The range `ramp()` and `colored` spread their colours over, metres. Default -25 to 25. */
  range?: readonly [number, number]
}

/** Where an operand is first read: its tiles may be larger than the
 *  output's, and it may stop above the asked zoom. */
function operand(source: { tiles: string; encoding: UpstreamEncoding; tileSize?: number; maxzoom?: number }, n: number, z: number): DifferenceOperand {
  const shift = Math.max(0, Math.round(Math.log2((source.tileSize ?? n) / n)))
  const deep = typeof source.maxzoom === "number" && Number.isFinite(source.maxzoom) ? z - Math.round(source.maxzoom) : 0
  return { tiles: source.tiles, encoding: source.encoding, startDepth: Math.max(shift, deep) }
}

const measureOf = (options: DifferenceModeOptions): Measure => ({ unit: "m", range: options.range ?? [-25, 25], scale: 1, offset: 0, ramp: "rdbu" })

/** One tile of the difference as Terrarium RGBA; a pixel without data on
 *  either side (or inside the dead band) is 0 m with alpha 254. */
export async function differenceModeTile(dem: DemSource, z: number, x: number, y: number, options: DifferenceModeOptions, signal: AbortSignal): Promise<Uint8ClampedArray> {
  const n = dem.tileSize
  const values = await differenceValues(dem.core, operand(dem, n, z), operand(options.minus, n, z), n, z, x, y, { offset: options.offset }, signal)
  const deadband = options.deadband ?? 0
  const out = new Uint8ClampedArray(n * n * 4)
  const out32 = pixelView(out)
  for (let p = 0; p < n * n; p++) {
    const d = values[p]
    if (!Number.isFinite(d) || (deadband > 0 && Math.abs(d) < deadband)) writeTerrariumPx(out, out32, p, 0, 254)
    else writeTerrariumPx(out, out32, p, d)
  }
  return out
}

export function differenceMode(maplibregl: MapLibreProtocols, dem: DemSource, options: DifferenceModeOptions): DemMode<DifferenceModeOptions> {
  if (!options?.minus?.tiles) throw new Error("differenceMode: `minus` is the source to subtract")
  return createMode(maplibregl, dem, { kind: "difference", tile: differenceModeTile, measure: measureOf }, options)
}

export * from "./difference-tiles.ts"
export type { DemMode, Measure, ModeSource, RampExpression, MapLibreProtocols, CommonModeOptions, ColoredOptions } from "./mode.ts"
