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

// The end, `?compute=webgl2`, `webgpu` or `auto`, is the beta GPU path (lib/relief-compute.ts).
const ROUGHNESS_URL_RE = new RegExp(String.raw`^roughness:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

export function buildRoughnessProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("roughness", upstreamTileTemplate, encoding, tileSize) + reliefComputeQuery("?")
}

import { measureValues } from "@iconem/maplibre-dem-modes/analysis"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"
export { roughnessValue } from "@iconem/dem-core"

export async function roughnessProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (measureValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y, match } = parseModeUrl(params.url, ROUGHNESS_URL_RE)
  return valuesTile(await measureValues(dem, z, x, y, "roughness", abortController.signal, reliefComputeOf(match[7])), dem.tileSize)
}
