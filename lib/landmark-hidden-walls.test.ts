// node scripts/test-lib.mjs lib/landmark-hidden-walls.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { hiddenWallIds, wallsFilter, type FadedWall } from "./landmark-hidden-walls"

// MapLibre's own reading of a filter: the style specification is a dependency of maplibre-gl, not of the app.
const fromRoot = createRequire(join(process.cwd(), "package.json"))
const { featureFilter } = createRequire(fromRoot.resolve("maplibre-gl/package.json"))("@maplibre/maplibre-gl-style-spec") as {
  featureFilter: (filter: unknown, rootKey: string) => { filter: (globals: { zoom: number }, feature: { type: number; id?: number | string; properties: Record<string, unknown> }) => boolean }
}
const passes = (filter: unknown[] | null, id: number | string | undefined, properties: Record<string, unknown> = {}) =>
  featureFilter(filter ?? undefined, "layers[0].filter").filter({ zoom: 16 }, { type: 3, id, properties })

// Overture's ids as a tile gives them: 64-bit numbers read as doubles (two buildings of one tile).
const HIDDEN = 321614671032350460, NEIGHBOR = 661765708519936300
const wall = (id: number | string | undefined, fade: number, sourceLayer = "building", source = "landmarks-overture"): FadedWall => ({ source, sourceLayer, id, fade })

test("only the buildings fully hidden, of that source layer, each once and sorted", () => {
  const faded = [wall(7, 1), wall(3, 1), wall(7, 1), wall(5, 0.4), wall(9, 0), wall(11, 1, "building_part"), wall(13, 1, "building", "another"), wall(undefined, 1)]
  assert.deepEqual(hiddenWallIds(faded, "landmarks-overture", "building"), ["3", "7"])
  assert.deepEqual(hiddenWallIds(faded, "landmarks-overture", "building_part"), ["11"])
  assert.deepEqual(hiddenWallIds([], "landmarks-overture", "building"), [])
})

test("nothing hidden: the layer's own filter, untouched", () => {
  const own = ["!=", ["get", "has_parts"], true]
  assert.equal(wallsFilter(own, []), own)
  assert.equal(wallsFilter(null, []), null)
  assert.equal(wallsFilter(undefined, []), null)
})

test("a hidden building is left out, its neighbor and a building without an id are kept", () => {
  const filter = wallsFilter(null, hiddenWallIds([wall(HIDDEN, 1)], "landmarks-overture", "building"))
  assert.equal(passes(filter, HIDDEN), false)
  assert.equal(passes(filter, NEIGHBOR), true)
  assert.equal(passes(filter, undefined), true)
  assert.equal(passes(filter, 12), true)
})

test("an id past 2^53 is matched as the tile gives it", () => {
  assert.ok(HIDDEN > Number.MAX_SAFE_INTEGER)
  const filter = wallsFilter(null, [String(HIDDEN)])
  assert.equal(passes(filter, HIDDEN), false)
  // The next double is another building.
  assert.equal(passes(filter, HIDDEN + 128), true)
})

test("the layer's own filter still holds with buildings hidden", () => {
  const own = ["!=", ["get", "has_parts"], true]
  const filter = wallsFilter(own, [String(HIDDEN)])
  assert.equal(passes(filter, HIDDEN, { has_parts: false }), false)
  assert.equal(passes(filter, NEIGHBOR, { has_parts: false }), true)
  assert.equal(passes(filter, NEIGHBOR, { has_parts: true }), false)
  assert.deepEqual(own, ["!=", ["get", "has_parts"], true])
})

test("a building fading in or out is not taken out: the library's own fade shows it", () => {
  const filter = wallsFilter(null, hiddenWallIds([wall(HIDDEN, 0.5)], "landmarks-overture", "building"))
  assert.equal(filter, null)
})
