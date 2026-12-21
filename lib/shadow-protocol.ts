// Client-side cast-shadow tile computation, registered as the `shadow://`
// maplibre custom protocol — a plain `raster` source/layer pair (same
// drape-for-free reasoning as every other derived mode in this app, see
// matcap-protocol.ts's header). Reuses lib/normal-derived-protocol.ts's
// fetchPaddedElevationGrid for the padded-neighbor-tile DEM fetch (shared,
// cached independent of light direction — dragging the light control never
// re-derives elevation, only re-marches).
//
// A cast shadow only ever cares about ONE direction, straight toward the
// sun's actual azimuth: a pixel is in shadow when something within the Search
// Radius toward the sun rises above the sun's own angle in the sky. Since
// 2026-11-25 lib/shadow-kernel.ts answers that with a shadow-height sweep
// (cost independent of the radius) instead of one ray march per pixel, so the
// default radius is 256 px (it was 32) and the cap 512: a halo above one tile
// comes from a second ring of same-zoom neighbours (fetchPaddedElevationGrid).
// Why not a lower zoom for the far part: docs/content/docs/dev/shadow-renderers.mdx.
import { appDemCore, buildProtocolUrl, formatUrlNumber, type UpstreamEncoding } from "./normal-derived-protocol"
import { toTileImage, type TileImage } from "./tile-image"
import { shadowTile } from "@iconem/maplibre-dem-modes/lighting"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"

// The end, `?compute=webgl2` or `?compute=webgpu`, is the beta GPU path (lib/relief-compute.ts).
const SHADOW_URL_RE = new RegExp(String.raw`^shadow:\/\/(-?[\d.]+)\/(-?[\d.]+)\/(\d+)\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

/** `azimuthDeg`/`altitudeDeg` — same compass-clockwise-from-north / degrees-
 *  above-horizon convention as state.illuminationDir/illuminationAlt (shared
 *  with Hillshade and Phong, see lighting-effects-options-section.tsx: no
 *  separate light control for Shadows). `radiusPx` is how far same-zoom
 *  pixels are marched toward the sun looking for an obstruction — same
 *  "Search Radius" convention SVF/Openness use. */
/** Hard Shadows' Search Radius: default and slider maximum, in tile pixels
 *  (measured in docs/content/docs/dev/shadow-renderers.mdx). */
export const SHADOW_RADIUS_DEFAULT_PX = 256
export const SHADOW_RADIUS_MAX_PX = 512

export function buildShadowProtocolUrl(
  azimuthDeg: number, altitudeDeg: number, radiusPx: number,
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number,
): string {
  const base = buildProtocolUrl("shadow", upstreamTileTemplate, encoding, tileSize)
  return base.replace("shadow://", `shadow://${formatUrlNumber(azimuthDeg)}/${formatUrlNumber(altitudeDeg)}/${radiusPx}/`) + reliefComputeQuery("?")
}

// The light the map's shadow source draws now (noteMapShadowLight, called by
// MapSources.tsx's ShadowSource as it builds its template): a request made
// under another light is dropped before it computes and before it resolves. MapLibre does
// not abort the requests of a source whose tile template changed, and its
// raster tiles are keyed by z/x/y, so a late tile of the old light would
// otherwise repaint a slot the new light already filled (phong-protocol.ts
// has the same guard, and its reasoning). It is what lets the light be
// throttled at 50 ms during a drag (TerrainViewer.tsx): requests superseded mid-drag stop.
// The map's handler only (shadowProtocolLatestLight): the tile service serves
// clients that may each ask for their own light at once. Set from the source,
// not from each request: a request retried under the old light (the tile
// cache's waiter of an aborted leader) must not move it back.
let currentLightKey = ""
const lightKeyOf = (az: string, alt: string, radius: string | number) => `${az}/${alt}/${radius}`

/** The light the map's shadow source is drawn with now (its newest template);
 *  null when no shadow source is mounted (nothing is then dropped). */
export function noteMapShadowLight(light: { azimuthDeg: number; altitudeDeg: number; radiusPx: number } | null): void {
  currentLightKey = light ? lightKeyOf(formatUrlNumber(light.azimuthDeg), formatUrlNumber(light.altitudeDeg), light.radiusPx) : ""
}

/** shadowProtocol for the map: a request whose light is no longer the newest is dropped. */
export function shadowProtocolLatestLight(params: { url: string }, abortController: AbortController): Promise<{ data: TileImage }> {
  return shadowProtocol(params, abortController, true)
}

export async function shadowProtocol(
  params: { url: string },
  abortController: AbortController,
  latestLightOnly = false,
): Promise<{ data: TileImage }> {
  const match = params.url.match(SHADOW_URL_RE)
  if (!match) throw new Error(`Invalid shadow protocol URL: ${params.url}`)
  const [, azimuthDegStr, altitudeDegStr, radiusStr, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, computeRaw] = match
  const azimuthDeg = parseFloat(azimuthDegStr)
  const altitudeDeg = parseFloat(altitudeDegStr)
  // Capped where the fetch stops (two rings of neighbours) and the kernel
  // stays under about 10 ms a 256 px tile.
  const radiusPx = Math.min(parseInt(radiusStr, 10), Math.min(SHADOW_RADIUS_MAX_PX, 2 * parseInt(tileSizeStr, 10)))
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10), x = parseInt(xStr, 10), y = parseInt(yStr, 10)
  const signal = abortController.signal
  const lightKey = lightKeyOf(azimuthDegStr, altitudeDegStr, radiusStr)
  const stale = () => signal.aborted || (latestLightOnly && !!currentLightKey && lightKey !== currentLightKey)

  // The tile (the grid with its halo toward the sun, the sweep in the worker
  // pool or here) is shadowTile of @iconem/maplibre-dem-modes/lighting; this
  // protocol keeps the address and the newest-light guard.
  const pixels = await shadowTile(
    { core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y,
    { azimuthDeg, altitudeDeg, radiusPx, stale, compute: reliefComputeOf(computeRaw) }, signal,
  )
  return { data: await toTileImage(pixels, n, n) }
}
