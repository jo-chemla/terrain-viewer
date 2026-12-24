// River REM (relative elevation model): the terrain minus a surface that
// follows a river's water level, so a floodplain reads as metres above the
// river and terraces, old channels and meander scars stand out.
//
//   import { demSource } from "@iconem/dem-core"
//   import { riverRemMode, riverTrend } from "@iconem/maplibre-dem-modes/hydrology"
//
//   const dem = demSource({ tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", tileSize: 512, maxzoom: 12 })
//   const river = [[[3.30, 46.60], [3.31, 46.55], [3.33, 46.50]]]      // the centerline(s), lng lat
//   const trend = await riverTrend(dem, river)
//   const rem = riverRemMode(maplibregl, dem, { trend })
//   rem.addTo(map, "rem")
//   map.addLayer({ id: "rem", type: "color-relief", source: "rem", paint: { "color-relief-color": rem.ramp("viridis", { min: 0, max: 10 }) } })
//
// The centerline is yours to give (OpenStreetMap's waterways, a drawn
// line). The steps of riverTrend are exported too: sampleRiverLines (the
// heights along the line), riverTrendPoints (levels that never rise
// downstream), createTrendGrid and fillRiverTrend (the surface).
import type { DemSource } from "@iconem/dem-core"
import { createMode, type CommonModeOptions, type DemMode, type MapLibreProtocols, type Measure } from "./mode.ts"
import { riverRemTile } from "./hydrology/rem-tiles.ts"
import { createTrendGrid, type LngLat, type MonotoneMode, type TrendGrid, type TrendMethod } from "./hydrology/river-rem.ts"
import { sampleRiverLines, riverTrendPoints, trendPointsExtent, fillRiverTrend } from "./hydrology/pipeline.ts"

export interface RiverRemOptions extends CommonModeOptions {
  /** The trend surface (riverTrend); null draws the terrain's own heights. */
  trend: TrendGrid | null
  /** The range `ramp()` and `colored` spread their colours over, metres above the river. Default 0 to 10. */
  range?: readonly [number, number]
}

const measureOf = (options: RiverRemOptions): Measure => ({ unit: options.trend ? "m above the river" : "m", range: options.range ?? (options.trend ? [0, 10] : [0, 3000]), scale: 1, offset: 0, ramp: "viridis" })

/** One tile of the REM as Terrarium RGBA. */
export async function riverRemModeTile(dem: DemSource, z: number, x: number, y: number, options: RiverRemOptions, signal: AbortSignal): Promise<Uint8ClampedArray> {
  return (await riverRemTile(dem, z, x, y, { trend: options.trend }, signal)).pixels
}

export function riverRemMode(maplibregl: MapLibreProtocols, dem: DemSource, options: RiverRemOptions): DemMode<RiverRemOptions> {
  return createMode(maplibregl, dem, { kind: "river-rem", tile: riverRemModeTile, measure: measureOf }, options)
}

export interface RiverTrendOptions {
  /** Metres between two heights along the line; 0 (default) picks it from the length. */
  spacing?: number
  /** How the levels are made to never rise downstream. Default "min". */
  monotone?: MonotoneMode
  /** Smooth the levels along the line. Default true. */
  smooth?: boolean
  /** The lines were drawn by hand: read from their higher end. Default false. */
  drawn?: boolean
  /** How the surface is filled from the levels. Default "edt" (the level of the nearest point of the river). */
  method?: TrendMethod
  /** Softens the creases between reaches, 0 to 2. Default 0.5. */
  blend?: number
  /** Cells on the longer side of the grid. Default 1024. */
  size?: number
  signal?: AbortSignal
}

/** A river's centerline(s) to the trend surface, in one go: the heights
 *  read along the lines from the DEM, the levels, the grid. Null when the
 *  DEM has no height along the lines. */
export async function riverTrend(dem: DemSource, lines: LngLat[][], options: RiverTrendOptions = {}): Promise<TrendGrid | null> {
  const signal = options.signal ?? new AbortController().signal
  const samples = await sampleRiverLines(lines, { core: dem.core, template: dem.tiles, encoding: dem.encoding, tileSize: dem.tileSize, minzoom: dem.minzoom, maxzoom: dem.maxzoom }, options.spacing ?? 0, signal)
  const levels = riverTrendPoints(samples, { monotone: options.monotone ?? "min", smooth: options.smooth ?? true, drawn: options.drawn ?? false })
  if (!levels) return null
  const grid = createTrendGrid(trendPointsExtent(levels.points), options.size ?? 1024)
  const method = options.method ?? "edt"
  const filled = await fillRiverTrend(grid, levels.points, { method, power: 1, neighborsSetting: 0, blend: options.blend ?? 0.5, lines })
  return filled ? grid : null
}

export * from "./hydrology/river-rem.ts"
export * from "./hydrology/sample.ts"
export * from "./hydrology/pipeline.ts"
export * from "./hydrology/rem-tiles.ts"
export { jumpFloodLabels } from "./hydrology/jump-flood.ts"
export type { DemMode, Measure, ModeSource, RampExpression, MapLibreProtocols, CommonModeOptions, ColoredOptions } from "./mode.ts"
