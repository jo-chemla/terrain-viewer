import type { Map as MapLibreMap } from "maplibre-gl"

// MapLibre internals the app reads, behind one file so the next rename is one
// edit. Three generations are covered:
//   5.x          `map.transform` (a Transform)
//   6.0 to 6.18  `map._camera.transform` (Map composes a Camera)
//   6.19 on      no Transform at all: the camera's state is plain data in a
//                store (`map._camera`, a view state and actions; PR 8694).
// For 6.19 `getTransform` returns a facade with the handful of members the
// app uses, written over the camera's own entry points.

type Padding = { top?: number; bottom?: number; left?: number; right?: number }
type LngLatLike = { lng: number; lat: number }
type ConstrainFn = (lngLat: LngLatLike, zoom: number) => { center: LngLatLike; zoom: number }

/** The 6.19 camera, as far as the app reaches into it (all `@internal`). */
type StoreCamera = {
  transform?: unknown
  projectedCamera: { tileZoom: number }
  _store?: { getState(): { camera: { view: Record<string, unknown> } } }
  applyStateChange(change: (view: Record<string, unknown>, context: unknown) => Record<string, unknown>): void
  putCenterBackOnTerrain(view: Record<string, unknown>, terrain: unknown, tookDem: boolean): Record<string, unknown>
  setConstrainOverride(fn: ConstrainFn | null): void
  isHoldingElevation?(): boolean
  elevationFreeze?: boolean
}
type Internals = { transform?: unknown; _camera?: StoreCamera; terrain?: unknown }

const fullPadding = (p: Padding | undefined) => ({ top: p?.top ?? 0, bottom: p?.bottom ?? 0, left: p?.left ?? 0, right: p?.right ?? 0 })
const facades = new WeakMap<object, unknown>()

/** What the app used of a Transform, over the 6.19 camera. Reads go through
 *  the map's public getters (the camera as drawn); the writers go through
 *  `Camera.applyStateChange`, which like the old transform setters neither
 *  interrupts a movement nor fires move events. */
function storeCameraFacade(map: MapLibreMap, camera: StoreCamera) {
  return {
    get center() { return map.getCenter() },
    get zoom() { return map.getZoom() },
    get bearing() { return map.getBearing() },
    get pitch() { return map.getPitch() },
    get roll() { return map.getRoll() },
    get elevation() { return map.getCameraTargetElevation() },
    get tileZoom() { return camera.projectedCamera.tileZoom },
    isPaddingEqual(padding: Padding) {
      const a = fullPadding(map.getPadding()), b = fullPadding(padding)
      return a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right
    },
    setPadding(padding: Padding) {
      if (this.isPaddingEqual(padding)) return
      camera.applyStateChange((view) => ({ ...view, unmodified: false, padding: fullPadding(padding) }))
    },
    /** The end-of-gesture solve: the camera stays where it is, zoom and
     *  center move along the view ray so the center is on the ground. */
    recalculateZoomAndCenter(terrain: unknown) {
      if (!terrain) return
      camera.applyStateChange((view) => camera.putCenterBackOnTerrain(view, terrain, false))
    },
    /** Up to 6.18 a constrain override was called with the Transform as
     *  `this` (maplibre-xy's Underzoom reads its zoom limits, ranges and size
     *  from it); 6.19 calls it bare, with the camera it constrains out of
     *  reach. Bound here to the camera's stored view; `ranges` are the
     *  bounds being set, which the store does not hold yet while
     *  setMaxBounds runs its first constrain, and the size is the
     *  container's for the same reason during a resize. */
    setConstrainOverride(fn: ConstrainFn | null, ranges?: { lngRange: [number, number]; latRange: [number, number] }) {
      if (!fn) { camera.setConstrainOverride(null); return }
      camera.setConstrainOverride((lngLat, zoom) => {
        const view = (camera._store?.getState().camera.view ?? {}) as { minZoom?: number; maxZoom?: number; lngRange?: [number, number] | null; latRange?: [number, number] | null; renderWorldCopies?: boolean; tileSize?: number; width?: number; height?: number }
        const el = map.getContainer()
        return fn.call({
          minZoom: view.minZoom ?? map.getMinZoom(), maxZoom: view.maxZoom ?? map.getMaxZoom(),
          lngRange: ranges?.lngRange ?? view.lngRange ?? null, latRange: ranges?.latRange ?? view.latRange ?? null,
          renderWorldCopies: view.renderWorldCopies ?? map.getRenderWorldCopies(), tileSize: view.tileSize ?? 512,
          size: { x: el.clientWidth || view.width || 0, y: el.clientHeight || view.height || 0 },
        }, lngLat, zoom)
      })
    },
    /** For plugins written against a Transform (geogrid-maplibre-gl hides
     *  its labels behind the globe with it). The camera's own test is not
     *  reachable any more: a point is taken as hidden when it is more than
     *  a quarter turn from the center, which is the far side of a globe
     *  seen from far away, and never on a flat map. */
    isLocationOccluded(lngLat: LngLatLike) {
      if (map.getProjection()?.type !== "globe") return false
      const rad = Math.PI / 180, c = map.getCenter()
      const cos = Math.sin(c.lat * rad) * Math.sin(lngLat.lat * rad) + Math.cos(c.lat * rad) * Math.cos(lngLat.lat * rad) * Math.cos((lngLat.lng - c.lng) * rad)
      return cos < 0
    },
  }
}

/** The map's transform (5.x, 6.0 to 6.18), or its stand-in over the 6.19
 *  camera. The camera sync in TerrainViewer.tsx needs setters that do not
 *  call `stop()`, so they are safe while a pointer is held, and the bounds
 *  fence needs setConstrainOverride. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getTransform(map: MapLibreMap): any {
  const m = map as unknown as Internals
  // The camera first: on 6 `map.transform` may be ensureLegacyTransform's
  // getter, which comes back here.
  if (!m._camera) return m.transform
  if (m._camera.transform) return m._camera.transform
  let facade = facades.get(map)
  if (!facade) facades.set(map, (facade = storeCameraFacade(map, m._camera)))
  return facade
}

/** Whether the map still has a real Transform (up to 6.18). The legacy
 *  Phong / Matcap drapes read projection data from it and cannot run
 *  without one. */
export function hasRealTransform(map: MapLibreMap): boolean {
  const m = map as unknown as Internals
  return !!(m._camera ? m._camera.transform : m.transform)
}

/** Whether a gesture or an animation holds the camera-target elevation
 *  (6.0 to 6.18: `Camera.elevationFreeze`; 6.19: a `held` elevation rule). */
export function isElevationHeld(map: MapLibreMap): boolean {
  const camera = (map as unknown as Internals)._camera
  return !!(camera?.isHoldingElevation ? camera.isHoldingElevation() : camera?.elevationFreeze)
}

/** The ground height under a point the way MapLibre writes the camera-target
 *  elevation: the rendered surface (6: getElevationForLngLat, whose second
 *  argument is the transform up to 6.18 and the tile zoom from 6.19), or the
 *  tile at tileZoom (5). NaN without terrain. */
export function groundElevationAt(map: MapLibreMap, lngLat: LngLatLike): number {
  const terrain = (map as unknown as Internals).terrain as { getElevationForLngLat?: (c: unknown, t: unknown) => number; getElevationForLngLatZoom: (c: unknown, z: number) => number } | undefined
  if (!terrain) return NaN
  const tr = getTransform(map)
  if (!terrain.getElevationForLngLat) return terrain.getElevationForLngLatZoom(lngLat, tr.tileZoom)
  return terrain.getElevationForLngLat(lngLat, hasRealTransform(map) ? tr : tr.tileZoom)
}

/** Puts a read-only `map.transform` back on a MapLibre 6 map for plugins
 *  written against 5 (geogrid-maplibre-gl reads
 *  `map.transform.isLocationOccluded` on every move and threw on the switch
 *  to globe). A getter, so it always follows the camera's live transform
 *  (6.19: the stand-in above); a no-op on 5, where the property exists. */
export function ensureLegacyTransform(map: MapLibreMap): void {
  const m = map as unknown as Internals
  if ("transform" in m || !m._camera) return
  Object.defineProperty(m, "transform", { configurable: true, get() { return getTransform(this as MapLibreMap) } })
}
