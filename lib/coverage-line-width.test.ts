// node scripts/test-lib.mjs lib/coverage-line-width.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { createStore } from "jotai"
import { clampCoverageLineWidth, coverageLineWidthAtom, COVERAGE_LINE_WIDTH_DEFAULT, COVERAGE_LINE_WIDTH_MAX } from "./settings-atoms"

test("coverage outline width: 5 px at most, a stored wider value clamped", () => {
  assert.equal(COVERAGE_LINE_WIDTH_MAX, 5)
  assert.equal(clampCoverageLineWidth(10), 5)
  assert.equal(clampCoverageLineWidth(2.5), 2.5)
  assert.equal(clampCoverageLineWidth(0.1), 0.5)
  assert.equal(clampCoverageLineWidth("x"), COVERAGE_LINE_WIDTH_DEFAULT)
  assert.equal(clampCoverageLineWidth(NaN), COVERAGE_LINE_WIDTH_DEFAULT)
  const store = createStore()
  assert.equal(store.get(coverageLineWidthAtom), COVERAGE_LINE_WIDTH_DEFAULT)
  store.set(coverageLineWidthAtom, 12)
  assert.equal(store.get(coverageLineWidthAtom), 5)
})
