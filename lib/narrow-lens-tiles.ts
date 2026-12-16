// Settings → Camera → "Sharper tiles with a narrow lens" (narrowLensTilesAtom).
//
// With a field of view under MapLibre's default 36.87° and a high pitch,
// MapLibre picks far too coarse tiles (maplibre-gl-js issue 7146): the rate at
// which tiles get coarser towards the horizon is derived from the field of
// view, so the same nine zoom levels are fitted into whatever angle the lens
// covers. This keeps the rate of the default lens when the lens is narrower.
// Measurements: docs/content/docs/dev/maplibre-terrain-findings.mdx, "Narrow
// lens on 3D terrain".
//
// The hook. Every tile choice goes through coveringTiles (src/geo/projection/
// covering_tiles.ts): the sources, the DEM, the 3D terrain's own tiles, the
// background, and map.coveringTiles() which the app's live GL layers call. It
// asks the transform's details provider allowVariableZoom(transform, options)
// and then reads options.calculateTileZoom, else its own default. So the
// provider's allowVariableZoom is wrapped to put a function there when the
// lens is narrower than the default. The terrain tiles and the DEM both get
// it, which setSourceTileLodParams cannot do (it misses the terrain tiles,
// and the relief then falls back to a z5 DEM tile: never use it for this).
//
// At the default lens or a wider one nothing is put there and MapLibre's own
// function runs: the tiles are the same by construction.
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
import type { Map as MapLibreMap } from "maplibre-gl"
import { getTransform } from "./maplibre-internals"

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

/** MapLibre's default tile zoom function, with the fall-off towards the
 *  horizon computed for the default lens when the lens is narrower. Same
 *  arguments as its CalculateTileZoomFunction. */
export function narrowLensTileZoom(
  requestedCenterZoom: number, distanceToTile2D: number, distanceToTileZ: number,
  distanceToCenter3D: number, cameraVerticalFOV: number,
): number {
  const falloffFov = Math.max(cameraVerticalFOV, MAPLIBRE_DEFAULT_FOV) // MapLibre: cameraVerticalFOV
  const falloff = 2 * ((MAX_ZOOM_LEVELS_ON_SCREEN - 1) /
    Math.log2(Math.cos(rad(MAX_HORIZON_ANGLE - falloffFov)) / Math.cos(rad(MAX_HORIZON_ANGLE))) - 1)
  const half = rad(cameraVerticalFOV / 2)
  const centerPitch = Math.acos(distanceToTileZ / distanceToCenter3D)
  const tileCountPitch0 = 2 * integralOfCosXByP(falloff - 1, 0, half)
  const highestPitch = Math.min(rad(MAX_HORIZON_ANGLE), centerPitch + half)
  const lowestPitch = Math.min(highestPitch, centerPitch - half)
  const tileCount = integralOfCosXByP(falloff - 1, lowestPitch, highestPitch)
  const tilePitch = Math.atan(distanceToTile2D / distanceToTileZ)
  const distanceToTile3D = Math.hypot(distanceToTile2D, distanceToTileZ)
  return requestedCenterZoom
    + Math.log2(distanceToCenter3D / distanceToTile3D / Math.max(0.5, Math.cos(half)))
    + (falloff * Math.log2(Math.cos(tilePitch))) / 2
    - Math.log2(Math.max(1, tileCount / tileCountPitch0 / TILE_COUNT_MAX_MIN_RATIO)) / 2
}

type TileZoomFunction = typeof narrowLensTileZoom
interface ProviderLike {
  allowVariableZoom?: (transform: { fov: number }, options: { calculateTileZoom?: TileZoomFunction }) => boolean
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
      if (enabled && transform.fov < MAPLIBRE_DEFAULT_FOV) options.calculateTileZoom ??= narrowLensTileZoom
      else if (options.calculateTileZoom === narrowLensTileZoom) delete options.calculateTileZoom
      return own.call(this, transform, options)
    }
  }
  wrapProviders(tr._mercatorTransform)
  wrapProviders(tr._verticalPerspectiveTransform)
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
