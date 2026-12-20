// Client-side (surface) Roughness tile computation, registered as the `roughness://`
// maplibre custom protocol. See lib/normal-derived-protocol.ts for the shared
// pipeline. Roughness is the simplest of the neighborhood-statistic measures: the
// max minus min elevation across the cell and its 8 immediate neighbors, in the
// same units as the source elevation (meters) — flat ground is near 0, rugged
// terrain is large.

import {
  sharedTileCache, runNormalDerivedProtocol, buildProtocolUrl, type UpstreamEncoding
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"

const ROUGHNESS_URL_RE = /^roughness:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildRoughnessProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("roughness", upstreamTileTemplate, encoding, tileSize)
}

import { roughnessValue } from "./kernels/terrain"
export { roughnessValue }

export async function roughnessProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  return runNormalDerivedProtocol({
    url: params.url,
    urlRegex: ROUGHNESS_URL_RE,
    abortController,
    cache: sharedTileCache,
    computeValue: roughnessValue,
  })
}
