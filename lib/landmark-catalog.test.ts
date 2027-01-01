// Which entries of EveryLandmark's catalog file may be used (scripts/landmark-catalog.mjs), on
// entries made by hand in the shape of https://everylandmark.7mlstudio.com/catalog.json.
//   node scripts/test-lib.mjs lib/landmark-catalog.test.ts   (offline)
import { test } from "node:test"
import assert from "node:assert/strict"
import { CATALOG_URL, cleared, daysUntil, expiringWithin, isCleared, releaseOf, todayOf, whyNot } from "../scripts/landmark-catalog.mjs"

const TODAY = "2027-01-01"
const ZIP = "https://github.com/AlbertAZ1992/every-landmark/releases/download/v1.3.0/model-"
const entry = (id: string, over: Record<string, unknown> = {}, rights: Record<string, unknown> = {}) => ({
  id, name: id, revision: 1, license: "MIT", kind: "study", keys: ["wikidata:Q1"], authors: ["EveryLandmark contributors"],
  near: { sha256: "a".repeat(64), bytes: 2000 }, far: { sha256: "b".repeat(64), bytes: 1000 },
  download: `${ZIP}${id}.zip`, sha256: "c".repeat(64),
  rights: { access: "download", route: "download", checked: "2026-12-30", expires: "2027-12-30", credit: "Model © 2026 EveryLandmark contributors (MIT)", ...rights },
  ...over,
})
/** A preview-only entry as the catalog has them: "preview" in its rights, and no ZIP. */
const preview = (id: string) => { const { download: _zip, sha256: _hash, ...rest } = entry(id, {}, { access: "preview", route: "preview" }); return rest }

test("a downloadable entry with a later review date and a ZIP is kept", () => {
  assert.equal(isCleared(entry("eiffel-tower"), TODAY), true)
  assert.equal(whyNot(entry("eiffel-tower"), TODAY), null)
})

test("a preview-only entry is skipped", () => {
  const m = preview("cn-tower")
  assert.equal(isCleared(m, TODAY), false)
  assert.match(whyNot(m, TODAY)!, /preview only/)
  // "preview" is refused even if a ZIP were listed beside it.
  assert.equal(isCleared(entry("gateway-arch", {}, { access: "preview" }), TODAY), false)
})

test("an expired entry is skipped, and so is one that expires today", () => {
  const past = entry("old-mill", {}, { expires: "2026-12-31" })
  assert.equal(isCleared(past, TODAY), false)
  assert.match(whyNot(past, TODAY)!, /expired on 2026-12-31/)
  assert.equal(isCleared(entry("old-mill", {}, { expires: TODAY }), TODAY), false, "expires > today, not >=")
  assert.equal(isCleared(entry("old-mill", {}, { expires: "2027-01-02" }), TODAY), true)
  // The same entry on a later day: kept today, dropped once its date has come.
  assert.equal(isCleared(entry("eiffel-tower"), "2027-12-29"), true)
  assert.equal(isCleared(entry("eiffel-tower"), "2027-12-30"), false)
})

test("an entry without a download is skipped, whatever its rights say", () => {
  const { download: _zip, ...bare } = entry("parthenon")
  assert.equal(isCleared(bare, TODAY), false)
  assert.match(whyNot(bare, TODAY)!, /no download/)
  assert.equal(isCleared(entry("parthenon", { download: "" }), TODAY), false)
  assert.equal(isCleared(entry("parthenon", { download: null }), TODAY), false)
})

test("an entry without a rights record, or without a date, is skipped", () => {
  const { rights: _rights, ...bare } = entry("bran-castle")
  assert.equal(isCleared(bare, TODAY), false)
  assert.match(whyNot(bare, TODAY)!, /no rights record/)
  assert.equal(isCleared(entry("bran-castle", {}, { expires: undefined }), TODAY), false)
})

test("the catalog is split in what to use and what not, each skipped entry with its reason", () => {
  const { download: _zip, ...bare } = entry("parthenon")
  const { kept, skipped } = cleared([entry("eiffel-tower"), preview("cn-tower"), entry("old-mill", {}, { expires: "2026-06-01" }), bare, entry("taj-mahal")], TODAY)
  assert.deepEqual(kept.map((m: { id: string }) => m.id), ["eiffel-tower", "taj-mahal"])
  assert.deepEqual(skipped.map((m: { id: string }) => m.id), ["cn-tower", "old-mill", "parthenon"])
  for (const m of skipped) assert.ok(m.why, m.id)
})

test("the release of an entry is read from its ZIP, so a catalog that moved on is seen", () => {
  assert.equal(releaseOf(entry("eiffel-tower")), "v1.3.0")
  assert.equal(releaseOf(entry("eiffel-tower", { download: "https://github.com/AlbertAZ1992/every-landmark/releases/download/v1.4.0/model-eiffel-tower.zip" })), "v1.4.0")
  // A link relative to the catalog file, as their documentation allows.
  assert.equal(releaseOf(entry("eiffel-tower", { download: "./releases/download/v2.0.0/model-eiffel-tower.zip" }), CATALOG_URL), "v2.0.0")
  assert.equal(releaseOf(entry("eiffel-tower", { download: "./all/model-eiffel-tower.zip" })), null)
  assert.equal(releaseOf(preview("cn-tower")), null)
})

test("the entries whose review lapses within 60 days are named, with the days left", () => {
  assert.equal(todayOf(new Date("2027-03-04T23:59:00Z")), "2027-03-04")
  assert.equal(daysUntil("2027-12-30", TODAY), 363)
  assert.equal(daysUntil("2026-12-31", TODAY), -1)
  const soon = expiringWithin([entry("a"), entry("b", {}, { expires: "2027-02-15" }), entry("c", {}, { expires: "2027-03-02" }), entry("d", {}, { expires: "2027-03-03" })], 60, TODAY)
  assert.deepEqual(soon, [{ id: "b", expires: "2027-02-15", days: 45 }, { id: "c", expires: "2027-03-02", days: 60 }])
})
