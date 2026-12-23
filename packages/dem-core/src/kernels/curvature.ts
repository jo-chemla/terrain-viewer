// The curvatures of a 3 x 3 window. Which is which, their scales and their
// signs: lib/curvature-protocol.ts in the app, and the docs' Visualization
// Modes page. Scales: "combined", "profile", "plan" and "casorati" are
// 1/m x 100; "det-hessian" is 1/m² x 10000; "shape-index" is -1 to 1.
import type { ElevationWindow } from "./window.ts"

export type CurvatureMode = "combined" | "profile" | "plan" | "det-hessian" | "casorati" | "shape-index"

/** The discrete Laplacian x 100 (the "combined" mode): also read by
 *  lib/point-metrics.ts. */
export function computeCombined(w: ElevationWindow): number {
  const laplacian = (w.a1 + w.a3 + w.a5 + w.a7 - 4 * w.a4) / (w.groundResolutionM * w.groundResolutionM)
  return laplacian * 100
}

// Zevenbergen & Thorne (1987) second-order partial derivatives over the 3x3 window
// (a0..a8 is their Z1..Z9, row-major, a4 the center cell) with ground spacing L.
// They (and the principal curvatures below) go through one module-level
// record, refilled per pixel and read at once: a fresh {p, q, r, t, s} or
// {k1, k2} per pixel cost the per-pixel loop up to half its time.
const D = { p: 0, q: 0, r: 0, t: 0, s: 0 }
function computeSecondDerivatives(w: ElevationWindow): typeof D {
  const L = w.groundResolutionM
  D.p = (w.a5 - w.a3) / (2 * L) // dz/dx
  D.q = (w.a7 - w.a1) / (2 * L) // dz/dy
  D.r = (w.a5 - 2 * w.a4 + w.a3) / (L * L) // d2z/dx2
  D.t = (w.a7 - 2 * w.a4 + w.a1) / (L * L) // d2z/dy2
  D.s = (w.a2 - w.a0 - w.a8 + w.a6) / (4 * L * L) // d2z/dxdy
  return D
}

export function computeProfile(w: ElevationWindow): number {
  const { p, q, r, t, s } = computeSecondDerivatives(w)
  const gradSq = p * p + q * q
  if (gradSq < 1e-12) return 0 // flat ground: direction undefined
  return 100 * (r * p * p + 2 * s * p * q + t * q * q) / (gradSq * Math.pow(1 + gradSq, 1.5))
}

export function computePlan(w: ElevationWindow): number {
  const { p, q, r, t, s } = computeSecondDerivatives(w)
  const gradSq = p * p + q * q
  if (gradSq < 1e-12) return 0 // flat ground: direction undefined
  return 100 * (r * q * q - 2 * s * p * q + t * p * p) / Math.pow(gradSq, 1.5)
}

/** Both as an object, for callers outside a pixel loop (the tells detector's
 *  candidates); the curvature tiles use computeProfile / computePlan. */
export function computeProfileAndPlan(w: ElevationWindow): { profile: number; plan: number } {
  return { profile: computeProfile(w), plan: computePlan(w) }
}

// det(H) = fxx*fyy - fxy^2, scaled to roughly match the other modes' ×100 magnitude.
export function computeDetHessian(w: ElevationWindow): number {
  const { r, t, s } = computeSecondDerivatives(w)
  return (r * t - s * s) * 10000
}

/** Principal curvatures κ1 ≥ κ2 — the eigenvalues of the Hessian [[r,s],[s,t]] —
 *  in the same small-slope approximation computeDetHessian already uses (exact
 *  only where the gradient is ~0, unlike computeProfileAndPlan's slope-corrected
 *  profile/plan curvatures; consistent with det-hessian's existing precedent
 *  rather than a new, more rigorous derivation). */
const K = { k1: 0, k2: 0 }
function computePrincipalCurvatures(w: ElevationWindow): typeof K {
  const { r, t, s } = computeSecondDerivatives(w)
  const trace = r + t
  const disc = Math.sqrt((r - t) * (r - t) + 4 * s * s)
  K.k1 = (trace + disc) / 2
  K.k2 = (trace - disc) / 2
  return K
}

// sqrt((κ1²+κ2²)/2) — Koch (1993)'s Casorati curvature, an always-nonnegative "how
// curved" magnitude (RMS of the two principal curvatures) — 0 only on flat/planar
// ground, regardless of dome/ridge/saddle/valley/bowl shape. κ1/κ2 are degree-1 in
// r/t/s (same units as profile/plan's numerator), so this gets their ×100 scale
// rather than det-hessian's ×10000 (which compensates for being a degree-2 product).
export function computeCasorati(w: ElevationWindow): number {
  const { k1, k2 } = computePrincipalCurvatures(w)
  return Math.sqrt((k1 * k1 + k2 * k2) / 2) * 100
}

// -(2/π)·atan2(κ1+κ2, κ1-κ2) — Koenderink & van Doorn (1992)'s shape index: shape-
// only and scale-free, always in [-1, 1] no matter how strongly curved the surface
// is, with their signs: +1 dome/cap, +0.5 ridge, 0 saddle, -0.5 valley/rut,
// -1 cup/bowl. κ1 and κ2 here are the eigenvalues of the Hessian of the
// height, both negative on a dome, where Koenderink counts curvatures towards
// the inside of the solid: hence the minus. So the shape index is positive
// where the ground is convex, the reverse of the other curvatures of this
// file (positive concave). Until 2026-12-23 it had their sign (+1 in a bowl).
// κ1-κ2 (the eigengap) is never negative, so atan2's result — and this — never
// leaves [-1, 1]; deliberately NOT given the other modes' ×100 bake-in (it's already
// dimensionless and bounded, unlike their raw 1/m-scale curvatures) — the outer
// CURVATURE_ENCODE_SCALE wire-quantization multiply below is enough on its own.
// atan2(0, 0) = 0 on a perfectly flat patch (κ1=κ2=0) — shape is undefined there,
// and 0 (this file's universal "no feature" value, same as TPI/LRM/Openness)
// is as good a fallback as any.
export function computeShapeIndex(w: ElevationWindow): number {
  const { k1, k2 } = computePrincipalCurvatures(w)
  // 0 minus: a flat patch stays +0, not -0.
  return 0 - (2 / Math.PI) * Math.atan2(k1 + k2, k1 - k2)
}

/** The window function of a curvature. */
export function curvatureOfWindow(mode: CurvatureMode): (w: ElevationWindow) => number {
  return mode === "combined" ? computeCombined
    : mode === "det-hessian" ? computeDetHessian
    : mode === "casorati" ? computeCasorati
    : mode === "shape-index" ? computeShapeIndex
    : mode === "profile" ? computeProfile
    : computePlan
}
