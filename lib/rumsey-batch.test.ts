// Run with: node scripts/test-lib.mjs lib/rumsey-batch.test.ts
// Offline: fetch is stubbed with LUNA's fetchMediaSearch answer recorded over
// Paris on 2026-12-09 (lib/fixtures/rumsey-fetch-media.json, six records,
// attributes trimmed to the fields read).
import test from "node:test"
import assert from "node:assert/strict"
import recorded from "./fixtures/rumsey-fetch-media.json"
import { createRumseyBatch, parseRumseyRecord, rumseyBatchUrl, rumseyIdOf, RUMSEY_BATCH_SIZE } from "./rumsey-batch"
import { createRecordReader } from "./record-reader"
import { allmapsTicksOf } from "./timeline-catalogs"
import { loadAllmapsCoverage } from "./coverage-overlays"

type Res = { ok: boolean; status: number; json(): Promise<unknown> }
const res = (status: number, body: unknown = {}): Res => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const records = (recorded as { records: { id: string; displayName: string; attributes: string }[] }).records
const idsOf = (url: string) => decodeURIComponent(/mid=([^&]+)/.exec(url)![1]).split(",")
/** A LUNA stand-in: answers the recorded records it is asked for, in another order. */
const luna = (calls: string[], status = () => 200) => async (url: string): Promise<Res> => {
  calls.push(url)
  const s = status()
  if (s !== 200) return res(s)
  const asked = new Set(idsOf(url))
  return res(200, records.filter((r) => asked.has(r.id)).reverse())
}

test("a LUNA record: its Date, its short title, its georeferencing status", () => {
  const r = parseRumseyRecord(records[0])!
  assert.equal(r.id, "RUMSEY~8~1~331468~90100094")
  assert.equal(r.date?.year, 1858)
  assert.equal(r.date?.source, "Rumsey catalog: Date")
  assert.equal(r.title, "Plan Geometral De Paris et De Ses Agrandissements")
  // Georeferenced in Allmaps but not marked so in LUNA (16% of a sample): no status.
  assert.equal(r.georeferenced, undefined)
  assert.equal(parseRumseyRecord(records[3])?.georeferenced, true)
  // The map's own Date (1739), not its atlas's (1860).
  assert.equal(parseRumseyRecord(records[3])?.date?.year, 1739)
  // No map Date: the publication's; nothing usable: null, not a guess.
  assert.equal(parseRumseyRecord({ id: "RUMSEY~8~1~1~2", attributes: JSON.stringify({ pub_date: "1790-1799" }) })?.date?.year, 1790)
  assert.equal(parseRumseyRecord({ id: "RUMSEY~8~1~1~2", attributes: "{}" })?.date, null)
  assert.equal(parseRumseyRecord({ id: "not an id" }), null)
  assert.equal(parseRumseyRecord({ id: "RUMSEY~8~1~1~2", attributes: "{broken" })?.date, null)
})

test("the query: comma-separated ids, full data, a page as large as the batch", () => {
  assert.equal(rumseyBatchUrl(["RUMSEY~8~1~1~2", "RUMSEY~8~1~3~4"]), "https://www.davidrumsey.com/luna/servlet/as/fetchMediaSearch?mid=RUMSEY~8~1~1~2,RUMSEY~8~1~3~4&fullData=true&bs=2")
  assert.equal(rumseyIdOf("https://www.davidrumsey.com/luna/servlet/iiif/m/RUMSEY~8~1~241649~5512689/manifest"), "RUMSEY~8~1~241649~5512689")
  assert.equal(rumseyIdOf("https://example.org/RUMSEY~8~1~1~2"), undefined)
})

test("120 ids: three calls of at most 50, one at a time, every answer cached", async () => {
  const calls: string[] = []
  let inFlight = 0, maxInFlight = 0
  const base = luna(calls)
  const batch = createRumseyBatch({ fetch: async (u) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); try { return await base(u) } finally { inFlight-- } } })
  const ids = [...records.map((r) => r.id), ...Array.from({ length: 114 }, (_, i) => `RUMSEY~8~1~${900000 + i}~1`)]
  const chunks: [number, number][] = []
  const out = await batch.read(ids, undefined, (_found, done, total) => chunks.push([done, total]))
  assert.equal(calls.length, 3)
  assert.ok(calls.every((u) => idsOf(u).length <= RUMSEY_BATCH_SIZE))
  assert.equal(maxInFlight, 1)
  assert.deepEqual(chunks, [[50, 120], [100, 120], [120, 120]])
  assert.equal(out.get(records[3].id)?.date?.year, 1739)
  // An id LUNA does not return: "no record", cached, not asked again.
  assert.equal(out.get("RUMSEY~8~1~900000~1"), null)
  await batch.read(ids)
  assert.equal(calls.length, 3)
})

test("a 429 waits and retries; a chunk that keeps failing is not cached", async () => {
  const calls: string[] = []
  let n = 0
  const batch = createRumseyBatch({ sleep: async () => {}, fetch: luna(calls, () => (++n <= 2 ? 429 : 200)) })
  const out = await batch.read([records[0].id])
  assert.equal(calls.length, 3)
  assert.equal(out.get(records[0].id)?.date?.year, 1858)
  const failing = createRumseyBatch({ sleep: async () => {}, retries: 1, fetch: luna([], () => 503) })
  const none = await failing.read([records[1].id])
  assert.equal(none.has(records[1].id), false)
  assert.equal(failing.settled(records[1].id), false)
})

test("the Rumsey ticks: dated in bulk, one manifest read for the map LUNA misses", async () => {
  const unknown = "RUMSEY~8~1~999999~1"
  const lunaIds = [...records.map((r) => r.id), unknown]
  const features = lunaIds.map((id, i) => ({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[[2.3, 48.8], [2.4, 48.8], [2.4, 48.9], [2.3, 48.8]]] },
    properties: { id: `https://annotations.allmaps.org/maps/${(0xabc000 + i).toString(16).padStart(16, "0")}`, resource: { id: `https://www.davidrumsey.com/luna/servlet/iiif/${id}` } },
  }))
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ type: "FeatureCollection", features }))) as typeof fetch
  let fc
  try { fc = await loadAllmapsCoverage("allmapsRumsey", { getWest: () => 2.3, getSouth: () => 48.8, getEast: () => 2.4, getNorth: () => 48.9 }) } finally { globalThis.fetch = realFetch }
  const batchCalls: string[] = []
  const manifestCalls: string[] = []
  const reader = createRecordReader((m) => ({ date: m ? { year: 1900, source: "metadata: Date" } : null }), { fetch: async (u) => { manifestCalls.push(u); return res(200, {}) } })
  const progress: { done: number; total?: number }[] = []
  const ticks = await allmapsTicksOf("cat-rumsey", fc.features, undefined, (_t, p) => { if (p) progress.push(p) }, reader, createRumseyBatch({ fetch: luna(batchCalls) }))
  assert.equal(batchCalls.length, 1)
  assert.deepEqual(manifestCalls, [`https://www.davidrumsey.com/luna/servlet/iiif/m/${unknown}/manifest`])
  assert.equal(ticks.length, 7)
  const years = ticks.map((t) => new Date(t.dateMs).getUTCFullYear()).sort()
  assert.deepEqual(years, [1739, 1739, 1739, 1858, 1900, 1901, 1975])
  // Progress: 0 of 7, 6 of 7 after the bulk call, 7 of 7 after the manifest.
  assert.deepEqual(progress.map((p) => `${p.done}/${p.total}`), ["0/7", "6/7", "7/7"])
})

test("Allmaps caps a call at 50: a full answer asks the view's four quarters too", async () => {
  const mk = (i: number) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [[[2.3, 48.8], [2.4, 48.8], [2.4, 48.9], [2.3, 48.8]]] }, properties: { id: `https://annotations.allmaps.org/maps/${i.toString(16).padStart(16, "0")}`, resource: { id: `https://www.davidrumsey.com/luna/servlet/iiif/RUMSEY~8~1~${i}~1` } } })
  const asked: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (u: string) => {
    asked.push(u)
    const k = asked.length - 1
    // The whole view: 50 (full); each quarter: 50 of its own, 10 shared with the view.
    const ids = k === 0 ? Array.from({ length: 50 }, (_, i) => i) : Array.from({ length: 50 }, (_, i) => (i < 10 ? i : 1000 * k + i))
    return new Response(JSON.stringify({ type: "FeatureCollection", features: ids.map(mk) }))
  }) as typeof fetch
  let fc
  try { fc = await loadAllmapsCoverage("allmapsRumsey", { getWest: () => 2.3, getSouth: () => 48.8, getEast: () => 2.4, getNorth: () => 48.9 }) } finally { globalThis.fetch = realFetch }
  assert.equal(asked.length, 5)
  assert.ok(asked.every((u) => u.includes("limit=50") && u.includes("imageServiceDomain=www.davidrumsey.com")))
  assert.equal(fc.features.length, 50 + 4 * 40)
})
