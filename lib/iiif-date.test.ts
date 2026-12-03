// Run with: node scripts/test-lib.mjs lib/iiif-date.test.ts
// Offline: manifests recorded 2026-11-30 from the archives Allmaps maps over
// Paris and San Francisco point to (lib/fixtures/iiif-manifest-dates.json,
// trimmed to their labels and metadata).
import test from "node:test"
import assert from "node:assert/strict"
import recorded from "./fixtures/iiif-manifest-dates.json"
import { type IiifManifestLike, commonsDate, derivedManifestUrl, formatItemDate, iiifManifestDate, iiifManifestTitle, iiifThumbUrl, largerThumbUrl, parseYearText, titleYear } from "./iiif-date"

const M = recorded as Record<string, IiifManifestLike>

test("each archive's manifest gives the map's own date", () => {
  const expect: Record<string, string | null> = {
    // Metadata on the first canvas only, "Date" and "Pub Date".
    "rumsey-luna": "1885",
    "gallica-v2": "1900",
    // "Date: 179." (the 1790s); its "Date de mise en ligne: 2022/06/30" is the scan's.
    "bnf-v3": "c. 1790-1799",
    // "Published: 1657", not "Date issued: 2022".
    leiden: "1657",
    // "date: 1777 | 1900": the earliest, approximate (two dates); "addeddate" is the upload's.
    "archive-org": "c. 1777",
    uva: "1791",
    "northwestern-v3": "c. 1917-1919",
    digitalcommonwealth: "c. 1739",
    // "Jaar van uitgave: [1900]" (VU Amsterdam): bracketed, so inferred.
    "contentdm-vu": "c. 1900",
    "e-rara-undated": null,
  }
  for (const [name, want] of Object.entries(expect)) {
    const d = iiifManifestDate(M[name])
    assert.equal(d ? formatItemDate(d) : null, want, name)
  }
  assert.equal(iiifManifestDate(M["rumsey-luna"])?.source, "metadata: Date")
  assert.equal(iiifManifestDate(M["bnf-v3"])?.approximate, true)
  assert.equal(iiifManifestDate(M.leiden)?.approximate, undefined)
})

test("navDate when the metadata names no date", () => {
  assert.deepEqual(iiifManifestDate({ navDate: "1856-01-01T00:00:00Z", metadata: [{ label: "Author", value: "X" }] }), { year: 1856, source: "navDate" })
  assert.equal(iiifManifestDate(null), null)
  assert.equal(iiifManifestDate({}), null)
})

test("manifest titles, IIIF 2 and 3", () => {
  assert.equal(iiifManifestTitle(M["rumsey-luna"]), "Official Map of Chinatown in San Francisco.")
  assert.equal(iiifManifestTitle(M["bnf-v3"])?.startsWith("BnF"), true)
})

test("free-text years, ranges, decades", () => {
  assert.deepEqual(parseYearText("1885"), { year: 1885 })
  assert.deepEqual(parseYearText("[1739?]"), { year: 1739, approximate: true })
  assert.deepEqual(parseYearText("1850-60"), { year: 1850, endYear: 1860 })
  assert.deepEqual(parseYearText("circa 1917 to 1919"), { year: 1917, endYear: 1919, approximate: true })
  assert.deepEqual(parseYearText("18--"), { year: 1800, endYear: 1899, approximate: true })
  assert.equal(parseYearText("no date"), null)
  assert.equal(parseYearText("2999"), null)
})

test("a year in the title: approximate, and only before 1950", () => {
  assert.deepEqual(titleYear("Plan de Paris en 1775"), { year: 1775, source: "title", approximate: true })
  assert.equal(titleYear("Scan 2021 of a map"), null)
  assert.equal(formatItemDate(titleYear("Paris 1775")!), "c. 1775")
})

test("manifests derived from the image service, thumbnails", () => {
  assert.equal(derivedManifestUrl("https://www.davidrumsey.com/luna/servlet/iiif/RUMSEY~8~1~241649~5512689"), "https://www.davidrumsey.com/luna/servlet/iiif/m/RUMSEY~8~1~241649~5512689/manifest")
  assert.equal(derivedManifestUrl("https://gallica.bnf.fr/iiif/ark:/12148/btv1b533027708/f1"), "https://gallica.bnf.fr/iiif/ark:/12148/btv1b533027708/manifest.json")
  assert.equal(derivedManifestUrl("https://cdm21033.contentdm.oclc.org/iiif/2/krt:2808"), "https://cdm21033.contentdm.oclc.org/iiif/2/krt:2808/manifest.json")
  assert.equal(derivedManifestUrl("https://iiif.geohistoricaldata.org/iiif/3/BHVP_A0616.jpg"), undefined)
  assert.equal(iiifThumbUrl("https://www.davidrumsey.com/luna/servlet/iiif/RUMSEY~8~1~241649~5512689/info.json"), "https://www.davidrumsey.com/luna/servlet/iiif/RUMSEY~8~1~241649~5512689/full/!256,256/0/default.jpg")
  assert.equal(largerThumbUrl("https://x.org/iiif/a/full/!256,256/0/default.jpg"), "https://x.org/iiif/a/full/!1024,1024/0/default.jpg")
  assert.equal(largerThumbUrl("https://x.org/iiif/a/full/400,/0/default.png", 800), "https://x.org/iiif/a/full/!800,800/0/default.png")
  assert.equal(largerThumbUrl("https://planet.com/thumb.png"), "https://planet.com/thumb.png")
})

test("Wikimedia Commons dates (Wikimaps), recorded over Paris", async () => {
  const { default: commons } = await import("./fixtures/commons-extmetadata-paris.json")
  const byTitle = new Map<string, string | null>()
  type CommonsPage = { title: string; imageinfo?: { extmetadata?: Record<string, { value?: unknown }> }[] }
  for (const p of Object.values((commons as { query: { pages: Record<string, CommonsPage> } }).query.pages)) {
    const d = commonsDate(p.imageinfo?.[0]?.extmetadata)
    byTitle.set(p.title, d ? formatItemDate(d) : null)
  }
  const get = (start: string) => [...byTitle].find(([t]) => t.startsWith(start))?.[1]
  // The hidden "date QS:P571,+1657-00-00" Wikidata div is dropped.
  assert.equal(get("File:Atlas Van der Hagen"), "1657")
  assert.equal(get("File:Atlas général de Paris"), "c. 1807-1821")
  assert.equal(get("File:Plan de la Bastille"), "c. 1790-1799")
  assert.equal(get("File:Turgot map of Paris - Norman"), "1739")
  assert.equal(get("File:Plan detaillé de la Cité"), null)
  assert.deepEqual(parseYearText("1790s"), { year: 1790, endYear: 1799, approximate: true })
  assert.deepEqual(parseYearText("published in 1657, the map depicts Paris as it appeared sometime after 1638 but before 1652"), { year: 1638, approximate: true })
})
