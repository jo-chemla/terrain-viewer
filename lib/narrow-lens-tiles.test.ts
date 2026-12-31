// The tile choice with a narrow lens or at a high pitch (lib/narrow-lens-tiles.ts) against MapLibre's own sources.
//   node scripts/test-lib.mjs lib/narrow-lens-tiles.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { GRAZING_ANGLE, MAPLIBRE_DEFAULT_FOV, sharperTileZoom, setNarrowLensTiles } from "./narrow-lens-tiles"

/* eslint-disable @typescript-eslint/no-explicit-any */
// Bundled here from the installed package's src/: imported directly, its
// files would be type-checked with the app's stricter settings.
const fromRoot = createRequire(join(process.cwd(), "package.json"))
const { buildSync } = createRequire(fromRoot.resolve("tsx/package.json"))("esbuild") as { buildSync: (o: object) => { outputFiles: { text: string }[] } }
// MapLibre 6.19+: no Transform classes; a camera is a view state projected in a context.
const src = join(process.cwd(), "node_modules/maplibre-gl/src").replaceAll("\\", "/")
const bundled = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `export { createCameraViewState } from "${src}/store/camera_view_state.ts"
export { setZoom, setCenter, setPitch, setFov, setMaxPitch } from "${src}/camera/camera_updates.ts"
export { createCameraContext } from "${src}/camera/camera_context.ts"
export { projectCamera } from "${src}/camera/project_camera.ts"
export { coveringTiles, createCalculateTileZoomFunction } from "${src}/geo/projection/covering_tiles.ts"
export { LngLat } from "${src}/geo/lng_lat.ts"`,
  },
  bundle: true, write: false, format: "cjs", platform: "node", logLevel: "error",
}).outputFiles[0].text
const loaded = { exports: {} as any }
new Function("module", "require", bundled)(loaded, fromRoot)
const { createCameraViewState, setZoom, setCenter, setPitch, setFov, setMaxPitch, createCameraContext, projectCamera, coveringTiles, createCalculateTileZoomFunction, LngLat } = loaded.exports

const MERCATOR = createCameraContext({ projection: "mercator" }), GLOBE = createCameraContext({ projection: "globe", projectionTransition: 1 })
/** A camera over the Matterhorn, projected: what coveringTiles is given. */
const view = (context: any, fov: number, pitch: number, zoom = 14) => {
  let v = { ...createCameraViewState(), width: 1600, height: 900 }
  v = setMaxPitch(v, 85)
  v = setZoom(v, context, zoom)
  v = setCenter(v, context, new LngLat(7.6586, 45.9763))
  v = setPitch(v, pitch)
  v = setFov(v, fov)
  return projectCamera(v, context)
}
const choose = (camera: any, context: any, options: any = { tileSize: 512, maxzoom: 17 }) => coveringTiles(camera, context.worldCoordinateHelper, options).map((t: any) => t.key)
/** A 6.19+ map as the setting sees it: a camera without a Transform, sources in tile managers, a terrain tile manager. */
const mapOf = (fov: number, pitch: number, sources: any[] = [{}, {}]) => {
  const listeners: Record<string, (() => void)[]> = {}
  const map: any = {
    _camera: {}, updates: 0, fov, pitch,
    _update() { this.updates++ },
    getVerticalFieldOfView() { return this.fov }, getPitch() { return this.pitch },
    on(type: string, fn: () => void) { (listeners[type] ??= []).push(fn) },
    fire(type: string) { for (const fn of listeners[type] ?? []) fn() },
    style: { tileManagers: Object.fromEntries(sources.map((s, i) => ["s" + i, { getSource: () => s }])) },
    terrain: null,
    coveringTiles: () => [],
  }
  return { map, sources }
}

test("the default field of view is MapLibre's, to the last digit", () => {
  assert.equal((createCameraViewState().fovInRadians * 180) / Math.PI, MAPLIBRE_DEFAULT_FOV)
  assert.equal(view(MERCATOR, MAPLIBRE_DEFAULT_FOV, 0).fov, MAPLIBRE_DEFAULT_FOV)
})

const own = createCalculateTileZoomFunction(9.314, 3)
const cos = (deg: number) => Math.cos((deg * Math.PI) / 180)
/** A tile on the plane seen at an angle from straight down, the center 1 away. */
const at = (f: typeof sharperTileZoom, pitch: number, angle: number, fov = MAPLIBRE_DEFAULT_FOV) =>
  f(14, cos(pitch) * Math.tan((angle * Math.PI) / 180), cos(pitch), 1, fov)

test("at the default lens and wider the function is MapLibre's own for ground seen at 70° or less", () => {
  for (const fov of [MAPLIBRE_DEFAULT_FOV, 50, 90]) for (const pitch of [0, 30, 60, 69]) for (const angle of [0, 20, 45, 60, GRAZING_ANGLE]) {
    assert.ok(Math.abs(at(sharperTileZoom, pitch, angle, fov) - at(own, pitch, angle, fov)) < 1e-9, `${fov} ${pitch} ${angle}`)
  }
})

test("past 70° the center keeps the zoom it has at 70°, and is never coarser than MapLibre's", () => {
  for (const fov of [MAPLIBRE_DEFAULT_FOV, 50]) {
    const atLimit = at(own, GRAZING_ANGLE, GRAZING_ANGLE, fov)
    for (const pitch of [72, 75, 80, 82, 85]) {
      assert.ok(Math.abs(at(sharperTileZoom, pitch, pitch, fov) - atLimit) < 1e-9, `${fov} ${pitch}`)
      for (const angle of [pitch - 18, pitch, (pitch + 89) / 2, 89]) assert.ok(at(sharperTileZoom, pitch, angle, fov) >= at(own, pitch, angle, fov) - 1e-9, `${fov} ${pitch} ${angle}`)
    }
    // What the limit is for: MapLibre's own loses over half a level from 75° to 85°.
    assert.ok(at(own, 75, 75, fov) - at(own, 85, 85, fov) > 0.5)
  }
  // Coarser with distance all the same, level with the ground or below it.
  for (const pitch of [80, 85, 89, 90, 95]) {
    let last = Infinity
    for (const d of [0, 0.1, 0.5, 1, 1.01, 2, 8, 60]) {
      const z = sharperTileZoom(14, d, Math.abs(cos(pitch)), 1, MAPLIBRE_DEFAULT_FOV)
      assert.ok(Number.isFinite(z) && z <= last && z < 14 + 4, `${pitch} ${d} ${z}`)
      last = z
    }
  }
})

test("the expected number of tiles stays within three times that of the lens looking down", () => {
  // Tiles on a flat plane, per unit of angle: ground area over tile area.
  const count = (fov: number, pitch: number) => {
    const n = 4000, lo = pitch - fov / 2, hi = Math.min(89.25, pitch + fov / 2), step = (hi - lo) / n
    let sum = 0
    for (let i = 0; i < n; i++) {
      const a = lo + (i + 0.5) * step
      sum += (4 ** at(sharperTileZoom, pitch, a, fov) / cos(a) ** 3) * cos(pitch) ** 2 * step
    }
    return sum
  }
  for (const fov of [2, 10, 20, MAPLIBRE_DEFAULT_FOV]) for (const pitch of [60, 70, 75, 80, 85]) {
    const ratio = count(fov, pitch) / count(fov, 0)
    assert.ok(ratio < 3.05, `${fov} ${pitch}: ${ratio}`)
    if (fov === MAPLIBRE_DEFAULT_FOV) assert.ok(ratio < 1.4, `${pitch}: ${ratio}`)
  }
})

test("the function given to MapLibre: the same tiles up to 60° when it is not, finer ones past 70° or under the default lens", () => {
  const same = [[36.869898, 0], [36.869898, 45], [36.869898, 60], [60, 60]], finer = [[36.869898, 85], [10, 70], [2, 80], [10, 85]]
  const sum = (camera: any, context: any, options: any) => coveringTiles(camera, context.worldCoordinateHelper, options).reduce((n: number, t: any) => n + t.canonical.z, 0)
  for (const [context, zoom] of [[MERCATOR, 14], [GLOBE, 10]] as const) {
    for (const [fov, pitch] of finer) {
      const camera = view(context, fov, pitch, zoom)
      const own = sum(camera, context, { tileSize: 512, maxzoom: 17 }), sharper = sum(camera, context, { tileSize: 512, maxzoom: 17, calculateTileZoom: sharperTileZoom })
      assert.ok(sharper > own, `${fov} ${pitch}: ${own} ${sharper}`)
    }
    // Up to 60° at the default lens or a wider one the setting puts nothing on the sources (below): MapLibre's own tiles.
    for (const [fov, pitch] of same) assert.ok(choose(view(context, fov, pitch, zoom), context).length > 0)
  }
})

test("switched on: on every source while the lens is narrow or the pitch over 60°, taken back otherwise and when off", () => {
  for (const [fov, pitch, applies] of [[36.869898, 0, false], [36.869898, 60, false], [60, 60, false], [36.869898, 61, true], [36.869898, 85, true], [10, 0, true], [2, 80, true]] as const) {
    const { map, sources } = mapOf(fov, pitch)
    setNarrowLensTiles([map], true)
    assert.ok(map.updates >= 1)
    for (const s of sources) assert.equal(s.calculateTileZoom, applies ? sharperTileZoom : undefined, `${fov} ${pitch}`)
    setNarrowLensTiles([map], false)
    for (const s of sources) assert.equal(s.calculateTileZoom, undefined)
  }
})

test("a camera that tilts past 60° and back, a source added later, a source's own function", () => {
  const sourceOwn = createCalculateTileZoomFunction(4, 3)
  const { map, sources } = mapOf(36.869898, 30, [{}, { calculateTileZoom: sourceOwn }])
  setNarrowLensTiles([map], true)
  assert.equal(sources[0].calculateTileZoom, undefined)
  map.pitch = 75; map.fire("move")
  assert.equal(sources[0].calculateTileZoom, sharperTileZoom)
  assert.equal(sources[1].calculateTileZoom, sourceOwn)
  const later: any = {}
  map.style.tileManagers.later = { getSource: () => later }
  map.fire("sourcedata")
  assert.equal(later.calculateTileZoom, sharperTileZoom)
  const before = map.updates
  map.fire("move")
  assert.equal(map.updates, before, "nothing to choose again when nothing changed")
  map.pitch = 40; map.fire("move")
  assert.equal(sources[0].calculateTileZoom, undefined)
  assert.equal(later.calculateTileZoom, undefined)
  assert.equal(sources[1].calculateTileZoom, sourceOwn)
  setNarrowLensTiles([map], false)
})

test("the terrain's own tiles: MapLibre's loop up to 60°, the function past it, tiles kept and released by key", () => {
  class Tile { released = 0; constructor(public tileID: any, public size: number) {} releaseRTT() { this.released++ } }
  const { map } = mapOf(36.869898, 80)
  const ownCalls: any[] = []
  const kept = new Tile({ key: "a" }, 512), dropped = new Tile({ key: "old" }, 512)
  const manager: any = {
    tileSize: 512, minzoom: 0, maxzoom: 14, _tiles: { a: kept, old: dropped }, _renderableTilesKeys: ["a", "old"],
    tileManager: { updates: 0, update() { this.updates++ }, map: { painter: {} } },
    update(...args: any[]) { ownCalls.push(args); return false },
  }
  map.terrain = { tileManager: manager }
  let asked: any = null
  map.coveringTiles = (options: any) => { asked = options; return [{ key: "a" }, { key: "b" }] }
  setNarrowLensTiles([map], true)
  assert.equal(manager.update({ fov: 36.869898, pitch: 80 }, "world", map.terrain), true)
  assert.equal(ownCalls.length, 0)
  assert.equal(manager.tileManager.updates, 1)
  assert.equal(asked.calculateTileZoom, sharperTileZoom)
  assert.deepEqual([asked.tileSize, asked.minzoom, asked.maxzoom, asked.reparseOverscaled, asked.terrain], [512, 0, 14, false, map.terrain])
  assert.deepEqual(manager._renderableTilesKeys, ["a", "b"])
  assert.equal(manager._tiles.a, kept)
  assert.ok(manager._tiles.b instanceof Tile)
  assert.equal(manager._tiles.b.tileID.terrainRttPosMatrix32f.length, 16)
  assert.equal(manager._tiles.old, undefined)
  assert.equal(dropped.released, 1)
  // The same tiles again: nothing changed.
  assert.equal(manager.update({ fov: 36.869898, pitch: 80 }, "world", map.terrain), false)
  // Back under 60° at the default lens, and switched off: MapLibre's own loop.
  manager.update({ fov: 36.869898, pitch: 45 }, "world", map.terrain)
  assert.equal(ownCalls.length, 1)
  setNarrowLensTiles([map], false)
  manager.update({ fov: 36.869898, pitch: 80 }, "world", map.terrain)
  assert.equal(ownCalls.length, 2)
})

test("a MapLibre without these internals is left alone", () => {
  assert.doesNotThrow(() => { setNarrowLensTiles([{} as any, { _camera: { transform: {} } } as any, { _camera: {} } as any], true); setNarrowLensTiles([{} as any, { _camera: {} } as any], false) })
})
