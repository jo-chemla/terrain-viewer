// Run with: node scripts/test-lib.mjs lib/keyframe-steps.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { frameProgress, frameSchedule, isStaticTopDown, pickOf, resolvePickIndex, stepAt, stepRange, type DiscreteValue } from "./keyframe-steps.ts"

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

test("frames per step: every step gets exactly k frames and the duration follows", () => {
  const s = frameSchedule({ durationSec: 3, fps: 4, steps: 12, framesPerStep: 1 })
  assert.deepEqual(s, { totalFrames: 12, durationSec: 3, stepped: true })
  const k = 3
  const sched = frameSchedule({ durationSec: 99, fps: 30, steps: 5, framesPerStep: k })
  assert.equal(sched.totalFrames, 15)
  assert.equal(sched.durationSec, 0.5)
  // Frame i shows step floor(i / k): no step is skipped or doubled.
  const steps = Array.from({ length: sched.totalFrames }, (_, i) => stepAt(5, frameProgress(i, sched.totalFrames)))
  assert.deepEqual(steps, [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4])
})

test("frames per step for awkward counts still lands every frame on floor(i / k)", () => {
  for (const steps of [2, 7, 13, 41]) for (const k of [1, 2, 5]) {
    const { totalFrames } = frameSchedule({ durationSec: 1, fps: 60, steps, framesPerStep: k })
    for (let i = 0; i < totalFrames; i++) assert.equal(stepAt(steps, frameProgress(i, totalFrames)), Math.floor(i / k), `steps ${steps} k ${k} i ${i}`)
  }
})

test("without frames per step (or a single step) the duration rules", () => {
  assert.deepEqual(frameSchedule({ durationSec: 3, fps: 60, steps: 12, framesPerStep: 0 }), { totalFrames: 180, durationSec: 3, stepped: false })
  assert.deepEqual(frameSchedule({ durationSec: 2.01, fps: 30, steps: 1, framesPerStep: 4 }), { totalFrames: 61, durationSec: 2.01, stepped: false })
  assert.equal(frameSchedule({ durationSec: 0, fps: 30, steps: 0, framesPerStep: 0 }).totalFrames, 1)
})

test("place on map: only a still, top-down, north-up camera", () => {
  const cam = { lat: 48.85, lng: 2.35, zoom: 14, pitch: 0, bearing: 0, roll: 0 }
  assert.equal(isStaticTopDown(cam, { ...cam }), true)
  assert.equal(isStaticTopDown(cam, { ...cam, bearing: 360 }), true)
  assert.equal(isStaticTopDown(cam, { ...cam, bearing: -0.001 }), true)
  assert.equal(isStaticTopDown(cam, { ...cam, pitch: 30 }), false)
  assert.equal(isStaticTopDown(cam, { ...cam, bearing: 12 }), false)
  assert.equal(isStaticTopDown(cam, { ...cam, zoom: 14.5 }), false)
  assert.equal(isStaticTopDown(cam, { ...cam, lng: 2.36 }), false)
})
