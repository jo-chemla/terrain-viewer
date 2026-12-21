import { clearIonEndpoints, readQuantizedMeshTile } from "@iconem/maplibre-dem-formats/quantized-mesh"
import { terrariumPixelsHolesAtZero, TileNotFound } from "@iconem/maplibre-dem-formats"
import { toTileImage, type TileImage } from "./tile-image"

/**
 * `quantized-mesh://` - Cesium terrain (quantized-mesh-1.0) as an ordinary
 * maplibre `raster-dem` source.
 *
 * The reading (the meshes picked for a Web Mercator tile, the rasteriser,
 * the ion endpoint) is @iconem/maplibre-dem-formats/quantized-mesh
 * (packages/maplibre-dem-formats); this file keeps the address format and
 * the two Settings (the ion token, the detail offset).
 *
 * Quantized mesh is a **TIN**: per tile, a set of vertices and triangles whose
 * density follows the terrain, with the level of detail chosen by the camera.
 * maplibre's terrain wants a regular grid, so the mesh is rasterised here -
 * scan-converted triangle by triangle with barycentric height interpolation -
 * and re-encoded as Terrarium.
 *
 * NOTE on the meshing libraries: pymartini / pydelatin (and their JS ports
 * @mapbox/martini and delatin) go the OTHER way, raster -> TIN. They are what
 * titiler-style services use to PRODUCE quantized mesh from a DEM, and cannot
 * consume one. The direction needed here has no package because it is just
 * triangle rasterisation; that is the loop below.
 *
 * Two URL shapes:
 *
 *   quantized-mesh://ion/<assetId>/{z}/{x}/{y}
 *       A Cesium ion asset. The ion REST endpoint is resolved once per asset
 *       (it hands back a tile base URL plus a short-lived access token) and
 *       re-resolved on a 401. The account token is NOT in the URL - it is held
 *       in this module via setCesiumIonToken, because a protocol URL is also
 *       the tile cache's key and ends up in devtools, logs and error messages.
 *   quantized-mesh://<host+path>/{z}/{x}/{y}
 *       Any other quantized-mesh service, fetched directly over https.
 *
 * In both cases {z}/{x}/{y} are maplibre's own WEB MERCATOR tile coordinates.
 * Quantized mesh is tiled geographically instead (EPSG:4326, TMS row order,
 * 2^(L+1) x 2^L tiles over the whole world), so the mapping to source tiles
 * happens here rather than in the template.
 */

/** Extra geographic levels read beyond the one whose tiles are as wide as
 *  the output tile (the package's DEFAULT_DETAIL_OFFSET says why 1). */
const DEFAULT_DETAIL_OFFSET = 1
let detailOffset = DEFAULT_DETAIL_OFFSET
export function setQuantizedMeshDetailOffset(levels: number) {
  detailOffset = Math.max(-3, Math.min(3, Math.round(levels)))
}

/** Stamps the current offset into a quantized-mesh template.
 *
 *  The offset cannot live only in this module: a protocol URL is the tile
 *  cache's key AND what maplibre dedupes tiles by, so changing a module
 *  variable left every already-fetched tile in place and the setting appeared
 *  to do nothing. Putting it in the URL makes a change a different source. */
export function withQuantizedMeshDetail(template: string, levels: number): string {
  return template.startsWith("quantized-mesh://") ? `${template}?d=${Math.round(levels)}` : template
}

// ------------------------------------------------------------- ion endpoint
/** The account token, kept out of every URL - see the header comment. Written
 *  from TerrainViewer whenever cesiumIonKeyAtom changes. */
let ionAccountToken = ""
export function setCesiumIonToken(token: string) {
  if (token === ionAccountToken) return
  ionAccountToken = token
  clearIonEndpoints()  // per-asset endpoints were issued against the old token
}

// ------------------------------------------------------------------ protocol
export async function quantizedMeshProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const [pathPart, queryPart] = params.url.replace(/^quantized-mesh:\/\//, "").split("?")
  const rest = pathPart
  const query = new URLSearchParams(queryPart ?? "")
  const urlDetail = query.get("d")
  // The tile service (tile-server/app-sources.ts) gives each request's token in
  // the address; the app never does, it sets the module's.
  const ionToken = query.get("t") || ionAccountToken
  const m = rest.match(/^(.*)\/(\d+)\/(-?\d+)\/(-?\d+)$/)
  if (!m) throw new Error(`Invalid quantized-mesh URL: ${params.url}`)
  const [, prefix, zS, xS, yS] = m
  const z = parseInt(zS, 10), x = parseInt(xS, 10), y = parseInt(yS, 10)

  const ion = prefix.match(/^ion\/([^/]+)$/)
  if (ion && !ionToken) throw new Error("Cesium ion needs an access token - Settings -> API Keys")
  const raster = await readQuantizedMeshTile(z, x, y, {
    ...(ion ? { ion: { assetId: ion[1], token: ionToken } } : { url: `https://${prefix}` }),
    // The offset stamped in the address (withQuantizedMeshDetail), else the Settings'.
    detail: urlDetail !== null && Number.isFinite(Number(urlDetail)) ? Number(urlDetail) : detailOffset,
    signal: abortController.signal,
  })
  if (!raster) throw new TileNotFound(params.url)
  // Unwritten pixels are holes: 0 m with alpha 254, so maplibre draws flat
  // ground while this app's decoders still see them as invalid. See
  // /dev/demdiff-protocol for why transparency would dig a 10 km pit.
  return { data: await toTileImage(terrariumPixelsHolesAtZero(raster), raster.width, raster.height) }
}
