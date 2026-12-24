// The ring detector prototype (scripts/prototype-ring-detector.mjs) on made-up ground.
import test from "node:test"
import assert from "node:assert/strict"
import { detectRings } from "../scripts/prototype-ring-detector.mjs"

const N = 240
/** Relief in metres at 1 m per pixel: small repeatable noise plus what `add` draws. */
function ground(add: (x: number, y: number) => number) {
  const g = new Float32Array(N * N)
  let seed = 7
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 2 ** 32 - 0.5) * 0.06 }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) g[y * N + x] = noise() + add(x, y)
  return g
}
const bank = (d: number, halfWidth = 2.5, h = 0.5) => h * Math.exp(-(d * d) / (2 * halfWidth * halfWidth))

test("a closed ring bank is found at its place and radius", () => {
  const rings = detectRings(ground((x, y) => bank(Math.hypot(x - 90, y - 130) - 22)), N, N, 1)
  assert.equal(rings.length, 1, JSON.stringify(rings))
  const [r] = rings
  assert.ok(Math.hypot(r.x - 90, r.y - 130) <= 4, `centre ${r.x},${r.y}`)
  assert.ok(Math.abs(r.radiusM - 22) <= 4, `radius ${r.radiusM}`)
  assert.ok(r.heightM > 0.25 && r.completeness >= 0.9)
})

test("a straight bank, a mound and bare noise give no ring", () => {
  assert.deepEqual(detectRings(ground((x) => bank(x - 120)), N, N, 1), [])
  assert.deepEqual(detectRings(ground((x, y) => 1.2 * Math.exp(-((x - 120) ** 2 + (y - 120) ** 2) / (2 * 8 * 8))), N, N, 1), [])
  assert.deepEqual(detectRings(ground(() => 0), N, N, 1), [])
})

test("a ring open on a quarter of its circle is left out at the default, kept when asked", () => {
  const open = ground((x, y) => (Math.atan2(y - 120, x - 120) > Math.PI / 2 ? 0 : bank(Math.hypot(x - 120, y - 120) - 30)))
  assert.deepEqual(detectRings(open, N, N, 1), [])
  assert.equal(detectRings(open, N, N, 1, { minCompleteness: 0.7 }).length, 1)
})
