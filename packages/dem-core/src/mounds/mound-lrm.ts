// The "lrm" mound detector on grids already fetched and decoded: a difference
// of two local relief scales, its strict extrema, a merge by distance and
// three shape vetoes. It is the compute of moundTile
// (@iconem/maplibre-dem-modes/mounds, where the method is described); it
// lives here since 2026-12-29 so that the core's worker pool can run it
// (run-kernel.ts, "moundLrm"), off the page's thread.
//
// No fetch and no tile here: the caller reads the two ancestor grids (and
// the tile's own grid for the "fine" vetoes) and encodes the points.
import { computeProfileAndPlan, computeDetHessian } from "../kernels/curvature.ts"
import { computeBlobness } from "../kernels/structure-tensor.ts"
import type { ElevationWindow } from "../kernels/window.ts"

/** An ancestor tile padded by one pixel, and where the tile sits in it. */
export interface MoundScaleGrid {
  padded: Float32Array
  stride: number
  /** 1 where the pixel is data; absent: all of it. */
  paddedValid?: Uint8Array | null
  /** Tile pixels per ancestor pixel (a power of two). */
  scale: number
  xOffsetTiles: number
  yOffsetTiles: number
}

export interface MoundLrmKernelInput {
  n: number
  groundResM: number
  /** The denoised ground (one level up) and the background (several up). */
  small: MoundScaleGrid
  large: MoundScaleGrid
  /** The tile's own grid with a border of two pixels: the "fine" vetoes only. */
  native: { padded: Float32Array; paddedValid?: Uint8Array | null } | null
  polarity: "mounds" | "pits" | "both"
  tellSizeMeters: number
  minReliefMeters: number
  blobnessMin: number
  planMin: number
  detHessianMin: number
  measureScale: boolean
  vetoResolution: "fine" | "coarse"
  /** Where the first grid is computed (./mound-gpu.ts, in a worker of the
   *  pool). Absent or "cpu": here. */
  compute?: "cpu" | "webgl2" | "webgpu" | "auto"
}

/** Numbers a candidate in the answer of computeMoundLrm: row, column (tile
 *  pixels), signed relief (negative: a pit), blobness, plan convexity,
 *  determinant of the Hessian, half-prominence radius in pixels (NaN: not
 *  measured, or no ray crossed). */
export const MOUND_LRM_FIELDS = 7

// bilinearSamplePadded and bilinearValidPadded of dem-core.ts, to the letter
// (that module imports the pool, which imports this one).
function sampleScale(a: MoundScaleGrid, n: number, row: number, col: number): number {
  const { padded, stride } = a
  const gy = (a.yOffsetTiles * n + row + 0.5) / a.scale - 0.5 + 1
  const gx = (a.xOffsetTiles * n + col + 0.5) / a.scale - 0.5 + 1
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const fx = gx - x0
  const fy = gy - y0
  const clamp = (v: number) => Math.min(Math.max(v, 0), stride - 1)
  const x0c = clamp(x0), x1c = clamp(x0 + 1), y0c = clamp(y0), y1c = clamp(y0 + 1)
  const v00 = padded[y0c * stride + x0c]
  const v10 = padded[y0c * stride + x1c]
  const v01 = padded[y1c * stride + x0c]
  const v11 = padded[y1c * stride + x1c]
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy
}

function validScale(a: MoundScaleGrid, n: number, row: number, col: number): boolean {
  const { paddedValid, stride } = a
  if (!paddedValid) return true
  const gy = (a.yOffsetTiles * n + row + 0.5) / a.scale - 0.5 + 1
  const gx = (a.xOffsetTiles * n + col + 0.5) / a.scale - 0.5 + 1
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const clamp = (v: number) => Math.min(Math.max(v, 0), stride - 1)
  const x0c = clamp(x0), x1c = clamp(x0 + 1), y0c = clamp(y0), y1c = clamp(y0 + 1)
  return !!(paddedValid[y0c * stride + x0c] && paddedValid[y0c * stride + x1c] && paddedValid[y1c * stride + x0c] && paddedValid[y1c * stride + x1c])
}

interface Candidate { row: number; col: number; a: number }

const RAY_DIRS: [number, number][] = [
  [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1],
]

/** Half-prominence radius (in native pixels) of a candidate mound, by marching
 *  8 rays outward from its peak through the already-computed DoG grid until the
 *  value drops below half the peak, linearly interpolating the crossing for a
 *  sub-pixel distance. Rays that hit the grid edge before crossing are censored
 *  (dropped) rather than counted at their clipped length, which would bias the
 *  estimate low near tile borders; the median of the surviving crossings is
 *  robust to the one or two rays that wander along a connecting ridge. Returns
 *  null if no ray crossed (candidate hard against a corner). */
function measureHalfMaxRadiusPx(
  aGrid: Float32Array, strideA: number, haloA: number, cand: Candidate,
  validA: Uint8Array | null,
): number | null {
  // A pit is measured on the flipped signal, so the same half-max rule reads
  // its rim; `cand.a` is the signed DoG, `peak` its magnitude.
  const sgn = cand.a < 0 ? -1 : 1
  const peak = sgn * cand.a
  const halfMax = peak / 2
  const pr = cand.row + haloA
  const pc = cand.col + haloA
  const crossings: number[] = []
  for (const [dr, dc] of RAY_DIRS) {
    const stepLen = Math.hypot(dr, dc)
    let prev = peak
    for (let s = 1; ; s++) {
      const r = pr + dr * s
      const c = pc + dc * s
      if (r < 0 || r >= strideA || c < 0 || c >= strideA) break
      // A hole censors the ray like the tile edge does: the value there is a
      // drop to sea level, not the mound's flank.
      if (validA && !validA[r * strideA + c]) break
      const v = sgn * aGrid[r * strideA + c]
      if (v < halfMax) {
        crossings.push((s - 1 + (prev - halfMax) / (prev - v)) * stepLen)
        break
      }
      prev = v
    }
  }
  if (crossings.length === 0) return null
  crossings.sort((p, q) => p - q)
  const mid = crossings.length >> 1
  return crossings.length % 2 ? crossings[mid] : (crossings[mid - 1] + crossings[mid]) / 2
}

/** The candidates of one tile, MOUND_LRM_FIELDS numbers each, strongest
 *  relief first. `given` is the first grid (the small smoothed ground minus
 *  the large one, (n + 2)² values) when a GPU path has computed it. */
export function computeMoundLrm(input: MoundLrmKernelInput, given?: Float32Array | null): Float64Array {
  const { n, groundResM, small: ancestorSmall, large: ancestorLarge, native: nativeGrid } = input
  const lowpassAt = (a: MoundScaleGrid, row: number, col: number) => sampleScale(a, n, row, col)
  const lowpassValid = (a: MoundScaleGrid, row: number, col: number) => validScale(a, n, row, col)
  const nativeHalo = 2 // enough for blobness's 5x5 window and curvature's 3x3 one

  // ── A: DoG(LRM) over a 1px-haloed grid (n+2 x n+2) — just enough margin for
  // the 3x3 strict-extremum check to see across the tile's own edge. One grid
  // serves both polarities: its local maxima are mounds, its local minima pits.
  const haloA = 1
  const strideA = n + 2 * haloA
  const aGrid = given && given.length === strideA * strideA ? given : new Float32Array(strideA * strideA)
  const fill = aGrid !== given
  // Nodata (a VRT gap, the outside of a LiDAR block) decodes as elevation 0,
  // so a DoG that blends a hole reads the coverage edge as a 30 m cliff and
  // lines every edge with a mound inside and a huge pit outside. A cell is
  // only trusted when every pixel both lowpass samples blend is real.
  const holes = !!(ancestorSmall.paddedValid || ancestorLarge.paddedValid || nativeGrid?.paddedValid)
  const validA = holes ? new Uint8Array(strideA * strideA) : null
  for (let pr = 0; (fill || validA) && pr < strideA; pr++) {
    const row = pr - haloA
    for (let pc = 0; pc < strideA; pc++) {
      const col = pc - haloA
      if (fill) aGrid[pr * strideA + pc] = lowpassAt(ancestorSmall, row, col) - lowpassAt(ancestorLarge, row, col)
      if (validA) validA[pr * strideA + pc] = lowpassValid(ancestorSmall, row, col) && lowpassValid(ancestorLarge, row, col) ? 1 : 0
    }
  }
  const wantMounds = input.polarity !== "pits"
  const wantPits = input.polarity !== "mounds"

  // ── Candidates: strict 3x3 extrema beyond the relief threshold, their whole
  // 3x3 on real data. `a` keeps its sign: negative is a pit. ────────────────
  const MAX_CANDIDATES = 2000 // defensive cap for pathologically noisy input tiles
  const candidates: Candidate[] = []
  for (let row = 0; row < n && candidates.length < MAX_CANDIDATES * 4; row++) {
    const pr = row + haloA
    for (let col = 0; col < n; col++) {
      const pc = col + haloA
      const a = aGrid[pr * strideA + pc]
      const isMoundCandidate = wantMounds && a >= input.minReliefMeters
      const isPitCandidate = wantPits && a <= -input.minReliefMeters
      if (!isMoundCandidate && !isPitCandidate) continue
      let isExtremum = true
      for (let dr = -1; dr <= 1 && isExtremum; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (validA && !validA[(pr + dr) * strideA + (pc + dc)]) { isExtremum = false; break }
          if (dr === 0 && dc === 0) continue
          const v = aGrid[(pr + dr) * strideA + (pc + dc)]
          if (isMoundCandidate ? v > a : v < a) { isExtremum = false; break }
        }
      }
      if (isExtremum) candidates.push({ row, col, a })
    }
  }
  // Strongest relief first, whichever its sign.
  candidates.sort((p, q2) => Math.abs(q2.a) - Math.abs(p.a))
  candidates.length = Math.min(candidates.length, MAX_CANDIDATES)

  // ── Greedy point-wise non-max suppression by tell-size-derived radius, one
  // pass over both kinds: a mound and a pit closer than one radius are the
  // two sides of the same feature (a spoil heap beside its quarry), and the
  // stronger one stands for it. ─────────────────────────────────────────────
  const nmsRadiusPx = Math.max(1, (input.tellSizeMeters * 0.5) / groundResM)
  const nmsRadiusSq = nmsRadiusPx * nmsRadiusPx
  const accepted: Candidate[] = []
  for (const cand of candidates) {
    let tooClose = false
    for (const acc of accepted) {
      const dr = cand.row - acc.row, dc = cand.col - acc.col
      if (dr * dr + dc * dc < nmsRadiusSq) { tooClose = true; break }
    }
    if (!tooClose) accepted.push(cand)
  }

  // ── Veto filters: D (blobness), C (plan curvature, clipped positive), F (det
  // Hessian) — evaluated only at surviving candidates, each independently able to
  // reject (AND, not a weighted score). A pit is vetoed on the flipped surface,
  // where it is a mound: plan curvature flips sign with it, while blobness
  // (quadratic in the gradients) and the Hessian determinant do not. ─────────
  const nativeStride = n + 2 * nativeHalo
  const invGroundRes = 1 / groundResM
  const out: number[] = []

  for (const cand of accepted) {
    const sgn = cand.a < 0 ? -1 : 1
    const pr = cand.row + nativeHalo
    const pc = cand.col + nativeHalo
    // The veto kernels reach two pixels out (blobness' 5x5); a hole there
    // would make every one of them read a cliff.
    let touchesHole = false
    if (holes) {
      outer: for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const ok = input.vetoResolution === "fine"
            ? !nativeGrid?.paddedValid || nativeGrid.paddedValid[(pr + dr) * nativeStride + (pc + dc)] === 1
            : lowpassValid(ancestorSmall, cand.row + dr, cand.col + dc)
          if (!ok) { touchesHole = true; break outer }
        }
      }
    }
    if (touchesHole) continue
    // "fine": raw native-resolution pixels — exact same per-pixel GLO-30 stripe/
    // quantization noise the primary detector (A) was deliberately built to avoid,
    // which is why D/C/F's second-derivative-based formulas are far noisier here
    // and any veto threshold above ~0 rejects nearly everything. "coarse":
    // bilinearly resample the small ancestor — the same lowpass grid A's own
    // "mound survives here" term is built from — at the candidate's position, so
    // the veto quantities see the same denoised mound shape A found, not
    // amplified raw-pixel noise (the large ancestor, the DoG's *background*
    // term, is deliberately not used here: at that scale the mound itself has
    // already been smoothed away, which would make every veto reject).
    const sample = input.vetoResolution === "fine"
      ? (dr: number, dc: number) => sgn * nativeGrid!.padded[(pr + dr) * nativeStride + (pc + dc)]
      : (dr: number, dc: number) => sgn * lowpassAt(ancestorSmall, cand.row + dr, cand.col + dc)

    const blobness = computeBlobness(sample, groundResM)
    if (blobness < input.blobnessMin) continue

    const window: ElevationWindow = {
      a0: sample(-1, -1), a1: sample(-1, 0), a2: sample(-1, 1),
      a3: sample(0, -1), a4: sample(0, 0), a5: sample(0, 1),
      a6: sample(1, -1), a7: sample(1, 0), a8: sample(1, 1),
      invEwresXscale: invGroundRes, invNsresYscale: invGroundRes, groundResolutionM: groundResM,
    }
    // A real mound's flank has plan <= 0 by construction (positive=concave/valley,
    // negative=convex/ridge convention), so the veto quantity is outward
    // convexity = -plan, clipped to positive.
    const { plan } = computeProfileAndPlan(window)
    const planConvexity = Math.max(0, -plan)
    if (planConvexity < input.planMin) continue

    const detHessian = computeDetHessian(window)
    if (detHessian < input.detHessianMin) continue

    const halfMaxRadiusPx = input.measureScale ? measureHalfMaxRadiusPx(aGrid, strideA, haloA, cand, validA) : null
    out.push(cand.row, cand.col, cand.a, blobness, planConvexity, detHessian, halfMaxRadiusPx ?? NaN)
  }
  return Float64Array.from(out)
}
