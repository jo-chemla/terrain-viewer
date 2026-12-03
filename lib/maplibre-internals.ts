import type { Map as MapLibreMap } from "maplibre-gl"

/** The map's transform, which MapLibre 6 moved off `Map` (Map now composes a
 *  Camera instead of extending it, and `map.transform` is gone). The camera
 *  sync in TerrainViewer.tsx still needs the transform's own setters - they
 *  do not call `stop()`, so they are safe while a pointer is held - as do
 *  the live GL layers (getProjectionData) and the bounds fence
 *  (setConstrainOverride). One accessor, so the next rename is one edit. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getTransform(map: MapLibreMap): any {
  const m = map as unknown as { transform?: unknown; _camera?: { transform?: unknown } }
  return m.transform ?? m._camera?.transform
}

/** Puts a read-only `map.transform` back on a MapLibre 6 map for plugins
 *  written against 5 (geogrid-maplibre-gl reads
 *  `map.transform.isLocationOccluded` on every move and threw on the switch
 *  to globe). A getter, so it always follows the camera's live transform;
 *  a no-op on 5, where the property already exists. */
export function ensureLegacyTransform(map: MapLibreMap): void {
  const m = map as unknown as { transform?: unknown; _camera?: { transform?: unknown } }
  if ("transform" in m || !m._camera) return
  Object.defineProperty(m, "transform", { configurable: true, get() { return this._camera?.transform } })
}

// The MapLibre internals read elsewhere (style, tile caches), typed here so an
// upgrade that renames them breaks in one place. MapLibre 6 calls the style's
// tile caches tile managers (style.tileManagers); 5 had sourceCaches and
// _otherSourceCaches. Only the members the app calls are declared.
/** A decoded raster-dem tile, as the tile caches hold it. */
export interface DemTile {
  tileID: { canonical: { x: number; y: number; z: number }; wrap: number }
  dem?: { min: number; max: number; dim: number; get?: (x: number, y: number) => number } | null
}

/** A tile manager (6) or source cache (5), duck-typed: the calls the app makes. */
export interface TileCacheLike {
  getSource?: () => { type?: string } | undefined
  getVisibleCoordinates?: () => unknown[]
  getTile?: (coord: unknown) => DemTile | undefined
  getRenderableTiles?: () => DemTile[]
  releaseAllRTT?: () => void
  freeRtt?: () => void
}

type StyleInternals = {
  _loaded?: boolean
  tileManagers?: Record<string, TileCacheLike>
  sourceCaches?: Record<string, TileCacheLike>
  _otherSourceCaches?: { terrainSource?: TileCacheLike }
}

/** The map's style, or undefined once the map is removed (its type says it is always there). */
export const styleOf = (map: MapLibreMap): StyleInternals | undefined =>
  (map as unknown as { style?: StyleInternals }).style

/** Whether the style finished loading (style._loaded): a removed map or one still loading is not. */
export const styleLoaded = (map: MapLibreMap): boolean => !!styleOf(map)?._loaded

/** The style's tile caches by source id (tileManagers on 6, sourceCaches on 5). */
export const tileCachesOf = (map: MapLibreMap): Record<string, TileCacheLike> =>
  styleOf(map)?.tileManagers ?? styleOf(map)?.sourceCaches ?? {}

/** MapLibre 5's separate cache of the terrain source. */
export const legacyTerrainCache = (map: MapLibreMap): TileCacheLike | undefined => styleOf(map)?._otherSourceCaches?.terrainSource

/** The 3D terrain's own tile manager, when terrain is on. */
export const terrainTileCache = (map: MapLibreMap): TileCacheLike | undefined =>
  (map.terrain as unknown as { tileManager?: TileCacheLike } | null | undefined)?.tileManager
