// Run with: node scripts/test-lib.mjs lib/coverage-visible-link.test.ts
// A link with coverage overlays and the master switch off: nothing is drawn
// on arrival, whatever order the mirrors run in; a user's tick shows it.
import test from "node:test"
import assert from "node:assert/strict"

// Before any app module: the atom reads the address bar as it is created.
;(globalThis as { window?: unknown }).window = { location: { search: "?coverageOverlays=mapterhorn&coverageVisible=false&timelineCatalogs=cat-planet-heritage" } }

test("the link's false holds from the first read, through the overlays' mirror, until a user tick", async () => {
  const { createStore } = await import("jotai")
  const { coverageVisibleAtom } = await import("./settings-atoms")
  const { coverageOverlaysAtom, tickCoverageOverlaysAtom, coverageGainsIds } = await import("./coverage-overlays")
  const store = createStore()
  // First render: before any effect has run.
  assert.equal(store.get(coverageVisibleAtom), false)
  assert.deepEqual(store.get(coverageOverlaysAtom), [])
  // The URL's overlays mirrored in (TerrainControlPanel's useTwoWayListSync):
  // a gain, but not the user's, so the switch stays off.
  assert.equal(coverageGainsIds([], ["mapterhorn"]), true)
  store.set(coverageOverlaysAtom, ["mapterhorn"])
  assert.equal(store.get(coverageVisibleAtom), false)
  // Unticking, or a tick that changes nothing, leaves it off too.
  store.set(tickCoverageOverlaysAtom, (prev) => [...prev])
  assert.equal(store.get(coverageVisibleAtom), false)
  // The user ticks another source.
  store.set(tickCoverageOverlaysAtom, (prev) => [...prev, "esri3d"])
  assert.equal(store.get(coverageVisibleAtom), true)
})

test("the URL field reads as nuqs reads it: on when absent", async () => {
  const { coverageVisibleFromSearch } = await import("./settings-atoms")
  assert.equal(coverageVisibleFromSearch(""), true)
  assert.equal(coverageVisibleFromSearch("?coverageOverlays=mapterhorn"), true)
  assert.equal(coverageVisibleFromSearch("?coverageVisible=true"), true)
  assert.equal(coverageVisibleFromSearch("?coverageVisible=false"), false)
})
