// Run with: node scripts/test-lib.mjs lib/rainviewer.test.ts
// Offline: the frame list is lib/fixtures/rainviewer-weather-maps.json,
// recorded from api.rainviewer.com on 2026-12-04.
import test from "node:test"
import assert from "node:assert/strict"
import recorded from "./fixtures/rainviewer-weather-maps.json"
import { RAINVIEWER_FRAMES_URL, createFrameSource, fetchRainviewerTile, latestRadarFrame, parseRainviewerUrl, rainviewerTileUrl } from "./rainviewer"
import sources from "./custom-sources.json"

const json = recorded.weatherMaps

test("latestRadarFrame: the newest past frame of the recorded list", () => {
  const f = latestRadarFrame(json)
  assert.deepEqual(f, { host: "https://tilecache.rainviewer.com", path: "/v2/radar/4207a0bc53b1", time: 1796346600 })
  // Order does not matter.
  assert.deepEqual(latestRadarFrame({ ...json, radar: { ...json.radar, past: [...json.radar.past].reverse() } }), f)
})

test("latestRadarFrame: null without frames or host", () => {
  assert.equal(latestRadarFrame({ ...json, radar: { past: [], nowcast: [] } }), null)
  assert.equal(latestRadarFrame({ radar: json.radar }), null)
  assert.equal(latestRadarFrame(null), null)
  assert.equal(latestRadarFrame("nope"), null)
})

test("tile address: 256 px, Universal Blue, smoothed, snow colors", () => {
  const f = latestRadarFrame(json)!
  assert.equal(rainviewerTileUrl(f, 5, 16, 11), "https://tilecache.rainviewer.com/v2/radar/4207a0bc53b1/256/5/16/11/2/1_1.png")
})

test("parseRainviewerUrl", () => {
  assert.deepEqual(parseRainviewerUrl("rainviewer://5/16/11"), { z: 5, x: 16, y: 11 })
  assert.equal(parseRainviewerUrl("rainviewer://{z}/{x}/{y}"), null)
  assert.equal(parseRainviewerUrl("https://x/5/16/11"), null)
})

function stubFetch() {
  const calls: string[] = []
  let failNext = false
  const fn = (async (input: string | URL) => {
    const url = String(input)
    calls.push(url)
    if (url === RAINVIEWER_FRAMES_URL) {
      if (failNext) { failNext = false; return new Response("busy", { status: 503 }) }
      return new Response(JSON.stringify(json), { status: 200 })
    }
    return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 })
  }) as typeof fetch
  return { fn, calls, failOnce: () => { failNext = true } }
}

test("frame list: kept for its TTL, read again after, a failure not kept", async () => {
  const s = stubFetch()
  let t = 0
  const latest = createFrameSource(s.fn, () => t, 1000)
  await latest(); await latest()
  assert.equal(s.calls.length, 1)
  t = 1500
  await latest()
  assert.equal(s.calls.length, 2)
  t = 3000
  s.failOnce()
  await assert.rejects(latest(), /HTTP 503/)
  await latest()
  assert.equal(s.calls.length, 4)
})

test("fetchRainviewerTile: the latest frame's tile, refused past zoom 7", async () => {
  const s = stubFetch()
  const latest = createFrameSource(s.fn, () => 0)
  const bytes = await fetchRainviewerTile("rainviewer://5/16/11", latest, s.fn)
  assert.equal(bytes.byteLength, 4)
  assert.equal(s.calls.at(-1), "https://tilecache.rainviewer.com/v2/radar/4207a0bc53b1/256/5/16/11/2/1_1.png")
  await assert.rejects(fetchRainviewerTile("rainviewer://8/1/1", latest, s.fn), /zoom 8/)
})

test("Library entry: rainviewer:// stops at RainViewer's zoom 7 and credits it", () => {
  const all = Object.values(sources as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v : [])) as Record<string, unknown>[]
  const e = all.find((s) => s.url === "rainviewer://{z}/{x}/{y}")
  assert.ok(e, "no Library entry with the rainviewer:// address")
  assert.equal(e.maxzoom, 7)
  assert.equal(e.libraryGroup, "snow-weather")
  assert.match(String(e.attribution), /RainViewer/)
})
