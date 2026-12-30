// Scale-space Difference-of-Gaussians blob detector: the second mound detector
// (2026-12-06), the `method: "dog"` of moundTile (@iconem/maplibre-dem-modes/mounds;
// `method=dog` of the app's tells://). In the core since 2026-12-29 so that
// its worker pool can run it (run-kernel.ts, "moundDog").
//
// The first method (method=lrm) differences two pyramid levels, so its scales
// are powers of two of the tile's pixel and it says nothing of a mound's size
// until a ray march measures it afterwards. This one is the textbook blob
// detector (Lindeberg 1998; Lowe's SIFT, 2004), the signal megalith-lidar
// builds its monument-scale channel from (σ 4 m minus 16 m on 1 m lidar):
//
//  1. Gaussian-blur the elevation at a ladder of σ, in meters, spaced by
//     k = 2^(1/4), from just under the smallest asked σ to just over the
//     largest (σ = diameter / 2√2, the radius of a blob being √2 σ).
//  2. Difference neighbouring levels: R(σ) = (L(σ/√k) − L(σ√k)) / (√k − 1/√k),
//     which is −σ²∇²L, the scale-normalised Laplacian. Over a Gaussian mound
//     of height h and width s, R peaks at σ = s with the value h/2 (tested), so
//     2R reads in meters of relief, and the user's threshold is a height.
//  3. Keep the strict extrema in (x, y, σ) over their 26 neighbours: maxima are
//     mounds, minima pits. Refine σ and the position with a parabola each.
//  4. Reject elongated responses (a bank, a ridge, a hedge) by SIFT's ratio
//     of the Hessian's principal curvatures (tr² / det < (r + 1)² / r).
//  5. Of two blobs whose circles hold each other's centre, keep the stronger.
//
// The blur is a separable sampled Gaussian (radius 3σ). To bound its cost,
// when the largest σ spans more than MAX_SIGMA_PX pixels the grid is averaged
// down by an integer factor first, so a tile costs about the same at every
// zoom and the halo it needs stays under two tiles. (Young and van Vliet's
// recursive Gaussian was tried first: its published q(σ) fit leaves the
// response 8 to 11 % wide, and once calibrated its core no longer matched the
// sampled kernel used for small σ, which moved scales by a whole step.)

/** Largest σ, in (possibly decimated) grid pixels, before the grid is
 *  averaged down: kernels of at most ~55 taps. */
export const MAX_SIGMA_PX = 8
/** Smallest blur in the ladder: below ~0.6 px a sampled Gaussian is no
 *  longer one (its variance is off). */
const MIN_BLUR_PX = 0.6
/** Scale step: four levels an octave, fine enough for the parabola to place
 *  σ within a few percent. */
export const DOG_SCALE_STEP = Math.pow(2, 1 / 4)

export interface DogBlobOptions {
  /** Smallest and largest mound diameter to look for, in meters. */
  minDiameterM: number
  maxDiameterM: number
  /** Least relief, in meters (2R, see the header), for an extremum to count. */
  thresholdM: number
  /** SIFT's edge ratio r: the largest ratio of the two principal curvatures
   *  allowed. 1 accepts only perfectly round responses, 10 is SIFT's own. */
  edgeRatio: number
  polarity: "mounds" | "pits" | "both"
}

export interface DogBlob {
  /** Position in the tile's own pixels (0..n), sub-pixel. */
  row: number
  col: number
  sigmaM: number
  /** Blob diameter, 2√2 σ, in meters. */
  diameterM: number
  /** Relief, 2|R|, in meters: a mound's height or a pit's depth. */
  reliefM: number
  pit: boolean
  /** λmin / λmax of the response's Hessian, 0 (a line) to 1 (round). */
  roundness: number
}

/** σ in meters for a blob diameter in meters. */
export const sigmaForDiameter = (d: number) => d / (2 * Math.SQRT2)

/** The halo, in native pixels, that detectDogBlobs needs around a tile at
 *  this ground resolution: 3σ of the largest blur, plus the decimation
 *  factor's rounding and the extremum check's one cell. */
export function dogHaloPx(opts: Pick<DogBlobOptions, "maxDiameterM">, groundResM: number): number {
  const sigmaMaxPx = sigmaForDiameter(opts.maxDiameterM) * Math.sqrt(DOG_SCALE_STEP) / groundResM
  const f = decimationFactor(sigmaMaxPx)
  return (Math.ceil((3 * sigmaMaxPx) / f) + 2) * f
}

function decimationFactor(sigmaMaxPx: number): number {
  return Math.max(1, Math.ceil(sigmaMaxPx / MAX_SIGMA_PX))
}

/** The sizes of a tile's search: the decimation factor, the side of the
 *  working grid, the first detection scale (working pixels), the number of
 *  detection scales and of blur levels. dogSetup uses these very numbers. */
export function dogLadder(stride: number, opts: Pick<DogBlobOptions, "minDiameterM" | "maxDiameterM">, groundResM: number): { f: number; m: number; sigma0: number; S: number; levels: number } {
  const k = DOG_SCALE_STEP, sqrtK = Math.sqrt(k)
  const dMin = Math.max(0, Math.min(opts.minDiameterM, opts.maxDiameterM))
  const dMax = Math.max(opts.minDiameterM, opts.maxDiameterM)
  const f = decimationFactor(sigmaForDiameter(dMax) * sqrtK / groundResM)
  const resC = groundResM * f
  let sigma0 = sigmaForDiameter(dMin) / resC
  const sigmaTop = sigmaForDiameter(dMax) / resC
  const floor0 = MIN_BLUR_PX * k * sqrtK // lowest blur level σ0/(k√k) ≥ MIN_BLUR_PX
  if (sigma0 < floor0) sigma0 = floor0
  const S = Math.max(1, Math.round(Math.log(Math.max(sigmaTop, sigma0) / sigma0) / Math.log(k)) + 1)
  return { f, m: Math.floor(stride / f), sigma0, S, levels: S + 3 }
}

/** In-place convolution with a sampled, normalised Gaussian kernel (radius
 *  ⌈3σ⌉), edges repeating the end value. */
function fir1d(buf: Float32Array, start: number, step: number, len: number, kernel: Float64Array, tmp: Float64Array) {
  const rad = (kernel.length - 1) >> 1
  for (let i = 0; i < len; i++) {
    let s = 0
    for (let t = -rad; t <= rad; t++) {
      const j = i + t < 0 ? 0 : i + t >= len ? len - 1 : i + t
      s += kernel[t + rad] * buf[start + j * step]
    }
    tmp[i] = s
  }
  for (let i = 0; i < len; i++) buf[start + i * step] = tmp[i]
}

/** Gaussian blur of a w × h grid by σ pixels, into a new array. */
export function dogGaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const out = new Float32Array(src)
  if (sigma <= 0) return out
  const tmp = new Float64Array(Math.max(w, h))
  const rad = Math.ceil(3 * sigma)
  const kernel = new Float64Array(2 * rad + 1)
  let s = 0
  for (let t = -rad; t <= rad; t++) s += kernel[t + rad] = Math.exp(-(t * t) / (2 * sigma * sigma))
  for (let t = 0; t < kernel.length; t++) kernel[t] /= s
  for (let r = 0; r < h; r++) fir1d(out, r * w, 1, w, kernel, tmp)
  for (let col = 0; col < w; col++) fir1d(out, col, w, h, kernel, tmp)
  return out
}

/** The working grid of one tile and its ladder of blurs: what the search for
 *  extrema reads. Made by dogSetup. */
export interface DogSetup {
  /** The (decimated) grid, m × m, minus the mean of its data. */
  base: Float32Array
  m: number
  /** The blur of each level in working-grid pixels: S + 3 of them. */
  sigmas: number[]
  /** The search itself, given the blurred level j (asked once each, in order). */
  search(level: (j: number) => Float32Array): DogBlob[]
}

/**
 * Detect blobs in one tile. `padded` is the tile with `halo` pixels on every
 * side (stride = n + 2·halo), as fetchPaddedElevationGrid returns it, and
 * `valid` its optional nodata mask (1 = data). The halo should be at least
 * dogHaloPx(opts, groundResM). `blur` replaces the Gaussian blur of the
 * working grid, for a measurement; the GPU paths (gpu/ladder.ts) give the
 * levels to dogSetup's `search` instead.
 */
export function detectDogBlobs(
  padded: Float32Array, stride: number, halo: number, n: number, groundResM: number,
  opts: DogBlobOptions, valid?: Uint8Array | null, maxBlobs = 2000,
  blur: (src: Float32Array, w: number, h: number, sigma: number) => Float32Array = dogGaussianBlur,
): DogBlob[] {
  const setup = dogSetup(padded, stride, halo, n, groundResM, opts, valid, maxBlobs)
  return setup ? setup.search((j) => blur(setup.base, setup.m, setup.m, setup.sigmas[j])) : []
}

/** The first half of detectDogBlobs: the working grid and the ladder. Null
 *  when the tile holds nothing to search (too small, or no data). */
export function dogSetup(
  padded: Float32Array, stride: number, halo: number, n: number, groundResM: number,
  opts: DogBlobOptions, valid?: Uint8Array | null, maxBlobs = 2000,
): DogSetup | null {
  const k = DOG_SCALE_STEP, sqrtK = Math.sqrt(k)
  const dMin = Math.max(0, Math.min(opts.minDiameterM, opts.maxDiameterM))
  const dMax = Math.max(opts.minDiameterM, opts.maxDiameterM)
  const { f, m, sigma0, S } = dogLadder(stride, opts, groundResM)
  const resC = groundResM * f
  if (m < 3) return null

  // ── The (decimated) working grid, holes filled with the mean of the data
  // so they blur in as flat ground; candidates near one are dropped below.
  const N = m * m
  const base = new Float32Array(N)
  const bad = valid ? new Uint8Array(N) : null
  let sum = 0, count = 0
  for (let cr = 0; cr < m; cr++) {
    for (let cc = 0; cc < m; cc++) {
      let s = 0, c = 0, holes = 0
      for (let dr = 0; dr < f; dr++) {
        const row = (cr * f + dr) * stride + cc * f
        for (let dc = 0; dc < f; dc++) {
          if (valid && !valid[row + dc]) { holes++; continue }
          s += padded[row + dc]; c++
        }
      }
      const i = cr * m + cc
      if (c > 0) { base[i] = s / c; sum += s; count += c } else base[i] = NaN
      if (bad && holes > 0) bad[i] = 1
    }
  }
  if (count === 0) return null
  const mean = sum / count
  for (let i = 0; i < N; i++) base[i] = Number.isNaN(base[i]) ? 0 : base[i] - mean

  // Integral image of the hole cells, to ask "any hole within this box?".
  let holeSum: Int32Array | null = null
  if (bad) {
    holeSum = new Int32Array((m + 1) * (m + 1))
    for (let r = 0; r < m; r++) {
      let rowAcc = 0
      for (let c = 0; c < m; c++) {
        rowAcc += bad[r * m + c]
        holeSum[(r + 1) * (m + 1) + c + 1] = holeSum[r * (m + 1) + c + 1] + rowAcc
      }
    }
  }
  const holesIn = (r0: number, c0: number, r1: number, c1: number) => {
    if (!holeSum) return false
    r0 = Math.max(0, r0); c0 = Math.max(0, c0); r1 = Math.min(m - 1, r1); c1 = Math.min(m - 1, c1)
    const W = m + 1
    return holeSum[(r1 + 1) * W + c1 + 1] - holeSum[r0 * W + c1 + 1] - holeSum[(r1 + 1) * W + c0] + holeSum[r0 * W + c0] > 0
  }

  // ── The scale ladder, in working-grid pixels. Detection scales σ_i =
  // σ0·k^i, i = 0..S-1; DoG i spans L(σ_i/√k) − L(σ_i·√k), and DoG -1 and S
  // flank the ends so the extremum check has a scale on each side.
  const levelSigma = (j: number) => sigma0 * Math.pow(k, j - 1.5) // level j, j = 0..S+2
  const norm = 1 / (sqrtK - 1 / sqrtK)

  // Tile cells: working cells whose centre falls inside the tile.
  const centreOf = (c: number) => c * f + (f - 1) / 2 - halo // tile px of a cell centre
  const cMin = Math.max(1, Math.ceil((halo - (f - 1) / 2) / f))
  const cMax = Math.min(m - 2, Math.floor((halo + n - 1 - (f - 1) / 2) / f))

  const wantMounds = opts.polarity !== "pits"
  const wantPits = opts.polarity !== "mounds"
  const minR = opts.thresholdM / 2
  const edgeR = Math.max(1, opts.edgeRatio)
  const edgeLimit = ((edgeR + 1) * (edgeR + 1)) / edgeR

  interface Raw { r: number; c: number; sigmaPx: number; R: number; roundness: number }
  const sigmas: number[] = []
  for (let j = 0; j < S + 3; j++) sigmas.push(levelSigma(j))

  function search(level: (j: number) => Float32Array): DogBlob[] {
  const raw: Raw[] = []
  // Rolling buffers: three DoGs (i-1, i, i+1) and the blur level above them.
  let prevL = level(0)
  let curL = level(1)
  const dogOf = (lo: Float32Array, hi: Float32Array) => {
    const d = new Float32Array(N)
    for (let i = 0; i < N; i++) d[i] = (lo[i] - hi[i]) * norm
    return d
  }
  let dPrev = dogOf(prevL, curL) // DoG -1
  prevL = curL
  curL = level(2)
  let dCur = dogOf(prevL, curL) // DoG 0
  for (let i = 0; i < S && raw.length < maxBlobs * 4; i++) {
    prevL = curL
    curL = level(i + 3)
    const dNext = dogOf(prevL, curL) // DoG i+1
    for (let r = cMin; r <= cMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const idx = r * m + c
        const v = dCur[idx]
        const isMax = wantMounds && v >= minR
        const isMin = wantPits && v <= -minR
        if (!isMax && !isMin) continue
        // Extremum over the 26 neighbours. Ties (a mound centred between
        // two pixels, a DEM quantised to 1/256 m) go to the neighbour that
        // comes first in (scale, row, column) order, so a plateau of equal
        // values yields exactly one extremum instead of none.
        const s = isMax ? 1 : -1
        const sv = s * v
        let ok = true
        for (let dr = -1; dr <= 1 && ok; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const j = idx + dr * m + dc
            if (s * dPrev[j] >= sv || s * dNext[j] > sv) { ok = false; break }
            if (j === idx) continue
            if (j < idx ? s * dCur[j] >= sv : s * dCur[j] > sv) { ok = false; break }
          }
        }
        if (!ok) continue
        // Edge test on the response's Hessian at this scale.
        const dxx = dCur[idx + 1] + dCur[idx - 1] - 2 * v
        const dyy = dCur[idx + m] + dCur[idx - m] - 2 * v
        const dxy = (dCur[idx + m + 1] - dCur[idx + m - 1] - dCur[idx - m + 1] + dCur[idx - m - 1]) / 4
        const tr = dxx + dyy, det = dxx * dyy - dxy * dxy
        if (det <= 0 || (tr * tr) / det >= edgeLimit) continue
        const disc = Math.sqrt((dxx - dyy) * (dxx - dyy) + 4 * dxy * dxy)
        const l1 = Math.abs((tr + disc) / 2), l2 = Math.abs((tr - disc) / 2)
        const roundness = Math.max(l1, l2) > 0 ? Math.min(l1, l2) / Math.max(l1, l2) : 0
        // Parabolas: scale (log σ), then row and column.
        const a = dPrev[idx], b = dNext[idx]
        const denS = a - 2 * v + b
        const t = denS !== 0 ? Math.max(-0.5, Math.min(0.5, (a - b) / (2 * denS))) : 0
        const R = v - 0.25 * (a - b) * t
        const denR = dCur[idx - m] - 2 * v + dCur[idx + m]
        const tr0 = denR !== 0 ? Math.max(-0.5, Math.min(0.5, (dCur[idx - m] - dCur[idx + m]) / (2 * denR))) : 0
        const denC = dCur[idx - 1] - 2 * v + dCur[idx + 1]
        const tc0 = denC !== 0 ? Math.max(-0.5, Math.min(0.5, (dCur[idx - 1] - dCur[idx + 1]) / (2 * denC))) : 0
        const sigmaPx = sigma0 * Math.pow(k, i + t)
        const reach = Math.ceil(3 * sigmaPx)
        if (holesIn(r - reach, c - reach, r + reach, c + reach)) continue
        raw.push({ r: r + tr0, c: c + tc0, sigmaPx, R, roundness })
      }
    }
    dPrev = dCur
    dCur = dNext
  }

  // ── Overlap suppression, strongest first: a blob whose centre lies inside
  // a stronger one's circle (radius √2 σ), or holds its centre, is dropped.
  raw.sort((p, q) => Math.abs(q.R) - Math.abs(p.R))
  const kept: Raw[] = []
  for (const b of raw) {
    let inside = false
    for (const o of kept) {
      const rad = Math.SQRT2 * Math.max(b.sigmaPx, o.sigmaPx)
      const dr = b.r - o.r, dc = b.c - o.c
      if (dr * dr + dc * dc < rad * rad) { inside = true; break }
    }
    if (!inside) kept.push(b)
    if (kept.length >= maxBlobs) break
  }

  const dLo = dMin / Math.sqrt(sqrtK), dHi = dMax * Math.sqrt(sqrtK)
  const out: DogBlob[] = []
  for (const b of kept) {
    const sigmaM = b.sigmaPx * resC
    const diameterM = 2 * Math.SQRT2 * sigmaM
    if (diameterM < dLo || diameterM > dHi) continue
    out.push({
      row: centreOf(b.r) + 0.5, col: centreOf(b.c) + 0.5,
      sigmaM, diameterM, reliefM: 2 * Math.abs(b.R), pit: b.R < 0, roundness: b.roundness,
    })
  }
  return out
  }

  return { base, m, sigmas, search }
}
