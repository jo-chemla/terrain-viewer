// The narrow-lens tile choice (lib/narrow-lens-tiles.ts) against MapLibre's own sources.
//   node scripts/test-lib.mjs lib/narrow-lens-tiles.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { MAPLIBRE_DEFAULT_FOV, narrowLensTileZoom, setNarrowLensTiles } from "./narrow-lens-tiles"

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

test("at the default lens the function is MapLibre's own", () => {
  const own = createCalculateTileZoomFunction(9.314, 3)
  for (const fov of [MAPLIBRE_DEFAULT_FOV, 50, 90]) for (const pitch of [0, 30, 60, 75, 85]) for (const d of [0, 0.5, 1, 4, 30]) {
    const z = Math.cos((pitch * Math.PI) / 180)
    assert.ok(Math.abs(narrowLensTileZoom(14, d, z, 1, fov) - own(14, d, z, 1, fov)) < 1e-9, `${fov} ${pitch} ${d}`)
  }
})

test("switched on: same tiles at the default lens and wider, finer ones under it, and back off", () => {
  const cases = [[36.869898, 0], [36.869898, 70], [36.869898, 85], [60, 70], [10, 70], [2, 80]]
  const tiles = (T: any, zoom: number) => cases.map(([fov, pitch]) => choose(view(T, fov, pitch, zoom)))
  for (const [T, zoom] of [[MercatorTransform, 14], [GlobeTransform, 10]] as const) {
    const before = tiles(T, zoom)
    const map = mapOf(view(T, 10, 70, zoom))
    setNarrowLensTiles([map], true)
    const on = tiles(T, zoom)
    assert.equal(map.updates, 1)
    assert.deepEqual(on.slice(0, 4), before.slice(0, 4))
    assert.ok(on[4].length > before[4].length && on[5].length > before[5].length, JSON.stringify([before.map((t) => t.length), on.map((t) => t.length)]))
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
  assert.equal(options.calculateTileZoom, narrowLensTileZoom)
  setNarrowLensTiles([map], false)
  choose(globe, options)
  assert.equal(options.calculateTileZoom, undefined)
  setNarrowLensTiles([map], true)
  const own = createCalculateTileZoomFunction(4, 3)
  const kept = { ...options, calculateTileZoom: own }
  choose(globe, kept)
  assert.equal(kept.calculateTileZoom, own)
  setNarrowLensTiles([map], false)
})

test("a MapLibre without these internals is left alone", () => {
  assert.doesNotThrow(() => { setNarrowLensTiles([{} as any, { _camera: { transform: {} } } as any], true); setNarrowLensTiles([{} as any], false) })
})
