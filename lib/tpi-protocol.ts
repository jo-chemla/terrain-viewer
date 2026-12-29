// Client-side Topographic Position Index (TPI) tile computation, registered as the
// `tpi://` maplibre custom protocol. See lib/normal-derived-protocol.ts for the
// shared pipeline. TPI is the center cell's elevation minus the mean elevation of
// its 8 immediate neighbors, in the same units as the source elevation (meters) —
// positive values sit above their neighborhood (ridges/peaks), negative values sit
// below it (valleys/pits), and values near zero are flat or mid-slope ground.

import {
  parseModeUrl, valuesTile, buildProtocolUrl, type UpstreamEncoding
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"

// The end, `?compute=webgl2`, `webgpu` or `auto`, is the beta GPU path (lib/relief-compute.ts).
const TPI_URL_RE = new RegExp(String.raw`^tpi:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

export function buildTpiProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number): string {
  return buildProtocolUrl("tpi", upstreamTileTemplate, encoding, tileSize) + reliefComputeQuery("?")
}

import { measureValues } from "@iconem/maplibre-dem-modes/analysis"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"
export { tpiValue } from "@iconem/dem-core"

export async function tpiProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  // The measure is the package's (measureValues of @iconem/maplibre-dem-modes/analysis);
  // the address and the writing as Terrarium are this protocol's.
  const { dem, z, x, y, match } = parseModeUrl(params.url, TPI_URL_RE)
  return valuesTile(await measureValues(dem, z, x, y, "tpi", abortController.signal, reliefComputeOf(match[7])), dem.tileSize)
}
