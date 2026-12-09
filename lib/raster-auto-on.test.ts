// node scripts/test-lib.mjs lib/raster-auto-on.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { rasterContentTargets, rasterBasemapOnPatch, withRasterBasemapOn } from "./raster-auto-on"

const grid = { splitStyle: "side-by-side", gridLayout: "2x2", vizSync: false, basemapPerView: true }

test("targets: a picked basemap or an overlay gaining an id, per view", () => {
  assert.deepEqual(rasterContentTargets(grid, { basemapSourceC: "google" }), { views: ["C"], shared: false })
  // none, or the same value, is not turning anything on
  assert.deepEqual(rasterContentTargets({ ...grid, basemapSourceC: "esri" }, { basemapSourceC: "esri", basemapSourceB: "none" }), { views: [], shared: false })
  assert.deepEqual(rasterContentTargets(grid, { overlayBasemapIdsB: ["x"], vectorOverlayIdsD: ["y"] }), { views: ["B", "D"], shared: false })
  // the plain list is view A's with per-view basemaps, every view's without
  assert.deepEqual(rasterContentTargets(grid, { overlayBasemapIds: ["x"] }), { views: ["A"], shared: false })
  // without per-view basemaps the overlay list is every view's; the plain
  // basemap is view A's (B..H read their own suffixed field)
  assert.deepEqual(rasterContentTargets({ ...grid, basemapPerView: false }, { overlayBasemapIds: ["x"] }), { views: [], shared: true })
  assert.deepEqual(rasterContentTargets({ ...grid, basemapPerView: false }, { basemapSource: "bing" }), { views: ["A"], shared: false })
  // removing an overlay turns nothing on
  assert.deepEqual(rasterContentTargets({ ...grid, overlayBasemapIdsB: ["x", "y"] }, { overlayBasemapIdsB: ["x"] }), { views: [], shared: false })
  // basemapSourceA is read only with per-view basemaps; C always reads its own
  assert.deepEqual(rasterContentTargets({ ...grid, basemapPerView: false }, { basemapSourceA: "google" }), { views: [], shared: false })
  assert.deepEqual(rasterContentTargets({ ...grid, basemapPerView: false }, { basemapSourceC: "google" }), { views: ["C"], shared: false })
  assert.deepEqual(rasterContentTargets(grid, { basemapSource: "google" }), { views: [], shared: false })
})

test("patch: on for that view only with per-view modes", () => {
  // off everywhere: on for C alone
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: false }, ["C"]), { showRasterBasemap: true, vizViews: "showRasterBasemap:C" })
  // on for A: C added, other modes kept
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showSlope:B;showRasterBasemap:A" }, ["C"]), { showRasterBasemap: true, vizViews: "showSlope:B;showRasterBasemap:AC" })
  // the last missing view: listed everywhere, the entry goes
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:ABD" }, ["C"]), { showRasterBasemap: true, vizViews: "" })
  // already drawn there: nothing
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true }, ["C"]), {})
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:C" }, ["C"]), {})
  // a view outside the grid: nothing
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, gridLayout: "2x1", showRasterBasemap: false }, ["D"]), {})
})

test("patch: synced modes or no split flip the one switch; shared content only when nothing shows", () => {
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, vizSync: true, showRasterBasemap: false }, ["C"]), { showRasterBasemap: true })
  assert.deepEqual(rasterBasemapOnPatch({ splitStyle: "off", showRasterBasemap: false }, [], true), { showRasterBasemap: true })
  assert.deepEqual(rasterBasemapOnPatch({ splitStyle: "off", showRasterBasemap: true }, ["A"]), {})
  // shared, mode on for B only: B keeps showing it, A stays as the user left it
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:B" }, [], true), {})
  // shared, off everywhere: on everywhere
  assert.deepEqual(rasterBasemapOnPatch({ ...grid, showRasterBasemap: false, vizViews: "showRasterBasemap:B" }, [], true), { showRasterBasemap: true, vizViews: "" })
})

test("withRasterBasemapOn: merges, never turns off, explicit wins", () => {
  assert.deepEqual(withRasterBasemapOn({ ...grid, showRasterBasemap: false }, { overlayBasemapIdsC: ["x"] }), { overlayBasemapIdsC: ["x"], showRasterBasemap: true, vizViews: "showRasterBasemap:C" })
  assert.deepEqual(withRasterBasemapOn({ ...grid, showRasterBasemap: false }, { overlayBasemapIdsC: ["x"], showRasterBasemap: false }), { overlayBasemapIdsC: ["x"], showRasterBasemap: false })
  const off = { overlayBasemapIdsC: [] }
  assert.equal(withRasterBasemapOn({ ...grid, showRasterBasemap: false, overlayBasemapIdsC: ["x"] }, off), off)
})

test("a restyle alone: the selected view, else every view when none shows it", () => {
  const off = { ...grid, showRasterBasemap: false }
  assert.deepEqual(withRasterBasemapOn(off, { overlaysOpacity: 0.5 }, "B"), { overlaysOpacity: 0.5, showRasterBasemap: true, vizViews: "showRasterBasemap:B" })
  assert.deepEqual(withRasterBasemapOn(off, { basemapSourceOpacity: 0.5 }), { basemapSourceOpacity: 0.5, showRasterBasemap: true, vizViews: "" })
  assert.deepEqual(withRasterBasemapOn(off, { overlaysStack: "top" }, null), { overlaysStack: "top", showRasterBasemap: true, vizViews: "" })
  // Phong's albedo, synced modes: the one switch
  assert.deepEqual(withRasterBasemapOn({ ...off, vizSync: true }, { rasterBasemapOpacity: 0.3 }, "C"), { rasterBasemapOpacity: 0.3, showRasterBasemap: true })
  // a selected view outside the grid counts as none
  assert.deepEqual(withRasterBasemapOn({ ...off, gridLayout: "2x1" }, { overlaysOpacity: 0.5 }, "D"), { overlaysOpacity: 0.5, showRasterBasemap: true, vizViews: "" })
  // shown on B already, nothing selected: left alone
  const u = { overlaysOpacity: 0.4 }
  assert.equal(withRasterBasemapOn({ ...grid, showRasterBasemap: true, vizViews: "showRasterBasemap:B" }, u), u)
  // an unrelated write turns nothing on
  const v = { hillshadeOpacity: 0.4 }
  assert.equal(withRasterBasemapOn(off, v, "B"), v)
})
