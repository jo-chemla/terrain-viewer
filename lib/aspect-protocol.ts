// Client-side aspect (compass direction of slope) tile computation, registered as
// the `aspect://` maplibre custom protocol. See lib/normal-derived-protocol.ts for
// the shared tile-fetch/neighbor-stitch/re-encode pipeline this reuses — the only
// aspect-specific piece is the dx/dy -> compass-bearing formula below, ported from
// GDAL's aspect algorithm (apps/gdaldem_lib.cpp, GDALAspectAlg).

import {
  parseModeUrl, valuesTile, buildProtocolUrl,
  type UpstreamEncoding,
} from "./normal-derived-protocol"
import { measureValues } from "@iconem/maplibre-dem-modes/analysis"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"
import type { TileImage } from "./tile-image"

export { aspectCompassDeg } from "@iconem/dem-core"

// The end, `?compute=webgl2`, `webgpu` or `auto`, is the beta GPU path (lib/relief-compute.ts).
const ASPECT_URL_RE = new RegExp(String.raw`^aspect:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

export function buildAspectProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("aspect", upstreamTileTemplate, encoding, tileSize) + reliefComputeQuery("?")
}

export async function aspectProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (measureValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y, match } = parseModeUrl(params.url, ASPECT_URL_RE)
  return valuesTile(await measureValues(dem, z, x, y, "aspect", abortController.signal, reliefComputeOf(match[7])), dem.tileSize)
}
