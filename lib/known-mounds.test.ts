// node scripts/test-lib.mjs lib/known-mounds.test.ts
// The Known mounds filters through MapLibre's own featureFilter, on
// properties as the heritage tiles carry them (2026-12-07), and their
// Library entries.
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { moundClassFilter, moundOsmFilter, moundNameFilter, KNOWN_MOUND_SOURCE_IDS } from "./known-mounds"
import { findVectorSource, vectorLayerSpecs, vectorStyleOf } from "./vector-sources"
import { resetDatasetExtents, vectorZoomTarget, WORLD_BBOX } from "./dataset-extent"

const fromRoot = createRequire(join(process.cwd(), "package.json"))
const { featureFilter } = createRequire(fromRoot.resolve("maplibre-gl/package.json"))("@maplibre/maplibre-gl-style-spec") as {
  featureFilter: (f: unknown, key: string) => { filter: (g: { zoom: number }, f: { type: number; properties: Record<string, unknown>; geometry: unknown[] }) => boolean }
}
const passes = (expr: unknown[], properties: Record<string, unknown>) =>
  featureFilter(expr, "layers[0].filter").filter({ zoom: 13 }, { type: 1, properties, geometry: [] })

test("Wikidata: a mound class anywhere in cls, not a longer QID that starts with one", () => {
  const f = moundClassFilter()
  assert.ok(passes(f, { cls: "Q1584134,Q173387,Q34023,Q381885,Q839954" }), "bowl barrow (tumulus, mound)")
  assert.ok(passes(f, { cls: "Q1584134,Q755017,Q839954,Q4989906" }), "Tell Brak")
  assert.ok(!passes(f, { cls: "Q839954" }), "an archaeological site of no mound class")
  assert.ok(!passes(f, { cls: "Q57371,Q340230" }), "Q5737 / Q34023 as prefixes of other QIDs")
  assert.ok(!passes(f, {}), "no cls")
})

test("OSM: historic=tumulus or a mound name; whole words for tell", () => {
  const f = moundOsmFilter()
  assert.ok(passes(f, { historic: "tumulus" }))
  assert.ok(passes(f, { historic: "archaeological_site", name: "Prophet Barrow" }))
  assert.ok(passes(f, { historic: "archaeological_site", name: "Tell Brak" }))
  assert.ok(passes(f, { historic: "archaeological_site", name: "Hacılar Höyük" }))
  assert.ok(!passes(f, { historic: "archaeological_site" }), "an unnamed site cannot be told apart")
  assert.ok(!passes(f, { historic: "castle", name: "Castell Coch" }), "tell inside a word")
  assert.ok(!passes(f, { historic: "memorial", name: "Stonehenge" }))
})

test("inventories: Historic England, Mérimée and Dutch titles", () => {
  const f = moundNameFilter()
  assert.ok(passes(f, { name: "Bowl barrow 450m south of the A344 on Stonehenge Down" }))
  assert.ok(passes(f, { name: "Tumulus de Gavrinis" }))
  assert.ok(passes(f, { name: "Grafheuvel op de Ginkelse Heide" }))
  assert.ok(!passes(f, { name: "Linear boundary within Normanton Gorse" }))
})

test("the Known mounds entries: the heritage tiles with the filter on every layer, a color each, no categories", () => {
  for (const id of KNOWN_MOUND_SOURCE_IDS) {
    const e = findVectorSource(id)
    assert.ok(e, id)
    assert.equal(e.libraryGroup, "heritage")
    assert.equal(e.categories, undefined)
    assert.equal(vectorStyleOf(e).pointRadius, 9, `${id}: 1.5 times the default point`)
    assert.equal(vectorStyleOf(e, { pointRadius: 4 }).pointRadius, 4, `${id}: the user's own size wins`)
    const layers = vectorLayerSpecs(e, vectorStyleOf(e), "p")
    assert.ok(layers.length > 0)
    for (const l of layers) assert.equal((l.filter as unknown[])[0], "all", `${id} ${l.id}`)
    for (const c of e.companions ?? []) assert.ok(Array.isArray(c.filter), `${id} companion filtered`)
  }
  assert.equal(findVectorSource("known-mounds-osm")?.url, findVectorSource("hwai-heritage-osm")?.url)
})

test("the Known mounds' Zoom to fits the archive's extent; the barrow cemetery only when none is found", async () => {
  // Normanton Down, the detector's evaluation area (scripts/eval-mound-detector.mjs).
  const [w, s, e, n] = [-1.86, 51.155, -1.80, 51.185]
  for (const id of KNOWN_MOUND_SOURCE_IDS) {
    const entry = findVectorSource(id)!
    resetDatasetExtents()
    // A worldwide export: its header says the world, and Zoom to fits it.
    if (entry.type === "pmtiles") assert.deepEqual(await vectorZoomTarget(entry, { pmtiles: async () => [-180, -90, 180, 90] }), { bounds: WORLD_BBOX }, id)
    resetDatasetExtents()
    const t = await vectorZoomTarget(entry, { pmtiles: async () => null, fetcher: (async () => new Response("{}")) as typeof fetch })
    assert.ok("center" in t, `${id}: the sample when no extent is found`)
    const [lng, lat] = t.center
    assert.ok(lng >= w && lng <= e && lat >= s && lat <= n, `${id}: ${lng}, ${lat} inside Normanton Down`)
    assert.ok(t.zoom >= 13, `${id}: close enough to see single barrows`)
  }
})
