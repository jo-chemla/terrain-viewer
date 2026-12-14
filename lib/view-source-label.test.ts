// node scripts/test-lib.mjs lib/view-source-label.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { datesIn, isIdLike, sourceLabelParts, dateSpan, viewSourceLabels, viewSourceLabel } from "./view-source-label.ts"

const A = "Planet Eyes on Heritage 2026 · 20231219_071604_ssc12_u0002 · 2023-12-19"
const B = "Planet Eyes on Heritage 2026 · 20260221_092000_55_24e5 · 2026-02-21"

test("dates and ids are told from words", () => {
  assert.deepEqual(datesIn("2023-12-19"), ["2023-12-19"])
  assert.deepEqual(datesIn("1950-1965"), ["1950", "1965"])
  assert.deepEqual(datesIn("2023-01-02 – 2023-02-03"), ["2023-01-02", "2023-02-03"])
  assert.equal(datesIn("edition 1950"), null)
  assert.equal(isIdLike("20231219_071604_ssc12_u0002"), true)
  assert.equal(isIdLike("4b3f0c3e-6f1a-4c8e-9d2a-1c2b3c4d5e6f"), true)
  assert.equal(isIdLike("Plan de Paris"), false)
  assert.equal(isIdLike("2023-12-19"), false)
  assert.equal(isIdLike("Tokyo"), false)
})

test("one date written once, a range when they differ", () => {
  assert.equal(dateSpan(["2023-12-19", "2023-12-19"]), "2023-12-19")
  assert.equal(dateSpan(["2023-12-19", "2024-01-03"]), "2023-12-19 – 2024-01-03")
  assert.equal(dateSpan(["2023", "2023-12-19"]), "2023-12-19")
  assert.equal(dateSpan([]), null)
})

test("the Eyes on Heritage pair: title and date, the ids dropped", () => {
  // The chip gave the name, then the view's date again.
  const labels = viewSourceLabels({ A: sourceLabelParts(`${A} · 2023-12-19`), B: sourceLabelParts(`${B} · 2026-02-21`) })
  assert.equal(labels.A!.label, "Planet Eyes on Heritage 2026 · 2023-12-19")
  assert.equal(labels.B!.label, "Planet Eyes on Heritage 2026 · 2026-02-21")
  // The tooltip keeps the id.
  assert.equal(labels.A!.full, "Planet Eyes on Heritage 2026 · 20231219_071604_ssc12_u0002 · 2023-12-19")
})

test("same catalog and same date on two views: the ids tell them apart", () => {
  const labels = viewSourceLabels({
    A: sourceLabelParts("OAM · 20231219_aaaa_1 · 2023-12-19"),
    B: sourceLabelParts("OAM · 20231219_bbbb_2 · 2023-12-19"),
    C: sourceLabelParts("OAM · 20240101_cccc_3 · 2024-01-01"),
  })
  assert.equal(labels.A!.label, "OAM · 20231219_aaaa_1 · 2023-12-19")
  assert.equal(labels.B!.label, "OAM · 20231219_bbbb_2 · 2023-12-19")
  assert.equal(labels.C!.label, "OAM · 2024-01-01")
  // The same item on two views: nothing to tell apart.
  const same = viewSourceLabels({ A: sourceLabelParts("OAM · 20231219_aaaa_1 · 2023-12-19"), B: sourceLabelParts("OAM · 20231219_aaaa_1 · 2023-12-19") })
  assert.equal(same.A!.label, "OAM · 2023-12-19")
})

test("no date: the id stays; words stay; the view's date when the name has none", () => {
  assert.equal(viewSourceLabel(sourceLabelParts("Map Warper · 20231219_abc_9")).label, "Map Warper · 20231219_abc_9")
  assert.equal(viewSourceLabel(sourceLabelParts("Allmaps · Plan de Paris · 1739")).label, "Allmaps · Plan de Paris · 1739")
  assert.equal(viewSourceLabel(sourceLabelParts("ESRI Wayback", "2023-12-19")).label, "ESRI Wayback · 2023-12-19")
  assert.equal(viewSourceLabel(sourceLabelParts("IGN · Scan historique · 1950-1965", "1950-01-01")).label, "IGN · Scan historique · 1950 – 1965")
  assert.equal(viewSourceLabel(sourceLabelParts("Google Hybrid")).label, "Google Hybrid")
})
