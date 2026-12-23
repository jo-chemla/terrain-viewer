// Heights along the river centerline (sample.ts of
// @iconem/maplibre-dem-modes/hydrology), read through the app's core: the
// same decoded tiles as the riverrem:// tiles and every other derived mode,
// whatever `useClientDemUpstream` resolves a terrain source to.
import {
  sampleRiverElevations as sampleRiverElevationsOf, pickSampleZoom as pickSampleZoomOf, type RiverSampleSource as PackageSource, type LngLat,
} from "@iconem/maplibre-dem-modes/hydrology"
import { appDemCore } from "./normal-derived-protocol"

export { samplePixelM, nearestGround, MAX_SAMPLE_TILES } from "@iconem/maplibre-dem-modes/hydrology"

/** The source as the app names it (no core: the app has one). */
export type RiverSampleSource = Omit<PackageSource, "core" | "maxTiles">

/** A WMS or an ImageServer read as raw floats renders every tile on the
 *  server and rounds nothing: it keeps the earlier budget (the Allier on IGN
 *  LiDAR HD took 20 s for 22 requests). */
const MAX_SAMPLE_TILES_WMS = 48

/** The app's source for the package: its core, and the WMS budget. */
export function riverSampleSource(source: RiverSampleSource): PackageSource {
  return { ...source, core: appDemCore, ...(source.template.startsWith("float32dem-bbox://") ? { maxTiles: MAX_SAMPLE_TILES_WMS } : {}) }
}

export function pickSampleZoom(points: LngLat[], source: RiverSampleSource): number {
  return pickSampleZoomOf(points, riverSampleSource(source))
}

export function sampleRiverElevations(
  points: LngLat[], source: RiverSampleSource, signal: AbortSignal, onProgress?: (done: number, total: number) => void, atZoom?: number,
): Promise<{ elevations: Float64Array; zoom: number; tiles: number; banks: number }> {
  return sampleRiverElevationsOf(points, riverSampleSource(source), signal, onProgress, atZoom)
}
