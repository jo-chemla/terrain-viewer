// Settings → Camera → "Allow the camera under the terrain" (cameraUnderTerrainAtom).
//
// MapLibre 6.13 keeps the camera out of the terrain in one place: every camera
// update ends in Camera#applyUpdatedTransform (src/ui/camera.ts), which calls
// Camera#_keepCameraAboveTerrain. That one lifts the held center elevation
// during a gesture, or calls Camera#_raiseCameraByPitchAndZoom, which re-solves
// pitch and zoom on a copy so the camera (and, in mercator, its near clipping
// plane) clears the terrain - or sea level without terrain. The same raise runs
// in putCenterBackOnTerrain (end of a hold) and after transformCameraUpdate.
// There is no option for it: centerClampedToGround: false does not skip it.
//
// So the switch replaces those two methods on the map's own Camera instance
// (map._camera; the prototype, and other maps, are untouched) with ones that
// return the transform as asked. Switched off, the instance properties are
// deleted and the prototype's methods are back.
//
// Seen from below, the terrain mesh is drawn with back-face culling
// (CullFaceMode.backCCW in src/webgl/draw/draw_terrain.ts and in the depth and
// coordinates prepasses), so its underside would not be drawn at all: you
// would see the sky through the ground. While the switch is on, the map's GL
// context is told to skip back-face culling (Context#setCullFace, on the
// instance), so the terrain shows from both sides. Fill-extrusions and the
// other layers that cull their back faces draw them too, hidden behind their
// front faces by the depth test. Globe and raster's front-face culling are
// left as they are.
//
// Seen from below, the terrain tiles' skirts (the walls MapLibre hangs from
// every DEM tile's edges to hide the cracks between tiles of different zooms,
// Terrain#_buildSkirts in src/render/terrain.ts) stand as curtains. MapLibre's
// own terrainSkirtLength map option ("auto" or "none") drops them, but it is
// read once, in the constructor: the map keeps it as map._terrainSkirtLength
// and hands it to every Terrain it builds (setTerrain), which keeps its own
// _terrainSkirtLength and builds its meshes, cached in Terrain#_meshCache,
// from it. So while the switch is on, both are set to "none" and the cached
// meshes are destroyed, to be rebuilt without skirts on the next frame; off,
// the map's own value comes back the same way. Without skirts a hairline
// crack can show where tiles of two zooms meet.
//
// Internals, checked on maplibre-gl 6.13.0: the names survive in the bundle.
// When one is missing (a later release renamed it) the switch does nothing.
import type { Map as MapLibreMap } from "maplibre-gl"

const GL_BACK = 0x0405

interface CameraLike {
  _keepCameraAboveTerrain?: (tr: unknown) => unknown
  _raiseCameraByPitchAndZoom?: (tr: unknown) => unknown
}
type SkirtLength = "none" | "auto"
interface MeshLike { destroy?: () => void }
interface TerrainLike {
  _terrainSkirtLength?: SkirtLength
  _meshCache?: Record<string, MeshLike>
}
interface MapInternals {
  _terrainSkirtLength?: SkirtLength
  terrain?: TerrainLike | null
}
interface ContextLike {
  setCullFace?: (mode: { enable: boolean; mode: number; frontFace: number }) => void
}

const cameraOf = (map: MapLibreMap): CameraLike | undefined =>
  (map as unknown as { _camera?: CameraLike })._camera
const contextOf = (map: MapLibreMap): ContextLike | undefined =>
  (map as unknown as { painter?: { context?: ContextLike } }).painter?.context

const passThrough = (tr: unknown) => tr

// The skirt length each map had before the switch took it over.
const ownSkirtLength = new WeakMap<MapLibreMap, SkirtLength>()

// Sets the skirt length on the map (for the Terrain the next setTerrain
// builds) and on its current Terrain, and drops that Terrain's cached meshes
// so the next frame rebuilds them. Nothing happens when a name is missing.
function setSkirtLength(map: MapLibreMap, length: SkirtLength): void {
  const m = map as unknown as MapInternals
  if (m._terrainSkirtLength !== "none" && m._terrainSkirtLength !== "auto") return
  m._terrainSkirtLength = length
  const terrain = m.terrain
  if (!terrain || terrain._terrainSkirtLength === length || !terrain._meshCache) return
  terrain._terrainSkirtLength = length
  for (const key in terrain._meshCache) terrain._meshCache[key].destroy?.()
  terrain._meshCache = {}
}

/** Whether this MapLibre has the methods the switch replaces. */
export function canAllowCameraUnderTerrain(map: MapLibreMap): boolean {
  const cam = cameraOf(map)
  return !!cam && typeof cam._keepCameraAboveTerrain === "function" && typeof cam._raiseCameraByPitchAndZoom === "function"
}

/** Whether the switch is on for this map. */
export function isCameraUnderTerrainAllowed(map: MapLibreMap): boolean {
  const cam = cameraOf(map)
  return !!cam && Object.prototype.hasOwnProperty.call(cam, "_keepCameraAboveTerrain")
}

/**
 * Lets the camera of one map go into and under the terrain (allow = true), or
 * puts MapLibre's own check back (false). Returns whether anything changed.
 * Switched off with the camera under the ground, the next camera update (a
 * drag, a zoom) lifts it back out; nothing moves the camera here, so this is
 * safe while a pointer is held (camera-sync rule).
 */
export function setCameraUnderTerrain(map: MapLibreMap, allow: boolean): boolean {
  if (!canAllowCameraUnderTerrain(map)) return false
  if (allow === isCameraUnderTerrainAllowed(map)) return false
  const cam = cameraOf(map)!
  const ctx = contextOf(map)
  if (allow) {
    cam._keepCameraAboveTerrain = passThrough
    cam._raiseCameraByPitchAndZoom = passThrough
    const own = (map as unknown as MapInternals)._terrainSkirtLength
    if (own === "none" || own === "auto") ownSkirtLength.set(map, own)
    setSkirtLength(map, "none")
    if (ctx && typeof ctx.setCullFace === "function") {
      const ownCull = ctx.setCullFace
      ctx.setCullFace = function (mode) {
        return ownCull.call(this, mode.enable && mode.mode === GL_BACK ? { ...mode, enable: false } : mode)
      }
    }
  } else {
    delete cam._keepCameraAboveTerrain
    delete cam._raiseCameraByPitchAndZoom
    setSkirtLength(map, ownSkirtLength.get(map) ?? "auto")
    if (ctx && Object.prototype.hasOwnProperty.call(ctx, "setCullFace")) delete ctx.setCullFace
  }
  map.triggerRepaint()
  return true
}
