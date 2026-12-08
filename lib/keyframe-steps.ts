// Discrete keyframe tracks: state that steps through an ordered list of
// values instead of interpolating (the historical timeline's dates first,
// one release per step). A track is published by whoever owns the list
// (historical-timeline-panel.tsx publishes one per historical view) into
// discreteTracksAtom; the Animation panel (CameraUtilities.tsx) records the
// current value of each track in a pose, and between two poses steps from
// pose 1's value to pose 2's, one index at a time.
//
// Pure and React-free apart from the atom, so the stepping and the frame
// schedule are unit-tested: node scripts/test-lib.mjs lib/keyframe-steps.test.ts

import { atom } from "jotai"

/** One value of a track. `order` (a date for the timeline) finds the nearest
 *  value when the exact id is gone (a Wayback tick whose date moved when its
 *  real capture date arrived) and bounds the stepping; `group` (the
 *  timeline's source) prefers a value of the same source when the id is gone. */
export interface DiscreteValue { id: string; label: string; order?: number; group?: string }

export interface DiscreteTrack {
  /** Stable id, e.g. "timeline:A". */
  id: string
  label: string
  /** Ordered values (ascending `order` for the timeline). */
  values: DiscreteValue[]
  /** Index of the value the app shows now, -1 when none. */
  currentIndex: number
  /** App-state fields the track writes: left out of a pose's interpolated
   *  numeric state (a date in epoch ms must never be lerped). */
  ownedFields: string[]
  /** Put values[index] on the app. */
  apply: (index: number) => void
}

/** What a pose stores for one track: the value's id, order and group. */
export interface DiscretePick { v: string; o?: number; g?: string }

export const discreteTracksAtom = atom<Record<string, DiscreteTrack>>({})

export function pickOf(value: DiscreteValue): DiscretePick {
  const p: DiscretePick = { v: value.id }
  if (value.order != null && Number.isFinite(value.order)) p.o = value.order
  if (value.group != null) p.g = value.group
  return p
}

/** Index of a stored pick in a track's values: the exact id, else the
 *  nearest `order` in the same group, else the nearest `order` overall, else -1. */
export function resolvePickIndex(values: DiscreteValue[], pick: DiscretePick | undefined): number {
  if (!pick) return -1
  const exact = values.findIndex((v) => v.id === pick.v)
  if (exact !== -1) return exact
  if (pick.o == null) return -1
  const nearest = (sameGroup: boolean) => {
    let best = -1; let bestDist = Infinity
    values.forEach((v, i) => {
      if (v.order == null || (sameGroup && v.group !== pick.g)) return
      const d = Math.abs(v.order - pick.o!)
      if (d < bestDist) { bestDist = d; best = i }
    })
    return best
  }
  const inGroup = pick.g != null ? nearest(true) : -1
  return inGroup !== -1 ? inGroup : nearest(false)
}

/** The indices (into `values`) a stepping visits from pick `from` to pick
 *  `to`, in playing order: every value between the two picks' dates, both
 *  ends included, whatever its group. The values are the ticks the timeline
 *  shows now (its sources and pills that are on), so the timelapse plays
 *  exactly the dates on screen between Pose 1 and Pose 2, backwards when
 *  pose 2 is older. Without dates (or when no value lies between them, a
 *  pick whose ticks were all filtered off) it walks the index range between
 *  the two resolved picks. Empty when either pick cannot be found. */
export function stepRange(values: DiscreteValue[], from: DiscretePick | undefined, to: DiscretePick | undefined): number[] {
  const a = resolvePickIndex(values, from)
  const b = resolvePickIndex(values, to)
  if (a === -1 || b === -1) return []
  const out: number[] = []
  const fo = from?.o; const tob = to?.o
  if (fo != null && tob != null && Number.isFinite(fo) && Number.isFinite(tob)) {
    const lo = Math.min(fo, tob); const hi = Math.max(fo, tob)
    values.forEach((v, i) => { if (v.order != null && v.order >= lo && v.order <= hi) out.push(i) })
    if (out.length) return fo <= tob ? out : out.reverse()
  }
  const lo = Math.min(a, b); const hi = Math.max(a, b)
  for (let i = lo; i <= hi; i++) out.push(i)
  return a <= b ? out : out.reverse()
}

/** Which step of an n-step range a linear progress t (0..1) shows: each step
 *  holds an equal share of the timeline, the last one reached at t = 1.
 *  Linear on purpose: an eased t would rush the middle dates. */
export function stepAt(n: number, t: number): number {
  if (n <= 0) return -1
  const c = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0))
  return Math.min(n - 1, Math.floor(c * n))
}

/** Frame count of an animation: duration × fps, at least one frame. The
 *  discrete steps share it evenly (stepAt), so a 10 s timelapse of 5 dates
 *  holds each date 2 s whatever the frame rate. */
export function frameSchedule(o: { durationSec: number; fps: number }): { totalFrames: number; durationSec: number } {
  const fps = o.fps > 0 && Number.isFinite(o.fps) ? o.fps : 30
  const durationSec = Number.isFinite(o.durationSec) ? Math.max(0, o.durationSec) : 0
  return { totalFrames: Math.max(1, Math.ceil(durationSec * fps)), durationSec }
}

/** Progress of frame i of `total` (0 for the first, never 1: the existing
 *  export's convention). Frame i shows step stepAt(n, i / total). */
export const frameProgress = (i: number, total: number) => (total > 0 ? i / total : 0)

/** True when some channel present in both records has a different value
 *  (NaN equals NaN: an unknown elevation on both poses stays unknown). A
 *  channel in one record only is not interpolated (lerpNumericMaps keeps
 *  the first value), so it never moves. */
export function channelsMove(a: Record<string, number>, b: Record<string, number>): boolean {
  for (const k of Object.keys(a)) {
    if (!(k in b)) continue
    const x = a[k]; const y = b[k]
    if (x !== y && !(Number.isNaN(x) && Number.isNaN(y))) return true
  }
  return false
}

/** Consecutive frames that show the same picture: rendered and captured
 *  once, then held for `length` frames (one encoded sample of length / fps
 *  seconds). */
export interface FrameRun { start: number; length: number }

/** The export's frames grouped into runs of identical pictures. When any
 *  continuous channel moves (camera, interpolated numbers) every frame
 *  differs; otherwise a frame differs from the previous one only when a
 *  discrete track changes step, so a still-camera timelapse costs one
 *  render per date. `stepLengths` are the stepped tracks' range lengths. */
export function frameRuns(o: { totalFrames: number; moving: boolean; stepLengths: number[] }): FrameRun[] {
  const total = Math.max(0, Math.floor(o.totalFrames))
  if (o.moving) return Array.from({ length: total }, (_, i) => ({ start: i, length: 1 }))
  const runs: FrameRun[] = []
  let prev = ""
  for (let i = 0; i < total; i++) {
    const key = o.stepLengths.map((n) => stepAt(n, frameProgress(i, total))).join(",")
    if (runs.length && key === prev) runs[runs.length - 1].length++
    else runs.push({ start: i, length: 1 })
    prev = key
  }
  return runs
}

/** A run's sample timing in seconds. */
export const runTiming = (r: FrameRun, fps: number) => ({ timestamp: r.start / fps, duration: r.length / fps })

/** True when the two cameras are the same and top-down (nadir: pitch and
 *  roll 0, any bearing, the same on both): the only renders "Place on map"
 *  can drape back onto the map from four corners, rotated by the bearing
 *  (lib/video-timeline.ts frameCorners). */
export function isStaticTopDown(
  a: { lat: number; lng: number; zoom: number; pitch: number; bearing: number; roll?: number },
  b: { lat: number; lng: number; zoom: number; pitch: number; bearing: number; roll?: number },
): boolean {
  const near = (x: number, y: number, eps: number) => Math.abs(x - y) <= eps
  const signedBearing = (deg: number) => { const d = ((deg % 360) + 360) % 360; return d > 180 ? d - 360 : d }
  const flat = (p: typeof a) => near(p.pitch, 0, 0.01) && near(p.roll ?? 0, 0, 0.01)
  return flat(a) && flat(b) && near(signedBearing(a.bearing - b.bearing), 0, 0.01) && near(a.lat, b.lat, 1e-7) && near(a.lng, b.lng, 1e-7) && near(a.zoom, b.zoom, 1e-6)
}
