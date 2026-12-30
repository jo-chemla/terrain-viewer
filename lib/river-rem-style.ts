// The River REM's color: a ramp stretched over [min, max] metres above the
// river. RiverREM colors on a log scale from zero (RasterViz._get_cmap_txt:
// 255 colors at logspace(0, log10(max)) - 1), so most of the ramp is spent in
// the first metre or two above the water, where the floodplain's forms are.
// MapLibre's color-relief only interpolates linearly between stops, so the
// stretch is baked into where the stops are put.

import chroma from "chroma-js"

export type RemStretch = "log" | "power" | "linear"

/** Position along the ramp (0..1) of a height `t` (0..1 of the range).
 *  log: ln(1 + t·range) / ln(1 + range), RiverREM's curve; power: t^gamma. */
export function remStretchPosition(t: number, stretch: RemStretch, range: number, gamma: number): number {
  const c = Math.min(1, Math.max(0, t))
  if (stretch === "log") return range > 0 ? Math.log1p(c * range) / Math.log1p(range) : c
  if (stretch === "power") return Math.pow(c, gamma > 0 ? gamma : 1)
  return c
}

/** Its inverse: the height (0..1 of the range) drawn at ramp position `u`. */
export function remStretchInverse(u: number, stretch: RemStretch, range: number, gamma: number): number {
  const c = Math.min(1, Math.max(0, u))
  if (stretch === "log") return range > 0 ? Math.expm1(c * Math.log1p(range)) / range : c
  if (stretch === "power") return Math.pow(c, 1 / (gamma > 0 ? gamma : 1))
  return c
}

/** Ground lower than the river, in tones of its own: a sand that darkens with
 *  depth, apart from every REM ramp (which run from a pale river to dark high
 *  ground, so that a clamp gave a pit the river's own color). */
export const REM_BELOW_NEAR = "rgba(201, 180, 138, 1)"
export const REM_BELOW_DEEP = "rgba(107, 86, 58, 1)"

/** The stops under the ramp for ground below the river, lowest first. The
 *  water itself reads a few centimetres either side of zero, so the ramp's
 *  first color holds down to one `band` under the river (4 % of the range, at
 *  least 0.2 m), the sand is reached at two bands and the dark sand at half
 *  the range below. Measured from zero, or from `lo` when the range starts
 *  under the river. */
export function remBelowStops(lo: number, range: number, first: string): [number, string][] {
  const anchor = Math.min(lo, 0)
  const band = Math.max(0.2, 0.04 * range)
  const deep = Math.max(range / 2, 4 * band)
  return [[anchor - deep, REM_BELOW_DEEP], [anchor - 2 * band, REM_BELOW_NEAR], [anchor - band, first]]
}

/** A `color-relief-color` expression for a ramp (any of lib/color-ramps.ts's
 *  ["interpolate", ["linear"], ["elevation"], v, color, ...]) spread over
 *  [min, max] with the stretch: the ramp is read at `steps` + 1 even
 *  positions and each color is placed at the height that maps to it.
 *  `below`: heights under the river get `remBelowStops` (the REM display;
 *  not the Elevation display, whose range is not measured from a river). */
export function buildRemColorExpression(
  rampColors: unknown[], min: number, max: number, stretch: RemStretch, gamma: number, invert: boolean, steps = 32, below = false,
): unknown[] {
  const stops: number[] = [], colors: string[] = []
  // Both shapes (interpolate, step) carry their value/color pairs from index 3.
  for (let i = 3; i + 1 < rampColors.length; i += 2) { stops.push(Number(rampColors[i])); colors.push(String(rampColors[i + 1])) }
  const lo = Math.min(min, max), hi = Math.max(min, max)
  const range = Math.max(hi - lo, 1e-6)
  const expr: unknown[] = ["interpolate", ["linear"], ["elevation"]]
  if (stops.length < 2) { expr.push(lo, colors[0] ?? "#000000", lo + range, colors[0] ?? "#000000"); return expr }
  const s0 = stops[0], s1 = stops[stops.length - 1]
  const scale = chroma.scale(colors).domain(stops.map((s) => (s - s0) / (s1 - s0 || 1))).mode("rgb")
  const rgbaOf = (u: number) => {
    const [r, g, b, a] = scale(invert ? 1 - u : u).rgba()
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${+a.toFixed(3)})`
  }
  if (below) for (const [value, color] of remBelowStops(lo, range, rgbaOf(0))) expr.push(value, color)
  let previous = -Infinity
  for (let i = 0; i <= steps; i++) {
    const u = i / steps
    let value = lo + range * remStretchInverse(u, stretch, range, gamma)
    if (!(value > previous)) value = previous + range * 1e-6
    previous = value
    expr.push(value, rgbaOf(u))
  }
  return expr
}
