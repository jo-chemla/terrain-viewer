// Run with: node scripts/test-lib.mjs lib/attribution-list.test.ts
// Every source the app lists says whom to credit (docs: Attribution).
import test from "node:test"
import assert from "node:assert/strict"
import { attributionRows, hasCredit, licenceFlags } from "./attribution-list.ts"
import { withOperandCredits } from "./source-credit.ts"

// The sources whose credit was looked for and not found: the page shows them
// as "not found, ask the provider". A new library entry does not belong here;
// fill its `attribution` (and `licenseName`) in lib/custom-sources.json.
const NO_CREDIT_FOUND: Record<string, string> = {
  "custom-basemap-strava-heatmap": "Strava publishes no credit wording for the heatmap tiles (searched 2026-12-15)",
}

const rows = attributionRows()

test("every source has an attribution, except the known ones", () => {
  const missing = rows.filter((r) => !hasCredit(r)).map((r) => r.id)
  assert.deepEqual(missing.filter((id) => !(id in NO_CREDIT_FOUND)), [], "add `attribution` to these records")
  assert.deepEqual(Object.keys(NO_CREDIT_FOUND).filter((id) => !missing.includes(id)), [], "these have one now: drop them from the list")
})

test("a credit is a publishable line, not a pointer", () => {
  for (const r of rows) {
    assert.doesNotMatch(r.credit ?? "", /see dynamic|source panel|^TODO/i, r.id)
    assert.ok(!r.licenceUrl || /^https?:\/\//.test(r.licenceUrl), `${r.id}: licence URL ${r.licenceUrl}`)
    assert.ok(r.place && !/^[A-Z]{3}$/.test(r.place), `${r.id}: place "${r.place}"`)
  }
})

test("a difference credits both of its sources", () => {
  const ndsm = rows.find((r) => r.id === "custom-np-bhotekoshi-change-rasuwagadhi-vs-mapterhorn")!
  assert.match(ndsm.credit!, /Geopera/)
  assert.match(ndsm.credit!, /Mapterhorn/)
  assert.ok(ndsm.flags.includes("non-commercial"))
  type Diff = { name: string; diffMinuendId: string; diffSubtrahendId: string; attribution?: string; shortAttribution?: string }
  const find = (id: string) => ({ a: { attribution: "© A long", shortAttribution: "© A" }, b: { attribution: "© B" } })[id]
  assert.deepEqual(withOperandCredits<Diff>({ name: "d", diffMinuendId: "a", diffSubtrahendId: "b" }, find),
    { name: "d", diffMinuendId: "a", diffSubtrahendId: "b", attribution: "© A long; © B", shortAttribution: "© A; © B" })
  const twins = withOperandCredits<Diff>({ name: "d", diffMinuendId: "b", diffSubtrahendId: "b" }, find)
  assert.equal(twins.attribution, "© B")
})

test("licenceFlags reads the conditions in a licence's name", () => {
  assert.deepEqual(licenceFlags("CC BY 4.0"), [])
  assert.deepEqual(licenceFlags("CC BY-NC-SA 4.0"), ["non-commercial", "share-alike"])
  assert.deepEqual(licenceFlags("ODbL 1.0"), ["share-alike"])
  assert.deepEqual(licenceFlags("CC BY 4.0 (or ODbL 1.0, at your choice)"), [])
  assert.deepEqual(licenceFlags(undefined), ["unstated"])
  assert.deepEqual(licenceFlags("CC BY-ND 4.0"), ["no-derivatives"])
})
