// node scripts/test-lib.mjs lib/layer-blend.test.ts   (offline)
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  LAYER_BLEND_SUPPORT, blendLabel, layerBlendModesByVersion, parseLayerBlendModes, rasterBlendModes, usableBlend, vectorBlendModes, withLayerBlend,
  type LayerBlendSupport,
} from "./layer-blend"
import { findVectorSource, vectorLayerSpecs, vectorStyleOf } from "./vector-sources"

const fromRoot = createRequire(join(process.cwd(), "package.json"))
const pkgPath = fromRoot.resolve("maplibre-gl/package.json")
const version = (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version
const bundle = readFileSync(join(dirname(pkgPath), "dist/maplibre-gl-dev.mjs"), "utf8")
const { validateStyleMin } = createRequire(pkgPath)("@maplibre/maplibre-gl-style-spec") as { validateStyleMin: (style: unknown) => { message: string }[] }

const SEVEN = ["normal", "multiply", "screen", "overlay", "color", "luminosity", "plus-lighter"]
const support: LayerBlendSupport = { fill: SEVEN, line: SEVEN, raster: SEVEN }

test("outside a Vite build nothing is offered and nothing is set", () => {
  assert.deepEqual(LAYER_BLEND_SUPPORT, { fill: [], line: [], raster: [] })
  assert.deepEqual(vectorBlendModes(), [])
  assert.equal(usableBlend("raster", "multiply"), undefined)
})

test("the installed maplibre-gl's bundle gives its modes, and they agree with its version", () => {
  const parsed = parseLayerBlendModes(bundle)
  const byVersion = layerBlendModesByVersion(version)
  for (const kind of ["fill", "line", "raster"] as const) {
    // A later release may list more than the first seven, never fewer.
    for (const mode of byVersion[kind]) assert.ok(parsed[kind].includes(mode), `${kind}: ${mode} (maplibre-gl ${version})`)
    assert.equal(parsed[kind].length > 0, byVersion[kind].length > 0, `${kind} on ${version}`)
    assert.equal(new Set(parsed[kind]).size, parsed[kind].length)
  }
})

test("the parser reads an enum of any length and ignores what is not there", () => {
  const text = `"fill-layer-blend": { "type": "enum", "values": { "normal": {}, "difference": { "doc": "x" }, "hue": {} }, "default": "normal" },
    'line-layer-blend': {type: "enum", values: {normal: {}, multiply: {}}}`
  assert.deepEqual(parseLayerBlendModes(text), { fill: ["normal", "difference", "hue"], line: ["normal", "multiply"], raster: [] })
  assert.deepEqual(parseLayerBlendModes("no spec here"), { fill: [], line: [], raster: [] })
})

test("the version fallback starts at 6.18", () => {
  assert.deepEqual(layerBlendModesByVersion("6.13.0").raster, [])
  assert.deepEqual(layerBlendModesByVersion("6.18.0").raster, SEVEN)
  assert.deepEqual(layerBlendModesByVersion("7.0.0").fill, SEVEN)
  assert.deepEqual(layerBlendModesByVersion("garbage").fill, [])
})

test("menus follow the CSS order, new modes after the known ones; labels", () => {
  assert.deepEqual(rasterBlendModes({ fill: [], line: [], raster: ["plus-lighter", "difference", "normal", "zz-new", "multiply"] }), ["normal", "multiply", "difference", "plus-lighter", "zz-new"])
  assert.deepEqual(vectorBlendModes({ fill: ["normal", "multiply", "hue"], line: ["normal", "multiply"], raster: [] }), ["normal", "multiply"])
  assert.equal(blendLabel("plus-lighter"), "Plus lighter")
})

test("a mode goes on fills and lines only, and an unknown one nowhere", () => {
  const overture = findVectorSource("overture-buildings")!
  const flat = vectorLayerSpecs(overture, vectorStyleOf(overture, { mode: "flat" }), "t")
  const blended = withLayerBlend(flat, "multiply", support)
  assert.equal(blended.find((l) => l.type === "fill")!.paint["fill-layer-blend"], "multiply")
  assert.equal(blended.find((l) => l.type === "line")!.paint["line-layer-blend"], "multiply")
  assert.equal(withLayerBlend(flat, "normal", support), flat)
  assert.equal(withLayerBlend(flat, undefined, support), flat)
  for (const l of withLayerBlend(flat, "difference", support)) assert.ok(!Object.keys(l.paint).some((k) => k.endsWith("-layer-blend")), l.id)
  const circles = withLayerBlend([{ type: "circle", paint: { "circle-radius": 2 } }, { type: "fill-extrusion", paint: {} }], "multiply", support)
  assert.deepEqual(circles, [{ type: "circle", paint: { "circle-radius": 2 } }, { type: "fill-extrusion", paint: {} }])
})

test("the style's blend reaches the layer specs through vectorLayerSpecs: flat only, validated by MapLibre's spec", () => {
  const overture = findVectorSource("overture-buildings")!
  // Without a Vite build no mode is known, so the style's blend is dropped.
  const plain = vectorLayerSpecs(overture, vectorStyleOf(overture, { mode: "flat", blend: "multiply" }), "t")
  assert.ok(!plain.some((l) => Object.keys(l.paint).some((k) => k.endsWith("-layer-blend"))))
  // What a build of this maplibre-gl sets is valid for its own style spec.
  const modes = parseLayerBlendModes(bundle)
  for (const mode of modes.fill.filter((m) => modes.line.includes(m))) {
    const layers = withLayerBlend(plain, mode, modes).map((l) => ({ ...l, source: "s" }))
    const errors = validateStyleMin({ version: 8, sources: { s: { type: "vector", tiles: ["https://example.com/{z}/{x}/{y}.pbf"] } }, layers })
    assert.deepEqual(errors.map((e) => e.message), [], mode)
  }
})
