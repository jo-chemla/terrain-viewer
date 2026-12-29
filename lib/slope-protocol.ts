import { pixelView, writeTerrainrgbPx } from "./elevation-encoding"
import { appDemCore } from "./normal-derived-protocol"
import { toTileImage, type TileImage } from "./tile-image"
import { slopeValues } from "@iconem/maplibre-dem-modes/analysis"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"

// Client-side slope-angle tile computation, registered as the `slope://` maplibre
// custom protocol — a from-scratch equivalent of PlanTopo's server-side slope-server
// (the app no longer reads its tiles), computed entirely in the browser from whichever raster-dem terrain source is active.
// See https://github.com/Iconem/terrain-viewer/issues/8 and
// https://github.com/dzfranklin/plantopo/issues/258 for the original design discussion.
//
// Pipeline per tile request:
//   1. Fetch the center tile + its 8 neighbors from the upstream DEM (concurrently,
//      LRU-cached so panning only re-fetches the newly-exposed edge).
//   2. Decode each to a Float32 elevation grid using the upstream's encoding.
//   3. Stitch into a padded (N+2)x(N+2) buffer, replicating edge pixels where a
//      neighbor is missing (world edges, poles, or a failed fetch).
//   4. Compute slope via the Horn 3x3 kernel (ported from GDAL's GDALSlopeHornAlg,
//      apps/gdaldem_lib.cpp as of GDAL 3.9), Mercator-corrected by cos(tile center lat).
//   5. Re-encode slope degrees using the same terrain-rgb packing this app already
//      uses for elevation (base -10000, 0.1 unit interval) — since slope is fed in
//      directly where elevation would normally go, decoding it downstream with a
//      standard "mapbox" raster-dem `encoding` recovers `slopeDegrees` unchanged,
//      which drops straight into the existing slope color-relief layer/ramp.

// -------------------------
// URL encoding
// -------------------------

// The end, `?compute=webgl2`, `webgpu` or `auto`, is the beta GPU path (lib/relief-compute.ts).
const SLOPE_URL_RE = new RegExp(String.raw`^slope:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

export function buildSlopeProtocolUrl(upstreamTileTemplate: string, encoding: "terrarium" | "mapbox", tileSize: number): string {
  // The embedded upstream template's own {z}/{x}/{y} placeholders are percent-encoded
  // so maplibre's tile-URL substitution (a literal string replace) only touches the
  // trailing, real {z}/{x}/{y} — the handler below decodes and substitutes the
  // embedded ones itself, once per neighbor tile.
  return `slope://${encoding}/${tileSize}/${encodeURIComponent(upstreamTileTemplate)}/{z}/{x}/{y}${reliefComputeQuery("?")}`
}

// Web Mercator tile-row -> latitude (radians) of the tile's top edge; standard inverse
// Mercator formula. y+0.5 gives the tile's vertical center.
export async function slopeProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(SLOPE_URL_RE)
  if (!match) throw new Error(`Invalid slope protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, computeRaw] = match
  const encoding = encodingRaw as "terrarium" | "mapbox"
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)
  // The measure (Horn's slope in degrees, Mercator-corrected) is slopeValues
  // of @iconem/maplibre-dem-modes/analysis; only the writing as terrain-rgb
  // is this protocol's.
  const degrees = await slopeValues({ core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y, abortController.signal, reliefComputeOf(computeRaw))

  const outData = new Uint8ClampedArray(n * n * 4)
  const out32 = pixelView(outData)
  for (let p = 0; p < n * n; p++) writeTerrainrgbPx(outData, out32, p, degrees[p])

  return { data: await toTileImage(outData, n, n) }
}
