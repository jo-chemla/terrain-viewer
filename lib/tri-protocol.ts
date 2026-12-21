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

const TRI_URL_RE = /^tri:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildTriProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("tri", upstreamTileTemplate, encoding, tileSize)
}

import { windowValues, WINDOW_MEASURES } from "@iconem/maplibre-dem-modes/analysis"
export { triValue } from "@iconem/dem-core"

export async function triProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (windowValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y } = parseModeUrl(params.url, TRI_URL_RE)
  return valuesTile(await windowValues(dem, z, x, y, WINDOW_MEASURES.tri, abortController.signal), dem.tileSize)
}
