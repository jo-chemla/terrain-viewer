// Client-side Terrain Ruggedness Index (TRI) tile computation, registered as the
// `tri://` maplibre custom protocol. See lib/normal-derived-protocol.ts for the
// shared pipeline — TRI itself is Riley, DeGloria & Elliot 1999's definition: the
// square root of the sum of the squared elevation differences between a cell and
// its 8 immediate neighbors (not their mean), in the units of the source elevation
// (meters).

import {
  sharedTileCache, runNormalDerivedProtocol, buildProtocolUrl, type UpstreamEncoding, type ElevationWindow,
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"

const TRI_URL_RE = /^tri:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildTriProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("tri", upstreamTileTemplate, encoding, tileSize)
}

/** TRI of one 3x3 window (m): also read by lib/point-metrics.ts. */
export function triValue(w: ElevationWindow): number {
  const d0 = w.a0 - w.a4, d1 = w.a1 - w.a4, d2 = w.a2 - w.a4
  const d3 = w.a3 - w.a4, d5 = w.a5 - w.a4
  const d6 = w.a6 - w.a4, d7 = w.a7 - w.a4, d8 = w.a8 - w.a4
  const sumSquares = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 + d5 * d5 + d6 * d6 + d7 * d7 + d8 * d8
  return Math.sqrt(sumSquares)
}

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
