// The structure tensor of the Horn gradient over a 3 x 3 neighbourhood, and
// the three measures read off it (blobness, eigenvalue ratio, orientation):
// what each means is told in lib/blobness-protocol.ts in the app.
const RAD_TO_DEG = 180 / Math.PI

export type BlobnessMode = "blobness" | "eigen-ratio" | "orientation"

// Same Horn 3x3 kernel as normal-derived-protocol.ts's hornGradient, but sampled
// relative to an arbitrary sub-cell (dr, dc) rather than only the output pixel's
// own center — needed here since blobness averages the gradient over a 3x3 grid of
// sub-cells around the output pixel, not just the one cell.
function hornGradientAt(
  sample: (dr: number, dc: number) => number,
  dr: number,
  dc: number,
  invGroundResolutionM: number,
): { gx: number; gy: number } {
  const gx = (
    sample(dr - 1, dc - 1) + 2 * sample(dr, dc - 1) + sample(dr + 1, dc - 1)
    - (sample(dr - 1, dc + 1) + 2 * sample(dr, dc + 1) + sample(dr + 1, dc + 1))
  ) * invGroundResolutionM
  const gy = (
    sample(dr + 1, dc - 1) + 2 * sample(dr + 1, dc) + sample(dr + 1, dc + 1)
    - (sample(dr - 1, dc - 1) + 2 * sample(dr - 1, dc) + sample(dr - 1, dc + 1))
  ) * invGroundResolutionM
  return { gx, gy }
}

/** The 2x2 structure tensor J = [[Ixx,Ixy],[Ixy,Iyy]] (each entry the 3x3-box
 *  average of gx²/gy²/gx·gy over the window's 9 sub-cells) plus its trace, shared
 *  by all three modes below. */
export function computeStructureTensor(
  sample: (dr: number, dc: number) => number, groundResolutionM: number,
): { Ixx: number; Iyy: number; Ixy: number; trace: number } {
  const invGroundResolutionM = 1 / groundResolutionM
  let sumGxGx = 0, sumGyGy = 0, sumGxGy = 0
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const { gx, gy } = hornGradientAt(sample, dr, dc, invGroundResolutionM)
      sumGxGx += gx * gx
      sumGyGy += gy * gy
      sumGxGy += gx * gy
    }
  }
  const Ixx = sumGxGx / 9, Iyy = sumGyGy / 9, Ixy = sumGxGy / 9
  return { Ixx, Iyy, Ixy, trace: Ixx + Iyy }
}

// The Horn kernel's weights (1,2,1 / 1,2,1) sum to 8x the true gradient, so each
// gx/gy above is 8x true scale. det(J)/trace(J) is degree-2 overall in the
// gradient (det is degree 4, trace is degree 2), so that 8x inflation compounds to
// 64x — this constant divides it back out, then scales up (true blobness is a
// small dimensionless slope² term) to roughly match TRI/Roughness's 0-50-ish
// visual range.
const BLOBNESS_SCALE = 100 / 64

export function computeBlobness(sample: (dr: number, dc: number) => number, groundResolutionM: number): number {
  const { Ixx, Iyy, Ixy } = computeStructureTensor(sample, groundResolutionM)
  return blobnessFromTensor(Ixx, Iyy, Ixy)
}

export function blobnessFromTensor(Ixx: number, Iyy: number, Ixy: number): number {
  const trace = Ixx + Iyy
  if (trace < 1e-9) return 0 // flat ground — undefined direction, treat as no blobness
  const det = Ixx * Iyy - Ixy * Ixy
  return (det / trace) * BLOBNESS_SCALE
}

// λmin/λmax as a 0-100 percentage — the eigenvalue-ratio "shape only" read on the
// same tensor blobness uses. J's eigenvalues (for a symmetric 2x2 matrix) are
// (trace ± sqrt((Ixx-Iyy)² + 4·Ixy²)) / 2; the ×8 Horn-kernel inflation present in
// Ixx/Iyy/Ixy cancels out in this ratio (both eigenvalues scale by the same
// factor), so — unlike computeBlobness — no BLOBNESS_SCALE-style correction is
// needed here.
export function eigenRatioFromTensor(Ixx: number, Iyy: number, Ixy: number): number {
  const trace = Ixx + Iyy
  if (trace < 1e-9) return 0 // flat ground — undefined shape, treat as maximally linear/0
  const disc = Math.sqrt((Ixx - Iyy) * (Ixx - Iyy) + 4 * Ixy * Ixy)
  const lambdaMax = (trace + disc) / 2
  const lambdaMin = (trace - disc) / 2
  return lambdaMax > 1e-12 ? (lambdaMin / lambdaMax) * 100 : 0
}

// The feature's direction: the dominant (largest-eigenvalue) eigenvector's
// axis turned by 90°, as a 0-180° orientation rather
// than a 0-360° direction — a ridge/valley line and its own reverse are the same
// axis, unlike Aspect's compass bearing where opposite directions mean opposite
// slope-facing. Standard 2D-tensor principal-axis formula: the eigenvector angle
// (in the gx/gy "math" space Ixx/Iyy/Ixy were built from) is
// 0.5*atan2(2*Ixy, Ixx-Iyy), counterclockwise from the gx axis. gx = west - east
// and gy = south - north are minus the east and north slopes, and an axis is its
// own opposite, so that is also the angle from east toward north: the compass
// bearing of the gradient axis is 90 - mathDeg, and the feature runs at
// right angles to it: 180 - mathDeg, folded mod 180 (not 360) since only the
// axis, not which end of it, is meaningful here. (Aspect's mirroring, fixed 2026-11-25,
// came from negating only dx; nothing here is negated alone.)
export function orientationFromTensor(Ixx: number, Iyy: number, Ixy: number): number {
  const trace = Ixx + Iyy
  if (trace < 1e-9) return 0 // flat ground — no dominant axis
  const mathDeg = 0.5 * Math.atan2(2 * Ixy, Ixx - Iyy) * RAD_TO_DEG
  const compassDeg = 180 - mathDeg // along the feature: the gradient axis (90 - mathDeg) + 90
  return ((compassDeg % 180) + 180) % 180
}

// One grid, padded by two pixels: `out` gets `cols * rows` values. The structure tensor of a pixel averages gx², gy² and gx·gy over
// its 3x3 neighbours, and neighbouring pixels share six of those nine
// gradients, so the Horn gradient is computed ONCE per cell into two grids
// (the tile plus a one-pixel ring) and each pixel then sums nine products.
// The first version called a sampling closure 72 times per pixel (nine Horn
// kernels of eight reads): 160 ms of compute per 512 px tile, plus 130 ms of
// timer waits from yielding. Same operations in the same order, so the tile
// is bit for bit the same (2026-11-17).
export function computeStructureTensorValues(
  padded: Float32Array, stride: number, cols: number, rows: number,
  invGroundResolutionM: number, mode: BlobnessMode, out: Float64Array | Float32Array,
): void {
  // Gradient grids over the tile and a one-pixel ring: cell (gr, gc) is the
  // padded cell (gr + 1, gc + 1). Float64, as the closure version kept them.
  const gStride = cols + 2, gRows = rows + 2
  const gxGrid = new Float64Array(gStride * gRows)
  const gyGrid = new Float64Array(gStride * gRows)
  for (let gr = 0; gr < gRows; gr++) {
    const up = gr * stride, mid = up + stride, down = mid + stride
    for (let gc = 0; gc < gStride; gc++) {
      const l = gc, c = gc + 1, r = gc + 2
      gxGrid[gr * gStride + gc] = (
        padded[up + l] + 2 * padded[mid + l] + padded[down + l]
        - (padded[up + r] + 2 * padded[mid + r] + padded[down + r])
      ) * invGroundResolutionM
      gyGrid[gr * gStride + gc] = (
        padded[down + l] + 2 * padded[down + c] + padded[down + r]
        - (padded[up + l] + 2 * padded[up + c] + padded[up + r])
      ) * invGroundResolutionM
    }
  }

  const fromTensor = mode === "eigen-ratio" ? eigenRatioFromTensor : mode === "orientation" ? orientationFromTensor : blobnessFromTensor
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      let sumGxGx = 0, sumGyGy = 0, sumGxGy = 0
      for (let dr = 0; dr < 3; dr++) {
        const base = (row + dr) * gStride + col
        for (let dc = 0; dc < 3; dc++) {
          const gx = gxGrid[base + dc], gy = gyGrid[base + dc]
          sumGxGx += gx * gx
          sumGyGy += gy * gy
          sumGxGy += gx * gy
        }
      }
      out[row * cols + col] = fromTensor(sumGxGx / 9, sumGyGy / 9, sumGxGy / 9)
    }
  }
}
