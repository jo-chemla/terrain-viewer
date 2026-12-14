// Run with: node scripts/test-lib.mjs lib/max-bounds.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { fenceWithOverlays, sharedBounds, unionBounds, type LngLatBoundsTuple } from "./max-bounds.ts"
import { probeTitiler } from "./titiler-health.ts"

const IRELAND_INFOMAR: LngLatBoundsTuple = [-16, 50.5, -5.4, 56]
const PLATEAU_TOKYO: LngLatBoundsTuple = [139.563034, 35.532655, 139.917543, 35.817424]

test("the fence takes in every active vector overlay (INFOMAR off Ireland, PLATEAU in Tokyo)", () => {
  const fence = fenceWithOverlays([IRELAND_INFOMAR], [PLATEAU_TOKYO])!
  assert.deepEqual(fence, [-16, 35.532655, 139.917543, 56])
  // Both are inside it.
  for (const b of [IRELAND_INFOMAR, PLATEAU_TOKYO]) assert.ok(b[0] >= fence[0] && b[1] >= fence[1] && b[2] <= fence[2] && b[3] <= fence[3])
})

test("an overlay never creates a fence; a worldwide or unknown overlay adds nothing", () => {
  assert.equal(fenceWithOverlays([null, null], [PLATEAU_TOKYO]), null)
  assert.equal(fenceWithOverlays([], [PLATEAU_TOKYO]), null)
  assert.deepEqual(fenceWithOverlays([IRELAND_INFOMAR], [null]), IRELAND_INFOMAR)
  assert.deepEqual(fenceWithOverlays([IRELAND_INFOMAR], []), IRELAND_INFOMAR)
})

test("the views' footprints keep their rule (overlap, else union) before the overlays widen it", () => {
  const a: LngLatBoundsTuple = [0, 0, 10, 10], b: LngLatBoundsTuple = [5, 5, 15, 15], far: LngLatBoundsTuple = [100, 0, 110, 10]
  assert.deepEqual(fenceWithOverlays([a, b], []), sharedBounds([a, b]))
  assert.deepEqual(fenceWithOverlays([a, b], []), [5, 5, 10, 10])
  assert.deepEqual(fenceWithOverlays([a, far], []), [0, 0, 110, 10])
  assert.deepEqual(fenceWithOverlays([a, b], [far]), unionBounds([5, 5, 10, 10], far))
})

// ── The reprojection probe (lib/titiler-health.ts) ──────────────────────────
type Init = RequestInit | undefined
const fakeFetch = (answer: (url: string, init: Init) => Response | Error) => {
  const asked: { url: string; mode?: string }[] = []
  const f = (async (url: string, init?: RequestInit) => {
    asked.push({ url, mode: init?.mode })
    const a = answer(url, init)
    if (a instanceof Error) throw a
    return a
  }) as unknown as typeof fetch
  return { f, asked }
}

test("titiler probe: healthy with the origin cache key, no false alarm on a cached copy without CORS", async () => {
  const ok = fakeFetch(() => new Response("{}", { status: 200 }))
  assert.equal(await probeTitiler("https://titiler.xyz", ok.f), true)
  assert.match(ok.asked[0].url, /^https:\/\/titiler\.xyz\/healthz\?_origin=/)
  // CloudFront's copy without Access-Control-Allow-Origin: the CORS request
  // throws, the no-cors one gets an opaque answer: reachable.
  const cors = fakeFetch((_u, init) => (init?.mode === "no-cors" ? new Response(null, { status: 200 }) : new TypeError("Failed to fetch")))
  assert.equal(await probeTitiler("https://titiler.xyz", cors.f), true)
  assert.deepEqual(cors.asked.map((a) => a.mode), [undefined, "no-cors"])
})

test("titiler probe: a host that does not answer, or answers an error, is unreachable", async () => {
  const down = fakeFetch(() => new TypeError("Failed to fetch"))
  assert.equal(await probeTitiler("https://nowhere.example", down.f), false)
  const broken = fakeFetch(() => new Response("bad gateway", { status: 502 }))
  assert.equal(await probeTitiler("https://titiler.example", broken.f), false)
  const wrong = fakeFetch(() => new Response("not found", { status: 404 }))
  assert.equal(await probeTitiler("https://example.com/not-titiler", wrong.f), false)
})
