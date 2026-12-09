// Run with: node scripts/test-lib.mjs lib/record-reader.test.ts
// Offline: fetch and timers are stubbed. The 429 pattern is David Rumsey's
// LUNA server as measured on 2026-12-08 (about ten reads in a burst, then 429).
import test from "node:test"
import assert from "node:assert/strict"
import { createRecordReader, defaultHostConcurrency } from "./record-reader"
import { allmapsTicksOf } from "./timeline-catalogs"
import { loadAllmapsCoverage } from "./coverage-overlays"
import { createRumseyBatch } from "./rumsey-batch"
import recorded from "./fixtures/iiif-manifest-dates.json"

type Res = { ok: boolean; status: number; json(): Promise<unknown> }
const res = (status: number, body: unknown = {}): Res => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const noSleep = async () => {}

test("a 429 is retried, and the answer cached", async () => {
  const calls: string[] = []
  let n = 0
  const reader = createRecordReader((j) => (j as { v?: number } | null)?.v ?? null, {
    sleep: noSleep,
    fetch: async (url) => { calls.push(url); return ++n < 3 ? res(429) : res(200, { v: 7 }) },
  })
  assert.equal(await reader.read("https://www.davidrumsey.com/m/1"), 7)
  assert.equal(calls.length, 3)
  assert.equal(reader.settled("https://www.davidrumsey.com/m/1"), true)
  assert.equal(await reader.read("https://www.davidrumsey.com/m/1"), 7)
  assert.equal(calls.length, 3, "cached: no new request")
})

test("a read that keeps failing is not cached: the next load asks again", async () => {
  let fail = true
  let calls = 0
  const reader = createRecordReader((j) => (j as { v?: number } | null)?.v ?? null, {
    sleep: noSleep, retries: 2,
    fetch: async () => { calls++; if (fail) throw new TypeError("network"); return res(200, { v: 1 }) },
  })
  assert.equal(await reader.read("https://x.org/a"), null)
  assert.equal(calls, 3, "first try plus two retries")
  assert.equal(reader.settled("https://x.org/a"), false)
  fail = false
  assert.equal(await reader.read("https://x.org/a"), 1)
})

test("a 404 is an answer (cached, no retry)", async () => {
  let calls = 0
  const reader = createRecordReader((j) => (j ? "dated" : "none"), { sleep: noSleep, fetch: async () => { calls++; return res(404) } })
  assert.equal(await reader.read("https://x.org/gone"), "none")
  assert.equal(await reader.read("https://x.org/gone"), "none")
  assert.equal(calls, 1)
})

test("one load's abort does not fail the read for another load waiting on it", async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const reader = createRecordReader((j) => (j as { v: number }).v, { fetch: async () => { await gate; return res(200, { v: 3 }) } })
  const a = new AbortController()
  const b = new AbortController()
  const pa = reader.read("https://x.org/m", a.signal)
  const pb = reader.read("https://x.org/m", b.signal)
  a.abort()
  await assert.rejects(pa, { name: "AbortError" })
  release()
  assert.equal(await pb, 3)
})

test("a queued read nobody waits for any more is dropped before it starts", async () => {
  const started: string[] = []
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const reader = createRecordReader(() => 1, {
    hostConcurrency: () => 1,
    fetch: async (url) => { started.push(url); await gate; return res(200) },
  })
  const first = reader.read("https://h.org/1")
  const ctrl = new AbortController()
  const second = reader.read("https://h.org/2", ctrl.signal)
  ctrl.abort()
  await assert.rejects(second, { name: "AbortError" })
  release()
  await first
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(started, ["https://h.org/1"])
  assert.equal(reader.settled("https://h.org/2"), false)
})

test("David Rumsey reads one at a time, others four", async () => {
  assert.equal(defaultHostConcurrency("www.davidrumsey.com"), 1)
  assert.equal(defaultHostConcurrency("gallica.bnf.fr"), 4)
  let active = 0
  let peak = 0
  const reader = createRecordReader(() => 1, {
    fetch: async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 2)); active--; return res(200) },
  })
  await Promise.all(Array.from({ length: 8 }, (_, i) => reader.read(`https://www.davidrumsey.com/luna/servlet/iiif/m/RUMSEY~8~1~${i}~1/manifest`)))
  assert.equal(peak, 1)
})

// The Allmaps ticks over every map in view, against a server that refuses
// bursts: every map gets its date (it used to be 2 out of 12, and at most
// 40 new maps per load were read at all).
test("Rumsey: every map in view gets its date despite 429s, past 40 maps", async () => {
  const N = 60
  const rumseyLuna = (recorded as Record<string, unknown>)["rumsey-luna"]
  const features = Array.from({ length: N }, (_, i) => ({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[[2.3, 48.8], [2.4, 48.8], [2.4, 48.9], [2.3, 48.8]]] },
    properties: { id: `https://annotations.allmaps.org/maps/${i.toString(16).padStart(16, "0")}`, resource: { id: `https://www.davidrumsey.com/luna/servlet/iiif/RUMSEY~8~1~${1000 + i}~1` } },
  }))
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ type: "FeatureCollection", features }))) as typeof fetch
  let fc
  try {
    fc = await loadAllmapsCoverage("allmapsRumsey", { getWest: () => 2.3, getSouth: () => 48.8, getEast: () => 2.4, getNorth: () => 48.9 })
  } finally { globalThis.fetch = realFetch }
  assert.equal(fc.features.length, N)
  // A burst of ten, then 429 until the client waits.
  let burst = 0
  const reader = createRecordReader((m) => ({ date: m ? { year: 1885, source: "metadata: Date" } : null }), {
    sleep: async () => { burst = 0 },
    fetch: async () => (++burst > 10 ? res(429) : res(200, rumseyLuna)),
  })
  let partials = 0
  // The bulk LUNA call down (lib/rumsey-batch.ts): every map read from its manifest.
  const batchDown = createRumseyBatch({ retries: 0, fetch: async () => res(503) })
  const ticks = await allmapsTicksOf("cat-rumsey", fc.features, undefined, () => { partials++ }, reader, batchDown)
  assert.equal(ticks.length, N)
  assert.ok(ticks.every((t) => new Date(t.dateMs).getUTCFullYear() === 1885))
  assert.ok(partials >= N, "ticks handed over as each read lands")
})
