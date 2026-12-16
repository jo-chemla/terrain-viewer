// Single-point elevation lookup for the Elevation Picker tool. Two distinct paths:
//
// - 3D/globe: MapLibre already decodes whatever raster-dem source is active via
//   `map.setTerrain()` (see TerrainViewer.tsx), so `map.queryTerrainElevation()` is
//   the source of truth — no re-fetching/decoding needed. It returns null when no
//   terrain is set, which is exactly the 2D case (TerrainViewer.tsx calls
//   `setTerrain(null)` there), so callers should route by view mode rather than
//   treating a null result as "try harder".
// - 2D: no terrain object exists, so we sample the same way lib/client-export.ts
//   exports a full bbox — fetch just the one tile (TMS) or windowed pixel (COG)
//   under the cursor and decode it, reusing those exact decoders so the two code
//   paths can never disagree about encoding.

import type { Map as MapLibreMap } from "maplibre-gl"
import { terrainrgbToElevation, terrariumToElevation } from "./elevation-encoding"
import { fetchTileMosaic, isRetryableTileError } from "./tile-mosaic"
import { reprojectBboxToRasterCrs, sampleCogElevations, sampleCogPointElevation, type ClientExportSource } from "./client-export"
import type { DemWindow } from "./point-metrics"

export interface ProfilePoint {
  lng: number
  lat: number
  /** Cumulative great-circle distance from the first point, in metres. */
  distanceM: number
  elevation: number | null
}

/** Divides out the terrain's exaggeration multiplier so the returned value is a
 *  true elevation in meters, matching what the 2D tile-sampling path returns. */
export function queryTerrainElevationAtPoint(
  map: MapLibreMap,
  lng: number,
  lat: number,
  exaggeration: number,
): number | null {
  const raw = map.queryTerrainElevation([lng, lat])
  if (raw === null || raw === undefined) return null
  return raw / (exaggeration || 1)
}

/** Where a latitude falls between the top (0) and the bottom (1) of a tile
 *  mosaic. Its rows are even in Web Mercator, not in latitude: a linear
 *  lookup was a pixel off over a mosaic a few tiles tall. */
function mercatorRowFraction(lat: number, south: number, north: number): number {
  const y = (d: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.05, Math.min(85.05, d)) * Math.PI) / 360))
  return (y(north) - y(lat)) / (y(north) - y(south))
}

/** Fetches+decodes just the single tile/pixel under a point — the 2D-mode
 *  counterpart to lib/client-export.ts's full-bbox export. `fetchTileBlob`
 *  overrides how tile bytes are obtained (see fetchTileMosaic's own option) —
 *  needed to sample LRM (lib/lrm-protocol.ts) instead of raw elevation, since
 *  an `lrm://` URL isn't fetchable via a plain `fetch()`. */
export async function sampleClientElevationAtPoint(
  source: ClientExportSource,
  lng: number,
  lat: number,
  fetchTileBlob?: (url: string, signal?: AbortSignal) => Promise<Blob | ImageBitmap>,
  /** Read at this zoom instead of the source's finest. For a measure whose
   *  kernel is in pixels (LRM), the view's tile zoom makes the number match
   *  the shading on screen: see viewTileZoom below. */
  zoom?: number,
): Promise<number | null> {
  if (source.type === "cog") {
    return sampleCogPointElevation(source.url, lng, lat)
  }

  const eps = 1e-9
  const decodePixel = source.type === "terrainrgb" ? terrainrgbToElevation : terrariumToElevation

  // A source's declared maxzoom isn't always backed by 100% coverage at every
  // point (e.g. Mapterhorn declares 18 but plenty of real locations only go to
  // 17) — walk down the pyramid on 404, same as how MapLibre's own raster-dem
  // "overzoom" falls back to an ancestor tile, so a coverage gap at the exact
  // maxzoom doesn't make the whole point unreadable.
  let mosaic: Awaited<ReturnType<typeof fetchTileMosaic>> | null = null
  const topZoom = zoom === undefined ? source.maxzoom : Math.max(0, Math.min(source.maxzoom, Math.floor(zoom)))
  for (let zoom = topZoom; zoom >= Math.max(0, topZoom - 6); zoom--) {
    try {
      mosaic = await fetchTileMosaic({
        tileUrlTemplate: source.url,
        tileSize: source.tileSize,
        bbox: [lng - eps, lat - eps, lng + eps, lat + eps],
        zoom,
        decodePixel,
        fetchTileBlob,
      })
      break
    } catch (err) {
      if (isRetryableTileError(err)) continue
      throw err
    }
  }
  if (!mosaic) return null

  const { data, width, height, bbox } = mosaic
  const [west, south, east, north] = bbox
  const px = Math.min(width - 1, Math.max(0, Math.floor(((lng - west) / (east - west)) * width)))
  const py = Math.min(height - 1, Math.max(0, Math.floor(mercatorRowFraction(lat, south, north) * height)))
  const value = data[py * width + px]
  return Number.isFinite(value) ? value : null
}

/** The zoom MapLibre draws a raster source of this tile size at, for the
 *  map's current zoom (floor of the zoom plus the 512 px tile offset). */
export function viewTileZoom(map: MapLibreMap, tileSize: number): number {
  return Math.max(0, Math.floor(map.getZoom() + Math.log2(512 / tileSize)))
}

/** A path read at a forced zoom keeps its mosaic under this many pixels a
 *  side (64 tiles of 512 px at most). */
const MAX_PATH_MOSAIC_PX = 4096
/** The longer side, in pixels at `zoom`, of a lng/lat box. */
function boxPixels(bbox: [number, number, number, number], zoom: number, tileSize: number): number {
  const world = tileSize * 2 ** zoom
  const y = (lat: number) => { const r = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 }
  return Math.max((bbox[2] - bbox[0]) / 360, y(bbox[1]) - y(bbox[3])) * world
}

/** Samples elevation along an arbitrary polyline (a straight segment or a routed
 *  path, not a straight segment) — one mosaic covering the whole path's bbox for
 *  TMS, per-point windowed reads for COG. `coords` is [lng, lat] pairs, assumed
 *  already resampled to a bounded count by the caller (see lib/routing.ts's
 *  resamplePath). Returns elevations aligned with `coords`. */
export async function sampleClientElevationPath(
  source: ClientExportSource,
  coords: [number, number][],
  fetchTileBlob?: (url: string, signal?: AbortSignal) => Promise<Blob | ImageBitmap>,
  /** Read at this zoom (the view's, for LRM) instead of one picked from the
   *  path's length. Lowered only if the path's box would pass
   *  MAX_PATH_MOSAIC_PX on a side at that zoom. */
  zoom?: number,
): Promise<(number | null)[]> {
  if (coords.length === 0) return []

  if (source.type === "cog") {
    try { return await sampleCogElevations(source.url, coords) } catch { return coords.map(() => null) }
  }

  const eps = 1e-9
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity
  for (const [lng, lat] of coords) {
    west = Math.min(west, lng); east = Math.max(east, lng)
    south = Math.min(south, lat); north = Math.max(north, lat)
  }
  const bbox: [number, number, number, number] = [west - eps, south - eps, east + eps, north + eps]
  const decodePixel = source.type === "terrainrgb" ? terrainrgbToElevation : terrariumToElevation
  const targetPx = Math.max(128, Math.min(2048, coords.length * 4))
  // By the longer side of the path's box: a line along a parallel or a
  // meridian has no height or width to reach targetPx with, and asking both
  // sides for it took the source's deepest level whatever the length.
  let startZoom = 0
  while (startZoom < source.maxzoom && boxPixels(bbox, startZoom, source.tileSize) < targetPx) startZoom++
  if (zoom !== undefined) {
    startZoom = Math.max(0, Math.min(source.maxzoom, Math.floor(zoom)))
    while (startZoom > 0 && boxPixels(bbox, startZoom, source.tileSize) > MAX_PATH_MOSAIC_PX) startZoom--
  }

  let mosaic: Awaited<ReturnType<typeof fetchTileMosaic>> | null = null
  for (let zoom = startZoom; zoom >= Math.max(0, startZoom - 6); zoom--) {
    try {
      mosaic = await fetchTileMosaic({ tileUrlTemplate: source.url, tileSize: source.tileSize, bbox, zoom, decodePixel, fetchTileBlob })
      break
    } catch (err) {
      if (isRetryableTileError(err)) continue
      throw err
    }
  }
  if (!mosaic) return new Array(coords.length).fill(null)

  const { data, width, height, bbox: mb } = mosaic
  const [mWest, mSouth, mEast, mNorth] = mb
  return coords.map(([lng, lat]) => {
    const px = Math.min(width - 1, Math.max(0, Math.floor(((lng - mWest) / (mEast - mWest)) * width)))
    const py = Math.min(height - 1, Math.max(0, Math.floor(mercatorRowFraction(lat, mSouth, mNorth) * height)))
    const v = data[py * width + px]
    return Number.isFinite(v) ? v : null
  })
}

const MERCATOR_CIRCUMFERENCE_M = 2 * Math.PI * 6378137

/** A square elevation window centred on a point, for the Elevation Picker's
 *  single-point table (lib/point-metrics.ts): (2 radiusPx + 1) cells a side,
 *  row 0 north, NaN where there is no data (outside the source, a nodata
 *  pixel, a pixel that is not fully opaque). Tiled sources are read at
 *  `zoom` (the view's tile zoom: the viz modes' radii are in pixels of the
 *  tiles drawn, so the numbers match the shading), walking down on 404 like
 *  the point sampler; a COG at its full resolution. Also returns the zoom it
 *  was read at (null for a COG). */
export async function sampleClientElevationWindow(
  source: ClientExportSource,
  lng: number,
  lat: number,
  radiusPx: number,
  zoom?: number,
): Promise<{ window: DemWindow; zoom: number | null } | null> {
  const r = Math.max(1, Math.floor(radiusPx))
  const side = 2 * r + 1
  const out = new Float32Array(side * side).fill(NaN)

  if (source.type === "cog") {
    const { fromUrl } = await import("geotiff")
    const tiff = await fromUrl(source.url)
    const image = await tiff.getImage(0)
    const [minX, minY, maxX, maxY] = image.getBoundingBox() as [number, number, number, number]
    const W = image.getWidth(), H = image.getHeight()
    const sx = (maxX - minX) / W, sy = (maxY - minY) / H
    if (!(sx > 0) || !(sy > 0)) return null
    const [reqX, reqY] = reprojectBboxToRasterCrs(image, [lng, lat, lng, lat])
    const px = Math.floor((reqX - minX) / sx)
    const py = Math.floor((maxY - reqY) / sy)
    if (px < 0 || px >= W || py < 0 || py >= H) return null
    const x0 = Math.max(0, px - r), y0 = Math.max(0, py - r)
    const x1 = Math.min(W, px + r + 1), y1 = Math.min(H, py + r + 1)
    const rasters = await image.readRasters({ window: [x0, y0, x1, y1], resampleMethod: "nearest" })
    const band = rasters[0] as ArrayLike<number>
    const nodataRaw = image.getGDALNoData()
    const nodata = nodataRaw === null || nodataRaw === undefined ? null : Number(nodataRaw)
    const ww = x1 - x0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const v = band[(y - y0) * ww + (x - x0)]
      if (Number.isFinite(v) && v !== nodata) out[(y - py + r) * side + (x - px + r)] = v
    }
    // Ground size of a cell: degrees on a geographic raster, Web Mercator
    // metres otherwise (the same assumption as reprojectBboxToRasterCrs).
    const geographic = [minX, minY, maxX, maxY].every((v, i) => Math.abs(v) <= (i % 2 === 0 ? 180 : 90))
    const cos = Math.cos((lat * Math.PI) / 180)
    const resXM = geographic ? sx * (MERCATOR_CIRCUMFERENCE_M / 360) * cos : sx * cos
    const resYM = geographic ? sy * (MERCATOR_CIRCUMFERENCE_M / 360) : sy * cos
    return { window: { data: out, radius: r, resXM, resYM }, zoom: null }
  }

  const decodeRgb = source.type === "terrainrgb" ? terrainrgbToElevation : terrariumToElevation
  const decodePixel = (rr: number, g: number, b: number, a: number) => (a < 255 ? NaN : decodeRgb(rr, g, b))
  const topZoom = zoom === undefined ? source.maxzoom : Math.max(0, Math.min(source.maxzoom, Math.floor(zoom)))
  for (let z = topZoom; z >= Math.max(0, topZoom - 6); z--) {
    const world = source.tileSize * 2 ** z
    // The point and the window's half-size in world pixels at z.
    const mx = ((lng + 180) / 360) * world
    const latR = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180
    const my = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * world
    const toLng = (x: number) => (x / world) * 360 - 180
    const toLat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * 180) / Math.PI
    const pad = r + 1
    const bbox: [number, number, number, number] = [
      toLng(Math.max(0, mx - pad)), toLat(Math.min(world, my + pad)),
      toLng(Math.min(world, mx + pad)), toLat(Math.max(0, my - pad)),
    ]
    let mosaic: Awaited<ReturnType<typeof fetchTileMosaic>>
    try {
      mosaic = await fetchTileMosaic({ tileUrlTemplate: source.url, tileSize: source.tileSize, bbox, zoom: z, decodePixel })
    } catch (err) {
      if (isRetryableTileError(err)) continue
      throw err
    }
    // The mosaic is whole tiles: its top-left corner in world pixels.
    const ox = Math.round(((mosaic.bbox[0] + 180) / 360) * world)
    const nR = (mosaic.bbox[3] * Math.PI) / 180
    const oy = Math.round(((1 - Math.log(Math.tan(nR) + 1 / Math.cos(nR)) / Math.PI) / 2) * world)
    const cx = Math.floor(mx) - ox, cy = Math.floor(my) - oy
    for (let row = 0; row < side; row++) {
      const yy = cy - r + row
      if (yy < 0 || yy >= mosaic.height) continue
      for (let col = 0; col < side; col++) {
        const xx = cx - r + col
        if (xx < 0 || xx >= mosaic.width) continue
        out[row * side + col] = mosaic.data[yy * mosaic.width + xx]
      }
    }
    const res = (MERCATOR_CIRCUMFERENCE_M * Math.cos(latR)) / world
    return { window: { data: out, radius: r, resXM: res, resYM: res }, zoom: z }
  }
  return null
}
