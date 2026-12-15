// Run with: node scripts/test-lib.mjs lib/query-cache.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { bboxKey, createQueryCache } from "./query-cache.ts"

test("a view and the same view nudged share their key; a zoom step does not", () => {
  const v: [number, number, number, number] = [2.30, 48.84, 2.40, 48.88]
  assert.equal(bboxKey(v), bboxKey([2.3001, 48.8401, 2.4001, 48.8801]))
  assert.notEqual(bboxKey(v), bboxKey([2.325, 48.85, 2.375, 48.87]))
  assert.notEqual(bboxKey(v), bboxKey([3.30, 48.84, 3.40, 48.88]))
})

test("an answer is kept for the TTL, then asked again; failures are not kept", async () => {
  let t = 0
  const cache = createQueryCache<number>({ ttlMs: 1000, now: () => t })
  let calls = 0
  const run = async () => ++calls
  assert.equal(await cache.get("a", run), 1)
  assert.equal(await cache.get("a", run), 1)
  assert.equal(cache.peek("a"), 1)
  t = 1500
  assert.equal(cache.peek("a"), undefined)
  assert.equal(await cache.get("a", run), 2)
  await assert.rejects(cache.get("b", async () => { throw new Error("down") }))
  assert.equal(await cache.get("b", async () => 7), 7)
})

test("a running query is shared, and aborted only once every caller has left", async () => {
  const cache = createQueryCache<string>()
  let calls = 0
  let innerSignal: AbortSignal | undefined
  let release!: (v: string) => void
  const run = (s: AbortSignal) => { calls++; innerSignal = s; return new Promise<string>((r) => { release = r }) }
  const c1 = new AbortController(), c2 = new AbortController()
  const p1 = cache.get("k", run, c1.signal)
  const p2 = cache.get("k", run, c2.signal)
  assert.equal(calls, 1)
  c1.abort()
  await assert.rejects(p1, { name: "AbortError" })
  assert.equal(innerSignal!.aborted, false)
  release("done")
  assert.equal(await p2, "done")
  assert.equal(await cache.get("k", run), "done")
  assert.equal(calls, 1)

  // Every caller leaves: the query is aborted and forgotten.
  const c3 = new AbortController()
  const p3 = cache.get("z", run, c3.signal)
  c3.abort()
  await assert.rejects(p3, { name: "AbortError" })
  assert.equal(innerSignal!.aborted, true)
  const p4 = cache.get("z", run)
  assert.equal(calls, 3)
  release("again")
  assert.equal(await p4, "again")
})

test("the oldest entries go past the size cap", async () => {
  const cache = createQueryCache<number>({ max: 2 })
  await cache.get("a", async () => 1)
  await cache.get("b", async () => 2)
  await cache.get("a", async () => 9) // a used again: b is now the oldest
  await cache.get("c", async () => 3)
  assert.equal(cache.peek("a"), 1)
  assert.equal(cache.peek("b"), undefined)
  assert.equal(cache.size, 2)
})

test("a caller with no signal keeps the query alive when another one leaves", async () => {
  const c = createQueryCache<number>()
  const moved = new AbortController()
  const run = (sig: AbortSignal) => new Promise<number>((res, rej) => {
    const t = setTimeout(() => res(7), 5)
    sig.addEventListener("abort", () => { clearTimeout(t); rej(new Error("stopped")) })
  })
  const first = c.get("k", run, moved.signal)
  const second = c.get("k", run)
  moved.abort()
  await assert.rejects(first)
  assert.equal(await second, 7)
})
