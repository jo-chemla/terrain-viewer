// Client-side aspect (compass direction of slope) tile computation, registered as
// the `aspect://` maplibre custom protocol. See lib/normal-derived-protocol.ts for
// the shared tile-fetch/neighbor-stitch/re-encode pipeline this reuses — the only
// aspect-specific piece is the dx/dy -> compass-bearing formula below, ported from
// GDAL's aspect algorithm (apps/gdaldem_lib.cpp, GDALAspectAlg).

import {
  parseModeUrl, valuesTile, buildProtocolUrl,
  type UpstreamEncoding,
} from "./normal-derived-protocol"
import { windowValues, WINDOW_MEASURES } from "@iconem/maplibre-dem-modes/analysis"
import type { TileImage } from "./tile-image"

export { aspectCompassDeg } from "@iconem/dem-core"

const ASPECT_URL_RE = /^aspect:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildAspectProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("aspect", upstreamTileTemplate, encoding, tileSize)
}

export async function aspectProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (windowValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y } = parseModeUrl(params.url, ASPECT_URL_RE)
  return valuesTile(await windowValues(dem, z, x, y, WINDOW_MEASURES.aspect, abortController.signal), dem.tileSize)
}
