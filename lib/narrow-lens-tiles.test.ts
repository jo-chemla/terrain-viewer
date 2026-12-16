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
const src = join(process.cwd(), "node_modules/maplibre-gl/src/geo").replaceAll("\\", "/")
const bundled = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `export { MercatorTransform } from "${src}/projection/mercator_transform.ts"
export { GlobeTransform } from "${src}/projection/globe_transform.ts"
export { coveringTiles, createCalculateTileZoomFunction } from "${src}/projection/covering_tiles.ts"
export { LngLat } from "${src}/lng_lat.ts"`,
  },
  bundle: true, write: false, format: "cjs", platform: "node", logLevel: "error",
}).outputFiles[0].text
const loaded = { exports: {} as any }
new Function("module", "require", bundled)(loaded, fromRoot)
const { MercatorTransform, GlobeTransform, coveringTiles, createCalculateTileZoomFunction, LngLat } = loaded.exports

const view = (Transform: any, fov: number, pitch: number, zoom = 14) => {
  const tr = new Transform()
  tr.resize(1600, 900)
  tr.setMaxPitch(85)
  tr.setZoom(zoom)
  tr.setCenter(new LngLat(7.6586, 45.9763))
  tr.setPitch(pitch)
  tr.setFov(fov)
  return tr
}
const mapOf = (tr: any) => ({ _camera: { transform: tr, migrateProjection(next: any) { this.transform = next } }, updates: 0, _update() { this.updates++ } }) as any
const choose = (tr: any, options: any = { tileSize: 512, maxzoom: 17 }) => coveringTiles(tr, options).map((t: any) => t.key)

test("the default field of view is MapLibre's, to the last digit", () => {
  assert.equal(new MercatorTransform().fov, MAPLIBRE_DEFAULT_FOV)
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

test("switched on: the same tiles up to 60°, finer ones past 70° or under the default lens, and back off", () => {
  const same = [[36.869898, 0], [36.869898, 45], [36.869898, 60], [60, 60]], finer = [[36.869898, 85], [10, 70], [2, 80], [10, 85]]
  const levels = (T: any, zoom: number) => finer.map(([fov, pitch]) => coveringTiles(view(T, fov, pitch, zoom), { tileSize: 512, maxzoom: 17 }).reduce((sum: number, t: any) => sum + t.canonical.z, 0))
  const tiles = (T: any, zoom: number) => [...same, ...finer].map(([fov, pitch]) => choose(view(T, fov, pitch, zoom)))
  for (const [T, zoom] of [[MercatorTransform, 14], [GlobeTransform, 10]] as const) {
    const before = tiles(T, zoom), levelsBefore = levels(T, zoom)
    const map = mapOf(view(T, 10, 70, zoom))
    setNarrowLensTiles([map], true)
    const on = tiles(T, zoom)
    assert.equal(map.updates, 1)
    assert.deepEqual(on.slice(0, same.length), before.slice(0, same.length))
    levels(T, zoom).forEach((sum: number, i: number) => assert.ok(sum > levelsBefore[i], `${finer[i]}: ${levelsBefore[i]} ${sum}`))
    setNarrowLensTiles([map], false)
    assert.deepEqual(tiles(T, zoom), before)
  }
})

test("a map that turns into a globe, a caller's reused options, a source's own function", () => {
  const map = mapOf(view(MercatorTransform, 5, 75))
  setNarrowLensTiles([map], true)
  const globe = view(GlobeTransform, 5, 75, 10)
  map._camera.migrateProjection(globe)
  assert.equal(map._camera.transform, globe)
  const options: any = { tileSize: 512, maxzoom: 17 }
  choose(globe, options)
  assert.equal(options.calculateTileZoom, sharperTileZoom)
  setNarrowLensTiles([map], false)
  choose(globe, options)
  assert.equal(options.calculateTileZoom, undefined)
  setNarrowLensTiles([map], true)
  const sourceOwn = createCalculateTileZoomFunction(4, 3)
  const kept = { ...options, calculateTileZoom: sourceOwn }
  choose(globe, kept)
  assert.equal(kept.calculateTileZoom, sourceOwn)
  setNarrowLensTiles([map], false)
})

test("a MapLibre without these internals is left alone", () => {
  assert.doesNotThrow(() => { setNarrowLensTiles([{} as any, { _camera: { transform: {} } } as any], true); setNarrowLensTiles([{} as any], false) })
})
