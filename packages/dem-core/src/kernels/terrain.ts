// Measures of one 3 x 3 window: aspect, the topographic position index, the
// terrain ruggedness index, roughness. `gdaldem` gives the same numbers.
import type { ElevationWindow } from "./window.ts"

const RAD_TO_DEG = 180 / Math.PI

/** Compass bearing (0-360, clockwise from north) that the slope faces, from
 *  the Horn gradient above: `dx` = west column minus east column, `dy` = south
 *  row minus north row (both per metre). GDAL's GDALAspectAlg takes its dx as
 *  east minus west and computes atan2(dy, -dx); with our dx of the opposite
 *  sign that is atan2(dy, dx). (Until 2026-11-25 this read atan2(dy, -dx) and
 *  mirrored east and west: an east-facing slope read 270°.) Flat ground: 0. */
export function aspectCompassDeg(dx: number, dy: number): number {
  if (dx === 0 && dy === 0) return 0 // flat ground: direction undefined, default to north
  // Mathematical (CCW from east) -> compass bearing (CW from north, 0-360).
  const mathDeg = Math.atan2(dy, dx) * RAD_TO_DEG
  let compassDeg = 90 - mathDeg
  if (compassDeg < 0) compassDeg += 360
  if (compassDeg >= 360) compassDeg -= 360
  return compassDeg
}

/** Aspect of a window: its Horn gradient through aspectCompassDeg. */
export function aspectValue(w: ElevationWindow): number {
  // hornGradient, inlined so no {dx, dy} object is allocated per pixel
  // (same expressions, same order, same result).
  const dx = (w.a0 + w.a3 + w.a3 + w.a6 - (w.a2 + w.a5 + w.a5 + w.a8)) * w.invEwresXscale
  const dy = (w.a6 + w.a7 + w.a7 + w.a8 - (w.a0 + w.a1 + w.a1 + w.a2)) * w.invNsresYscale
  return aspectCompassDeg(dx, dy)
}

/** TPI of one 3x3 window (m): also read by the Elevation Picker's point
 *  table (lib/point-metrics.ts). */
export function tpiValue(w: ElevationWindow): number {
  const neighborMean = (w.a0 + w.a1 + w.a2 + w.a3 + w.a5 + w.a6 + w.a7 + w.a8) / 8
  return w.a4 - neighborMean
}

/** TRI of one 3x3 window (m): also read by lib/point-metrics.ts. */
export function triValue(w: ElevationWindow): number {
  const d0 = w.a0 - w.a4, d1 = w.a1 - w.a4, d2 = w.a2 - w.a4
  const d3 = w.a3 - w.a4, d5 = w.a5 - w.a4
  const d6 = w.a6 - w.a4, d7 = w.a7 - w.a4, d8 = w.a8 - w.a4
  const sumSquares = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 + d5 * d5 + d6 * d6 + d7 * d7 + d8 * d8
  return Math.sqrt(sumSquares)
}

/** Roughness of one 3x3 window (m): also read by lib/point-metrics.ts. */
export function roughnessValue(w: ElevationWindow): number {
  const min = Math.min(w.a0, w.a1, w.a2, w.a3, w.a4, w.a5, w.a6, w.a7, w.a8)
  const max = Math.max(w.a0, w.a1, w.a2, w.a3, w.a4, w.a5, w.a6, w.a7, w.a8)
  return max - min
}
