import type { Map as MapLibreMap } from "maplibre-gl"

// The camera across MapLibre versions.
//   5:           map.transform, a Transform object with setters.
//   6.0 - 6.18:  map._camera.transform, the same object (Map composes a Camera).
//   6.19+:       no Transform at all. The camera is plain state in the map's
//                store; Camera reads and writes it through actions that are
//                private to the bundle. What the app needs is public there
//                (getCenter, getPadding, getCameraTargetElevation,
//                setTransformConstrain, easeTo with freezeElevation) except
//                three reads on map._camera: projectedCamera.tileZoom,
//                isHoldingElevation() and applyStateChange().
// Every read and write of the camera's internals goes through this file, so
// the next rename is one edit.
type Padding = { top?: number; bottom?: number; left?: number; right?: number }
type LngLatLike = { lng: number; lat: number }
/** What the app reads and calls on a transform, whichever version provides it. */
export interface TransformLike {
  readonly center: LngLatLike
  readonly zoom: number
  readonly bearing: number
  readonly pitch: number
  readonly roll: number
  readonly fov: number
  readonly elevation: number
  readonly tileZoom: number
  readonly padding: Required<Padding>
  isPaddingEqual(padding: Padding): boolean
  setPadding(padding: Padding): void
  /** `ranges`: the fence the constrain is for, when the caller sets it before the map's own bounds. */
  setConstrainOverride(constrain: unknown, ranges?: ConstrainRanges | null): void
  isLocationOccluded(location: LngLatLike): boolean
  // The members below exist on a real Transform only (MapLibre up to 6.18).
  recalculateZoomAndCenter?: (terrain: unknown) => void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getProjectionData?: (params: any) => any
  getCoveringTilesDetailsProvider?: () => unknown
}
export interface ConstrainRanges { lngRange: [number, number]; latRange: [number, number] }
interface StoreView {
  minZoom: number; maxZoom: number; renderWorldCopies: boolean; tileSize: number; width: number; height: number
  lngRange: [number, number] | null; latRange: [number, number] | null
}
interface CameraInternals {
  _state?: { view?: StoreView }
  transform?: TransformLike
  elevationFreeze?: boolean
  projectedCamera?: { tileZoom?: number }
  isHoldingElevation?: () => boolean
  applyStateChange?: (change: (view: { padding: Required<Padding>; unmodified?: boolean }, context: unknown) => unknown) => void
}
type MapInternals = { transform?: TransformLike; _camera?: CameraInternals }
const cameraOf = (map: MapLibreMap): CameraInternals | undefined => (map as unknown as MapInternals)._camera
const legacyTransform = (map: MapLibreMap): TransformLike | undefined => {
  const d = Object.getOwnPropertyDescriptor(map, "transform")
  // The getter ensureLegacyTransform puts on a 6.19+ map is the adapter, not a Transform.
  return (d?.get ? undefined : (map as unknown as MapInternals).transform) ?? cameraOf(map)?.transform
}

/** Whether this map's camera is the state store of MapLibre 6.19+ (no Transform object). */
export const hasStoreCamera = (map: MapLibreMap): boolean => !legacyTransform(map) && !!cameraOf(map)

const samePadding = (a: Padding, b: Padding) =>
  (a.top ?? 0) === (b.top ?? 0) && (a.bottom ?? 0) === (b.bottom ?? 0) && (a.left ?? 0) === (b.left ?? 0) && (a.right ?? 0) === (b.right ?? 0)

const adapters = new WeakMap<MapLibreMap, TransformLike>()
// A constrain written for the old Transform (maplibre-xy's Underzoom) is a
// method of it: it reads this.minZoom, maxZoom, lngRange, latRange,
// renderWorldCopies, tileSize and size. MapLibre 6.19+ calls the override as a
// plain function, so it is bound here to an object that answers those from the
// camera's state. During the one change that resizes the map the state still
// holds the old size; the resize listener sets a fresh wrapper, which makes
// MapLibre constrain again with the new one.
const storeConstrains = new WeakMap<MapLibreMap, { constrain: unknown; ranges: ConstrainRanges | null; onResize: () => void }>()
function boundConstrain(map: MapLibreMap, constrain: (...a: unknown[]) => unknown, ranges: ConstrainRanges | null) {
  const view = () => cameraOf(map)?._state?.view
  const self = {
    get minZoom() { return view()?.minZoom ?? map.getMinZoom() },
    get maxZoom() { return view()?.maxZoom ?? map.getMaxZoom() },
    get renderWorldCopies() { return view()?.renderWorldCopies ?? map.getRenderWorldCopies() },
    get tileSize() { return view()?.tileSize ?? 512 },
    get lngRange() { return ranges ? ranges.lngRange : view()?.lngRange ?? null },
    get latRange() { return ranges ? ranges.latRange : view()?.latRange ?? null },
    get size() {
      const v = view()
      if (v?.width && v?.height) return { x: v.width, y: v.height }
      const el = map.getContainer()
      return { x: el.clientWidth || 1, y: el.clientHeight || 1 }
    },
  }
  return (lngLat: unknown, zoom: unknown) => constrain.call(self, lngLat, zoom)
}
function setStoreConstrain(map: MapLibreMap, constrain: unknown, ranges: ConstrainRanges | null): void {
  const set = (fn: unknown) => (map as unknown as { setTransformConstrain?: (fn: unknown) => void }).setTransformConstrain?.(fn)
  const had = storeConstrains.get(map)
  if (had && had.constrain === constrain && had.ranges?.lngRange[0] === ranges?.lngRange[0] && had.ranges?.lngRange[1] === ranges?.lngRange[1]
    && had.ranges?.latRange[0] === ranges?.latRange[0] && had.ranges?.latRange[1] === ranges?.latRange[1]) return
  if (had) { map.off("resize", had.onResize); storeConstrains.delete(map) }
  if (typeof constrain !== "function") { set(null); return }
  const apply = () => set(boundConstrain(map, constrain as (...a: unknown[]) => unknown, ranges))
  storeConstrains.set(map, { constrain, ranges, onResize: apply })
  map.on("resize", apply)
  apply()
}

/** A transform-shaped view of a 6.19+ map: reads through the public getters,
 *  so it is always the camera as drawn; the two writes do not stop a gesture. */
function storeTransform(map: MapLibreMap): TransformLike {
  let tr = adapters.get(map)
  if (tr) return tr
  tr = {
    get center() { return map.getCenter() },
    get zoom() { return map.getZoom() },
    get bearing() { return map.getBearing() },
    get pitch() { return map.getPitch() },
    get roll() { return map.getRoll?.() ?? 0 },
    get fov() { return map.getVerticalFieldOfView() },
    get elevation() { return map.getCameraTargetElevation() },
    get tileZoom() { return cameraOf(map)?.projectedCamera?.tileZoom ?? Math.floor(map.getZoom()) },
    get padding() { const p = map.getPadding() as Padding; return { top: p.top ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0, right: p.right ?? 0 } },
    isPaddingEqual(padding) { return samePadding(map.getPadding() as Padding, padding) },
    // Camera.applyStateChange is how MapLibre applies its own non-movement
    // changes (bounds, limits, field of view): no scheduler interrupt, so no
    // gesture is eaten, unlike map.setPadding, which is a jumpTo.
    setPadding(padding) {
      const next = { top: padding.top ?? 0, bottom: padding.bottom ?? 0, left: padding.left ?? 0, right: padding.right ?? 0 }
      const camera = cameraOf(map)
      if (typeof camera?.applyStateChange === "function") camera.applyStateChange((view) => (samePadding(view.padding, next) ? view : { ...view, unmodified: false, padding: next }))
      else map.setPadding(next)
    },
    setConstrainOverride(constrain, ranges) { setStoreConstrain(map, constrain, ranges ?? null) },
    // Hidden behind the globe: the place does not come back from its own
    // screen point. On a flat map nothing is hidden.
    isLocationOccluded(location) {
      if (map.getProjection?.()?.type !== "globe") return false
      try {
        const back = map.unproject(map.project([location.lng, location.lat]))
        const dLng = Math.abs(((back.lng - location.lng + 540) % 360) - 180)
        return dLng > 0.5 || Math.abs(back.lat - location.lat) > 0.5
      } catch { return true }
    },
  }
  adapters.set(map, tr)
  return tr
}

/** The map's transform: the Transform object up to MapLibre 6.18, a
 *  transform-shaped adapter over the camera's state from 6.19. The camera
 *  sync in TerrainViewer.tsx needs writes that do not call `stop()` - they
 *  are safe while a pointer is held - and the live GL layers, the bounds
 *  fence and the plugins need the reads. */
export function getTransform(map: MapLibreMap): TransformLike {
  return legacyTransform(map) ?? storeTransform(map)
}

/** Puts a read-only `map.transform` back on a MapLibre 6 map for plugins
 *  written against 5 (geogrid-maplibre-gl reads
 *  `map.transform.isLocationOccluded` on every move and threw on the switch
 *  to globe). A getter, so it always follows the camera; a no-op on 5, where
 *  the property already exists. */
export function ensureLegacyTransform(map: MapLibreMap): void {
  if ("transform" in map || !cameraOf(map)) return
  Object.defineProperty(map, "transform", { configurable: true, get() { return getTransform(map) } })
}

/** The terrain's height under a place, sampled the way MapLibre writes the
 *  camera's elevation (the rendered surface; 5: the tile at the tile zoom),
 *  or the two disagree by tens of metres on steep ground. NaN without terrain. */
export function groundElevationAt(map: MapLibreMap, at: LngLatLike): number {
  const terrain = map.terrain as unknown as { getElevationForLngLat?: (c: unknown, t: unknown) => number; getElevationForLngLatZoom?: (c: unknown, z: number) => number } | null | undefined
  if (!terrain) return NaN
  const tr = getTransform(map)
  // 6.19+: (lngLat, tileZoom). 6.0 - 6.18: (lngLat, transform). 5: by zoom only.
  if (terrain.getElevationForLngLat) return terrain.getElevationForLngLat(at, hasStoreCamera(map) ? tr.tileZoom : tr)
  return terrain.getElevationForLngLatZoom?.(at, tr.tileZoom) ?? NaN
}

/** Whether a gesture or an animation holds the camera's elevation just now. */
export function isElevationHeld(map: MapLibreMap): boolean {
  const camera = cameraOf(map)
  return typeof camera?.isHoldingElevation === "function" ? camera.isHoldingElevation() : !!camera?.elevationFreeze
}

/** Puts the camera's target back on the ground with the CAMERA where it is:
 *  center and zoom are solved again along the view ray, nothing moves on
 *  screen. Up to 6.18 that is Transform#recalculateZoomAndCenter. From 6.19
 *  MapLibre does it itself at the end of a hold, only while the center is
 *  clamped to the ground: an ease of no duration with `freezeElevation`
 *  (public) is such a hold, so the clamp is switched on around it and put
 *  back. It fires move events: the caller guards its own sync against them.
 *  Never call it while a pointer is held (an ease interrupts a gesture). */
export function recenterOnTerrain(map: MapLibreMap): void {
  if (!map.terrain) return
  const tr = legacyTransform(map)
  if (tr) { tr.recalculateZoomAndCenter?.(map.terrain); return }
  const clamped = map.getCenterClampedToGround()
  map.setCenterClampedToGround(true)
  try { map.easeTo({ duration: 0, freezeElevation: true, essential: true }) } finally { map.setCenterClampedToGround(clamped) }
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

/** The tile cache whose decoded DEM is on screen: the raster-dem one with the
 *  most decoded tiles in view (terrainSource under 3D terrain, hillshadeSource
 *  in 2D), else the terrain's own. */
export function drawnDemCache(map: MapLibreMap): TileCacheLike | undefined {
  return Object.values(tileCachesOf(map))
    .filter((tm) => tm?.getSource?.()?.type === "raster-dem" && tm.getVisibleCoordinates)
    .map((tm) => ({ tm, n: (tm.getVisibleCoordinates?.() ?? []).map((c) => tm.getTile?.(c)).filter((t) => t?.dem).length }))
    .sort((a, b) => b.n - a.n)[0]?.tm
    ?? legacyTerrainCache(map) ?? terrainTileCache(map)
}

/** The elevation (metres, unexaggerated) of a place in the finest of the given
 *  decoded tiles that holds it, interpolated between its four pixels; null
 *  when none does. */
export function demTilesElevationAt(tiles: DemTile[], lng: number, lat: number): number | null {
  const mx = ((((lng + 180) / 360) % 1) + 1) % 1
  const my = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2
  const at = tiles
    .filter((t) => {
      const n = 2 ** t.tileID.canonical.z
      return typeof t.dem?.get === "function" && Math.floor(mx * n) === t.tileID.canonical.x && Math.floor(my * n) === t.tileID.canonical.y
    })
    .sort((a, b) => b.tileID.canonical.z - a.tileID.canonical.z)[0]
  if (!at?.dem?.get) return null
  const { dem, tileID: { canonical: { x, y, z } } } = at
  // Pixel centres; the border pixels (-1 and dim) are there in MapLibre's DEM,
  // copied from the neighbours, but clamping needs no such promise.
  const px = Math.min(dem.dim - 1, Math.max(0, (mx * 2 ** z - x) * dem.dim - 0.5))
  const py = Math.min(dem.dim - 1, Math.max(0, (my * 2 ** z - y) * dem.dim - 0.5))
  const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(dem.dim - 1, x0 + 1), y1 = Math.min(dem.dim - 1, y0 + 1)
  const fx = px - x0, fy = py - y0
  const v = (dem.get!(x0, y0) * (1 - fx) + dem.get!(x1, y0) * fx) * (1 - fy) + (dem.get!(x0, y1) * (1 - fx) + dem.get!(x1, y1) * fx) * fy
  return Number.isFinite(v) ? v : null
}

/** demTilesElevationAt on the tiles the map shows now. */
export function drawnElevationAt(map: MapLibreMap, lng: number, lat: number): number | null {
  const cache = drawnDemCache(map)
  const tiles = cache?.getRenderableTiles?.() ?? (cache?.getVisibleCoordinates?.() ?? []).map((c) => cache?.getTile?.(c)).filter((t): t is DemTile => !!t)
  return demTilesElevationAt(tiles, lng, lat)
}
