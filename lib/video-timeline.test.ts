// Run with: node scripts/test-lib.mjs lib/video-timeline.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { cornersBounds, formatClock, frameCorners, nearestVideoDateIndex, videoDateIndexAt, videoTimeForDateIndex } from "./video-timeline.ts"

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`)

test("zoom 0, a 512 px frame centred on 0,0 covers the whole mercator world", () => {
  const [tl, tr, br, bl] = frameCorners({ lng: 0, lat: 0, zoom: 0, width: 512, height: 512 })
  near(tl[0], -180); near(tl[1], 85.0511287798, 1e-9)
  near(tr[0], 180); near(tr[1], 85.0511287798, 1e-9)
  near(br[0], 180); near(br[1], -85.0511287798, 1e-9)
  near(bl[0], -180); near(bl[1], -85.0511287798, 1e-9)
})

test("corners form a north-up rectangle centred on the camera", () => {
  const c = frameCorners({ lng: 2.35, lat: 48.85, zoom: 14, width: 1920, height: 1080 })
  near(c[0][1], c[1][1]); near(c[2][1], c[3][1]) // tops and bottoms level
  near(c[0][0], c[3][0]); near(c[1][0], c[2][0]) // sides vertical
  near((c[0][0] + c[1][0]) / 2, 2.35, 1e-12)
  // A CSS pixel spans 360 / (512 · 2^14) degrees of longitude.
  near(c[1][0] - c[0][0], (1920 * 360) / (512 * 2 ** 14), 1e-12)
})

test("frame size is in CSS pixels: twice the size covers twice the ground", () => {
  // The bug this guards: feeding canvas.width (device pixels, 2x on a
  // retina screen) where the CSS size belongs doubles the footprint.
  const css = frameCorners({ lng: 10, lat: 45, zoom: 12, width: 800, height: 600 })
  const dev = frameCorners({ lng: 10, lat: 45, zoom: 12, width: 1600, height: 1200 })
  near(dev[1][0] - dev[0][0], 2 * (css[1][0] - css[0][0]), 1e-12)
})

test("padding moves the centre into the padded box", () => {
  const plain = frameCorners({ lng: 0, lat: 0, zoom: 3, width: 1000, height: 500 })
  const padded = frameCorners({ lng: 0, lat: 0, zoom: 3, width: 1000, height: 500, padding: { left: 400 } })
  const px = 360 / (512 * 8)
  // The centre is 200 px right of the frame's middle: everything shifts 200 px west.
  near(padded[0][0], plain[0][0] - 200 * px, 1e-12)
  near(padded[1][0], plain[1][0] - 200 * px, 1e-12)
  near(padded[0][1], plain[0][1], 1e-12)
})

test("dates are spread evenly over the duration", () => {
  assert.equal(videoDateIndexAt(5, 0, 10), 0)
  assert.equal(videoDateIndexAt(5, 1.99, 10), 0)
  assert.equal(videoDateIndexAt(5, 2, 10), 1)
  assert.equal(videoDateIndexAt(5, 9.99, 10), 4)
  assert.equal(videoDateIndexAt(5, 10, 10), 4)
  assert.equal(videoDateIndexAt(0, 3, 10), -1)
  assert.equal(videoDateIndexAt(3, 1, 0), 0)
})

test("seeking to a date lands inside that date's slot", () => {
  for (let i = 0; i < 7; i++) assert.equal(videoDateIndexAt(7, videoTimeForDateIndex(7, i, 13.3), 13.3), i)
  assert.equal(videoTimeForDateIndex(4, 99, 8), 7) // clamped to the last slot
  assert.equal(videoTimeForDateIndex(0, 0, 8), 0)
})

test("nearest date and clock", () => {
  const dates = [{ ms: 100, label: "a" }, { ms: 200, label: "b" }, { ms: 400, label: "c" }]
  assert.equal(nearestVideoDateIndex(dates, 0), 0)
  assert.equal(nearestVideoDateIndex(dates, 160), 1)
  assert.equal(nearestVideoDateIndex(dates, 1e9), 2)
  assert.equal(nearestVideoDateIndex([], 5), -1)
  assert.equal(formatClock(65.4), "1:05")
  assert.equal(formatClock(3.4), "0:03")
  assert.equal(formatClock(NaN), "0:00")
})

test("cornersBounds: the box around the frame's four corners", () => {
  const c = frameCorners({ lng: 2.35, lat: 48.85, zoom: 14, width: 1920, height: 1080 })
  const b = cornersBounds(c)!
  near(b[0], c[0][0]); near(b[2], c[1][0]); near(b[1], c[2][1]); near(b[3], c[0][1])
  assert.equal(cornersBounds([]), null)
  assert.equal(cornersBounds([[0, 0], [NaN, 1]]), null)
})
