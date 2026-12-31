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
//
// MapLibre 6.19 and later (checked on 6.23.1): the camera is state in a store
// and the raise is a function private to the bundle (raiseCameraByPitchAndZoom,
// src/camera/camera_terrain_utils.ts), so there is no method to replace. It
// is called from four Camera methods (_renderedFromProposal, _adjustMovement,
// _applyAdjustment, releaseElevation), always with the camera's terrain, and
// it asks that terrain two things: the height under the camera
// (getElevationForLngLat) and the drawn heights under the near plane
// (getCoverageIndex). So those four methods are wrapped on the map's own
// Camera, and while one of them runs the map's Terrain answers "nothing up
// here" (-Infinity, no index): the raise finds the camera clear and returns
// it as asked. Only while the center is NOT clamped to the ground, the app's
// state once the terrain has settled (TerrainViewer hands the clamp off): with
// the clamp on, the same methods put the center back on the terrain and need
// the real heights. Until that hand-off MapLibre's own check runs.
import type { Map as MapLibreMap } from "maplibre-gl"

const GL_BACK = 0x0405

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Method = (...args: any[]) => any
interface CameraLike {
  _keepCameraAboveTerrain?: (tr: unknown) => unknown
  _raiseCameraByPitchAndZoom?: (tr: unknown) => unknown
  // 6.19+
  _renderedFromProposal?: Method
  _adjustMovement?: Method
  _applyAdjustment?: Method
  releaseElevation?: Method
  getCenterClampedToGround?: () => boolean
  terrain?: MaskableTerrain | null
}
interface MaskableTerrain {
  getElevationForLngLat?: Method
  getCoverageIndex?: Method
}
/** The Camera methods of 6.19+ that raise a camera found inside the terrain. */
const RAISING = ["_renderedFromProposal", "_adjustMovement", "_applyAdjustment", "releaseElevation"] as const
const isStoreCamera = (cam: CameraLike | undefined): boolean =>
  !!cam && typeof cam._keepCameraAboveTerrain !== "function" && RAISING.every((name) => typeof cam[name] === "function") && typeof cam.getCenterClampedToGround === "function"

// How many raising methods of an allowed camera are running: while one is, the
// terrains masked below hide their heights. Rendering is synchronous, so a
// counter is enough, and other maps' terrains are not masked.
let masking = 0
const masked = new WeakSet<object>()
function maskTerrain(terrain: MaskableTerrain): void {
  if (masked.has(terrain) || typeof terrain.getElevationForLngLat !== "function" || typeof terrain.getCoverageIndex !== "function") return
  masked.add(terrain)
  const elevation = terrain.getElevationForLngLat, index = terrain.getCoverageIndex
  terrain.getElevationForLngLat = function (this: unknown, ...args: unknown[]) { return masking > 0 ? -Infinity : elevation.apply(this, args) }
  terrain.getCoverageIndex = function (this: unknown, ...args: unknown[]) { return masking > 0 ? null : index.apply(this, args) }
}
function allowStoreCamera(cam: CameraLike): void {
  for (const name of RAISING) {
    const own = cam[name]!
    cam[name] = function (this: CameraLike, ...args: unknown[]) {
      const terrain = this.terrain
      if (!terrain || this.getCenterClampedToGround!()) return own.apply(this, args)
      maskTerrain(terrain)
      if (!masked.has(terrain)) return own.apply(this, args)
      masking++
      try { return own.apply(this, args) } finally { masking-- }
    }
  }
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
  return !!cam && ((typeof cam._keepCameraAboveTerrain === "function" && typeof cam._raiseCameraByPitchAndZoom === "function") || isStoreCamera(cam))
}

/** Whether the switch is on for this map. */
export function isCameraUnderTerrainAllowed(map: MapLibreMap): boolean {
  const cam = cameraOf(map)
  return !!cam && (Object.prototype.hasOwnProperty.call(cam, "_keepCameraAboveTerrain") || Object.prototype.hasOwnProperty.call(cam, "_renderedFromProposal"))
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
  const store = isStoreCamera(cam) || Object.prototype.hasOwnProperty.call(cam, "_renderedFromProposal")
  if (allow) {
    if (store) allowStoreCamera(cam)
    else {
      cam._keepCameraAboveTerrain = passThrough
      cam._raiseCameraByPitchAndZoom = passThrough
    }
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
    if (store) for (const name of RAISING) delete cam[name]
    else {
      delete cam._keepCameraAboveTerrain
      delete cam._raiseCameraByPitchAndZoom
    }
    setSkirtLength(map, ownSkirtLength.get(map) ?? "auto")
    if (ctx && Object.prototype.hasOwnProperty.call(ctx, "setCullFace")) delete ctx.setCullFace
  }
  map.triggerRepaint()
  return true
}
