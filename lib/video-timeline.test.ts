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

// Corners back to mercator pixels, relative to the camera centre.
const TILE = 512
const mx = (lng: number) => (lng + 180) / 360
const my = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2
const px = (c: readonly [number, number], o: { lng: number; lat: number; zoom: number }) => {
  const w = TILE * 2 ** o.zoom
  return [(mx(c[0]) - mx(o.lng)) * w, (my(c[1]) - my(o.lat)) * w]
}

test("bearing 90: the frame turns a quarter clockwise around its centre", () => {
  const cam = { lng: 2.35, lat: 48.85, zoom: 14 }
  const c = frameCorners({ ...cam, width: 800, height: 400, bearing: 90 })
  // East at the top: the frame's top left lies north-east of the centre,
  // its top right south-east (screen x → south, screen up → east).
  const [tl, tr, br, bl] = c.map((k) => px(k, cam))
  near(tl[0], 200, 1e-6); near(tl[1], -400, 1e-6)
  near(tr[0], 200, 1e-6); near(tr[1], 400, 1e-6)
  near(br[0], -200, 1e-6); near(br[1], 400, 1e-6)
  near(bl[0], -200, 1e-6); near(bl[1], -400, 1e-6)
  // Centre preserved.
  near((c[0][0] + c[2][0]) / 2, cam.lng, 1e-9)
  near((my(c[0][1]) + my(c[2][1])) / 2, my(cam.lat), 1e-12)
})

test("bearing 45: corners rotated, sides kept, centre preserved", () => {
  const cam = { lng: -73.98, lat: 40.75, zoom: 13 }
  const flat = frameCorners({ ...cam, width: 1000, height: 600 }).map((k) => px(k, cam))
  const rot = frameCorners({ ...cam, width: 1000, height: 600, bearing: 45 }).map((k) => px(k, cam))
  const r = Math.SQRT1_2
  for (let i = 0; i < 4; i++) {
    const [x, y] = flat[i]
    near(rot[i][0], x * r - y * r, 1e-6)
    near(rot[i][1], x * r + y * r, 1e-6)
  }
  // Same side lengths, in frame order.
  const len = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1])
  near(len(rot[0], rot[1]), 1000, 1e-6); near(len(rot[1], rot[2]), 600, 1e-6)
  // Diagonals cross at the camera centre.
  near((rot[0][0] + rot[2][0]) / 2, 0, 1e-6); near((rot[0][1] + rot[2][1]) / 2, 0, 1e-6)
  near((rot[1][0] + rot[3][0]) / 2, 0, 1e-6); near((rot[1][1] + rot[3][1]) / 2, 0, 1e-6)
})

test("bearing turns around the padded centre point, not the frame middle", () => {
  const cam = { lng: 0, lat: 0, zoom: 3 }
  const c = frameCorners({ ...cam, width: 1000, height: 500, padding: { left: 400 }, bearing: 180 }).map((k) => px(k, cam))
  // Centre point 700 px from the left: unrotated, the top left is at (-700, -250).
  near(c[0][0], 700, 1e-6); near(c[0][1], 250, 1e-6)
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
