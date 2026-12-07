// Run with: node scripts/test-lib.mjs lib/pose-codec.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { addSnapshots, decodeSnapshot, encodeSnapshot, POSE_KEYS, subtractSnapshots, type AppSnapshot } from "./pose-codec.ts"
import { channelsMove, frameRuns, frameSchedule, pickOf, stepRange, type DiscreteValue } from "./keyframe-steps.ts"

// The user's link of 2026-12-07: a still camera over the Rhine, Google Earth
// historical from the end of 2016 to the start of 2021, 10 s.
const POSE1 = '{"pose":{"lat":49.788955,"lng":8.511,"zoom":5.41,"pitch":0,"bearing":0,"roll":0,"vfov":36.869898,"refWidth":2560,"elevation":0},"discreteState":{"timeline:A":{"v":"ge-historical|1483142400000","o":1483142400000,"g":"ge-historical"}}}'
const POSE2_DELTA = '{"pose":{"lat":0,"lng":0,"zoom":0,"pitch":0,"bearing":0,"roll":0,"vfov":0,"refWidth":0,"elevation":0},"discreteState":{"timeline:A":{"v":"ge-historical|1609459200000","o":1609459200000,"g":"ge-historical"}}}'
const params = new URLSearchParams({
  viewMode: "2d", zoom: "5.41", lat: "49.789", lng: "8.511", showRasterBasemap: "true",
  basemapSourceA: "historical", dateA: "1514678400000", historicalActiveSourceA: "ge-historical",
  animPose1Delta: POSE1, animPose2Delta: POSE2_DELTA, animDuration: "10",
})
const LINK = `https://terrain-viewer.iconem.com/?${params}`

const camera = (s: AppSnapshot) => Object.fromEntries(POSE_KEYS.filter((k) => k !== "refWidth").map((k) => [k, s.pose[k]]))

function posesOf(link: string) {
  const q = new URL(link).searchParams
  const p1 = decodeSnapshot(q.get("animPose1Delta")!)
  const d2 = decodeSnapshot(q.get("animPose2Delta")!)
  assert.ok(p1 && d2, "both poses decode")
  return { q, p1: p1!, p2: addSnapshots(p1!, d2!) }
}

test("the user's link: both poses parse, pose 2 = pose 1 with the 2021 date", () => {
  assert.ok(LINK.includes("animPose1Delta=%7B%22pose%22"), "the JSON is URL-encoded")
  const { q, p1, p2 } = posesOf(LINK)
  assert.equal(Number(q.get("animDuration")), 10)
  assert.deepEqual(p1.pose, { lat: 49.788955, lng: 8.511, zoom: 5.41, pitch: 0, bearing: 0, roll: 0, vfov: 36.869898, refWidth: 2560, elevation: 0 })
  assert.deepEqual(p2.pose, p1.pose)
  assert.deepEqual(p1.numericState, {})
  assert.deepEqual(p1.discreteState, { "timeline:A": { v: "ge-historical|1483142400000", o: 1483142400000, g: "ge-historical" } })
  assert.deepEqual(p2.discreteState, { "timeline:A": { v: "ge-historical|1609459200000", o: 1609459200000, g: "ge-historical" } })
  // The camera does not move: the export renders once per date.
  assert.equal(channelsMove(camera(p1), camera(p2)), false)
})

test("the link as pasted (raw quotes and braces) and an old animFramesPerStep decode the same", () => {
  const raw = `https://terrain-viewer.iconem.com/?viewMode=2d&animPose1Delta=${POSE1}&animPose2Delta=${POSE2_DELTA}&animDuration=10&animFramesPerStep=4`
  const a = posesOf(raw); const b = posesOf(LINK)
  assert.deepEqual(a.p1, b.p1)
  assert.deepEqual(a.p2, b.p2)
})

test("the user's timelapse steps every shown tick from 2016-12-31 to 2021-01-01, one render each", () => {
  const { p1, p2 } = posesOf(LINK)
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
  const v = (source: string, iso: string): DiscreteValue => ({ id: `${source}|${day(iso)}`, label: iso, order: day(iso), group: source })
  // A timeline as the panel publishes it: Google Earth's yearly mosaics
  // with Wayback releases between them, ascending.
  const ticks = [
    v("ge-historical", "2015-12-31"), v("ge-historical", "2016-12-31"), v("wayback", "2017-06-14"),
    v("ge-historical", "2017-12-31"), v("ge-historical", "2018-12-31"), v("wayback", "2019-03-20"),
    v("ge-historical", "2019-12-31"), v("ge-historical", "2021-01-01"), v("ge-historical", "2022-01-01"),
  ]
  assert.equal(ticks[1].id, p1.discreteState!["timeline:A"].v)
  assert.equal(ticks[7].id, p2.discreteState!["timeline:A"].v)
  const range = stepRange(ticks, p1.discreteState!["timeline:A"], p2.discreteState!["timeline:A"])
  assert.deepEqual(range, [1, 2, 3, 4, 5, 6, 7])
  const { totalFrames } = frameSchedule({ durationSec: 10, fps: 60 })
  const runs = frameRuns({ totalFrames, moving: channelsMove(camera(p1), camera(p2)), stepLengths: [range.length] })
  assert.equal(runs.length, 7, `7 renders for ${totalFrames} frames`)
  // 600 frames over 7 dates: 85 or 86 frames (about 1.43 s) each.
  assert.equal(runs.reduce((n, r) => n + r.length, 0), 600)
  assert.ok(runs.every((r) => r.length === 85 || r.length === 86))
  assert.deepEqual(pickOf(ticks[7]), p2.discreteState!["timeline:A"])
})

test("encode, subtract and add round-trip a pose pair", () => {
  const { p1, p2 } = posesOf(LINK)
  const moved: AppSnapshot = { ...p2, pose: { ...p2.pose, zoom: 7, bearing: 30 }, numericState: { hillshadeOpacity: 0.5 } }
  const delta = subtractSnapshots(moved, p1)
  const back = addSnapshots(p1, decodeSnapshot(encodeSnapshot(delta))!)
  assert.equal(back.pose.zoom, 7)
  assert.equal(back.pose.bearing, 30)
  assert.deepEqual(back.discreteState, moved.discreteState)
  assert.equal(decodeSnapshot("not json"), null)
  assert.equal(decodeSnapshot('{"nope":1}'), null)
})
