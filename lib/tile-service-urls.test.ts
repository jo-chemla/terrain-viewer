// Run with: node scripts/test-lib.mjs lib/tile-service-urls.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { tileServiceRows, tileAt, fillTemplate, allmapsTileUrl } from "./tile-service-urls"
import type { RasterSourceEntry } from "./source-schema"

const base = "http://localhost:3400"

test("one row per mode, the stack, vector tiles, quantized mesh by id, the basemap", () => {
  const rows = tileServiceRows(base, {
    active: ["slope", "hillshade", "contours", "basemap"],
    params: { terrainSource: "mapterhorn" },
    tiles: {
      terrain: `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=slope,hillshade,contours&slopeColorRamp=viridis`,
      basemap: `${base}/basemap-tiles/{z}/{x}/{y}.jpg?basemapSource=esri`,
    },
  })
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  assert.equal(by["mode-slope"].template, `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=slope&slopeColorRamp=viridis`)
  assert.equal(by["mvt-contours"].template, `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.pbf?modes=contours&slopeColorRamp=viridis`)
  assert.equal(by["mvt-slope"], undefined)
  assert.match(by.stack.template!, /modes=slope,hillshade,contours/)
  assert.equal(by.qm.template, `${base}/quantized-mesh/mapterhorn/layer.json`)
  assert.equal(by.basemap.template, `${base}/basemap-tiles/{z}/{x}/{y}.jpg?basemapSource=esri`)
  assert.equal(by["mode-basemap"], undefined)
})

test("a source in the query: quantized mesh under custom; one mode: no stack row", () => {
  const src = JSON.stringify({ url: "https://x/{z}/{x}/{y}.png", type: "terrarium" })
  const rows = tileServiceRows(base + "/", {
    active: ["hillshade"], params: { terrainSource: src },
    tiles: { terrain: `${base}/terrain-tiles/{z}/{x}/{y}.png?modes=hillshade&terrainSource=${encodeURIComponent(src)}` },
  })
  assert.equal(rows.find((r) => r.id === "stack"), undefined)
  assert.equal(rows.find((r) => r.id === "qm")!.template, `${base}/quantized-mesh/custom/layer.json?terrainSource=${encodeURIComponent(src)}`)
})

test("old maps: Allmaps tile server, a map's own XYZ, anything else not served", () => {
  const maps = [
    { id: "a", name: "Allmaps map", type: "iiif", url: "https://annotations.allmaps.org/maps/0123456789abcdef" },
    { id: "w", name: "Warper", type: "tms", url: "https://mapwarper.net/maps/tile/1/{z}/{x}/{y}.png" },
    { id: "c", name: "A COG", type: "cog", url: "https://x/y.tif" },
  ] as RasterSourceEntry[]
  const rows = tileServiceRows(base, { active: [], tiles: {} }, maps)
  assert.equal(rows[0].template, allmapsTileUrl(maps[0].url))
  assert.equal(rows[1].template, maps[1].url)
  assert.equal(rows[2].template, null)
})

test("the tile at a place, filled", () => {
  const t = tileAt(48.8584, 2.2945, 15)
  assert.deepEqual(t, { z: 16, x: 33185, y: 22545 })
  assert.equal(fillTemplate("h/{z}/{x}/{y}.png?a=1", t), "h/16/33185/22545.png?a=1")
  assert.equal(fillTemplate("h/{z}/{x}/{-y}", { z: 1, x: 0, y: 0 }), "h/1/0/1")
})
