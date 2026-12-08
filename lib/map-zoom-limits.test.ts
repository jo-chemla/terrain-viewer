// node scripts/test-lib.mjs lib/map-zoom-limits.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { mapZoomLimits, MAX_MAP_ZOOM } from "./map-zoom-limits"

const gem15 = { minzoom: 0, maxzoom: 13 }
const lidar = { minzoom: 8, maxzoom: 18 }
const ortho = { minzoom: 10, maxzoom: 20 }

test("no views, or built-in sources only: unlimited", () => {
  assert.deepEqual(mapZoomLimits([]), { minZoom: 0, maxZoom: MAX_MAP_ZOOM })
  assert.deepEqual(mapZoomLimits([{ terrainCounts: true, basemapVisible: true }]), { minZoom: 0, maxZoom: MAX_MAP_ZOOM })
})

test("one library terrain, basemap hidden: its maxzoom plus one", () => {
  assert.deepEqual(mapZoomLimits([{ terrain: gem15, terrainCounts: true, basemapVisible: false }]), { minZoom: 0, maxZoom: 14 })
})

test("a hidden custom basemap never limits", () => {
  assert.equal(mapZoomLimits([{ terrain: gem15, terrainCounts: true, basemap: { minzoom: 0, maxzoom: 10 }, basemapVisible: false }]).maxZoom, 14)
})

test("a visible built-in basemap lifts a coarse terrain", () => {
  assert.equal(mapZoomLimits([{ terrain: gem15, terrainCounts: true, basemapVisible: true }]).maxZoom, MAX_MAP_ZOOM)
})

test("GEM-15 in one view no longer caps the split: the max over views wins", () => {
  const r = mapZoomLimits([
    { terrain: gem15, terrainCounts: true, basemapVisible: false },
    { terrain: lidar, terrainCounts: true, basemapVisible: false },
  ])
  assert.deepEqual(r, { minZoom: 0, maxZoom: 19 })
})

test("terrain and visible basemap both custom: the larger one plus one", () => {
  assert.deepEqual(mapZoomLimits([{ terrain: lidar, terrainCounts: true, basemap: ortho, basemapVisible: true }]), { minZoom: 8, maxZoom: 21 })
})

test("historical mode: terrain ignored, the basemap decides", () => {
  assert.equal(mapZoomLimits([{ terrain: gem15, terrainCounts: false, basemap: ortho, basemapVisible: true }]).maxZoom, 21)
})

test("capped at MAX_MAP_ZOOM; a degenerate range stays valid", () => {
  assert.equal(mapZoomLimits([{ terrain: { minzoom: 0, maxzoom: 24 }, terrainCounts: true, basemapVisible: false }]).maxZoom, MAX_MAP_ZOOM)
  const r = mapZoomLimits([{ terrain: { minzoom: 16, maxzoom: 0 }, terrainCounts: true, basemapVisible: false }])
  assert.ok(r.minZoom <= r.maxZoom)
})
