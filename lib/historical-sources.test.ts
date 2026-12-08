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

test("an old-maps catalog on shows the timeline; other catalogs and footprint rows do not", async () => {
  const { oldMapTimelineOn, OLD_MAP_DATED_COUNTERPART } = await import("./timeline-catalogs")
  assert.equal(oldMapTimelineOn(["cat-rumsey"]), true)
  assert.equal(oldMapTimelineOn(["cat-oam", "cat-corona"]), true)
  assert.equal(oldMapTimelineOn(["cat-oam"]), false)
  // Old Maps Online is listed but cannot be queried from a browser.
  assert.equal(oldMapTimelineOn(["cat-oldmapsonline"]), false)
  assert.equal(oldMapTimelineOn(["allmapsAll"]), false)
  assert.equal(oldMapTimelineOn(undefined), false)
  // The footprint rows bring their dated catalogs, which do show it.
  assert.equal(oldMapTimelineOn(Object.values(OLD_MAP_DATED_COUNTERPART)), true)
})
