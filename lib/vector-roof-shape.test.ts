// Color by roof shape and the line width of the vector overlays, offline:
// the classifier against the MapLibre expression (evaluated by MapLibre's
// own style-spec) on the recorded Overture z14 tile of Neuschwanstein
// (lib/fixtures/building-tiles/), which sources offer the mode, the legend,
// and the line widths scaled by the setting.
//
//   node scripts/test-lib.mjs lib/vector-roof-shape.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import Pbf from "pbf"
import { VectorTile } from "@mapbox/vector-tile"
import {
  findVectorSource, vectorStyleOf, vectorLegend, vectorLayerSpecs, colorExpression, roofClass, roofShapeExpression, ROOF_CLASSES,
  lineWidthExpression, drawsLines, LINE_WIDTH_DEFAULT, LINE_WIDTH_MAX, LINE_WIDTH_MIN, vectorSourceSpec,
} from "./vector-sources"
import { heightFieldsOf } from "./vector-source-detect"
import type { VectorSourceEntry } from "./source-schema"

const fromRoot = createRequire(join(process.cwd(), "package.json"))
const spec = createRequire(fromRoot.resolve("maplibre-gl/package.json"))("@maplibre/maplibre-gl-style-spec") as {
  validateStyleMin: (style: unknown) => { message: string }[]
  featureFilter: (f: unknown, key: string) => { filter: (g: { zoom: number }, f: { type: number; properties: Record<string, unknown>; geometry: unknown[] }) => boolean }
  expression: { createExpression: (e: unknown, rootKey: string) => { result: string; value: { evaluate: (g: { zoom: number }, f: { properties: Record<string, unknown>; type?: string }) => unknown } } }
}

const overture = findVectorSource("overture-buildings")!
const osm = findVectorSource("osm-buildings-openfreemap")!
const color = (c: RoofClass) => ROOF_CLASSES.find((r) => r.key === c)!.color
type RoofClass = (typeof ROOF_CLASSES)[number]["key"]

test("roof shape: Overture offers it (roof_shape), OpenFreeMap's OSM buildings do not (OpenMapTiles drops roof:shape)", () => {
  assert.equal(overture.roofShapeField, "roof_shape")
  assert.equal(osm.roofShapeField, undefined)
  assert.equal(vectorStyleOf(overture, undefined, { colorBy: "roof" }).colorBy, "roof")
  // A source without one falls back to its own best, as color by height does.
  assert.equal(vectorStyleOf(osm, undefined, { colorBy: "roof" }).colorBy, "single")
  assert.equal(vectorStyleOf(osm, { colorBy: "roof" }).colorBy, "single")
})

test("roof shape: three classes, floors count as a known height", () => {
  assert.equal(roofClass(overture, { roof_shape: "gabled", height: 12 }), "roof")
  assert.equal(roofClass(overture, { roof_shape: "flat" }), "roof")
  assert.equal(roofClass(overture, { height: 12 }), "height")
  assert.equal(roofClass(overture, { num_floors: 3 }), "height")
  assert.equal(roofClass(overture, { roof_shape: "" }), "none")
  assert.equal(roofClass(overture, { height: 0 }), "none")
  assert.equal(roofClass(overture, {}), "none")
  // An OSM-tagged source of your own (roof:shape, building:levels).
  const own = { id: "x", name: "x", kind: "vector", type: "geojson", url: "/x.geojson", ...heightFieldsOf([{ id: "data", fields: ["roof:shape", "building:levels", "height"] }]) } as VectorSourceEntry
  assert.equal(own.roofShapeField, "roof:shape")
  assert.equal(own.floorsField, "building:levels")
  assert.equal(roofClass(own, { "roof:shape": "hipped" }), "roof")
  assert.equal(roofClass(own, { "building:levels": "2" }), "height")
  // A roof shape alone, without a height field, still offers the mode.
  assert.deepEqual(heightFieldsOf([{ id: "b", fields: ["roof_shape"] }]), { roofShapeField: "roof_shape" })
})

test("roof shape: the MapLibre expression agrees with roofClass on every building of the recorded tile", () => {
  const style = vectorStyleOf(overture, undefined, { colorBy: "roof" })
  const expr = colorExpression(overture, style)
  assert.deepEqual(expr, roofShapeExpression(overture))
  const compiled = spec.expression.createExpression(expr, "layers[0].paint.fill-color")
  assert.equal(compiled.result, "success")
  const tile = new VectorTile(new Pbf(readFileSync("lib/fixtures/building-tiles/overture-buildings-14-8681-5725.mvt")))
  const layer = tile.layers.building
  const counts: Record<RoofClass, number> = { roof: 0, height: 0, none: 0 }
  for (let i = 0; i < layer.length; i++) {
    const properties = layer.feature(i).properties as Record<string, unknown>
    const c = roofClass(overture, properties)
    counts[c]++
    assert.equal(compiled.value.evaluate({ zoom: 15 }, { properties, type: "Polygon" }), color(c), JSON.stringify(properties))
  }
  // 113 buildings: 44 with a roof shape, the others with or without a height.
  assert.equal(counts.roof, 44)
  assert.equal(counts.roof + counts.height + counts.none, 113)
  assert.ok(counts.height > 0 && counts.none > 0, JSON.stringify(counts))
  // Missing properties: the expression and the classifier say "none".
  assert.equal(compiled.value.evaluate({ zoom: 15 }, { properties: {}, type: "Polygon" }), color("none"))
})

test("roof shape: the legend lists the three classes, the layers validate", () => {
  const style = vectorStyleOf(overture, undefined, { colorBy: "roof" })
  assert.deepEqual(vectorLegend(overture, style), ROOF_CLASSES.map((c) => [c.label, c.color]))
  assert.deepEqual(ROOF_CLASSES.map((c) => c.color), ["#16a34a", "#facc15", "#dc2626"])
  for (const mode of ["flat", "3d"] as const) {
    const layers = vectorLayerSpecs(overture, { ...style, mode }, "p").map((l) => ({ ...l, source: "s" }))
    assert.deepEqual(spec.validateStyleMin({ version: 8, sources: { s: vectorSourceSpec(overture, "https://example.com/a.pmtiles") }, layers }).map((e) => e.message), [])
  }
})

test("line width: 0.5 to 5 px, the default draws as before, the stops scale", () => {
  assert.equal(vectorStyleOf(overture).lineWidth, LINE_WIDTH_DEFAULT)
  assert.equal(vectorStyleOf(overture, { lineWidth: 12 }).lineWidth, LINE_WIDTH_MAX)
  assert.equal(vectorStyleOf(overture, { lineWidth: 0 }).lineWidth, LINE_WIDTH_MIN)
  assert.equal(vectorStyleOf(overture, { lineWidth: Number.NaN }).lineWidth, LINE_WIDTH_DEFAULT)
  assert.deepEqual(lineWidthExpression(LINE_WIDTH_DEFAULT, [[12, 0.4], [16, 1.2]]), ["interpolate", ["linear"], ["zoom"], 12, 0.4, 16, 1.2])
  assert.deepEqual(lineWidthExpression(2.4, [[12, 0.4], [16, 1.2]]), ["interpolate", ["linear"], ["zoom"], 12, 0.8, 16, 2.4])
  const outline = vectorLayerSpecs(overture, vectorStyleOf(overture, { lineWidth: 3.6 }), "p").find((l) => l.id.endsWith("-line"))!
  assert.deepEqual(outline.paint["line-width"], ["interpolate", ["linear"], ["zoom"], 12, 1.2, 16, 3.6])
  assert.ok(drawsLines(overture))
})

test("OSM buildings with roof shapes: Overture's archive, only the OSM features, roof shape, height and levels mapped", () => {
  const roofs = findVectorSource("osm-buildings-overture")!
  assert.equal(roofs.url, overture.url)
  assert.equal(roofs.roofShapeField, "roof_shape")
  assert.equal(roofs.heightField, "height")
  assert.equal(roofs.floorsField, "num_floors")
  assert.equal(roofs.licenseName, "ODbL 1.0")
  assert.match(roofs.attribution ?? "", /© OpenStreetMap contributors/)
  assert.equal(vectorStyleOf(roofs, undefined, { colorBy: "roof" }).colorBy, "roof")
  // Every layer, flat and 3D (the building parts too), carries the filter.
  for (const mode of ["flat", "3d"] as const) {
    const layers = vectorLayerSpecs(roofs, { ...vectorStyleOf(roofs, undefined, { colorBy: "roof" }), mode }, "p")
    assert.ok(layers.some((l) => l["source-layer"] === "building_part") || mode === "flat")
    for (const l of layers) assert.match(JSON.stringify(l.filter), /@geometry_source/, `${mode} ${l.id}`)
    assert.deepEqual(spec.validateStyleMin({ version: 8, sources: { s: vectorSourceSpec(roofs, "https://example.com/a.pmtiles") }, layers: layers.map((l) => ({ ...l, source: "s" })) }).map((e) => e.message), [])
  }
  // On the recorded tile: the filter keeps the OSM footprints, all those
  // with a roof shape among them, and drops the others.
  const keep = spec.featureFilter(roofs.filter, "layers[0].filter")
  const layer = new VectorTile(new Pbf(readFileSync("lib/fixtures/building-tiles/overture-buildings-14-8681-5725.mvt"))).layers.building
  let kept = 0, dropped = 0, keptRoofs = 0
  for (let i = 0; i < layer.length; i++) {
    const properties = layer.feature(i).properties as Record<string, unknown>
    const on = keep.filter({ zoom: 15 }, { type: 3, properties, geometry: [] })
    assert.equal(on, properties["@geometry_source"] === "OpenStreetMap")
    if (on) { kept++; if (properties.roof_shape) keptRoofs++ } else dropped++
  }
  assert.ok(kept > 0, "OSM footprints kept")
  assert.equal(keptRoofs, 44, "every roof shape of the tile is OSM's")
})
