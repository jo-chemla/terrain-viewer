// node scripts/test-lib.mjs lib/map-click-tools.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { exclusiveClickTools, drawClaimsClicks, anyClickToolActive } from "./map-click-tools"

const off = { elevationPicker: false, sunShadow: false, georef: false, hypsoRange: false }

test("the tool switched on wins, the others go off", () => {
  assert.deepEqual(exclusiveClickTools({ ...off, sunShadow: true }, { ...off, sunShadow: true, elevationPicker: true }), { ...off, elevationPicker: true })
  assert.deepEqual(exclusiveClickTools({ ...off, elevationPicker: true }, { ...off, elevationPicker: true, georef: true }), { ...off, georef: true })
})

test("a range pick switches the Elevation Picker off, and the reverse", () => {
  assert.deepEqual(exclusiveClickTools({ ...off, elevationPicker: true }, { ...off, elevationPicker: true, hypsoRange: true }), { ...off, hypsoRange: true })
  assert.deepEqual(exclusiveClickTools({ ...off, hypsoRange: true }, { ...off, hypsoRange: true, elevationPicker: true }), { ...off, elevationPicker: true })
})

test("switching off, or no change, leaves the state alone", () => {
  const s = { ...off, georef: true }
  assert.equal(exclusiveClickTools(s, s), s)
  assert.deepEqual(exclusiveClickTools(s, off), off)
})

test("drawing tools: Select and drawing modes take clicks, static does not", () => {
  assert.equal(drawClaimsClicks("select"), true)
  assert.equal(drawClaimsClicks("polygon"), true)
  assert.equal(drawClaimsClicks("static"), false)
})

test("any tool active: Select alone is idle", () => {
  assert.equal(anyClickToolActive(off, "select"), false)
  assert.equal(anyClickToolActive(off, "static"), false)
  assert.equal(anyClickToolActive(off, "linestring"), true)
  assert.equal(anyClickToolActive({ sunShadow: true }, "static"), true)
})
