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
// of a DEM finer than the sampling. One color per band of absolute grade,
// the same uphill and downhill. The bands come from a scheme (SLOPE_SCHEMES,
// the select next to the switch): the default is gpx.studio's slope coloring;
// the others follow trail, road and avalanche references, cited in
// docs/content/docs/features/elevation-picker.mdx.
import type { ProfilePoint } from "./elevation-query"

export interface SlopeClass { /** Lower bound of |grade|, %. */ min: number; color: string; label: string }

/** Bands of absolute grade, %, from gentle to steep (the default scheme). */
export const SLOPE_CLASSES: SlopeClass[] = [
  { min: 0, color: "#22c55e", label: "0–5" },
  { min: 5, color: "#eab308", label: "5–10" },
  { min: 10, color: "#f97316", label: "10–15" },
  { min: 15, color: "#b91c1c", label: "> 15" },
]

export type SlopeSchemeId = "default" | "hiking" | "road" | "avalanche"
export interface SlopeScheme {
  id: SlopeSchemeId
  name: string
  /** The unit the bands are labelled in; `min` is always a grade in %. */
  unit: "%" | "°"
  classes: SlopeClass[]
  /** One line on where the bounds come from (the select's tooltip). */
  basis: string
}

/** Grade (%) of a slope angle (degrees). */
const pctOfDeg = (deg: number) => Math.tan((deg * Math.PI) / 180) * 100
/** Bands from ascending bounds in the scheme's unit, one color per band. */
const bands = (bounds: number[], colors: string[], unit: "%" | "°"): SlopeClass[] =>
  colors.map((color, i) => ({
    min: i === 0 ? 0 : unit === "°" ? pctOfDeg(bounds[i - 1]) : bounds[i - 1],
    color,
    label: i === 0 ? `< ${bounds[0]}` : i === colors.length - 1 ? `> ${bounds[i - 1]}` : `${bounds[i - 1]}–${bounds[i]}`,
  }))

export const SLOPE_SCHEMES: SlopeScheme[] = [
  { id: "default", name: "Default (5 % bands)", unit: "%", classes: SLOPE_CLASSES,
    basis: "gpx.studio's slope coloring: bands of 5 % grade" },
  // US Forest Service trail design grades (FSH 2309.18, Trail Fundamentals):
  // 5 % the target of a fully developed (accessible) trail, 10 % the
  // sustainable average, 15 / 25 / 40 % the short-pitch maximums of trail
  // classes 4, 3 and 1; beyond 40 % no trail is designed: scrambling.
  { id: "hiking", name: "Hiking (trail grades)", unit: "%",
    classes: bands([5, 10, 15, 25, 40], ["#22c55e", "#84cc16", "#eab308", "#f97316", "#dc2626", "#7f1d1d"], "%"),
    basis: "US Forest Service trail design grades: 5 % accessible, 10 % sustainable average, 15, 25 and 40 % short-pitch maximums of trail classes 4, 3 and 1" },
  // Road and cycling grades in 3 % steps: freeways are held to 3-6 % (AASHTO),
  // and AASHTO's bicycle guide limits a 9 % grade to about 60 m, 12 % and
  // over to a few metres; climb profiles color in the same steps.
  { id: "road", name: "Road / cycling (3 % steps)", unit: "%",
    classes: bands([3, 6, 9, 12, 15], ["#22c55e", "#a3e635", "#eab308", "#f97316", "#dc2626", "#111827"], "%"),
    basis: "Road grades in 3 % steps: freeways held to 3-6 % (AASHTO), bicycle paths limit 9 % and steeper grades to short lengths" },
  // Slope angle for avalanche terrain: slab avalanches start mostly between
  // 30 and 45°; SLF calls > 30° steep, > 35° very steep, > 40° extremely steep;
  // swisstopo's slope classes over 30° (from SLF) color the same steps.
  { id: "avalanche", name: "Ski / avalanche (degrees)", unit: "°",
    classes: bands([25, 30, 35, 40, 45], ["#22c55e", "#facc15", "#f97316", "#dc2626", "#a21caf", "#1e1b4b"], "°"),
    basis: "Slope angle in degrees: SLF's steep (30°), very steep (35°) and extremely steep (40°) terrain, where slab avalanches start" },
]

/** The scheme of an id, the default for anything else (an old stored value). */
export function slopeScheme(id: string | null | undefined): SlopeScheme {
  return SLOPE_SCHEMES.find((s) => s.id === id) ?? SLOPE_SCHEMES[0]
}

/** The band of a grade (%), uphill or downhill alike. */
export function slopeClassIndex(gradePct: number, classes: SlopeClass[] = SLOPE_CLASSES): number {
  const g = Math.abs(gradePct)
  for (let i = classes.length - 1; i > 0; i--) if (g >= classes[i].min) return i
  return 0
}

/** A grade (%) in a scheme's unit, signed, for the chart's hover readout. */
export function formatGrade(gradePct: number, unit: "%" | "°"): string {
  const v = unit === "°" ? (Math.atan(gradePct / 100) * 180) / Math.PI : gradePct
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}${unit === "°" ? "°" : " %"}`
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
export function slopeSegments(points: ProfilePoint[], grades: (number | null)[] = profileSlopes(points).grades, classes: SlopeClass[] = SLOPE_CLASSES): { from: number; to: number; band: number }[] {
  const out: { from: number; to: number; band: number }[] = []
  let prev = -1
  for (let i = 0; i < points.length; i++) {
    if (points[i].elevation === null) continue
    if (prev >= 0) out.push({ from: prev, to: i, band: slopeClassIndex(((grades[prev] as number) + (grades[i] as number)) / 2, classes) })
    prev = i
  }
  return out
}

/** A MapLibre `line-gradient` for a line through `points`, each segment in
 *  its slope band's color (the chart's bands, `classes`): a `step` over
 *  `line-progress`, so the bands change sharply as on the chart. Progress
 *  is the distance along the profile over its length (the samples' own
 *  `distanceM`), or the sample index when the distances do not increase.
 *  Null when fewer than two samples have an elevation. */
export function slopeLineGradient(points: ProfilePoint[], classes: SlopeClass[] = SLOPE_CLASSES): unknown[] | null {
  const segs = slopeSegments(points, undefined, classes)
  if (!segs.length) return null
  const n = points.length
  const d0 = points[0].distanceM, len = points[n - 1].distanceM - d0
  let increasing = len > 0
  for (let i = 1; i < n && increasing; i++) if (!(points[i].distanceM >= points[i - 1].distanceM)) increasing = false
  const progress = (i: number) => (increasing ? (points[i].distanceM - d0) / len : i / (n - 1))
  const expr: unknown[] = ["step", ["line-progress"], classes[segs[0].band].color]
  let band = segs[0].band, last = 0
  for (const s of segs.slice(1)) {
    if (s.band === band) continue
    const p = progress(s.from)
    if (!(p > last) || p >= 1) continue
    expr.push(p, classes[s.band].color)
    band = s.band
    last = p
  }
  // One band all along (gentle ground, the avalanche classes): a "step" with
  // no stop is no valid expression, and MapLibre then draws no line at all.
  if (expr.length === 3) expr.push(1, classes[band].color)
  return expr
}
