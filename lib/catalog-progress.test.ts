// Run with: node scripts/test-lib.mjs lib/catalog-progress.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { aggregateProgress, footprintLeafProgress, formatAggregateProgress } from "./catalog-progress.ts"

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

test("footprint groups count sources: in over switched on, while one loads", () => {
  assert.equal(footprintLeafProgress(false, true), null)
  const leaves = [footprintLeafProgress(true, false), footprintLeafProgress(true, true), footprintLeafProgress(true, false), footprintLeafProgress(false, false)]
  const p = aggregateProgress(leaves.filter((l) => l !== null))
  assert.deepEqual(p, { done: 2, total: 3, open: false })
  assert.equal(formatAggregateProgress(p), "2/3")
  // All in: the spinner and the count go.
  assert.equal(aggregateProgress([footprintLeafProgress(true, false)!]), null)
})
