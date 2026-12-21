// Client-side surface-normal tile computation, registered as the `normals://`
// maplibre custom protocol. Reuses lib/normal-derived-protocol.ts's shared
// tile-fetch/neighbor-stitch pipeline and its Horn-kernel gradient (the exact
// same dx/dy every other derived mode — slope, aspect, curvature — already
// computes), but does NOT go through valuesTile (once runNormalDerivedProtocol): that helper
// always re-packs its per-pixel scalar as a Terrarium-encoded pseudo-elevation
// (so it can drop into maplibre's raster-dem/color-relief pipeline), which
// isn't what a normal map is — this needs the raw (nx, ny, nz) unit vector
// encoded directly as RGB. Its exported computeNormalPixels() is also the
// shared per-pixel work behind lib/matcap-protocol.ts and lib/phong-protocol.ts,
// which each further transform this same normal data (a matcap lookup, a
// Phong light calculation) into their own final tile — both are themselves
// plain maplibre `raster` sources, draped over 3D terrain the same
// automatic way the raster basemap is, no custom WebGL layer involved.
//
// Encoding: a standard "object-space" normal map (not tangent-space — a
// heightfield has no per-vertex tangent basis ambiguity, its "object" already
// is the flat tile-local XY plane), R/G/B = (nx, ny, nz) * 0.5 + 0.5. nx/ny
// are defined directly along the tile's own column/row pixel axes: nx follows
// the column axis (increasing eastward, standard XYZ tile scheme), ny follows
// the row axis (increasing southward) — i.e. (x=east, y=south, z=up), which
// matcap-protocol.ts/phong-protocol.ts both rely on directly.
import { appDemCore, type UpstreamEncoding, type PaddedElevationGrid } from "./normal-derived-protocol"
import { computeNormalPixelsGPU } from "./gpu-normal-compute"
import { toTileImage, type TileImage } from "./tile-image"
import { normalPixels } from "@iconem/maplibre-dem-modes/lighting"

const NORMALS_URL_RE = /^normals:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

// Cache keyed WITHOUT any matcap/phong-specific parameter (rotation, light
// direction, diffuse/specular strength) — matcap-protocol.ts and
// phong-protocol.ts both call computeNormalPixels with the exact same
// (upstreamTemplate, encoding, z, x, y, n) regardless of their own params, so
// caching at this level means dragging a rotation or light-direction slider
// reuses the already-computed normal map and only redoes that protocol's own
// cheap final per-pixel step (a matcap lookup, or a light dot-product),
// instead of re-fetching/re-decoding the DEM and rerunning Horn-gradient math
// on every slider tick.
/** The shared per-pixel work behind normalsProtocol (PNG bytes, for the
 *  `normals://` addProtocol registration / debug-via-raster-Source path) and
 *  the matcap:// / phong:// protocols (lib/matcap-protocol.ts,
 *  lib/phong-protocol.ts), which reuse this directly (no PNG round-trip
 *  needed — they read the encoded (nx,ny,nz) bytes straight out of `pixels`)
 *  since their own final tile is a further per-pixel transform of the same
 *  normal data (a matcap lookup, or a Phong light calculation) rather than
 *  the normal map itself. One upstream fetch produces both the encoded-
 *  normal data and (via the returned grid) whatever elevation samples a
 *  caller separately needs, instead of fetching twice.
 *
 *  `signal` is the CALLING protocol invocation's own AbortSignal — it is
 *  deliberately NOT the signal used for the underlying (possibly shared,
 *  cached) computation below. Dragging the matcap rotation slider or the
 *  Phong light-direction pad fires a new matcap:// / phong:// URL per commit,
 *  each with the SAME (upstreamTemplate, z, x, y) but a different rotation/
 *  light param; maplibre cancels the now-superseded PREVIOUS request's
 *  AbortController as soon as a newer one supersedes it. If that cancelled
 *  caller's own signal were what drove the shared cache entry, its abort
 *  would reject the cache entry's promise — poisoning it for every OTHER
 *  concurrent caller reusing that same entry, even ones whose own request
 *  was never cancelled. That was causing a visible flicker: some commits'
 *  tiles would silently fail to update (still showing the previous rotation/
 *  light state) while others succeeded, alternating unpredictably as
 *  cancellations raced the cache. Each cache entry gets its own internal
 *  AbortController instead, aborted only if EVERY caller interested in it
 *  has gone away (refcounted below), never by a single caller's own cancel. */
export function computeNormalPixels(
  upstreamTemplate: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number, signal: AbortSignal,
): Promise<{ pixels: Uint8ClampedArray; grid: PaddedElevationGrid }> {
  // The work and its cache are normalPixels of
  // @iconem/maplibre-dem-modes/lighting; the app adds its WebGL2 path (one
  // draw call for the whole tile, see gpu-normal-compute.ts; the package
  // falls back to its own loop when that returns null).
  return normalPixels({ core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y, signal, computeNormalPixelsGPU)
}

export async function normalsProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(NORMALS_URL_RE)
  if (!match) throw new Error(`Invalid normals protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)

  const { pixels } = await computeNormalPixels(upstreamTemplate, encoding, z, x, y, n, abortController.signal)
  // See matcap-protocol.ts / phong-protocol.ts's identical check: maplibre's
  // own request layer never checks abortController.signal itself, so a
  // superseded request would otherwise still resolve and could be applied
  // out of order.
  if (abortController.signal.aborted) throw new DOMException("Aborted", "AbortError")

  // Cast: this TS lib version's ImageData overload wants Uint8ClampedArray<ArrayBuffer>
  // specifically, not the more general <ArrayBufferLike> a fresh typed array
  // is inferred as — a real ArrayBuffer backs it either way at runtime.
  const image = await toTileImage(pixels as unknown as Uint8ClampedArray<ArrayBuffer>, n)
  if (abortController.signal.aborted) throw new DOMException("Aborted", "AbortError")
  return { data: image }
}

