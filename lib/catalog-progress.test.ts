// Run with: node scripts/test-lib.mjs lib/catalog-progress.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { aggregateItems, aggregateProgress, footprintLeafItems, formatAggregateProgress, formatItemCount } from "./catalog-progress.ts"

test("nothing loading: no count", () => {
  assert.equal(aggregateProgress([]), null)
  assert.equal(aggregateProgress([{ loading: false, done: 12 }]), null)
  assert.equal(formatAggregateProgress(null), "")
})

test("loading leaves sum done over total; leaves done count as n/n", () => {
  const p = aggregateProgress([{ loading: true, done: 12, total: 40 }, { loading: true, done: 3, total: 45 }, { loading: false, done: 2 }])
  assert.deepEqual(p, { done: 17, total: 87, open: false })
  assert.equal(formatAggregateProgress(p), "17/87")
})

test("a loading leaf with no total yet adds what it has and opens the sum", () => {
  const p = aggregateProgress([{ loading: true, done: 12, total: 40 }, { loading: true, done: 5 }, { loading: true }])
  assert.deepEqual(p, { done: 17, total: 45, open: true })
  assert.equal(formatAggregateProgress(p), "17/45+")
})

test("done never passes total; negative or missing counts read as zero", () => {
  assert.deepEqual(aggregateProgress([{ loading: true, done: 50, total: 40 }, { loading: false, done: -3 }]), { done: 40, total: 40, open: false })
})

test("the item count: the total once done, read over expected while loading", () => {
  assert.equal(aggregateItems([]), null)
  assert.equal(aggregateItems([null, undefined]), null)
  const done = aggregateItems([{ loading: false, done: 12 }, { loading: false, done: 75 }])
  assert.deepEqual(done, { done: 87, total: 87, open: false, loading: false })
  assert.equal(formatItemCount(done), "87")
  const busy = aggregateItems([{ loading: true, done: 12, total: 40 }, { loading: true, done: 3, total: 45 }, { loading: false, done: 2 }])
  assert.equal(formatItemCount(busy), "17/87")
  assert.equal(formatItemCount(null), "")
  // A switched-on leaf with nothing yet still shows "0".
  assert.equal(formatItemCount(aggregateItems([{ loading: false, done: 0 }])), "0")
})

test("footprint leaves count their features; one in flight opens the sum", () => {
  assert.equal(footprintLeafItems(false, true, 5), null)
  // Vector tiles (Mapterhorn): no count, so nothing once loaded.
  assert.equal(footprintLeafItems(true, false), null)
  const c = aggregateItems([footprintLeafItems(true, false, 40), footprintLeafItems(true, true), footprintLeafItems(true, false, 2), footprintLeafItems(false, false, 9)])
  assert.deepEqual(c, { done: 42, total: 42, open: true, loading: true })
  assert.equal(formatItemCount(c), "42/42+")
  assert.equal(formatItemCount(aggregateItems([footprintLeafItems(true, false, 40), footprintLeafItems(true, false, 2)])), "42")
})
