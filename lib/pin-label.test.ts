// node scripts/test-lib.mjs lib/pin-label.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { pinElevationText, pinLabelSide } from "./pin-label.ts"

test("the panel's figure: metres, one decimal, signed against the local mean", () => {
  assert.equal(pinElevationText({ elevation: 403.27 }, false), "403.3 m")
  assert.equal(pinElevationText({ elevation: 2.44 }, true), "+2.4 m")
  assert.equal(pinElevationText({ elevation: -2.44 }, true), "-2.4 m")
  assert.equal(pinElevationText({ elevation: null }, false), "…")
  assert.equal(pinElevationText({ elevation: null, error: "No data at this point" }, false), "No data")
})

test("right of the pin, left of it where the sidebar or the edge is", () => {
  const free = { left: 0, right: 1000 }
  assert.equal(pinLabelSide(500, 60, free), "right")
  assert.equal(pinLabelSide(960, 60, free), "left")
  // A pane too narrow for either side keeps the default.
  assert.equal(pinLabelSide(20, 60, { left: 0, right: 40 }), "right")
})

test("two pins: each label on the outer side, unless it does not fit there", () => {
  const free = { left: 0, right: 1000 }
  assert.equal(pinLabelSide(300, 60, free, 600), "left")
  assert.equal(pinLabelSide(600, 60, free, 300), "right")
  assert.equal(pinLabelSide(30, 60, free, 600), "right")
  assert.equal(pinLabelSide(970, 60, free, 300), "left")
})
