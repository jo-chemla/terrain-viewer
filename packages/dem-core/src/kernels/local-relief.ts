// The local relief model: a pixel's height minus the height of the smoothed
// ground around it. The smoothed ground is a coarser level of the same DEM
// (an ancestor tile of the pyramid, or the buffer averaged down), read with
// a bilinear blend so the coarse pixels leave no boxes.

/** `out[row * cols + col]` = fine height minus the coarse level's height
 *  there, in metres.
 *  - `fine`: the heights, `fineWidth` a row.
 *  - `coarse`: the coarse level padded by one pixel, `coarseStride` a row and
 *    `coarseRows` rows (a square tile: the same number).
 *  - `scale`: fine pixels per coarse pixel; `xOffsetPx`, `yOffsetPx`: where
 *    the fine grid starts inside the coarse level's footprint, in fine pixels.
 *  A coarse pixel i is the mean of the fine pixels centred at i + 0.5, hence
 *  the half-pixel shifts. */
export function computeLocalRelief(
  fine: Float32Array, fineWidth: number, cols: number, rows: number,
  coarse: Float32Array, coarseStride: number, coarseRows: number,
  scale: number, xOffsetPx: number, yOffsetPx: number,
  out: Float64Array | Float32Array,
): void {
  const maxCol = coarseStride - 1, maxRow = coarseRows - 1
  const clampCol = (v: number) => Math.min(Math.max(v, 0), maxCol)
  const clampRow = (v: number) => Math.min(Math.max(v, 0), maxRow)
  // The bilinear tap's columns and weight depend on the column only: made
  // once per tile, not once per pixel.
  const colX0 = new Int32Array(cols), colX1 = new Int32Array(cols), colFx = new Float64Array(cols)
  for (let col = 0; col < cols; col++) {
    const gx = (xOffsetPx + col + 0.5) / scale - 0.5 + 1
    const x0 = Math.floor(gx)
    colX0[col] = clampCol(x0); colX1[col] = clampCol(x0 + 1); colFx[col] = gx - x0
  }
  for (let row = 0; row < rows; row++) {
    const gy = (yOffsetPx + row + 0.5) / scale - 0.5 + 1
    const y0 = Math.floor(gy)
    const fy = gy - y0
    const row0 = clampRow(y0) * coarseStride, row1 = clampRow(y0 + 1) * coarseStride
    for (let col = 0; col < cols; col++) {
      const x0 = colX0[col], x1 = colX1[col], fx = colFx[col]
      const coarseElevation = coarse[row0 + x0] * (1 - fx) * (1 - fy) + coarse[row0 + x1] * fx * (1 - fy)
        + coarse[row1 + x0] * (1 - fx) * fy + coarse[row1 + x1] * fx * fy
      out[row * cols + col] = fine[row * fineWidth + col] - coarseElevation
    }
  }
}

/** The pyramid levels a radius in pixels stands for: its nearest power of
 *  two, between 2 and 64 pixels. */
export function radiusToLevels(radiusPx: number): number {
  return Math.min(6, Math.max(1, Math.round(Math.log2(Math.max(2, radiusPx)))))
}

// ── The local relief model in metres ──────────────────────────────────────
//
// The model above reads its smoothed ground from a coarser level of the
// pyramid: a mean over a square, whose size in metres changes with the zoom.
// This one blurs the tile's own level with a Gaussian whose width is given
// in metres, at several scales, and mixes the differences with weights:
//
//   relief = sum_i w_i (h - G(sigma_i) * h) / sum_i w_i,   sigma_i = radius_i / 2
//
// (Hesse 2010 for the idea; the three scales 8, 18 and 35 m with weights
// 0.45, 0.35 and 0.20 are those of the CHTHONOS project.) The blur needs
// 3 sigma of pixels beyond the tile on every side.

/** Sigmas in standard deviations the blur reads on each side. */
export const GAUSSIAN_RELIEF_REACH = 3
/** The widest border the blur asks for, in pixels: more would cost a second
 *  ring of neighbour tiles. A scale that needs more is narrowed to it. */
export const GAUSSIAN_RELIEF_MAX_HALO_PX = 256
/** The Gaussian's sigma for a scale given as a radius: half of it. */
export const GAUSSIAN_RELIEF_SIGMA_PER_RADIUS = 0.5

export interface GaussianReliefPlan {
  /** Sigma of each scale in pixels, after the cap. */
  sigmasPx: number[]
  /** The weights, as given (a missing one is 1). */
  weights: number[]
  /** Pixels read beyond the tile. */
  haloPx: number
  /** The largest radius, in metres, that fits the cap at this pixel size. */
  maxRadiusM: number
  /** The scales in metres as computed: the given ones, the too wide ones narrowed. */
  usedScalesM: number[]
  /** True when a scale was narrowed. */
  capped: boolean
}

/** What the metric relief model computes for scales in metres (radii) on a
 *  grid whose pixels are `pixelM` metres on the ground, with tiles `n`
 *  pixels wide: the sigmas in pixels and the border to read. */
export function gaussianReliefPlan(scalesM: readonly number[], weights: readonly number[] | undefined, pixelM: number, n: number): GaussianReliefPlan {
  const maxHalo = Math.min(n, GAUSSIAN_RELIEF_MAX_HALO_PX)
  const maxSigmaPx = maxHalo / GAUSSIAN_RELIEF_REACH
  const maxRadiusM = (maxSigmaPx * pixelM) / GAUSSIAN_RELIEF_SIGMA_PER_RADIUS
  const usedScalesM = scalesM.map((r) => Math.min(Math.max(0, r), maxRadiusM))
  const sigmasPx = usedScalesM.map((r) => (r * GAUSSIAN_RELIEF_SIGMA_PER_RADIUS) / pixelM)
  const widest = sigmasPx.reduce((a, b) => Math.max(a, b), 0)
  return {
    sigmasPx, weights: scalesM.map((_, i) => weights?.[i] ?? 1),
    haloPx: Math.max(1, Math.min(maxHalo, Math.ceil(widest * GAUSSIAN_RELIEF_REACH))),
    maxRadiusM, usedScalesM, capped: scalesM.some((r, i) => r > usedScalesM[i]),
  }
}

/** Passes of the box mean that stand for one Gaussian. */
const BOX_PASSES = 4

/** The extended box mean whose `BOX_PASSES` repeats have exactly the
 *  variance of a Gaussian of `sigma` pixels (Gwosdek et al., "Theoretical
 *  foundations of Gaussian convolution by extended box filtering", 2011): a
 *  mean over 2 l + 1 pixels plus the two pixels beyond with weight `a`. */
function extendedBox(sigma: number): { l: number; a: number } {
  const v = (sigma * sigma) / BOX_PASSES
  const l = Math.floor((Math.sqrt(12 * v + 1) - 1) / 2)
  return { l, a: ((2 * l + 1) * (l * (l + 1) - 3 * v)) / (6 * (v - (l + 1) * (l + 1))) }
}

/** One extended box mean along the rows then along the columns, the edges
 *  repeated; `src` to `dst` through `tmp`. */
function boxPass(src: Float32Array, tmp: Float32Array, dst: Float32Array, w: number, h: number, l: number, a: number): void {
  const inv = 1 / (2 * (a + l) + 1)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let sum = (l + 1) * src[o]
    for (let i = 1; i <= l; i++) sum += src[o + Math.min(i, w - 1)]
    for (let x = 0; x < w; x++) {
      const right = src[o + Math.min(x + l + 1, w - 1)]
      tmp[o + x] = (sum + a * (src[o + Math.max(x - l - 1, 0)] + right)) * inv
      sum += right - src[o + Math.max(x - l, 0)]
    }
  }
  const acc = new Float64Array(w)
  for (let x = 0; x < w; x++) acc[x] = (l + 1) * tmp[x]
  for (let i = 1; i <= l; i++) { const o = Math.min(i, h - 1) * w; for (let x = 0; x < w; x++) acc[x] += tmp[o + x] }
  for (let y = 0; y < h; y++) {
    const o = y * w, below = Math.min(y + l + 1, h - 1) * w, above = Math.max(y - l - 1, 0) * w, sub = Math.max(y - l, 0) * w
    for (let x = 0; x < w; x++) {
      dst[o + x] = (acc[x] + a * (tmp[above + x] + tmp[below + x])) * inv
      acc[x] += tmp[below + x] - tmp[sub + x]
    }
  }
}

/** A Gaussian of `sigma` pixels over a `w` x `h` grid, the edges repeated.
 *  Below 2 pixels: its exact kernel cut at 3 sigma. Above: four extended box
 *  means, whose variance is the Gaussian's exactly and whose shape is within
 *  4% of its peak along an axis (measured on an impulse), at a cost that
 *  does not grow with sigma. `tmp` is scratch of the same size; the result
 *  is a new array, `src` is left as it is. */
export function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number, tmp: Float32Array = new Float32Array(w * h)): Float32Array {
  const dst = new Float32Array(w * h)
  if (!(sigma > 0.05)) { dst.set(src); return dst }
  if (sigma >= 2) {
    const { l, a } = extendedBox(sigma)
    const mid = new Float32Array(w * h)
    boxPass(src, tmp, mid, w, h, l, a)
    for (let pass = 1; pass < BOX_PASSES; pass += 2) {
      boxPass(mid, tmp, dst, w, h, l, a)
      if (pass + 1 < BOX_PASSES) boxPass(dst, tmp, mid, w, h, l, a)
    }
    return dst
  }
  const r = Math.max(1, Math.ceil(sigma * GAUSSIAN_RELIEF_REACH))
  const k = new Float64Array(2 * r + 1)
  let total = 0
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); total += k[i + r] }
  for (let i = 0; i < k.length; i++) k[i] /= total
  for (let y = 0; y < h; y++) {
    const o = y * w
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let i = -r; i <= r; i++) s += k[i + r] * src[o + Math.min(w - 1, Math.max(0, x + i))]
      tmp[o + x] = s
    }
  }
  for (let y = 0; y < h; y++) {
    const o = y * w
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let i = -r; i <= r; i++) s += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x]
      dst[o + x] = s
    }
  }
  return dst
}

export interface GaussianReliefKernelInput {
  /** The tile and `halo` pixels around it: `stride` a row, `stride` rows. */
  padded: Float32Array
  stride: number
  /** The tile's side. */
  n: number
  halo: number
  /** Sigma of each scale in pixels, and its weight. */
  sigmasPx: number[]
  weights: number[]
  /** Same layout as `padded`: 0 on a pixel without data. Such pixels are left
   *  out of the blur (a normalised convolution), and give 0. */
  valid?: Uint8Array
}

/** The metric local relief model of one tile, in metres: `n * n` values. */
export function computeGaussianRelief(input: GaussianReliefKernelInput): Float64Array {
  const { padded, stride, n, halo, sigmasPx, weights, valid } = input
  const size = stride * stride
  // Heights around the tile's centre: the blur then works on small numbers,
  // which 32-bit floats hold to a fraction of a millimetre.
  const base = padded[(halo + (n >> 1)) * stride + halo + (n >> 1)]
  const h = new Float32Array(size)
  let mask: Float32Array | null = null
  if (valid) {
    mask = new Float32Array(size)
    for (let i = 0; i < size; i++) { mask[i] = valid[i] ? 1 : 0; h[i] = valid[i] ? padded[i] - base : 0 }
  } else {
    for (let i = 0; i < size; i++) h[i] = padded[i] - base
  }
  const tmp = new Float32Array(size)
  const out = new Float64Array(n * n)
  let weightSum = 0
  for (let s = 0; s < sigmasPx.length; s++) {
    const weight = weights[s] ?? 1
    if (!(weight > 0)) continue
    weightSum += weight
    const smooth = gaussianBlur(h, stride, stride, sigmasPx[s], tmp)
    const cover = mask ? gaussianBlur(mask, stride, stride, sigmasPx[s], tmp) : null
    for (let row = 0; row < n; row++) {
      const o = (row + halo) * stride + halo
      for (let col = 0; col < n; col++) {
        const p = o + col
        const trend = cover ? (cover[p] > 1e-6 ? smooth[p] / cover[p] : h[p]) : smooth[p]
        out[row * n + col] += weight * (h[p] - trend)
      }
    }
  }
  if (weightSum > 0) for (let i = 0; i < out.length; i++) out[i] /= weightSum
  if (valid) for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) if (!valid[(row + halo) * stride + halo + col]) out[row * n + col] = 0
  return out
}
