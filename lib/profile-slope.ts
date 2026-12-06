// Slope along an elevation profile, for the profile chart's "Color by slope"
// switch (components/TerrainControlPanel/elevation-profile-chart.tsx). The
// grade (rise over run, in percent) at each sample is read over a window
// centered on it, chosen from the samples alone, with no user parameter:
//
//   window = max(3 × sample spacing, 2 × DEM cell), at most a quarter of the
//            profile's length
//
// The sample spacing is the median step between valid samples. The DEM cell
// is estimated from the samples themselves: a DEM read by nearest pixel
// gives the same value to every sample that falls in one cell, so a profile
// sampled finer than its DEM shows runs of equal elevations, and the mean run
// length times the spacing is the cell size along the line (never less than
// the spacing). Two cells are the shortest run over which a DEM tells a slope
// rather than the staircase between its cells; three samples smooth the noise
// of a DEM finer than the sampling. Class colors are those of gpx.studio's
// slope coloring: one color per band of absolute grade, the same uphill and
// downhill.
import type { ProfilePoint } from "./elevation-query"

export interface SlopeClass { /** Lower bound of |grade|, %. */ min: number; color: string; label: string }

/** Bands of absolute grade, %, from gentle to steep. */
export const SLOPE_CLASSES: SlopeClass[] = [
  { min: 0, color: "#22c55e", label: "0–5" },
  { min: 5, color: "#eab308", label: "5–10" },
  { min: 10, color: "#f97316", label: "10–15" },
  { min: 15, color: "#b91c1c", label: "> 15" },
]

/** The band of a grade (%), uphill or downhill alike. */
export function slopeClassIndex(gradePct: number): number {
  const g = Math.abs(gradePct)
  for (let i = SLOPE_CLASSES.length - 1; i > 0; i--) if (g >= SLOPE_CLASSES[i].min) return i
  return 0
}

export interface ProfileSlopes {
  /** Grade (%) at each point of the input, null where it has no elevation. */
  grades: (number | null)[]
  spacingM: number
  cellM: number
  windowM: number
}

export function profileSlopes(points: ProfilePoint[]): ProfileSlopes {
  const grades: (number | null)[] = points.map(() => null)
  const idx: number[] = []
  for (let i = 0; i < points.length; i++) if (points[i].elevation !== null) idx.push(i)
  if (idx.length < 2) return { grades, spacingM: 0, cellM: 0, windowM: 0 }
  const d = idx.map((i) => points[i].distanceM)
  const e = idx.map((i) => points[i].elevation as number)
  const steps: number[] = []
  for (let k = 1; k < d.length; k++) if (d[k] > d[k - 1]) steps.push(d[k] - d[k - 1])
  steps.sort((a, b) => a - b)
  const spacingM = steps.length ? steps[Math.floor(steps.length / 2)] : 0
  const lengthM = d[d.length - 1] - d[0]
  if (!(spacingM > 0) || !(lengthM > 0)) { for (const i of idx) grades[i] = 0; return { grades, spacingM, cellM: 0, windowM: 0 } }
  let runs = 1
  for (let k = 1; k < e.length; k++) if (e[k] !== e[k - 1]) runs++
  const cellM = Math.max(spacingM, (spacingM * e.length) / runs)
  const windowM = Math.min(Math.max(3 * spacingM, 2 * cellM), lengthM / 4)
  // Elevation at a distance, linear between valid samples (j: a search hint).
  let j = 0
  const elevAt = (x: number): number => {
    if (x <= d[0]) return e[0]
    if (x >= d[d.length - 1]) return e[e.length - 1]
    while (j > 0 && d[j] > x) j--
    while (j < d.length - 2 && d[j + 1] < x) j++
    const span = d[j + 1] - d[j]
    return span > 0 ? e[j] + ((e[j + 1] - e[j]) * (x - d[j])) / span : e[j]
  }
  const half = windowM / 2
  for (let k = 0; k < idx.length; k++) {
    // Clipped at the ends: the first and last samples read a half window.
    const a = Math.max(d[0], d[k] - half), b = Math.min(d[d.length - 1], d[k] + half)
    grades[idx[k]] = b > a ? ((elevAt(b) - elevAt(a)) / (b - a)) * 100 : 0
  }
  return { grades, spacingM, cellM, windowM }
}

/** The slope band of each segment between consecutive samples with an
 *  elevation: the band of the mean grade of its two ends. One rule for the
 *  profile chart's colored segments and the line drawn on the map. */
export function slopeSegments(points: ProfilePoint[], grades: (number | null)[] = profileSlopes(points).grades): { from: number; to: number; band: number }[] {
  const out: { from: number; to: number; band: number }[] = []
  let prev = -1
  for (let i = 0; i < points.length; i++) {
    if (points[i].elevation === null) continue
    if (prev >= 0) out.push({ from: prev, to: i, band: slopeClassIndex(((grades[prev] as number) + (grades[i] as number)) / 2) })
    prev = i
  }
  return out
}

/** A MapLibre `line-gradient` for a line through `points`, each segment in
 *  its slope band's color (the chart's SLOPE_CLASSES): a `step` over
 *  `line-progress`, so the bands change sharply as on the chart. Progress
 *  is the distance along the profile over its length (the samples' own
 *  `distanceM`), or the sample index when the distances do not increase.
 *  Null when fewer than two samples have an elevation. */
export function slopeLineGradient(points: ProfilePoint[]): unknown[] | null {
  const segs = slopeSegments(points)
  if (!segs.length) return null
  const n = points.length
  const d0 = points[0].distanceM, len = points[n - 1].distanceM - d0
  let increasing = len > 0
  for (let i = 1; i < n && increasing; i++) if (!(points[i].distanceM >= points[i - 1].distanceM)) increasing = false
  const progress = (i: number) => (increasing ? (points[i].distanceM - d0) / len : i / (n - 1))
  const expr: unknown[] = ["step", ["line-progress"], SLOPE_CLASSES[segs[0].band].color]
  let band = segs[0].band, last = 0
  for (const s of segs.slice(1)) {
    if (s.band === band) continue
    const p = progress(s.from)
    if (!(p > last) || p >= 1) continue
    expr.push(p, SLOPE_CLASSES[s.band].color)
    band = s.band
    last = p
  }
  return expr
}
