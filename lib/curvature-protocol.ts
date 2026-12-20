// Client-side surface curvature tile computation, registered as the `curvature://`
// maplibre custom protocol. See lib/normal-derived-protocol.ts for the shared
// pipeline. Four formula variants share this one protocol, selected by a `?mode=`
// suffix on the tile URL (see buildCurvatureProtocolUrl) rather than four separate
// maplibre protocols, since they only differ in the per-pixel formula:
//  - "combined": no single canonical GDAL algorithm to port from (unlike slope/
//    aspect/TRI, which do) — a discrete Laplacian approximation (∇²z, the sum of
//    the 4 direct neighbors minus 4x center, over ground distance²), scaled ×100.
//  - "profile"/"plan": the standard Zevenbergen & Thorne (1987) quadratic-surface-fit
//    curvatures (as used by GRASS r.slope.aspect / SAGA), also ×100 to match
//    "combined"'s scale so they share the same color ramp bounds. Profile is
//    curvature along the steepest-descent direction (affects flow acceleration);
//    plan is curvature across contours (affects flow convergence/divergence),
//    equivalent to the divergence of the normalized gradient field, div(∇z/|∇z|).
//  - "det-hessian": determinant of the Hessian (fxx*fyy - fxy²) — a blob/saddle
//    detector (positive at bowl/dome-shaped extrema, negative at saddle points, ~0
//    on cylindrical/planar terrain like a straight ridge or uniform slope) rather
//    than a flow quantity. Reuses the exact r/t/s (fxx/fyy/fxy) intermediates
//    computeProfileAndPlan already derives, so it's effectively free to add.
//  - "casorati"/"shape-index": both derived from the same small-slope-approximation
//    principal curvatures κ1/κ2 (the eigenvalues of the Hessian [[r,s],[s,t]] —
//    the same r/t/s intermediates det-hessian already uses, just via its
//    eigenvalues instead of only their product) as computeDetHessian, just two
//    different combinations of the same two numbers: Casorati (Koch 1993),
//    sqrt((κ1²+κ2²)/2), is an always-positive "how curved, regardless of shape"
//    magnitude (RMS of the two principal curvatures); Shape Index (Koenderink &
//    van Doorn 1992), (2/π)·atan2(κ1+κ2, κ1-κ2), is shape-only and scale-free —
//    always in [-1, 1] regardless of how strongly curved the surface is (+1 dome,
//    +0.5 ridge, 0 saddle, -0.5 valley, -1 bowl) — the two are complementary the
//    same way a vector splits into magnitude and direction.
// All modes share this file's sign convention (matching "combined"): positive =
// concave (valleys), negative = convex (ridges) — det-hessian/shape-index instead
// read positive = bowl/dome extremum, negative = saddle; Casorati is unsigned.

import {
  sharedTileCache, runNormalDerivedProtocol, buildProtocolUrl, type UpstreamEncoding,
} from "./normal-derived-protocol"
import type { TileImage } from "./tile-image"
// The formulas are plain functions of a 3 x 3 window (packages/dem-core, src/kernels/curvature.ts).
import { computeCombined, computeDetHessian, computeCasorati, computeShapeIndex, computeProfile, computePlan, type CurvatureMode } from "@iconem/dem-core"

export { computeCombined, computeProfileAndPlan, computeDetHessian, type CurvatureMode } from "@iconem/dem-core"

const CURVATURE_URL_RE = /^curvature:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?mode=(combined|profile|plan|det-hessian|casorati|shape-index)$/

export function buildCurvatureProtocolUrl(
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, mode: CurvatureMode = "combined",
): string {
  return `${buildProtocolUrl("curvature", upstreamTileTemplate, encoding, tileSize)}?mode=${mode}`
}


// Curvature's own compute* functions already land in a small, near-zero-heavy
// range (roughly -20..20 for real terrain, by design — see computeDetHessian's
// comment). Wired straight into elevationToTerrarium's native ~0.0039 step
// (see normal-derived-protocol.ts), that still leaves under 10,000 distinct
// levels across the whole ramp, and far fewer within the near-zero band where
// most real terrain actually falls — the likely source of the visible
// banding/discretization on some sources. This extra factor multiplies the
// value going into the wire encoding only, undone by dividing back out
// wherever the raw ["elevation"] is read for display (curvatureReliefPaint's
// min/max in TerrainViewer.tsx) — the slider/ramp UI and its stored min/max
// stay in ordinary curvature units throughout, unaffected.
export const CURVATURE_ENCODE_SCALE = 1000

export async function curvatureProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const modeMatch = params.url.match(CURVATURE_URL_RE)
  const mode = (modeMatch?.[7] as CurvatureMode) ?? "combined"

  return runNormalDerivedProtocol({
    url: params.url,
    urlRegex: CURVATURE_URL_RE,
    abortController,
    cache: sharedTileCache,
    // The formula is picked once per tile, not once per pixel.
    computeValue: mode === "combined" ? (w) => computeCombined(w) * CURVATURE_ENCODE_SCALE
      : mode === "det-hessian" ? (w) => computeDetHessian(w) * CURVATURE_ENCODE_SCALE
      : mode === "casorati" ? (w) => computeCasorati(w) * CURVATURE_ENCODE_SCALE
      : mode === "shape-index" ? (w) => computeShapeIndex(w) * CURVATURE_ENCODE_SCALE
      : mode === "profile" ? (w) => computeProfile(w) * CURVATURE_ENCODE_SCALE
      : (w) => computePlan(w) * CURVATURE_ENCODE_SCALE,
  })
}
