// Client-side aspect (compass direction of slope) tile computation, registered as
// the `aspect://` maplibre custom protocol. See lib/normal-derived-protocol.ts for
// the shared tile-fetch/neighbor-stitch/re-encode pipeline this reuses — the only
// aspect-specific piece is the dx/dy -> compass-bearing formula below, ported from
// GDAL's aspect algorithm (apps/gdaldem_lib.cpp, GDALAspectAlg).

import {
  sharedTileCache, runNormalDerivedProtocol, buildProtocolUrl,
  type UpstreamEncoding,
} from "./normal-derived-protocol"
import { aspectValue } from "./kernels/terrain"
import type { TileImage } from "./tile-image"

export { aspectCompassDeg } from "./kernels/terrain"

const ASPECT_URL_RE = /^aspect:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildAspectProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("aspect", upstreamTileTemplate, encoding, tileSize)
}

export async function aspectProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  return runNormalDerivedProtocol({
    url: params.url,
    urlRegex: ASPECT_URL_RE,
    abortController,
    cache: sharedTileCache,
    computeValue: aspectValue,
  })
}
