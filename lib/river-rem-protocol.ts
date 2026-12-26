// `riverrem://` - the River REM as live tiles: the upstream DEM tile minus the
// trend surface that follows the river (lib/river-rem.ts builds it), written
// as Terrarium so the layer is an ordinary raster-dem source drawn with a
// color-relief ramp, exported, contoured and picked like every other derived
// mode.
//
//   riverrem://<encoding>/<tileSize>/<encoded upstream template>/{z}/{x}/{y}?rev=<n>
//   riverrem://...?rev=<n>&abs=1     the same heights with no trend removed
//
// The trend grid is too big for a URL, so it lives here, in one module-level
// slot, and the URL carries its revision: a new centerline or a new parameter
// stores a new grid under the next revision, the source's `tiles` change, and
// MapLibre (and the result cache, keyed by URL) fetch fresh tiles. No map is
// remounted. A tile asked under an older revision is answered from the
// current grid: it is on its way out of the screen anyway.
//
// The tile service (tile-server/rem.mjs) holds one trend per region at once:
// it registers each under a revision of its own (registerRiverRemTrend),
// which the protocol reads before the current grid, and releases it when the
// region leaves its cache.
//
// `abs=1` is the mode's Elevation display: the terrain source's own heights
// through the same kernel (and the same smoothing of a rounded DEM), so the
// REM / Elevation switch changes the picture and nothing else. It needs no
// trend, so it draws before the river is found.

import { appDemCore, buildProtocolUrl, type UpstreamEncoding } from "./normal-derived-protocol"
import { toTileImage, type TileImage } from "./tile-image"
import { riverRemTile, riverRemKernel, sampleHeights, type TrendGrid } from "@iconem/maplibre-dem-modes/hydrology"

const RIVER_REM_URL_RE = /^riverrem:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?rev=(\d+)(&abs=1)?$/

// On globalThis for the same reason as the protocol registry's table: a hot
// reload of this module must not leave the registered handler reading an
// empty copy.
type TileRange = { z: number; x: number; y: number; samples: Float32Array }
type Slot = {
  grid: TrendGrid | null
  revision: number
  /** Tiles answered since the last reset, and the time spent in them. */
  stats: { tiles: number; ms: number; step: number }
  /** A 16 x 16 sample of the heights of each Elevation tile, newest last. */
  ranges: Map<string, TileRange>
  listeners: Set<() => void>
  /** Trends registered by revision (the tile service's regions). */
  byRev: Map<number, TrendGrid>
}
const slot: Slot = ((globalThis as { __tvRiverRemTrend?: Slot }).__tvRiverRemTrend ??= { grid: null, revision: 0, stats: { tiles: 0, ms: 0, step: 0 }, ranges: new Map(), listeners: new Set(), byRev: new Map() })
slot.byRev ??= new Map()
slot.stats ??= { tiles: 0, ms: 0, step: 0 }
slot.ranges ??= new Map()
slot.listeners ??= new Set()

/** Stores the trend and returns its revision, for the tile URL. */
export function setRiverRemTrend(grid: TrendGrid | null): number {
  slot.grid = grid
  slot.revision++
  return slot.revision
}

/** Keeps a trend under a revision of its own, beside the current one: tiles
 *  asked with that revision read it. For several trends at once (the tile
 *  service's regions); `releaseRiverRemTrend` forgets it. */
export function registerRiverRemTrend(grid: TrendGrid): number {
  slot.revision++
  slot.byRev.set(slot.revision, grid)
  return slot.revision
}
export function releaseRiverRemTrend(revision: number): void { slot.byRev.delete(revision) }

/** Tiles computed since `resetRiverRemTileStats`, the time they took, and the
 *  vertical step of the last rounded DEM tile met (0: none). */
export function getRiverRemTileStats(): { tiles: number; ms: number; step: number } { return slot.stats }
export function resetRiverRemTileStats(): void { slot.stats = { tiles: 0, ms: 0, step: 0 } }
/** Called after every tile (the progress toast, the Elevation range). */
export function onRiverRemTile(listener: () => void): () => void {
  slot.listeners.add(listener)
  return () => { slot.listeners.delete(listener) }
}

/** The 2nd and 98th percentile of the heights of the Elevation tiles that
 *  meet a box (degrees), at the finest zoom available there; null before any
 *  is computed. Percentiles, not the extremes: one bluff or one pit at the
 *  edge of the view would spend the whole ramp (27.8 to 69.8 m for a
 *  floodplain that lies between 28 and 42 m). */
export function riverRemElevationRange(bbox: [number, number, number, number]): { min: number; max: number } | null {
  let bestZ = -1
  let picked: Float32Array[] = []
  const [w, s, e, n] = bbox
  const lngOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180
  const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI
  for (const t of slot.ranges.values()) {
    if (lngOf(t.x + 1, t.z) < w || lngOf(t.x, t.z) > e || latOf(t.y, t.z) < s || latOf(t.y + 1, t.z) > n) continue
    if (t.z > bestZ) { bestZ = t.z; picked = [] }
    if (t.z < bestZ) continue
    picked.push(t.samples)
  }
  const total = picked.reduce((sum, s) => sum + s.length, 0)
  if (total < 2) return null
  const all = new Float32Array(total)
  let offset = 0
  for (const s of picked) { all.set(s, offset); offset += s.length }
  all.sort()
  const min = all[Math.floor(0.02 * (total - 1))], max = all[Math.ceil(0.98 * (total - 1))]
  return max > min ? { min, max } : null
}

export function buildRiverRemProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, revision: number, absolute = false): string {
  return `${buildProtocolUrl("riverrem", upstreamTileTemplate, encoding, tileSize)}?rev=${revision}${absolute ? "&abs=1" : ""}`
}

export { riverRemKernel }

export async function riverRemProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(RIVER_REM_URL_RE)
  if (!match) throw new Error(`Invalid River REM protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, revStr, absolute] = match
  const n = parseInt(tileSizeStr, 10)
  const z = parseInt(zStr, 10), x = parseInt(xStr, 10), y = parseInt(yStr, 10)
  const grid = absolute ? null : slot.byRev.get(parseInt(revStr, 10)) ?? slot.grid
  if (!absolute && !grid) throw new Error("River REM: no trend surface yet")
  const template = decodeURIComponent(encodedTemplate)
  // The tile itself (the read, the smoothing of a rounded DEM, the kernel)
  // is riverRemTile of @iconem/maplibre-dem-modes/hydrology. A WMS or an
  // ImageServer read as raw floats (float32dem-bbox://) goes through the
  // padded grid, one GetMap for the tile: asked as a plain z/x/y tile, IGN
  // LiDAR HD answered one tile of a view and left the others empty (measured
  // 2026-11-26; the padded read answered in 6 s).
  const tile = await riverRemTile(
    { core: appDemCore, tiles: template, encoding: encodingRaw as UpstreamEncoding, tileSize: n }, z, x, y,
    { trend: grid, paddedRead: template.startsWith("float32dem-bbox://") }, abortController.signal,
  )
  slot.stats.tiles++
  slot.stats.ms += tile.ms
  if (tile.step) slot.stats.step = tile.step
  if (absolute && tile.max > tile.min) {
    const key = `${z}/${x}/${y}`
    slot.ranges.delete(key)
    slot.ranges.set(key, { z, x, y, samples: sampleHeights(tile.heights.data, tile.heights.width, tile.heights.height, tile.heights.valid) })
    if (slot.ranges.size > 600) slot.ranges.delete(slot.ranges.keys().next().value as string)
  }
  const data = await toTileImage(tile.pixels, n, n)
  for (const listener of slot.listeners) listener()
  return { data }
}

/** The extent (Web Mercator metres) of the trend the tiles read now, or null
 *  before any: beyond it a tile reads the grid's edge. The poster export
 *  checks its frame against it. */
export function riverRemTrendExtent(): { x0: number; y0: number; x1: number; y1: number } | null {
  const g = slot.grid
  return g ? { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 } : null
}
