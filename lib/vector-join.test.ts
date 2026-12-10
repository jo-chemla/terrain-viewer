// node scripts/test-lib.mjs lib/vector-join.test.ts   (offline)
import test from "node:test"
import assert from "node:assert/strict"
import { beraUrl, DANGER_SCALE, datedUrls, eawsProvider, eawsRows, fetchDated, joinedEntry, joinedProperties, loadedVectorJoin, loadVectorJoin, localDay, resetVectorJoins } from "./vector-join"
import { featureCard } from "./vector-popup"
import { categoryExpression, findVectorSource, vectorLayerSpecs, vectorLegend, vectorStyleOf } from "./vector-sources"

const entry = findVectorSource("eaws-avalanche-danger")!
// The fourth of December, mid-morning, wherever the test runs.
const NOW = new Date(2026, 11, 4, 10, 30)
const T = "https://static.avalanche.report/eaws_bulletins/{date}/{date}.ratings.json"

const RATINGS = { maxDangerRatings: {
  "FR-03": 2, "FR-03:am": 2, "FR-03:pm": 2, "FR-03:high": 2, "FR-03:low": 1,
  "FR-66": 3, "FR-66:am": 2, "FR-66:pm": 3, "FR-66:high": 3, "FR-66:low": 3,
  "AT-07-14": 4, "CH-4113": 1, "IT-32-BZ-01": 2, "IT-21-TO-01": 5, "PL-01": -1, "ES-01": 0,
} }
const NAMES = { "FR-03": "Mont-Blanc", "FR-66": "Haute-Bigorre", "AT-07-14": "Western Tuxer Alps" }

/** A fetch answering from a table of address to JSON; anything else is 404. */
function stub(table: Record<string, unknown>) {
  const asked: string[] = []
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input)
    asked.push(url)
    return Object.hasOwn(table, url) ? new Response(JSON.stringify(table[url]), { status: 200 }) : new Response("", { status: 404 })
  }) as typeof fetch
  return { fetcher, asked }
}
const at = (date: string) => T.split("{date}").join(date)

test("a {date} address: today, then the days before", () => {
  assert.equal(localDay(NOW), "2026-12-04")
  assert.deepEqual(datedUrls(T, NOW).map((d) => d.date), ["2026-12-04", "2026-12-03", "2026-12-02"])
  assert.equal(datedUrls(T, NOW)[0].url, "https://static.avalanche.report/eaws_bulletins/2026-12-04/2026-12-04.ratings.json")
  // Across a month and a year.
  assert.deepEqual(datedUrls("{date}", new Date(2027, 0, 1, 0, 5)).map((d) => d.url), ["2027-01-01", "2026-12-31", "2026-12-30"])
  // No token: the address itself, once.
  assert.deepEqual(datedUrls("https://example.org/a.json", NOW).map((d) => d.url), ["https://example.org/a.json"])
})

test("today's file is used when it is there; a 404 falls back to yesterday; nothing in three days is null", async () => {
  const today = stub({ [at("2026-12-04")]: RATINGS, [at("2026-12-03")]: { maxDangerRatings: {} } })
  assert.equal((await fetchDated(T, NOW, today.fetcher))!.date, "2026-12-04")
  assert.equal(today.asked.length, 1)
  const yesterday = stub({ [at("2026-12-03")]: RATINGS })
  const got = await fetchDated(T, NOW, yesterday.fetcher)
  assert.equal(got!.date, "2026-12-03")
  assert.deepEqual(yesterday.asked, [at("2026-12-04"), at("2026-12-03")])
  const none = stub({})
  assert.equal(await fetchDated(T, NOW, none.fetcher), null)
  assert.equal(none.asked.length, 3)
  // A network error on a day is that day missing.
  const broken = (async (input: RequestInfo | URL) => { if (String(input) === at("2026-12-04")) throw new Error("offline"); return new Response(JSON.stringify(RATINGS)) }) as typeof fetch
  assert.equal((await fetchDated(T, NOW, broken))!.date, "2026-12-03")
})

test("the rows of a day's ratings: level, bands and halves when they differ, the service, the links", () => {
  const rows = eawsRows(RATINGS, "2026-12-04", NAMES, "https://static.avalanche.report/eaws_bulletins/{date}/{date}-{provider}.json")
  assert.deepEqual(rows["FR-03"], {
    valid: "2026-12-04", danger: "2", danger_text: "2 moderate", danger_high: "2 moderate", danger_low: "1 low",
    region: "Mont-Blanc", provider: "Météo-France",
    bulletin_data: "https://static.avalanche.report/eaws_bulletins/2026-12-04/2026-12-04-FR.json",
    bera: "https://meteofrance.com/meteo-montagne/alpes-du-nord/risques-avalanche",
  })
  // Morning against afternoon only when they differ; the bands here are equal.
  assert.equal(rows["FR-66"].danger_am, "2 moderate")
  assert.equal(rows["FR-66"].danger_pm, "3 considerable")
  assert.equal(rows["FR-66"].danger_high, undefined)
  assert.equal(rows["FR-66"].bera, "https://meteofrance.com/meteo-montagne/pyrenees/risques-avalanche")
  // avalanche.report's own regions link to the day's bulletin of the region.
  assert.equal(rows["AT-07-14"].bulletin, "https://avalanche.report/bulletin/2026-12-04?region=AT-07-14")
  assert.equal(rows["IT-32-BZ-01"].provider, "Lawinenwarndienst Südtirol (avalanche.report)")
  assert.equal(rows["IT-21-TO-01"].provider, "AINEVA")
  assert.equal(rows["CH-4113"].bulletin, "https://whiterisk.ch/en/conditions")
  // 0 and -1 are no rating: a row without a level, never a level 0.
  for (const id of ["PL-01", "ES-01"]) { assert.equal(rows[id].danger, undefined); assert.equal(rows[id].danger_text, "no rating") }
  assert.equal(rows["ES-01"].provider, undefined, "a region no listed service covers")
  // The band and half keys are not regions.
  assert.equal(Object.keys(rows).some((k) => k.includes(":")), false)
  assert.deepEqual(eawsRows(null, "2026-12-04"), {})
  assert.deepEqual(eawsRows({ maxDangerRatings: "x" }, "2026-12-04"), {})
})

test("the service of a region is its longest prefix; the BERA page by massif number", () => {
  assert.equal(eawsProvider("IT-32-TN-05")!.prefix, "IT-32-TN")
  assert.equal(eawsProvider("ES-CT-L-04")!.prefix, "ES-CT-L")
  assert.equal(eawsProvider("ES-CT-RF")!.prefix, "ES-CT")
  assert.equal(eawsProvider("PL-12")!.prefix, "PL-12")
  assert.equal(eawsProvider("ITALY"), null, "a prefix ends at a dash")
  assert.equal(beraUrl("FR-15")!.includes("alpes-du-nord"), true)
  assert.equal(beraUrl("FR-16")!.includes("alpes-du-sud"), true)
  assert.equal(beraUrl("FR-41")!.includes("corse"), true)
  assert.equal(beraUrl("FR-74")!.includes("pyrenees"), true)
  assert.equal(beraUrl("FR-50"), null)
  assert.equal(beraUrl("CH-4113"), null)
})

test("the Library's avalanche overlay: the scale's five colors, joined on the region id", () => {
  assert.equal(entry.join!.field, "id")
  assert.equal(entry.join!.url.includes("{date}"), true)
  assert.deepEqual(entry.categories!.map((c) => [c.value, c.color]), DANGER_SCALE.map((d) => [d.level, d.color]))
  assert.deepEqual(entry.categories!.map((c) => c.label), DANGER_SCALE.map((d) => `${d.level} ${d.word}`))
  // The legend needs no data: the five levels, then what has no rating.
  const style = vectorStyleOf(entry)
  assert.equal(style.colorBy, "source")
  assert.deepEqual(vectorLegend(entry, style).map((r) => r[0]), ["1 low", "2 moderate", "3 considerable", "4 high", "5 very high", "other"])
})

test("joined: categories become lists of ids, every one gray before the feed answers", () => {
  const before = joinedEntry(entry, null)
  assert.deepEqual(before.categories!.map((c) => [c.field, c.value]), DANGER_SCALE.map(() => ["id", []]))
  const data = { date: "2026-12-04", rows: eawsRows(RATINGS, "2026-12-04", NAMES) }
  const after = joinedEntry(entry, data)
  assert.deepEqual(after.categories!.map((c) => c.value), [["CH-4113"], ["FR-03", "IT-32-BZ-01"], ["FR-66"], ["AT-07-14"], ["IT-21-TO-01"]])
  assert.deepEqual(after.categories!.map((c) => c.color), DANGER_SCALE.map((d) => d.color))
  assert.notEqual(after, entry)
  assert.equal(entry.categories![0].field, "danger", "the Library's entry is not touched")
  // The expression the layers paint with: the id among each level's regions.
  const expr = categoryExpression(after, "#9ca3af") as unknown[]
  assert.equal(expr[0], "case")
  assert.deepEqual(expr[1], ["in", ["to-string", ["get", "id"]], ["literal", ["CH-4113"]]])
  assert.equal(expr[2], "#ccff66")
  assert.equal(expr.at(-1), "#9ca3af")
  // Same layer ids with and without the data: the card's hit test and the
  // mounted layers do not move when the feed answers.
  const ids = (e: typeof entry) => vectorLayerSpecs(e, vectorStyleOf(e), "vector-overlay-eaws").map((l) => l.id)
  assert.deepEqual(ids(after), ids(entry))
  assert.deepEqual(ids(entry), ["vector-overlay-eaws-micro-regions-fill", "vector-overlay-eaws-micro-regions-line"])
  // Past regions (an end_date) are filtered out of every layer.
  assert.deepEqual((vectorLayerSpecs(after, vectorStyleOf(after), "x")[0].filter as unknown[]).at(-1), ["!", ["has", "end_date"]])
  // An entry without a join comes back as it is.
  const plain = findVectorSource("hwai-heritage-wikidata")!
  assert.equal(joinedEntry(plain, data), plain)
})

test("a clicked region's card: its name, its level, the day, the BERA link", () => {
  const data = { date: "2026-12-04", rows: eawsRows(RATINGS, "2026-12-04", NAMES, entry.join!.dataUrl) }
  const props = joinedProperties(entry, data, { id: "FR-03", start_date: "2021-10-01" })
  const card = featureCard(entry, props)
  assert.equal(card.title, "Mont-Blanc")
  assert.equal(card.subtitle, "Météo-France")
  assert.deepEqual(card.rows.map((r) => [r.label, r.value]), [["Danger level", "2 moderate"], ["Higher elevations", "2 moderate"], ["Lower elevations", "1 low"], ["Valid for", "2026-12-04"], ["Region", "FR-03"]])
  assert.deepEqual(card.links, [
    { label: "BERA (Météo-France)", href: "https://meteofrance.com/meteo-montagne/alpes-du-nord/risques-avalanche" },
    { label: "Full bulletin data (CAAML JSON)", href: "https://static.avalanche.report/eaws_bulletins/2026-12-04/2026-12-04-FR.json" },
  ])
  // Tyrol: the service's own bulletin of the day.
  assert.equal(featureCard(entry, joinedProperties(entry, data, { id: "AT-07-14" })).links[0].href, "https://avalanche.report/bulletin/2026-12-04?region=AT-07-14")
  // A region the feed does not know, or no data yet: the feature's own properties.
  const own = { id: "SE-01" }
  assert.equal(joinedProperties(entry, data, own), own)
  assert.equal(joinedProperties(entry, null, own), own)
  assert.equal(featureCard(entry, own).title, entry.shortName)
  // A feature's own property is never overwritten by the feed.
  assert.equal(joinedProperties(entry, data, { id: "FR-03", valid: "mine" }).valid, "mine")
})

test("loading: once per entry and day, yesterday when today is missing, asked again after a failure", async () => {
  resetVectorJoins()
  const names = entry.join!.names!
  const ok = stub({ [at("2026-12-03")]: RATINGS, [names]: NAMES })
  const a = loadVectorJoin(entry, NOW, ok.fetcher), b = loadVectorJoin(entry, NOW, ok.fetcher)
  assert.equal(a, b, "one request for two views")
  const data = (await a)!
  assert.equal(data.date, "2026-12-03")
  assert.equal(data.rows["FR-03"].region, "Mont-Blanc")
  assert.equal(data.rows["FR-03"].valid, "2026-12-03")
  assert.equal(loadedVectorJoin(entry.id), data)
  assert.equal(ok.asked.filter((u) => u === names).length, 1)
  // The names not answering costs the titles, not the levels.
  resetVectorJoins()
  const nameless = stub({ [at("2026-12-04")]: RATINGS })
  const d2 = (await loadVectorJoin(entry, NOW, nameless.fetcher))!
  assert.equal(d2.rows["FR-03"].danger, "2")
  assert.equal(d2.rows["FR-03"].region, undefined)
  // Nothing answers: null, and the next call asks again.
  resetVectorJoins()
  const none = stub({})
  assert.equal(await loadVectorJoin(entry, NOW, none.fetcher), null)
  assert.equal(loadedVectorJoin(entry.id), undefined)
  const n = none.asked.length
  await loadVectorJoin(entry, NOW, none.fetcher)
  assert.equal(none.asked.length, 2 * n)
  assert.equal(await loadVectorJoin({ id: "x" }, NOW, none.fetcher), null)
})
