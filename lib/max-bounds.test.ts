// Run with: node scripts/test-lib.mjs lib/max-bounds.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { autoFence, keepViewInside, keepZoomAllowed, unionFence, viewBox, type FenceLayer, type LngLatBoundsTuple } from "./max-bounds.ts"
import { mapZoomLimits } from "./map-zoom-limits.ts"
import { viewDrawsTerrain } from "./viz-views.ts"
import { probeTitiler } from "./titiler-health.ts"

const IRELAND_INFOMAR: LngLatBoundsTuple = [-16, 50.5, -5.4, 56]
const PLATEAU_TOKYO: LngLatBoundsTuple = [139.563034, 35.532655, 139.917543, 35.817424]
// The two SkySat captures of the Historic Cairo side by side (about 5 km).
const CAIRO_2018: LngLatBoundsTuple = [31.23, 30.02, 31.28, 30.07]
const CAIRO_2026: LngLatBoundsTuple = [31.235, 30.025, 31.29, 30.06]
const t = (footprint: FenceLayer["footprint"]): FenceLayer => ({ role: "terrain", footprint })
const r = (footprint: FenceLayer["footprint"]): FenceLayer => ({ role: "basemap", footprint })
const o = (footprint: FenceLayer["footprint"]): FenceLayer => ({ role: "overlay", footprint })

test("union: nothing shown, or anything worldwide shown, is no fence", () => {
  assert.equal(unionFence([]), null)
  assert.equal(autoFence("union", []), null)
  assert.equal(unionFence([IRELAND_INFOMAR, "world"]), null)
})

test("the stuck case: two Cairo COGs on Mapterhorn hillshade fence nothing", () => {
  // Mapterhorn is drawn (hillshade) in both views: worldwide.
  assert.equal(autoFence("union", [t("world"), r(CAIRO_2018), t("world"), r(CAIRO_2026)]), null)
  // Terrain not drawn: the two images alone, unioned (never their overlap).
  assert.deepEqual(autoFence("union", [r(CAIRO_2018), r(CAIRO_2026)]), [31.23, 30.02, 31.29, 30.07])
  // A worldwide drawing layer (Natural Earth lakes) lifts it.
  assert.equal(autoFence("union", [r(CAIRO_2018), r(CAIRO_2026), o([-180, -85, 180, 85]), o("world")]), null)
})

test("INFOMAR terrain plus the PLATEAU overlay: the fence takes in both", () => {
  const fence = autoFence("union", [t(IRELAND_INFOMAR), o(PLATEAU_TOKYO)])!
  assert.deepEqual(fence, [-16, 35.532655, 139.917543, 56])
  // Terrain mode: same, the overlay widens the terrain's fence.
  assert.deepEqual(autoFence("terrain", [t(IRELAND_INFOMAR), o(PLATEAU_TOKYO)]), fence)
  // A shown built-in basemap is worldwide: no fence in union mode...
  assert.equal(autoFence("union", [t(IRELAND_INFOMAR), r("world"), o(PLATEAU_TOKYO)]), null)
  // ...but terrain mode looks at the terrain (and overlays) only.
  assert.deepEqual(autoFence("terrain", [t(IRELAND_INFOMAR), r("world"), o(PLATEAU_TOKYO)]), fence)
})

test("terrain / raster modes: an overlay never creates a fence on its own", () => {
  assert.equal(autoFence("terrain", [o(PLATEAU_TOKYO)]), null)
  assert.equal(autoFence("raster", [t(IRELAND_INFOMAR), o(PLATEAU_TOKYO)]), null)
  assert.deepEqual(autoFence("raster", [r(CAIRO_2018)]), CAIRO_2018)
  assert.equal(autoFence("terrain", [t("world"), o(PLATEAU_TOKYO)]), null)
  assert.equal(autoFence("terrain", [t(IRELAND_INFOMAR), o("world")]), null)
})

test("split views are unioned, never intersected", () => {
  const a: LngLatBoundsTuple = [0, 0, 10, 10], b: LngLatBoundsTuple = [5, 5, 15, 15]
  assert.deepEqual(autoFence("union", [t(a), t(b)]), [0, 0, 15, 15])
})

test("viewBox: a top-down view's box around its center", () => {
  const b = viewBox([0, 0], 0, 512, 512)
  assert.ok(Math.abs(b[0] + 180) < 1e-9 && Math.abs(b[2] - 180) < 1e-9)
  assert.ok(Math.abs(b[3] - 85.0511) < 1e-3 && Math.abs(b[1] + 85.0511) < 1e-3)
  const cairo = viewBox([31.261, 30.0428], 8.61, 1000, 800)
  assert.ok(cairo[0] < 31.261 && cairo[2] > 31.261 && cairo[1] < 30.0428 && cairo[3] > 30.0428)
  assert.ok(cairo[2] - cairo[0] > 1.6 && cairo[2] - cairo[0] < 2)
})

test("keepViewInside: a camera inside keeps the exact fence; outside, the fence widens instead of snapping", () => {
  const inside = viewBox([-8, 53], 8, 800, 600)
  assert.deepEqual(keepViewInside(IRELAND_INFOMAR, inside), IRELAND_INFOMAR)
  // Looking at Tokyo when an Irish-only fence arrives: widened to take Tokyo in.
  const tokyo = viewBox([139.7, 35.68], 10, 800, 600)
  const w = keepViewInside(IRELAND_INFOMAR, tokyo)!
  assert.ok(w[0] <= IRELAND_INFOMAR[0] && w[2] >= tokyo[2] && w[1] <= tokyo[1] && w[3] >= IRELAND_INFOMAR[3])
  // Zoomed out over Europe, past what the Irish fence allows: widened too.
  const europe = viewBox([-8, 53], 3, 1200, 800)
  const z = keepViewInside(IRELAND_INFOMAR, europe)!
  assert.ok(z[2] - z[0] >= europe[2] - europe[0] - 1e-9)
  assert.equal(keepViewInside(null, tokyo), null)
  assert.deepEqual(keepViewInside(IRELAND_INFOMAR, null), IRELAND_INFOMAR)
})

test("keepZoomAllowed: the lowest zoom follows a camera already below it", () => {
  assert.equal(keepZoomAllowed(8, 12), 8)
  assert.equal(keepZoomAllowed(8, 5.5), 5.5)
  assert.equal(keepZoomAllowed(0, 3), 0)
  assert.equal(keepZoomAllowed(8, undefined), 8)
})

test("min zoom: the minimum over what is shown, overlays included, never the maximum", () => {
  const infomar = { minzoom: 8, maxzoom: 16 }
  const cog = { minzoom: 12, maxzoom: 19 }
  // INFOMAR alone: its own minzoom.
  assert.equal(mapZoomLimits([{ terrain: infomar, terrainCounts: true, basemapVisible: false }]).minZoom, 8)
  // ...plus the PLATEAU overlay (minzoom 0): zoom 0.
  assert.equal(mapZoomLimits([{ terrain: infomar, terrainCounts: true, basemapVisible: false }], [0]).minZoom, 0)
  // Two COGs at z12 over Mapterhorn hillshade: Mapterhorn (built-in) is 0.
  assert.equal(mapZoomLimits([
    { terrainCounts: true, terrainVisible: true, basemap: cog, basemapVisible: true },
    { terrainCounts: true, terrainVisible: true, basemap: cog, basemapVisible: true },
  ]).minZoom, 0)
  // Terrain not drawn: the COGs decide, and the terrain still counts for the highest zoom.
  const hidden = mapZoomLimits([{ terrain: infomar, terrainCounts: true, terrainVisible: false, basemap: cog, basemapVisible: true }])
  assert.equal(hidden.minZoom, 12)
  assert.equal(hidden.maxZoom, 20)
  // A hidden basemap never raises it.
  assert.equal(mapZoomLimits([{ terrainCounts: true, terrainVisible: true, basemap: cog, basemapVisible: false }]).minZoom, 0)
})

test("viewDrawsTerrain: 3D always, 2D only with a terrain mode, historical never", () => {
  assert.equal(viewDrawsTerrain({ viewMode: "3d" }, "A", ""), true)
  assert.equal(viewDrawsTerrain({ viewMode: "2d", showHillshade: true }, "A", ""), true)
  assert.equal(viewDrawsTerrain({ viewMode: "2d", showHillshade: false, showRasterBasemap: true }, "A", ""), false)
  assert.equal(viewDrawsTerrain({ viewMode: "2d", showTerrainAnalysis: false, showSlope: true }, "A", ""), false)
  assert.equal(viewDrawsTerrain({ viewMode: "2d", showTerrainAnalysis: true, showSlope: true }, "A", ""), true)
  assert.equal(viewDrawsTerrain({ viewMode: "2d", showHillshade: true }, "B", "showHillshade:A"), false)
  assert.equal(viewDrawsTerrain({ viewMode: "3d", appMode: "historical" }, "A", ""), false)
})

// ── The reprojection probe (lib/titiler-health.ts) ──────────────────────────
type Init = RequestInit | undefined
const fakeFetch = (answer: (url: string, init: Init) => Response | Error) => {
  const asked: { url: string; mode?: string }[] = []
  const f = (async (url: string, init?: RequestInit) => {
    asked.push({ url, mode: init?.mode })
    const a = answer(url, init)
    if (a instanceof Error) throw a
    return a
  }) as unknown as typeof fetch
  return { f, asked }
}

test("titiler probe: healthy with the origin cache key, no false alarm on a cached copy without CORS", async () => {
  const ok = fakeFetch(() => new Response("{}", { status: 200 }))
  assert.equal(await probeTitiler("https://titiler.xyz", ok.f), true)
  assert.match(ok.asked[0].url, /^https:\/\/titiler\.xyz\/healthz\?_origin=/)
  // CloudFront's copy without Access-Control-Allow-Origin: the CORS request
  // throws, the no-cors one gets an opaque answer: reachable.
  const cors = fakeFetch((_u, init) => (init?.mode === "no-cors" ? new Response(null, { status: 200 }) : new TypeError("Failed to fetch")))
  assert.equal(await probeTitiler("https://titiler.xyz", cors.f), true)
  assert.deepEqual(cors.asked.map((a) => a.mode), [undefined, "no-cors"])
})

test("titiler probe: a host that does not answer, or answers an error, is unreachable", async () => {
  const down = fakeFetch(() => new TypeError("Failed to fetch"))
  assert.equal(await probeTitiler("https://nowhere.example", down.f), false)
  const broken = fakeFetch(() => new Response("bad gateway", { status: 502 }))
  assert.equal(await probeTitiler("https://titiler.example", broken.f), false)
  const wrong = fakeFetch(() => new Response("not found", { status: 404 }))
  assert.equal(await probeTitiler("https://example.com/not-titiler", wrong.f), false)
})

test("stated bounds: a source without bounds in its entry is worldwide", async () => {
  const { statedFootprint } = await import("./max-bounds.ts")
  assert.equal(statedFootprint(undefined), "world")
  assert.equal(statedFootprint({ id: "google" }), "world")
  assert.deepEqual(statedFootprint({ id: "x", bounds: CAIRO_2018 }), CAIRO_2018)
})

test("intersection: the overlap of each view's layers, worldwide layers drop out", () => {
  const A = (l: FenceLayer): FenceLayer => ({ ...l, view: "A" })
  const B = (l: FenceLayer): FenceLayer => ({ ...l, view: "B" })
  // A COG over Mapterhorn: fenced to the COG (union mode leaves it free).
  assert.equal(autoFence("union", [A(t("world")), A(r(CAIRO_2018))]), null)
  assert.deepEqual(autoFence("intersection", [A(t("world")), A(r(CAIRO_2018))]), CAIRO_2018)
  // Two overlapping layers in one view: their overlap.
  assert.deepEqual(autoFence("intersection", [A(t([0, 0, 10, 10])), A(r([5, 5, 15, 15]))]), [5, 5, 10, 10])
  // Everything worldwide: no fence.
  assert.equal(autoFence("intersection", [A(t("world")), A(r("world"))]), null)
  assert.equal(autoFence("intersection", []), null)
})

test("intersection: views are unioned, never intersected (the Cairo side by side)", () => {
  const fence = autoFence("intersection", [
    { ...t("world"), view: "A" }, { ...r(CAIRO_2018), view: "A" },
    { ...t("world"), view: "B" }, { ...r(CAIRO_2026), view: "B" },
  ])
  assert.deepEqual(fence, [31.23, 30.02, 31.29, 30.07])
  // A view showing only worldwide layers frees the map.
  assert.equal(autoFence("intersection", [{ ...r(CAIRO_2018), view: "A" }, { ...r("world"), view: "B" }]), null)
})

test("intersection: disjoint layers fall back to their union, never an empty fence", () => {
  assert.deepEqual(autoFence("intersection", [{ ...t(IRELAND_INFOMAR), view: "A" }, { ...o(PLATEAU_TOKYO), view: "A" }]),
    [-16, 35.532655, 139.917543, 56])
  // ...and a worldwide layer among disjoint ones: the union is the world.
  assert.equal(autoFence("intersection", [
    { ...t("world"), view: "A" }, { ...r(IRELAND_INFOMAR), view: "A" }, { ...o(PLATEAU_TOKYO), view: "A" },
  ]), null)
  // A layer without a view (the drawings) belongs to every view.
  assert.deepEqual(autoFence("intersection", [{ ...r([0, 0, 10, 10]), view: "A" }, { ...r([2, 2, 12, 12]), view: "B" }, o([4, 4, 20, 20])]),
    [4, 4, 12, 12])
  // Never traps: a camera outside the intersection widens it.
  const fence = autoFence("intersection", [{ ...r(CAIRO_2018), view: "A" }])!
  assert.deepEqual(keepViewInside(fence, [0, 0, 1, 1]), [0, 0, 31.28, 30.07])
})
