import type { DiscretePick } from "./keyframe-steps"

/*
 * Keyframe poses in the URL (animPose1Delta, animPose2Delta), used by the
 * Animation panel (CameraUtilities.tsx). Pure, so the decode path is
 * unit-tested: node scripts/test-lib.mjs lib/pose-codec.test.ts
 *
 * Compact JSON encode/decode of AppSnapshot for URL storage. A pose has 9 floats
 * (lat, lng, zoom, pitch, bearing, roll, vfov, refWidth, elevation) plus a variable-size
 * numericState map (only populated in "Complete" mode — see captureSnapshot).
 *
 * Format: `{"pose": {lat, lng, ...}, "numericState": {...}?}` — named keys rather
 * than a positional array, deliberately, for forward/backward compatibility: if a
 * pose field is ever added, removed, or reordered in CameraPose, an old encoded
 * URL still decodes correctly (missing fields fall back to DEFAULT_POSE below,
 * extra/unknown fields are ignored) instead of silently misreading values at the
 * wrong array index. The numericState object is omitted entirely when empty (the
 * common case: Smooth mode, or Complete mode where nothing besides camera differs).
 * Numbers are rounded to 6 decimals since raw float64 precision isn't meaningful
 * for lat/lng/opacity/etc and only adds digits. nuqs URL-encodes this string like
 * any other query value — no extra base64 layer needed.
 */

export interface CameraPose {
  lat: number
  lng: number
  zoom: number
  pitch: number
  bearing: number
  roll: number
  vfov: number
  refWidth: number
  /** Camera-target elevation (metres, MapLibre's `getCameraTargetElevation`).
   *  NaN when unknown: poses captured before this field existed encode it as
   *  null and decode to NaN, and every delta through NaN stays NaN, so
   *  playback falls back to the height held at play start for that pose. */
  elevation: number
}

export interface AppSnapshot {
  pose: CameraPose
  numericState: Record<string, number>
  /** Discrete tracks' values at capture (lib/keyframe-steps.ts), by track
   *  id: the historical timeline's tick per view. Stepped, never lerped.
   *  Complete mode only; absent on poses captured before it existed. */
  discreteState?: Record<string, DiscretePick>
}

export const POSE_KEYS: (keyof CameraPose)[] = [
  "lat", "lng", "zoom", "pitch", "bearing", "roll", "vfov", "refWidth", "elevation",
]

// Fallback values for decoding a pose that's missing fields (e.g. an older/newer
// URL than this build expects) — matches this app's own default camera view.
export const DEFAULT_POSE: CameraPose = {
  lat: 21.4208, lng: 0, zoom: 1.52, pitch: 0, bearing: 0, roll: 0, vfov: 36.869898, refWidth: 800, elevation: NaN,
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6

// ─── Encode ─────────────────────────────────────────────────────────────────────

export function encodeSnapshot(snap: AppSnapshot): string {
  const pose: Partial<Record<keyof CameraPose, number>> = {}
  for (const k of POSE_KEYS) pose[k] = round6(snap.pose[k])
  const numericEntries = Object.entries(snap.numericState)
  const obj: { pose: typeof pose; numericState?: Record<string, number>; discreteState?: Record<string, DiscretePick> } = { pose }
  if (numericEntries.length > 0) {
    obj.numericState = Object.fromEntries(numericEntries.map(([k, v]) => [k, round6(v)]))
  }
  if (snap.discreteState && Object.keys(snap.discreteState).length > 0) obj.discreteState = snap.discreteState
  return JSON.stringify(obj)
}

// ─── Decode ─────────────────────────────────────────────────────────────────────

export function decodeSnapshot(encoded: string): AppSnapshot | null {
  try {
    const obj = JSON.parse(encoded)
    if (!obj || typeof obj !== "object" || !obj.pose || typeof obj.pose !== "object") return null
    const pose = {} as CameraPose
    for (const k of POSE_KEYS) {
      const v = obj.pose[k]
      pose[k] = typeof v === "number" ? v : DEFAULT_POSE[k]
    }
    const numericState = obj.numericState && typeof obj.numericState === "object" ? obj.numericState : {}
    const discreteState: Record<string, DiscretePick> = {}
    if (obj.discreteState && typeof obj.discreteState === "object") {
      for (const [k, p] of Object.entries(obj.discreteState as Record<string, unknown>)) {
        const pick = p as Partial<DiscretePick> | null
        if (pick && typeof pick.v === "string") discreteState[k] = { v: pick.v, ...(typeof pick.o === "number" ? { o: pick.o } : {}), ...(typeof pick.g === "string" ? { g: pick.g } : {}) }
      }
    }
    return { pose, numericState, ...(Object.keys(discreteState).length ? { discreteState } : {}) }
  } catch {
    return null
  }
}

// ─── Delta helpers ──────────────────────────────────────────────────────────
// pose2 is stored in the URL as a delta from pose1 rather than an absolute
// snapshot — deltas are small numbers so there's no need for a fancier
// compressed encoding, but we still run them through the same compact binary
// codec above since it already handles the numericState map generically.

export function subtractSnapshots(a: AppSnapshot, b: AppSnapshot): AppSnapshot {
  const pose = {} as CameraPose
  for (const k of POSE_KEYS) pose[k] = a.pose[k] - b.pose[k]
  const numericState: Record<string, number> = {}
  // Only keep keys that actually changed between the two captures — a field
  // overridden identically in both poses (or only in one, diffing against the
  // implicit 0) would otherwise pad the delta with pointless `key: 0` entries.
  for (const k of Object.keys(a.numericState)) {
    const delta = a.numericState[k] - (b.numericState[k] ?? 0)
    if (delta !== 0) numericState[k] = delta
  }
  // Discrete values cannot be subtracted: the "delta" carries pose 2's own
  // picks, absolute (addSnapshots lays them over pose 1's).
  return { pose, numericState, ...(a.discreteState && Object.keys(a.discreteState).length ? { discreteState: a.discreteState } : {}) }
}

export function addSnapshots(a: AppSnapshot, delta: AppSnapshot): AppSnapshot {
  const pose = {} as CameraPose
  for (const k of POSE_KEYS) pose[k] = a.pose[k] + delta.pose[k]
  const numericState: Record<string, number> = {}
  for (const k of Object.keys(delta.numericState)) numericState[k] = (a.numericState[k] ?? 0) + delta.numericState[k]
  const discreteState = { ...(a.discreteState ?? {}), ...(delta.discreteState ?? {}) }
  return { pose, numericState, ...(Object.keys(discreteState).length ? { discreteState } : {}) }
}

