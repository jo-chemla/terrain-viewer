import { test } from "node:test"
import assert from "node:assert/strict"
import { isOpenEntry, isOpenLicence } from "./open-licence"

test("open: credit and share-alike at most", () => {
  for (const l of ["CC BY 4.0", "CC BY-SA 4.0", "ODbL 1.0", "CC0 1.0", "Public domain (NASA)", "Open Government Licence v3.0"]) assert.equal(isOpenLicence(l), true, l)
  for (const l of [undefined, "", "Not stated", "CC BY-NC 4.0", "CC BY-ND 4.0", "Esri Master License Agreement and terms of use", "Each survey's own licence (see its OpenTopography page)", "RainViewer API terms (free, credit RainViewer)"]) assert.equal(isOpenLicence(l), false, String(l))
})

test("a difference is open when both of its sources are", () => {
  const lib: Record<string, { id: string; licenseName?: string }> = { a: { id: "a", licenseName: "CC BY 4.0" }, b: { id: "b", licenseName: "CC0 1.0" }, c: { id: "c", licenseName: "Not stated" } }
  const byId = (id: string) => lib[id]
  assert.equal(isOpenEntry({ id: "d", diffMinuendId: "a", diffSubtrahendId: "b" }, byId), true)
  assert.equal(isOpenEntry({ id: "d", diffMinuendId: "a", diffSubtrahendId: "c" }, byId), false)
  assert.equal(isOpenEntry({ id: "d" }, byId), false)
})
