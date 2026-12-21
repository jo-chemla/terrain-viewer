// Client-side (surface) Roughness tile computation, registered as the `roughness://`
// maplibre custom protocol. See lib/normal-derived-protocol.ts for the shared
// pipeline. Roughness is the simplest of the neighborhood-statistic measures: the
// max minus min elevation across the cell and its 8 immediate neighbors, in the
// same units as the source elevation (meters) — flat ground is near 0, rugged
// terrain is large.

import {
  parseModeUrl, valuesTile, buildProtocolUrl, type UpstreamEncoding
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"

const ROUGHNESS_URL_RE = /^roughness:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildRoughnessProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("roughness", upstreamTileTemplate, encoding, tileSize)
}

import { windowValues, WINDOW_MEASURES } from "@iconem/maplibre-dem-modes/analysis"
export { roughnessValue } from "@iconem/dem-core"

export async function roughnessProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (windowValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y } = parseModeUrl(params.url, ROUGHNESS_URL_RE)
  return valuesTile(await windowValues(dem, z, x, y, WINDOW_MEASURES.roughness, abortController.signal), dem.tileSize)
}
