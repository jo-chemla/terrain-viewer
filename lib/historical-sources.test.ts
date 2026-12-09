// Run with: node scripts/test-lib.mjs lib/historical-sources.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { timelineSourceListFor, timelineSourceOn, timelineSourceOnIn } from "./historical-sources.ts"

test("an unset or empty list means every source on; ['none'] means none", () => {
  assert.equal(timelineSourceOnIn(undefined, "wayback"), true)
  assert.equal(timelineSourceOn({}, "wayback", ["A"], false), true)
  assert.equal(timelineSourceOn({ timelineSources: [] }, "wayback", ["A"], false), true)
  assert.equal(timelineSourceOn({ timelineSources: ["none"] }, "wayback", ["A"], false), false)
})

test("Wayback off in the shared pills is off, whatever stale per-view lists say", () => {
  // The bug: a timelineSourcesA left from an unsynced session kept Wayback
  // wanted (its release walk running) after the shared pill went off.
  const state = { timelineSources: ["hls", "bing"], timelineSourcesA: ["wayback"], timelineSourcesB: ["wayback"] }
  assert.equal(timelineSourceOn(state, "wayback", ["A", "B"], false), false)
  assert.equal(timelineSourceOn(state, "hls", ["A", "B"], false), true)
  assert.deepEqual(timelineSourceListFor(state, "B", false), ["hls", "bing"])
})

test("unsynced views read their own list, unset meaning the defaults", () => {
  const state = { timelineSources: ["wayback"], timelineSourcesA: ["hls"], timelineSourcesB: ["bing"] }
  assert.equal(timelineSourceOn(state, "wayback", ["A", "B"], true), false)
  assert.equal(timelineSourceOn(state, "bing", ["A", "B"], true), true)
  // C has no list of its own: every source, Wayback included.
  assert.equal(timelineSourceOn(state, "wayback", ["A", "C"], true), true)
})

test("any item of Basemaps · Historical on keeps the timeline; switching one group off leaves it while another is on", async () => {
  const { historicalTimelineGroupOn, OLD_MAP_DATED_COUNTERPART, stacCatalogId } = await import("./timeline-catalogs")
  // A dated catalog of any root: old maps, post-crisis open data, national archives, community indexes.
  assert.equal(historicalTimelineGroupOn(["cat-rumsey"]), true)
  assert.equal(historicalTimelineGroupOn(["cat-oam"]), true)
  assert.equal(historicalTimelineGroupOn(["cat-ign"]), true)
  assert.equal(historicalTimelineGroupOn(["eli"]), true)
  // The bug: the Old maps groups switched off, OAM still on, hid the timeline.
  assert.equal(historicalTimelineGroupOn(["cat-oam", "cat-agol"]), true)
  // A STAC catalog of My STAC catalogs, from its id alone.
  assert.equal(historicalTimelineGroupOn([stacCatalogId({ endpoint: "https://example.org/stac", kind: "api" })]), true)
  // A footprint row (Allmaps, Rumsey, QMS) among the coverage overlays.
  assert.equal(historicalTimelineGroupOn([], ["allmapsAll"]), true)
  assert.equal(historicalTimelineGroupOn(undefined, ["qmsAll"]), true)
  // Old Maps Online is listed but cannot be queried from a browser; unknown ids and other coverage leaves do not count.
  assert.equal(historicalTimelineGroupOn(["cat-oldmapsonline"]), false)
  assert.equal(historicalTimelineGroupOn(["nope"], ["mapterhorn"]), false)
  assert.equal(historicalTimelineGroupOn(["cat-stac-%%%"]), false)
  // Everything off: no timeline from this group.
  assert.equal(historicalTimelineGroupOn([], []), false)
  assert.equal(historicalTimelineGroupOn(undefined), false)
  assert.equal(historicalTimelineGroupOn(Object.values(OLD_MAP_DATED_COUNTERPART)), true)
})
