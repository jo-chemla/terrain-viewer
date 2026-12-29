// Client-side Terrain Ruggedness Index (TRI) tile computation, registered as the
// `tri://` maplibre custom protocol. See lib/normal-derived-protocol.ts for the
// shared pipeline — TRI itself is Riley, DeGloria & Elliot 1999's definition: the
// square root of the sum of the squared elevation differences between a cell and
// its 8 immediate neighbors (not their mean), in the units of the source elevation
// (meters).

import {
  parseModeUrl, valuesTile, buildProtocolUrl, type UpstreamEncoding
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"

// The end, `?compute=webgl2`, `webgpu` or `auto`, is the beta GPU path (lib/relief-compute.ts).
const TRI_URL_RE = new RegExp(String.raw`^tri:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

export function buildTriProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("tri", upstreamTileTemplate, encoding, tileSize) + reliefComputeQuery("?")
}

import { measureValues } from "@iconem/maplibre-dem-modes/analysis"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"
export { triValue } from "@iconem/dem-core"

export async function triProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (measureValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y, match } = parseModeUrl(params.url, TRI_URL_RE)
  return valuesTile(await measureValues(dem, z, x, y, "tri", abortController.signal, reliefComputeOf(match[7])), dem.tileSize)
}
