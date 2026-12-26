// The detectors of closed earthworks (scripts/earthwork-detectors.mjs) on
// made-up ground: what they must find and what they must leave. Their counts
// on real sites are in docs/content/docs/features/forest-screening.mdx.
import test from "node:test"
import assert from "node:assert/strict"
import { detectEnclosures, fineRelief, shapeOf } from "../scripts/earthwork-detectors.mjs"

const N = 260
/** Heights in metres at 1 m per pixel: a gentle slope, small repeatable noise, and what `add` draws. */
function ground(add: (x: number, y: number) => number) {
  const g = new Float32Array(N * N)
  let seed = 7
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 2 ** 32 - 0.5) * 0.06 }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) g[y * N + x] = 200 + 0.05 * x + 0.02 * y + noise() + add(x, y)
  return g
}
const bank = (d: number, halfWidth = 2, h = 0.5) => h * Math.exp(-(d * d) / (2 * halfWidth * halfWidth))
const detect = (g: Float32Array, options = {}) => detectEnclosures(fineRelief(g, N, N, 1), N, N, 1, options)
/** Signed distance to the outline of a rectangle of half sides a, b turned by `deg` around (cx, cy). */
function toRectangle(x: number, y: number, cx: number, cy: number, a: number, b: number, deg: number) {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180)
  const u = Math.abs((x - cx) * c + (y - cy) * s) - a, v = Math.abs(-(x - cx) * s + (y - cy) * c) - b
  return u > 0 || v > 0 ? Math.hypot(Math.max(u, 0), Math.max(v, 0)) : Math.max(u, v)
}

test("the fine relief keeps a bank and drops the slope under it", () => {
  const relief = fineRelief(ground((x) => bank(x - 130)), N, N, 1)
  assert.ok(relief[130 * N + 130] > 0.3 && relief[130 * N + 130] < 0.5, String(relief[130 * N + 130]))
  assert.ok(Math.abs(relief[130 * N + 60]) < 0.05)
  // A hole stays a hole and does not spread.
  const holed = ground(() => 0); holed[100 * N + 100] = NaN
  const r = fineRelief(holed, N, N, 1)
  assert.ok(Number.isNaN(r[100 * N + 100]) && Number.isFinite(r[100 * N + 101]))
})

test("a ring bank is found at its place and size, as a ring", () => {
  const found = detect(ground((x, y) => bank(Math.hypot(x - 90, y - 150) - 22)))
  assert.equal(found.length, 1, JSON.stringify(found))
  const [r] = found
  assert.equal(r.kind, "ring"); assert.equal(r.polarity, "bank")
  assert.ok(Math.hypot(r.x - 90, r.y - 150) <= 3, `centre ${r.x},${r.y}`)
  assert.ok(Math.abs(r.sizeM - 44) <= 4, `diameter ${r.sizeM}`)
  assert.ok(r.completeness >= 0.95 && r.heightM > 0.2 && r.score > 0.6, JSON.stringify(r))
})

test("a ring ditch is found as a ditch", () => {
  const found = detect(ground((x, y) => -bank(Math.hypot(x - 130, y - 130) - 15)))
  assert.equal(found.length, 1, JSON.stringify(found))
  assert.equal(found[0].kind, "ring"); assert.equal(found[0].polarity, "ditch")
  assert.ok(Math.abs(found[0].sizeM - 30) <= 3)
})

test("a four-sided bank is found as a rectangle, with its sides and its angle", () => {
  const found = detect(ground((x, y) => bank(toRectangle(x, y, 130, 120, 43, 38, 20))))
  assert.equal(found.length, 1, JSON.stringify(found))
  const [r] = found
  assert.equal(r.kind, "rectangle")
  assert.ok(Math.hypot(r.x - 130, r.y - 120) <= 4, `centre ${r.x},${r.y}`)
  assert.ok(Math.abs(r.sizeM - 86) <= 8 && Math.abs((r.widthM ?? 0) - 76) <= 8, `${r.sizeM} x ${r.widthM}`)
  assert.ok(Math.abs((r.angle ?? 0) - 20) <= 6, `angle ${r.angle}`)
  // Asked for rings only, a rectangle is not answered.
  assert.deepEqual(detect(ground((x, y) => bank(toRectangle(x, y, 130, 120, 43, 38, 20))), { kinds: ["rings"] }), [])
})

test("a straight bank, a mound, scattered small mounds and bare noise give nothing", () => {
  assert.deepEqual(detect(ground((x) => bank(x - 120))), [])
  assert.deepEqual(detect(ground((x, y) => 1.2 * Math.exp(-((x - 130) ** 2 + (y - 130) ** 2) / (2 * 8 * 8)))), [])
  assert.deepEqual(detect(ground(() => 0)), [])
  // Tree-throw mounds: dots of 0.4 m every 9 m or so. The median across the ray removes them.
  assert.deepEqual(detect(ground((x, y) => { const dx = ((x * 7 + y * 3) % 9) - 4, dy = ((y * 5 + x) % 9) - 4; return 0.4 * Math.exp(-(dx * dx + dy * dy) / 2) })), [])
})

test("a ring open on a third of its circle is left out at the default, kept when asked", () => {
  const open = ground((x, y) => { const a = Math.atan2(y - 130, x - 130); return a > 0 && a < (2 * Math.PI) / 3 ? 0 : bank(Math.hypot(x - 130, y - 130) - 30) })
  assert.deepEqual(detect(open), [])
  const asked = detectEnclosures(fineRelief(open, N, N, 1), N, N, 1, { minCompleteness: 0.6, maxGapShare: 0.4 })
  assert.equal(asked.length, 1, JSON.stringify(asked))
  assert.ok(asked[0].completeness < 0.9 && Math.hypot(asked[0].x - 130, asked[0].y - 130) <= 6 && Math.abs(asked[0].sizeM - 60) <= 6, JSON.stringify(asked[0]))
})

test("the shape of points: a ring, a rectangle", () => {
  const circle = Array.from({ length: 48 }, (_, k) => [50 + 20 * Math.cos((k * Math.PI) / 24), 50 + 20 * Math.sin((k * Math.PI) / 24)])
  const c = shapeOf(circle)
  assert.ok(c.ringError < 0.01 && c.rectError > 0.05 && Math.abs(c.radius - 20) < 0.1, JSON.stringify(c))
  const square = Array.from({ length: 48 }, (_, k) => { const a = (k * Math.PI) / 24, m = Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a))); return [50 + (20 * Math.cos(a)) / m, 50 + (20 * Math.sin(a)) / m] })
  const s = shapeOf(square)
  assert.ok(s.rectError < 0.02 && s.ringError > 0.08 && Math.abs(s.a - 20) < 1.5 && Math.abs(s.b - 20) < 1.5, JSON.stringify(s))
})
