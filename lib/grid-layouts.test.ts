// Run with: node scripts/test-lib.mjs lib/grid-layouts.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import {
  BLEND_MODES, BLEND_MODE_GROUPS, SIDE_COLORS, canvasBlendOp, complementColor, compositeSteps, compositeTint,
  compositeUsesEdges, edgeFilterPrimitives, effectiveSideColor, sharedBasemapForViewA, splitBlendCss, timelineViews, tintedCompositeOn, visibleViews,
} from "./grid-layouts.ts"

test("a link that names basemapSource alone gets it on view A", () => {
  const q = (s: string) => new URLSearchParams(s)
  // The Manhattan poster's link: it came out on Esri, view A's default.
  assert.equal(sharedBasemapForViewA(q("lat=40.78&lng=-73.97&showRasterBasemap=true&basemapSource=osm")), "osm")
  assert.equal(sharedBasemapForViewA(q("basemapSource=https%3A%2F%2Fhost%2F%7Bz%7D%2F%7Bx%7D%2F%7By%7D.png")), "https://host/{z}/{x}/{y}.png")
  // The link says itself what view A draws.
  assert.equal(sharedBasemapForViewA(q("basemapSource=osm&basemapSourceA=google")), null)
  assert.equal(sharedBasemapForViewA(q("basemapSource=osm&basemapPerView=false")), null)
  assert.equal(sharedBasemapForViewA(q("basemapSource=osm&basemapPerView=true")), null)
  // Nothing named, or named empty.
  assert.equal(sharedBasemapForViewA(q("lat=1")), null)
  assert.equal(sharedBasemapForViewA(q("basemapSource=")), null)
  // What the page adds on load: basemapUrl's embedded source, a project's state.
  assert.equal(sharedBasemapForViewA(q("basemapUrl=x"), { basemapSource: "__embed_basemap__" }), "__embed_basemap__")
  assert.equal(sharedBasemapForViewA(q(""), { basemapSource: "bing", basemapSourceA: "historical" }), null)
  assert.equal(sharedBasemapForViewA(q(""), { basemapSource: "bing", basemapPerView: false }), null)
  // The link's own basemap wins over a default the page adds for view A (the historical host's).
  assert.equal(sharedBasemapForViewA(q("basemapSource=osm"), { basemapSourceA: "historical" }), "osm")
})

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

test("the four composites are valid blend modes, listed under Composite", () => {
  const composites = BLEND_MODE_GROUPS.find((g) => g.label === "Composite")!.items.map((i) => i.value)
  assert.deepEqual(composites, ["red-cyan", "red-cyan-dark", "ratio", "edges"])
  for (const mode of composites) assert.ok((BLEND_MODES as readonly string[]).includes(mode))
})

test("each composite's CSS mode, and its canvas name", () => {
  assert.equal(splitBlendCss("red-cyan"), "screen")
  assert.equal(splitBlendCss("ratio"), "color-burn")
  assert.equal(splitBlendCss("edges"), "difference")
  assert.equal(splitBlendCss("multiply"), "multiply")
  assert.equal(canvasBlendOp("normal"), "source-over")
  assert.equal(canvasBlendOp("plus-lighter"), "lighter")
  assert.equal(canvasBlendOp("color-burn"), "color-burn")
})

test("the two tints sum to white whatever A's color is", () => {
  for (const a of ["#0fbdbd", "#a855f7", "#f59e0b", "#123456"]) {
    const ta = channels(compositeTint("red-cyan", "A", a)!), tb = channels(compositeTint("red-cyan", "B", a)!)
    assert.deepEqual(ta.map((c, i) => c + tb[i]), [255, 255, 255])
  }
  // A grey A has no hue: neither view is tinted.
  assert.equal(compositeTint("red-cyan", "B", "#777777"), "#ffffff")
  assert.equal(compositeTint("ratio", "A", "#0fbdbd"), null)
})

test("B's effective color is the complement of A's only under a tinted composite", () => {
  assert.equal(complementColor("#0fbdbd"), "#bd0f0f")
  const overrides = { A: "#a855f7", B: "#22c55e" }
  assert.equal(effectiveSideColor("B", overrides, false), "#22c55e")
  assert.equal(effectiveSideColor("B", overrides, true), "#a4f755")
  assert.equal(effectiveSideColor("A", overrides, true), "#a855f7")
  assert.equal(effectiveSideColor("B", {}, true), complementColor(SIDE_COLORS.A))
  const on = { splitStyle: "overlay", splitBlendModeEnabled: true, splitBlendMode: "red-cyan-dark" }
  assert.equal(tintedCompositeOn(on), true)
  assert.equal(tintedCompositeOn({ ...on, splitBlendMode: "ratio" }), false)
  assert.equal(tintedCompositeOn({ ...on, splitBlendModeEnabled: false }), false)
  assert.equal(tintedCompositeOn({ ...on, splitStyle: "side-by-side" }), false)
})

test("the ratio's fills give 1 - A / (2 B) under color-burn", () => {
  const apply = (v: number, steps: { color: string; blend: string }[]) => steps.reduce((x, s) => {
    const c = channels(s.color)[0] / 255
    return s.blend === "multiply" ? x * c : s.blend === "difference" ? Math.abs(x - c) : x // saturation keeps a grey
  }, v)
  const burn = (backdrop: number, source: number) => 1 - Math.min(1, (1 - backdrop) / source)
  for (const [a, b] of [[0.4, 0.4], [0.3, 0.6], [0.6, 0.4]]) {
    const got = burn(apply(a, compositeSteps("ratio", "A", "#0fbdbd")!), apply(b, compositeSteps("ratio", "B", "#0fbdbd")!))
    assert.ok(Math.abs(got - (1 - a / (2 * b))) < 0.005, `${a}, ${b}: ${got}`)
  }
})

test("steps: none outside a composite, none for a third view, no fills for the edges", () => {
  assert.equal(compositeSteps("difference", "A", "#0fbdbd"), null)
  assert.equal(compositeSteps("red-cyan", "C", "#0fbdbd"), null)
  assert.deepEqual(compositeSteps("edges", "B", "#0fbdbd"), [])
  assert.equal(compositeUsesEdges("edges"), true)
  assert.equal(compositeSteps("red-cyan-dark", "A", "#0fbdbd")![0].blend, "difference")
})

test("the edge filter's radii follow the pixel ratio", () => {
  assert.match(edgeFilterPrimitives(1), /stdDeviation="1.2"/)
  assert.match(edgeFilterPrimitives(2), /stdDeviation="2.4"/)
  assert.match(edgeFilterPrimitives(2), /stdDeviation="6"/)
  assert.match(edgeFilterPrimitives(), /result="edges"\/>$/)
})

test("visibleViews: exactly the views the layout shows", () => {
  assert.deepEqual(visibleViews({ splitStyle: "off", gridLayout: "3x2" }), ["A"])
  assert.deepEqual(visibleViews({ gridLayout: "2x2" }), ["A"])
  // The overlay split compares A and B whatever gridLayout holds.
  assert.deepEqual(visibleViews({ splitStyle: "overlay", gridLayout: "4x2" }), ["A", "B"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "2x1" }), ["A", "B"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "1x2" }), ["A", "B"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "3x1" }), ["A", "B", "C"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "2x2" }), ["A", "B", "C", "D"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "3x2" }), ["A", "B", "C", "D", "E", "F"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "4x2" }), ["A", "B", "C", "D", "E", "F", "G", "H"])
  assert.deepEqual(visibleViews({ splitStyle: "side-by-side", gridLayout: "bogus" }), ["A", "B"])
})

test("timelineViews: the visible views with per-view basemaps, else A alone", () => {
  assert.deepEqual(timelineViews({ splitStyle: "side-by-side", gridLayout: "3x2", basemapPerView: true }), ["A", "B", "C", "D", "E", "F"])
  assert.deepEqual(timelineViews({ splitStyle: "overlay", gridLayout: "3x2", basemapPerView: true }), ["A", "B"])
  assert.deepEqual(timelineViews({ splitStyle: "off", gridLayout: "3x2", basemapPerView: true }), ["A"])
  // Shared basemap and overlays: every view draws A's, one handle and pill.
  assert.deepEqual(timelineViews({ splitStyle: "side-by-side", gridLayout: "2x2", basemapPerView: false }), ["A"])
})
