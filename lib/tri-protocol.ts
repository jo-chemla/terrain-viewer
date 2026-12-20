// Client-side Terrain Ruggedness Index (TRI) tile computation, registered as the
// `tri://` maplibre custom protocol. See lib/normal-derived-protocol.ts for the
// shared pipeline — TRI itself is Riley, DeGloria & Elliot 1999's definition: the
// square root of the sum of the squared elevation differences between a cell and
// its 8 immediate neighbors (not their mean), in the units of the source elevation
// (meters).

import {
  sharedTileCache, runNormalDerivedProtocol, buildProtocolUrl, type UpstreamEncoding
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"

const TRI_URL_RE = /^tri:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildTriProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("tri", upstreamTileTemplate, encoding, tileSize)
}

import { triValue } from "./kernels/terrain"
export { triValue }

export async function triProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  return runNormalDerivedProtocol({
    url: params.url,
    urlRegex: TRI_URL_RE,
    abortController,
    cache: sharedTileCache,
    computeValue: triValue,
  })
}
