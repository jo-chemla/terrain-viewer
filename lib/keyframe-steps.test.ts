// Run with: node scripts/test-lib.mjs lib/keyframe-steps.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { channelsMove, frameProgress, frameRuns, frameSchedule, isStaticTopDown, pickOf, resolvePickIndex, runTiming, stepAt, stepRange, type DiscreteValue } from "./keyframe-steps.ts"

// A timeline like the panel publishes: Wayback releases with Google Earth
// captures between them, ascending dates.
const v = (id: string, order: number, group: string): DiscreteValue => ({ id, label: id, order, group })
const TICKS: DiscreteValue[] = [
  v("wayback|2014", 2014, "wayback"),
  v("ge|2015", 2015, "ge-historical"),
  v("wayback|2016", 2016, "wayback"),
  v("ge|2017", 2017, "ge-historical"),
  v("wayback|2018", 2018, "wayback"),
  v("wayback|2020", 2020, "wayback"),
]

test("a pick resolves by id, then nearest order in its group, then nearest overall", () => {
  assert.equal(resolvePickIndex(TICKS, { v: "wayback|2016", o: 2016, g: "wayback" }), 2)
  // The id is gone (a Wayback date moved): the nearest Wayback date wins over a nearer GE one.
  assert.equal(resolvePickIndex(TICKS, { v: "wayback|2017.1", o: 2017.1, g: "wayback" }), 4)
  // A group with no values left: the nearest of any group.
  assert.equal(resolvePickIndex(TICKS, { v: "bing|x", o: 2015.2, g: "bing" }), 1)
  assert.equal(resolvePickIndex(TICKS, { v: "nope" }), -1)
  assert.equal(resolvePickIndex(TICKS, undefined), -1)
  assert.deepEqual(pickOf(TICKS[1]), { v: "ge|2015", o: 2015, g: "ge-historical" })
})

test("stepping between two picks of one source walks every tick shown between them", () => {
  // Wayback to Wayback still visits the Google Earth captures in between:
  // the timelapse plays every date on the timeline.
  assert.deepEqual(stepRange(TICKS, pickOf(TICKS[0]), pickOf(TICKS[5])), [0, 1, 2, 3, 4, 5])
})

test("stepping is bounded by the two poses' dates, even when a pose's tick is filtered off", () => {
  // Pose 1 was on a Bing tick of 2014.5 that the timeline no longer shows,
  // pose 2 on 2018: the ticks from 2015 to 2018.
  assert.deepEqual(stepRange(TICKS, { v: "bing|2014.5", o: 2014.5, g: "bing" }, pickOf(TICKS[4])), [1, 2, 3, 4])
  // No tick between the two dates: the nearest ticks of each pick.
  assert.deepEqual(stepRange(TICKS, { v: "x", o: 2018.2 }, { v: "y", o: 2018.4 }), [4])
  // Picks without dates walk the index range.
  assert.deepEqual(stepRange(TICKS, { v: "ge|2015" }, { v: "wayback|2018" }), [1, 2, 3, 4])
})

test("stepping across sources walks every tick, backwards when pose 2 is older", () => {
  assert.deepEqual(stepRange(TICKS, pickOf(TICKS[1]), pickOf(TICKS[4])), [1, 2, 3, 4])
  assert.deepEqual(stepRange(TICKS, pickOf(TICKS[5]), pickOf(TICKS[0])), [5, 4, 3, 2, 1, 0])
  assert.deepEqual(stepRange(TICKS, pickOf(TICKS[2]), pickOf(TICKS[2])), [2])
  assert.deepEqual(stepRange(TICKS, { v: "missing" }, pickOf(TICKS[2])), [])
})

test("each step holds an equal share of the progress, the last reached at t = 1", () => {
  assert.deepEqual([0, 0.24, 0.25, 0.5, 0.74, 0.75, 0.999, 1].map((t) => stepAt(4, t)), [0, 0, 1, 2, 2, 3, 3, 3])
  assert.equal(stepAt(4, -1), 0)
  assert.equal(stepAt(4, 2), 3)
  assert.equal(stepAt(0, 0.5), -1)
  assert.equal(stepAt(3, NaN), 0)
})

test("the duration rules: frames = duration × fps, steps spread evenly", () => {
  assert.deepEqual(frameSchedule({ durationSec: 3, fps: 60 }), { totalFrames: 180, durationSec: 3 })
  assert.deepEqual(frameSchedule({ durationSec: 2.01, fps: 30 }), { totalFrames: 61, durationSec: 2.01 })
  assert.equal(frameSchedule({ durationSec: 0, fps: 30 }).totalFrames, 1)
  assert.equal(frameSchedule({ durationSec: 1, fps: NaN }).totalFrames, 30)
  // 10 s at 30 fps over 5 dates: every date holds exactly 60 frames.
  const { totalFrames } = frameSchedule({ durationSec: 10, fps: 30 })
  const counts = [0, 0, 0, 0, 0]
  for (let i = 0; i < totalFrames; i++) counts[stepAt(5, frameProgress(i, totalFrames))]++
  assert.deepEqual(counts, [60, 60, 60, 60, 60])
  // Awkward counts: no date skipped, shares differ by at most one frame.
  for (const steps of [2, 7, 13, 41]) for (const fps of [24, 30, 60]) {
    const total = frameSchedule({ durationSec: 7.3, fps }).totalFrames
    const c = new Array(steps).fill(0)
    for (let i = 0; i < total; i++) c[stepAt(steps, frameProgress(i, total))]++
    assert.ok(Math.max(...c) - Math.min(...c) <= 1, `steps ${steps} fps ${fps}: ${c}`)
  }
})

test("channels move only when a value shared by both records differs", () => {
  assert.equal(channelsMove({ lat: 1, zoom: 5, elevation: NaN }, { lat: 1, zoom: 5, elevation: NaN }), false)
  assert.equal(channelsMove({ lat: 1 }, { lat: 1.0000001 }), true)
  assert.equal(channelsMove({ elevation: NaN }, { elevation: 0 }), true)
  assert.equal(channelsMove({ a: 1, only1: 3 }, { a: 1, only2: 4 }), false)
})

test("a still camera renders each date once, held for its share of the duration", () => {
  // The user's case: camera static, 5 dates over 10 s at 60 fps.
  const { totalFrames } = frameSchedule({ durationSec: 10, fps: 60 })
  const t0 = performance.now()
  const runs = frameRuns({ totalFrames, moving: false, stepLengths: [5] })
  const ms = performance.now() - t0
  assert.equal(totalFrames, 600)
  assert.equal(runs.length, 5, "one render per date instead of 600")
  assert.deepEqual(runs.map((r) => runTiming(r, 60)), [0, 2, 4, 6, 8].map((timestamp) => ({ timestamp, duration: 2 })))
  assert.ok(ms < 50, `schedule built in ${ms.toFixed(2)} ms`)
  // Two views stepping different ranges: a new run whenever either steps.
  const two = frameRuns({ totalFrames: 12, moving: false, stepLengths: [2, 3] })
  assert.deepEqual(two, [{ start: 0, length: 4 }, { start: 4, length: 2 }, { start: 6, length: 2 }, { start: 8, length: 4 }])
  // Nothing steps and nothing moves: a single still frame for the whole video.
  assert.deepEqual(frameRuns({ totalFrames: 90, moving: false, stepLengths: [] }), [{ start: 0, length: 90 }])
})

test("a moving camera renders every frame; runs always cover the frames exactly", () => {
  const moving = frameRuns({ totalFrames: 180, moving: true, stepLengths: [12] })
  assert.equal(moving.length, 180)
  for (const [total, lengths] of [[600, [5]], [61, [7, 13]], [1, [4]], [180, [41]]] as [number, number[]][]) {
    const runs = frameRuns({ totalFrames: total, moving: false, stepLengths: lengths })
    let next = 0
    for (const r of runs) { assert.equal(r.start, next); assert.ok(r.length >= 1); next += r.length }
    assert.equal(next, total)
    // Every run's frames really show one step per track.
    for (const r of runs) for (const n of lengths) {
      const s = stepAt(n, frameProgress(r.start, total))
      assert.equal(stepAt(n, frameProgress(r.start + r.length - 1, total)), s)
    }
  }
})

test("place on map: only a still, top-down camera, any bearing", () => {
  const cam = { lat: 48.85, lng: 2.35, zoom: 14, pitch: 0, bearing: 0, roll: 0 }
  assert.equal(isStaticTopDown(cam, { ...cam }), true)
  assert.equal(isStaticTopDown(cam, { ...cam, bearing: 360 }), true)
  assert.equal(isStaticTopDown(cam, { ...cam, bearing: -0.001 }), true)
  assert.equal(isStaticTopDown(cam, { ...cam, pitch: 30 }), false)
  assert.equal(isStaticTopDown(cam, { ...cam, bearing: 12 }), false) // the camera turns
  const rotated = { ...cam, bearing: 37 } // rotated nadir
  assert.equal(isStaticTopDown(rotated, { ...rotated }), true)
  assert.equal(isStaticTopDown({ ...cam, bearing: 179.999 }, { ...cam, bearing: -180 }), true)
  assert.equal(isStaticTopDown(rotated, { ...rotated, pitch: 10 }), false)
  assert.equal(isStaticTopDown(rotated, { ...rotated, roll: 5 }), false)
  assert.equal(isStaticTopDown(cam, { ...cam, zoom: 14.5 }), false)
  assert.equal(isStaticTopDown(cam, { ...cam, lng: 2.36 }), false)
})
