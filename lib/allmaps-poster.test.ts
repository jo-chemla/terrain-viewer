// node scripts/test-lib.mjs lib/allmaps-poster.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { withRetries, TILE_TRIES } from "./allmaps-poster.ts"

const noSleep = async () => {}

test("a tile that fails is asked again, three times at most", async () => {
  // Fails twice (a server dropping a burst of requests), then comes.
  let calls = 0
  const waited: number[] = []
  const got = await withRetries(async () => { if (++calls < 3) throw new Error("reset"); return "tile" }, TILE_TRIES, [700, 2000], undefined, async (ms) => { waited.push(ms) })
  assert.equal(got, "tile")
  assert.equal(calls, 3)
  assert.deepEqual(waited, [700, 2000])
  // Never comes: the last error, after three tries, so the export ends and says so.
  calls = 0
  await assert.rejects(withRetries(async () => { calls++; throw new Error(`HTTP 503 (${calls})`) }, TILE_TRIES, [700, 2000], undefined, noSleep), /HTTP 503 \(3\)/)
  assert.equal(calls, 3)
})

test("a cancelled tile is not asked again", async () => {
  let calls = 0
  const abort = Object.assign(new Error("aborted"), { name: "AbortError" })
  await assert.rejects(withRetries(async () => { calls++; throw abort }, TILE_TRIES, [700, 2000], undefined, noSleep), /aborted/)
  assert.equal(calls, 1)
  // Cancelled while it waits before the next try.
  const controller = new AbortController()
  calls = 0
  await assert.rejects(withRetries(async () => { calls++; throw new Error("reset") }, TILE_TRIES, [700, 2000], controller.signal, async () => { controller.abort() }), /reset/)
  assert.equal(calls, 1)
})
