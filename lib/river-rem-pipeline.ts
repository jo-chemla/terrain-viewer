// River REM, from a centerline to a trend grid (pipeline.ts of
// @iconem/maplibre-dem-modes/hydrology). The map's engine
// (components/RiverRem/RiverRemLayers.tsx) and the tile service
// (tile-server/rem.mjs) run these same steps; here the heights are read
// through the app's core.
import { sampleRiverLines as sampleRiverLinesOf, type RiverSamples, type LngLat } from "@iconem/maplibre-dem-modes/hydrology"
import { riverSampleSource, type RiverSampleSource } from "./river-rem-sample"

export {
  riverTrendPoints, trendPointsExtent, fillRiverTrend, MAX_READINGS_PER_HEIGHT, RAMP_REACH_M, SMOOTH_RADIUS_M, BANK_SHARE_FOR_MEDIAN,
  type RiverSamples, type ProfileOptions, type RiverTrendPoints, type FillOptions, type FillResult,
} from "@iconem/maplibre-dem-modes/hydrology"

export function sampleRiverLines(
  lines: LngLat[][], source: RiverSampleSource, spacingSetting: number, signal: AbortSignal,
  onProgress?: (done: number, total: number, points: number) => void,
): Promise<RiverSamples> {
  return sampleRiverLinesOf(lines, riverSampleSource(source), spacingSetting, signal, onProgress)
}
