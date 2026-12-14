// Run with: node scripts/test-lib.mjs lib/tilt-hint.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { tiltHint } from "./tilt-hint.ts"
import { LOAD_PROGRESS_MIN, showsLoadProgress } from "./terra-draw-bulk.ts"

test("2D tilt hint: Terrain mode offers 3D alone", () => {
  const h = tiltHint(false)
  assert.equal(h.label, "Switch to 3D")
  assert.deepEqual(h.updates, { viewMode: "3d" })
})

test("2D tilt hint: Historical mode (held in 2D) offers the Terrain mode and 3D in one action", () => {
  const h = tiltHint(true)
  assert.deepEqual(h.updates, { appMode: "terrain", viewMode: "3d" })
  assert.match(h.label, /Terrain/)
  assert.match(h.title, /Historical/)
})

test("a drawing load shows its progress from 25,000 features (a 32k crater layer does)", () => {
  assert.equal(LOAD_PROGRESS_MIN, 25_000)
  assert.equal(showsLoadProgress(24_999), false)
  assert.equal(showsLoadProgress(25_000), true)
  assert.equal(showsLoadProgress(32_000), true)
})
