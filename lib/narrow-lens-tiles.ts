// Settings → Camera → "Sharper terrain when looking along the ground"
// (narrowLensTilesAtom, so named because it began with the narrow lens only).
//
// MapLibre picks coarser tiles the more edge-on the ground is seen, by the
// angle of a flat plane at the center's height. Two cases are far too coarse:
//
// 1. A field of view under its default 36.87° (maplibre-gl-js issue 7146).
//    The rate comes from the field of view, so the same nine zoom levels are
//    fitted into whatever angle the lens covers. Here: the default lens' rate.
// 2. A pitch near 85°, at any lens. The penalty grows without limit as the
//    plane turns edge-on, while real slopes do not: over the Matterhorn at
//    85° the ground is seen at about 50° from its normal. Here: no more than
//    at 70° up to the center's distance, and past it the rate of that pitch.
//
// Measurements: docs/content/docs/dev/maplibre-terrain-findings.mdx, "Narrow
// lens on 3D terrain" and "Looking along the ground".
//
// The hook. Every tile choice goes through coveringTiles (src/geo/projection/
// covering_tiles.ts): the sources, the DEM, the 3D terrain's own tiles, the
// background, and map.coveringTiles() which the app's live GL layers call. It
// asks the transform's details provider allowVariableZoom(transform, options)
// and then reads options.calculateTileZoom, else its own default. So the
// provider's allowVariableZoom is wrapped to put a function there when the
// lens is narrower than the default or the pitch over 60°. The terrain tiles and the DEM both get
// it, which setSourceTileLodParams cannot do (it misses the terrain tiles,
// and the relief then falls back to a z5 DEM tile: never use it for this).
//
// Up to 60° at the default lens or a wider one, nothing is put there and
// MapLibre's own function runs: the tiles are the same by construction.
// The cost is bounded by MapLibre's own limit, kept with the new fall-off: on
// a flat plane, three times the tiles of the same lens looking straight down.
//
// There are two provider classes, one for mercator and one for the globe, and
// each transform has its own instance, so their prototypes are wrapped, once,
// the first time the setting is on: that reaches every map of the page. The
// globe's class is only reachable from a globe map, hence the look at the new
// transform on each change of projection. Never switched on, MapLibre is
// left untouched.
//
// Internals, checked on maplibre-gl 6.13.0: the names survive in the bundle.
// When one is missing (a later release renamed it) the switch does nothing.
//
// MapLibre 6.19 and later (checked on 6.23.1). The Transform classes are gone
// and the providers are objects private to the bundle: no map leads to them.
// The same function is given to the two callers that choose tiles instead:
// - a source's tile manager passes its source's `calculateTileZoom` (what
//   map.setSourceTileLodParams sets): it is put on every source, the DEM too,
//   while the lens is narrow or the pitch over 60°, and taken back otherwise;
// - the 3D terrain's own tile manager passes none, so its `update` is
//   replaced on the instance by the same loop asking map.coveringTiles() with
//   the function (TerrainTileManager#update, src/render/terrain_tile_manager.ts).
//   Up to 60° at the default lens the replacement calls MapLibre's own.
// Both get it together, as before: a DEM sharpened alone leaves the terrain
// tiles without their DEM tile. The background and the sky keep MapLibre's.
import type { Map as MapLibreMap } from "maplibre-gl"
import { getTransform, hasStoreCamera, tileCachesOf } from "./maplibre-internals"

/** MapLibre's initial field of view, exactly (0.6435011087932844 rad). */
export const MAPLIBRE_DEFAULT_FOV = 36.86989764584402

// covering_tiles.ts and mercator_utils.ts, 6.13.0.
const MAX_HORIZON_ANGLE = 89.25
const MAX_ZOOM_LEVELS_ON_SCREEN = 9.314
const TILE_COUNT_MAX_MIN_RATIO = 3

const rad = (deg: number) => (deg * Math.PI) / 180

// Integral of cos(x)^p from x1 to x2, by the midpoint rule, as MapLibre does.
function integralOfCosXByP(p: number, x1: number, x2: number): number {
  const n = 10, dx = (x2 - x1) / n
  let sum = 0
  for (let i = 0; i < n; i++) sum += dx * Math.pow(Math.cos(x1 + ((i + 0.5) / n) * (x2 - x1)), p)
  return sum
}

// Integral of 1 / cos(x) from x1 to x2, exactly.
const integralOfSecX = (x1: number, x2: number) => Math.asinh(Math.tan(x2)) - Math.asinh(Math.tan(x1))

/** The angle (from straight down) where the fall-off stops growing, up to the
 *  center's distance. Past it, tiles get coarser as they do at this pitch. */
export const GRAZING_ANGLE = 70
/** Up to this pitch, at the default lens or a wider one, MapLibre's own function runs. */
export const MAPLIBRE_ONLY_PITCH = 60
// From 85° to 95° the camera is all but level with the ground plane, and the
// plane's distance to the tiles under it goes to nothing: they would be split
// down to the deepest zoom. The camera height at 85° is used instead.
const LEVEL_PITCH = 85

/** MapLibre's default tile zoom function, with two differences: the fall-off
 *  towards the horizon is that of the default lens when the lens is narrower,
 *  and the ground is never taken as seen more edge-on than GRAZING_ANGLE at
 *  the center. Same arguments as its CalculateTileZoomFunction. */
export function sharperTileZoom(
  requestedCenterZoom: number, distanceToTile2D: number, distanceToTileZ: number,
  distanceToCenter3D: number, cameraVerticalFOV: number,
): number {
  const falloffFov = Math.max(cameraVerticalFOV, MAPLIBRE_DEFAULT_FOV) // MapLibre: cameraVerticalFOV
  const falloff = 2 * ((MAX_ZOOM_LEVELS_ON_SCREEN - 1) /
    Math.log2(Math.cos(rad(MAX_HORIZON_ANGLE - falloffFov)) / Math.cos(rad(MAX_HORIZON_ANGLE))) - 1)
  const half = rad(cameraVerticalFOV / 2), grazing = rad(GRAZING_ANGLE)
  const height = Math.max(distanceToTileZ, distanceToCenter3D * Math.cos(rad(LEVEL_PITCH)))
  const centerPitch = Math.acos(height / distanceToCenter3D)

  // MapLibre's limit on the tile count: three times that of the same lens
  // looking straight down. Tiles per angle x: seenAt(x)^falloff / cos(x), so
  // three stretches: MapLibre's own, the constant one, and past the center a
  // constant times MapLibre's own.
  const tileCountPitch0 = 2 * integralOfCosXByP(falloff - 1, 0, half)
  const highestPitch = Math.min(rad(MAX_HORIZON_ANGLE), centerPitch + half)
  const lowestPitch = Math.min(highestPitch, centerPitch - half)
  const flatEnd = Math.max(grazing, centerPitch)
  const clampTo = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
  const a = Math.min(lowestPitch, grazing), b = Math.min(highestPitch, grazing)
  const c = clampTo(lowestPitch, grazing, flatEnd), d = clampTo(highestPitch, grazing, flatEnd)
  const tileCount = integralOfCosXByP(falloff - 1, a, b)
    + Math.cos(grazing) ** falloff * integralOfSecX(c, d)
    + Math.max(1, Math.cos(grazing) / Math.cos(centerPitch)) ** falloff
      * integralOfCosXByP(falloff - 1, Math.max(lowestPitch, flatEnd), Math.max(highestPitch, flatEnd))

  const distanceToTile3D = Math.hypot(distanceToTile2D, height)
  const seenAt = Math.max(height / distanceToTile3D, Math.cos(grazing) * Math.min(1, distanceToCenter3D / distanceToTile3D))
  return requestedCenterZoom
    + Math.log2(distanceToCenter3D / distanceToTile3D / Math.max(0.5, Math.cos(half)))
    + (falloff * Math.log2(seenAt)) / 2
    - Math.log2(Math.max(1, tileCount / tileCountPitch0 / TILE_COUNT_MAX_MIN_RATIO)) / 2
}

type TileZoomFunction = typeof sharperTileZoom
interface ProviderLike {
  allowVariableZoom?: (transform: { fov: number; pitch: number }, options: { calculateTileZoom?: TileZoomFunction }) => boolean
}
interface TransformLike {
  getCoveringTilesDetailsProvider?: () => ProviderLike
  // A globe transform holds one of each and switches between them by zoom.
  _mercatorTransform?: TransformLike
  _verticalPerspectiveTransform?: TransformLike
}
interface CameraLike { migrateProjection?: (transform: TransformLike, ...rest: unknown[]) => void }

let enabled = false
const wrapped = new WeakSet<object>()
/** Whether a camera is one the setting changes the tiles of. */
const appliesTo = (camera: { fov: number; pitch: number }) => enabled && (camera.fov < MAPLIBRE_DEFAULT_FOV || camera.pitch > MAPLIBRE_ONLY_PITCH)

function wrapProviders(tr: TransformLike | undefined): void {
  if (!tr) return
  const proto = tr.getCoveringTilesDetailsProvider && Object.getPrototypeOf(tr.getCoveringTilesDetailsProvider()) as ProviderLike
  const own = proto?.allowVariableZoom
  if (proto && typeof own === "function" && !wrapped.has(proto)) {
    wrapped.add(proto)
    proto.allowVariableZoom = function (transform, options) {
      // Set before every choice and taken back when it no longer applies, for
      // a caller that reuses its options. A source's own function
      // (setSourceTileLodParams) is kept.
      if (appliesTo(transform)) options.calculateTileZoom ??= sharperTileZoom
      else if (options.calculateTileZoom === sharperTileZoom) delete options.calculateTileZoom
      return own.call(this, transform, options)
    }
  }
  wrapProviders(tr._mercatorTransform)
  wrapProviders(tr._verticalPerspectiveTransform)
}

// ---- MapLibre 6.19+
interface TileLike { releaseRTT?: (painter: unknown) => void }
interface TileIdLike { key: string; terrainRttPosMatrix32f?: Float32Array }
interface TerrainTileManagerLike {
  update?: (projectedCamera: { fov: number; pitch: number }, worldCoordinateHelper: unknown, terrain: unknown) => boolean
  tileManager?: { update?: (...args: unknown[]) => void; map?: { painter?: unknown } }
  _tiles?: Record<string, TileLike>
  _renderableTilesKeys?: string[]
  _lastTilesetChange?: number
  tileSize?: number; minzoom?: number; maxzoom?: number
}
type StoreMap = MapLibreMap & { _update?: () => void }
const EXTENT = 8192
/** MapLibre's ortho(0, EXTENT, EXTENT, 0, 0, 1): a terrain tile's own matrix. */
const terrainTileMatrix = () => {
  const m = new Float32Array(16)
  m[0] = 2 / EXTENT; m[5] = -2 / EXTENT; m[10] = -2; m[12] = -1; m[13] = 1; m[14] = -1; m[15] = 1
  return m
}

/** Puts the function on the map's sources, or takes it back. A source's own
 *  function (setSourceTileLodParams) is kept. Returns whether one changed. */
function setOnSources(map: MapLibreMap, on: boolean): boolean {
  let changed = false
  for (const manager of Object.values(tileCachesOf(map))) {
    const source = manager?.getSource?.() as { calculateTileZoom?: TileZoomFunction } | undefined
    if (!source) continue
    if (on && source.calculateTileZoom == null) { source.calculateTileZoom = sharperTileZoom; changed = true }
    else if (!on && source.calculateTileZoom === sharperTileZoom) { delete source.calculateTileZoom; changed = true }
  }
  return changed
}

/** The terrain's tile manager chooses with the function while it applies. */
function wrapTerrainTiles(map: MapLibreMap): void {
  const manager = (map.terrain as unknown as { tileManager?: TerrainTileManagerLike } | null | undefined)?.tileManager
  const own = manager?.update
  if (!manager || typeof own !== "function" || wrapped.has(manager)) return
  if (!manager._tiles || !Array.isArray(manager._renderableTilesKeys) || typeof manager.tileManager?.update !== "function" || typeof map.coveringTiles !== "function") return
  wrapped.add(manager)
  manager.update = function (this: TerrainTileManagerLike, projectedCamera, worldCoordinateHelper, terrain) {
    // A tile's class is taken from a tile MapLibre made: none yet, its own loop this once.
    const Tile = Object.values(this._tiles ?? {})[0]?.constructor as (new (id: TileIdLike, size: number) => TileLike) | undefined
    if (!appliesTo(projectedCamera) || !Tile || !this._tiles) return own.call(this, projectedCamera, worldCoordinateHelper, terrain)
    this.tileManager!.update!(projectedCamera, worldCoordinateHelper, terrain)
    this._renderableTilesKeys = []
    const keys: Record<string, true> = {}
    let changed = false
    const ids = map.coveringTiles({ tileSize: this.tileSize!, minzoom: this.minzoom, maxzoom: this.maxzoom, reparseOverscaled: false, terrain, calculateTileZoom: sharperTileZoom } as unknown as Parameters<MapLibreMap["coveringTiles"]>[0]) as unknown as TileIdLike[]
    for (const tileID of ids) {
      keys[tileID.key] = true
      this._renderableTilesKeys.push(tileID.key)
      if (!this._tiles[tileID.key]) {
        tileID.terrainRttPosMatrix32f = terrainTileMatrix()
        this._tiles[tileID.key] = new Tile(tileID, this.tileSize!)
        this._lastTilesetChange = performance.now()
        changed = true
      }
    }
    for (const key in this._tiles) if (!keys[key]) {
      this._tiles[key].releaseRTT?.(this.tileManager!.map?.painter)
      delete this._tiles[key]
      changed = true
    }
    return changed
  }
}

const followed = new WeakSet<MapLibreMap>()
/** Applies the setting to one 6.19+ map as its camera stands. Returns whether its sources changed. */
function applyToStoreMap(map: MapLibreMap): boolean {
  const applies = appliesTo({ fov: map.getVerticalFieldOfView(), pitch: map.getPitch() })
  if (applies) wrapTerrainTiles(map)
  return setOnSources(map, applies)
}
/** Keeps a 6.19+ map up to date: the pitch and the lens change with the camera, sources and terrain come and go. */
function followStoreMap(map: StoreMap): void {
  if (followed.has(map) || typeof map.on !== "function") return
  followed.add(map)
  const again = () => { if ((enabled || followed.has(map)) && applyToStoreMap(map)) map._update?.() }
  map.on("move", again); map.on("sourcedata", again); map.on("terrain", again)
}

/**
 * Turns the setting on or off for the page's maps. The switch is global (the
 * wrapped classes are shared), the maps are passed to reach those classes and
 * to choose their tiles again. Nothing moves the camera.
 */
export function setNarrowLensTiles(maps: MapLibreMap[], on: boolean): void {
  const changed = enabled !== on
  enabled = on
  for (const map of maps) {
    if (hasStoreCamera(map)) {
      if (on) followStoreMap(map as StoreMap)
      const sources = typeof map.getPitch === "function" && applyToStoreMap(map)
      if (changed || on || sources) (map as StoreMap)._update?.()
      continue
    }
    if (on) {
      wrapProviders(getTransform(map) as TransformLike | undefined)
      const camera = (map as unknown as { _camera?: CameraLike })._camera
      if (camera && typeof camera.migrateProjection === "function" && !wrapped.has(camera)) {
        wrapped.add(camera)
        const own = camera.migrateProjection
        camera.migrateProjection = function (transform, ...rest) {
          wrapProviders(transform)
          return own.call(this, transform, ...rest)
        }
      }
    }
    // _update marks the sources as to be chosen again; a repaint alone keeps them.
    if (changed || on) (map as unknown as { _update?: () => void })._update?.()
  }
}
