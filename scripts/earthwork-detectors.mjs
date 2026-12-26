// Detectors of closed earthworks (ring banks, ring ditches, four-sided
// enclosures) on a grid of heights, for scripts/screen-forest.mjs
// (`--detect rings,rectangles`). They answer candidates with a score, for a
// person to look at: on real ground most candidates are not sites (see
// docs/content/docs/features/forest-screening.mdx, "Detectors", for the
// counts measured on 110 published places and 16 boxes of empty ground,
// scripts/earthwork-ground-truth.json, by
// scripts/evaluate-earthwork-detectors.mjs).
//
// The method, the same for every shape. The ground is first reduced to its
// fine relief (height minus a Gaussian blur of a few metres), where a bank is
// a ridge and a ditch a furrow. From each centre of a coarse grid, rays leave
// on `bearings` directions; on each ray the ridges (or furrows) that stand
// out from both their sides are noted with their distance (the height read
// is the median of three points across the ray, which removes the dots of
// tree-throw mounds and pits and keeps a bank). A closed work
// around the centre shows as one ridge per ray whose distance changes little
// from a ray to the next: the track is followed around the circle, and its
// completeness is the share of rays that hold. That share is what tells a
// closed work from a straight bank, which crosses two rays only. The shape is
// read afterwards from the points of the track: a ring when they sit at one
// distance of their centre, a rectangle when they fit four sides better.
//
// Since 2026-12-26 a track is kept from 0.07 m and judged afterwards by a
// score fitted on known works (`SCORE_WEIGHTS`), from measures of the track:
// how complete and how even it is, how far it stands above the other ridges
// of its rays and above the roughness of the ground, whether the ground
// steps across it, whether a ditch runs beside the bank, the slope. A second
// pass at half the resolution reads works of 140 to 200 m. A bank and the
// ditch beside it are one answer; a work inside another stays its own.
// Out of reach: banks that do not close (promontory forts), long narrow
// rectangles, of two rings on one centre the weaker, works over 200 m.
//
// It replaces scripts/prototype-ring-detector.mjs (2026-12-24), which read
// fixed circles and was only run on made-up ground.

/** Height minus its Gaussian blur of `sigmaM` metres (three box passes),
 *  holes (NaN) left out of the mean. A bank of a few metres is a ridge of
 *  about its height; a slope or a hill is gone. */
export function fineRelief(heights, width, height, pixelM, sigmaM = 4) {
  const n = width * height
  const r = Math.max(1, Math.round((Math.sqrt((12 * (sigmaM / pixelM) ** 2) / 3 + 1) - 1) / 2))
  let value = new Float32Array(n), weight = new Float32Array(n)
  for (let k = 0; k < n; k++) if (Number.isFinite(heights[k])) { value[k] = heights[k]; weight[k] = 1 }
  const pass = (src, w, h, stepIn, lines, len) => {
    const dst = new Float32Array(src.length)
    for (let l = 0; l < lines; l++) {
      const base = stepIn === 1 ? l * w : l
      let sum = 0
      for (let i = -r; i <= r; i++) sum += src[base + Math.min(len - 1, Math.max(0, i)) * stepIn]
      for (let i = 0; i < len; i++) {
        dst[base + i * stepIn] = sum / (2 * r + 1)
        sum += src[base + Math.min(len - 1, i + r + 1) * stepIn] - src[base + Math.max(0, i - r) * stepIn]
      }
    }
    return dst
  }
  for (let p = 0; p < 3; p++) {
    value = pass(pass(value, width, height, 1, height, width), width, height, width, width, height)
    weight = pass(pass(weight, width, height, 1, height, width), width, height, width, width, height)
  }
  const out = new Float32Array(n)
  for (let k = 0; k < n; k++) out[k] = Number.isFinite(heights[k]) && weight[k] > 0.2 ? heights[k] - value[k] / weight[k] : NaN
  return out
}

/** How well points fit a ring and a rectangle. Distances are relative to the
 *  size of the shape (0: on the outline). */
export function shapeOf(points) {
  const n = points.length
  let cx = 0, cy = 0
  for (const [x, y] of points) { cx += x / n; cy += y / n }
  // The circle through the points by least squares (Kasa): a ring open on one side keeps its centre.
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0
  for (const [x, y] of points) { const u = x - cx, v = y - cy; suu += u * u; suv += u * v; svv += v * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u }
  const det = suu * svv - suv * suv
  const uc = det ? (0.5 * (suuu + suvv) * svv - 0.5 * (svvv + svuu) * suv) / det : 0, vc = det ? (0.5 * (svvv + svuu) * suu - 0.5 * (suuu + suvv) * suv) / det : 0
  const ringCx = cx + uc, ringCy = cy + vc
  const d = points.map(([x, y]) => Math.hypot(x - ringCx, y - ringCy))
  const mean = d.reduce((a, b) => a + b, 0) / n
  const ringError = Math.sqrt(d.reduce((a, v) => a + (v - mean) ** 2, 0) / n) / mean
  let best = { rectError: Infinity, angle: 0, a: mean, b: mean, cx, cy }
  for (let deg = 0; deg < 90; deg += 3) {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180)
    const u = points.map(([x, y]) => (x - cx) * c + (y - cy) * s), v = points.map(([x, y]) => -(x - cx) * s + (y - cy) * c)
    const q = (list, f) => { const a = [...list].sort((p, r) => p - r); return a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))] }
    const u0 = q(u, 0.08), u1 = q(u, 0.92), v0 = q(v, 0.08), v1 = q(v, 0.92)
    const a = (u1 - u0) / 2, b = (v1 - v0) / 2, mu = (u0 + u1) / 2, mv = (v0 + v1) / 2
    if (!(a > 0 && b > 0)) continue
    let err = 0
    for (let i = 0; i < n; i++) {
      const du = Math.abs(u[i] - mu) - a, dv = Math.abs(v[i] - mv) - b
      err += du > 0 || dv > 0 ? Math.hypot(Math.max(du, 0), Math.max(dv, 0)) : Math.min(-du, -dv)
    }
    const rectError = err / n / Math.sqrt(a * b)
    if (rectError < best.rectError) best = { rectError, angle: deg, a, b, cx: cx + mu * c - mv * s, cy: cy + mu * s + mv * c }
  }
  return { ringError, radius: mean, ringCx, ringCy, ...best }
}

/** Slope in degrees of a grid of heights, read on a light blur (2 m) so that
 *  a bank does not count as steep ground. NaN where the heights are. */
export function slopeDegrees(heights, width, height, pixelM) {
  const n = width * height
  const smooth = new Float32Array(n)
  const fine = fineRelief(heights, width, height, pixelM, 2)
  for (let k = 0; k < n; k++) smooth[k] = heights[k] - fine[k]
  const out = new Float32Array(n).fill(NaN)
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const k = y * width + x
    const gx = (smooth[k + 1] - smooth[k - 1]) / (2 * pixelM), gy = (smooth[k + width] - smooth[k - width]) / (2 * pixelM)
    const v = (Math.atan(Math.hypot(gx, gy)) * 180) / Math.PI
    if (Number.isFinite(v)) out[k] = v
  }
  return out
}

// The score: a logistic of the measures of a track, fitted on the tuning
// half of scripts/earthwork-ground-truth.json (the known works against every
// other shape of the tuning boxes, known-site boxes and empty ground alike)
// by scripts/evaluate-earthwork-detectors.mjs --fit (of the tracks on a
// work, its fullest fifth; a small ridge penalty). The test half was not
// used. Order: SCORE_FEATURES.
export const SCORE_FEATURES = ["bias", "completeness", "gap", "logHeight", "fit", "evenness", "dominance", "smoothness", "twoSided", "pair", "slope", "clutter", "snr"]
export const SCORE_WEIGHTS = [-7.44, 5.45, -1.42, 2.07, -1.17, -3.85, 5.88, -0.46, 0.02, 0.64, -0.36, -0.23, 3.09]

/** The measures of a candidate as the score reads them (each about 0 to 1). */
export function scoreInputs(f) {
  return [1, f.completeness, f.gap, Math.log2(Math.max(0.03, Math.min(2, f.heightM)) / 0.03) / 6, Math.min(1, f.fit / 0.12), Math.min(1.5, f.heightCv), f.dominance, Math.min(1, f.jitter / 0.05),
    Math.max(-1, Math.min(1.5, f.twoSided / Math.max(0.03, f.heightM))), Math.min(1.5, f.pair / Math.max(0.03, f.heightM)), Math.min(1, f.slopeDeg / 25), Math.min(1, f.peaksPerRay / 6), Math.min(1, f.snr / 10)]
}
/** The score of a candidate, 0 to 1, from its measures. */
export function scoreOf(f, weights = SCORE_WEIGHTS) {
  const x = scoreInputs(f)
  let z = 0
  for (let i = 0; i < x.length; i++) z += weights[i] * x[i]
  return 1 / (1 + Math.exp(-z))
}

/** Closed banks and ditches of a grid of fine relief (metres; `fineRelief`).
 *  Answers, best first: { kind: "ring" | "rectangle", polarity: "bank" |
 *  "ditch", x, y (pixels), sizeM (diameter, or the long side), widthM (the
 *  short side of a rectangle), angle (degrees of its long side from the x
 *  axis), heightM (how far the bank stands out), completeness (share of the
 *  rays that hold), fit (0: on the outline), score (0 to 1), tracks (how many
 *  closed tracks were found there: a bank and its ditch are two), and with
 *  `features: true` the other measures the score reads }.
 *  `broad` is the same ground with a wider blur taken off (16 m), where a
 *  ditch is lower than the ground outside it and the foot of a mound is not;
 *  `slope` the slope in degrees. Without them the relief itself and a flat
 *  ground are read (`detectEarthworks` computes the three from heights).
 *  @param {Float32Array} relief @param {number} width @param {number} height @param {number} pixelM
 *  @param {{ kinds?: string[], polarities?: string[], minRadiusM?: number, maxRadiusM?: number, bearings?: number, minHeightM?: number, minCompleteness?: number, strideM?: number, stepTolerance?: number, alongM?: number, maxGapShare?: number, minScore?: number, broad?: Float32Array | null, slope?: Float32Array | null, features?: boolean, weights?: number[], dedupe?: boolean, minDominance?: number, minSnr?: number }} [options] */
export function detectEnclosures(relief, width, height, pixelM, options = {}) {
  return finishTracks(scanTracks(relief, width, height, pixelM, options), pixelM, { ...options, hasSlope: !!options.slope })
}

/** Every closed track of a grid of fine relief, with its measures (see `detectEnclosures`). */
function scanTracks(relief, width, height, pixelM, { polarities = ["bank", "ditch"], minRadiusM = 7, maxRadiusM = 70, bearings = 48, minHeightM = 0.07, minCompleteness = 0.7, strideM = 3, stepTolerance = 0.16, alongM = 3, maxGapShare = 1 / 6, broad = null, slope = null, weights = SCORE_WEIGHTS, minDominance = 0.45, minSnr = 2.5 } = {}) {
  const K = bearings, j0 = Math.max(3, Math.round(minRadiusM / pixelM)), j1 = Math.round(maxRadiusM / pixelM), side = Math.max(2, Math.round(5 / pixelM))
  const stride = Math.max(1, Math.round(strideM / pixelM))
  const along = alongM / pixelM
  const dirs = Array.from({ length: K }, (_, k) => [Math.cos((2 * Math.PI * k) / K), Math.sin((2 * Math.PI * k) / K)])
  const P = 6, L = j1 + side + 2
  const B = broad ?? relief, reach = Math.max(2, Math.round(6 / pixelM)), near = Math.max(1, Math.round(2 / pixelM)), far = Math.max(2, Math.round(9 / pixelM))
  const rays = new Float32Array(K * L), rayLen = new Int32Array(K)
  const peakR = new Float32Array(K * P), peakV = new Float32Array(K * P), peakN = new Uint8Array(K), peakAll = new Uint8Array(K)
  const at = (grid, x, y) => { const xi = Math.round(x), yi = Math.round(y); return xi < 0 || yi < 0 || xi >= width || yi >= height ? NaN : grid[yi * width + xi] }
  const medianOf = (list) => { if (!list.length) return NaN; list.sort((a, b) => a - b); return list[list.length >> 1] }
  const maxEmpty = K - Math.ceil(minCompleteness * K)
  const found = []
  for (const polarity of polarities) {
    const sign = polarity === "ditch" ? -1 : 1
    for (let cy = j0; cy < height - j0; cy += stride) for (let cx = j0; cx < width - j0; cx += stride) {
      if (!Number.isFinite(relief[cy * width + cx])) continue
      // The ridges of each ray: local maxima that stand out from the lowest point within 5 m on both sides.
      let raysWithPeak = 0
      for (let k = 0; k < K; k++) {
        if (k - raysWithPeak > maxEmpty) break   // too many rays without a ridge already
        const [dx, dy] = dirs[k]
        const ray = rays.subarray(k * L, (k + 1) * L)
        let len = 0
        for (let j = 0; j <= j1 + side; j++) {
          // The median of three points across the ray, `along` metres apart: a bank
          // runs across the ray and keeps its height, a tree-throw mound or a pit does not.
          const px = cx + dx * j, py = cy + dy * j
          const x = Math.round(px), y = Math.round(py), xa = Math.round(px - dy * along), ya = Math.round(py + dx * along), xb = Math.round(px + dy * along), yb = Math.round(py - dx * along)
          if (x < 0 || y < 0 || x >= width || y >= height) break
          const v = relief[y * width + x]
          if (!Number.isFinite(v)) break
          const va = xa < 0 || ya < 0 || xa >= width || ya >= height ? v : relief[ya * width + xa], vb = xb < 0 || yb < 0 || xb >= width || yb >= height ? v : relief[yb * width + xb]
          const a = sign * v, b = va === va ? sign * va : a, c = vb === vb ? sign * vb : a
          ray[j] = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b); len = j + 1
        }
        let count = 0, all = 0
        for (let j = j0; j < Math.min(len - 1, j1 + 1); j++) {
          const v = ray[j]
          if (!(v >= ray[j - 1] && v > ray[j + 1])) continue
          let lo = Infinity, hi = Infinity
          for (let i = Math.max(0, j - side); i < j; i++) if (ray[i] < lo) lo = ray[i]
          for (let i = j + 1; i <= Math.min(len - 1, j + side); i++) if (ray[i] < hi) hi = ray[i]
          const prominence = v - Math.max(lo, hi)
          if (!(prominence >= minHeightM)) continue
          all++
          if (count < P) { peakR[k * P + count] = j; peakV[k * P + count] = prominence; count++ }
          else { let w = 0; for (let i = 1; i < P; i++) if (peakV[k * P + i] < peakV[k * P + w]) w = i; if (peakV[k * P + w] < prominence) { peakR[k * P + w] = j; peakV[k * P + w] = prominence } }
        }
        peakN[k] = count; peakAll[k] = all
        rayLen[k] = len
        if (count) raysWithPeak++
      }
      if (raysWithPeak < minCompleteness * K) continue
      // Follow a ridge around the circle from each ridge of the first rays; keep the fullest track.
      let best = null
      for (let k0 = 0; k0 < 4; k0++) for (let p0 = 0; p0 < peakN[k0]; p0++) {
        const start = peakR[k0 * P + p0]
        let r = start, hits = 0, sum = 0, gap = 0, longestGap = 0
        const track = new Float32Array(K).fill(NaN), value = new Float32Array(K)
        for (let s = 0; s < K; s++) {
          const k = (k0 + s) % K
          let pick = -1, dBest = Math.max(1.5, stepTolerance * r * (1 + gap * 0.5))
          for (let p = 0; p < peakN[k]; p++) { const d = Math.abs(peakR[k * P + p] - r); if (d <= dBest) { dBest = d; pick = p } }
          if (pick < 0) { gap++; if (gap > longestGap) longestGap = gap; continue }
          r = peakR[k * P + pick]; track[k] = r; value[k] = peakV[k * P + pick]; hits++; sum += value[k]; gap = 0
        }
        if (Math.abs(r - start) > Math.max(2, 2 * stepTolerance * start)) continue   // the track does not close
        if (longestGap > K * maxGapShare) continue
        if (!best || hits > best.hits || (hits === best.hits && sum > best.sum)) best = { hits, sum, track, value, longestGap }
      }
      if (!best || best.hits < minCompleteness * K) continue
      // Most tracks stop here: on rough ground a track can always be threaded through
      // ridges that are not the main one of their ray. A work's ridge is (86% of the
      // rays at the median of the known works, 31% for the other tracks), or it stands
      // well out of the roughness around it. The shape, which costs the most, is read after.
      const heightM = best.sum / best.hits
      let top = 0
      for (let k = 0; k < K; k++) {
        if (best.track[k] !== best.track[k]) continue
        let max = 0
        for (let p = 0; p < peakN[k]; p++) if (peakV[k * P + p] > max) max = peakV[k * P + p]
        if (best.value[k] >= max * 0.999) top++
      }
      const rough = []
      for (let k = 0; k < K; k += 2) for (let j = j0, o = k * L; j < rayLen[k]; j += 3) rough.push(Math.abs(rays[o + j]))
      const noise = medianOf(rough) * 1.4826
      const dominance = top / best.hits, snr = noise > 0 ? heightM / noise : 10
      if (dominance < minDominance && snr < minSnr) continue
      const points = []
      for (let k = 0; k < K; k++) if (best.track[k] === best.track[k]) points.push([cx + dirs[k][0] * best.track[k], cy + dirs[k][1] * best.track[k]])
      const shape = shapeOf(points)
      const rectangle = shape.rectError < 0.07 && shape.rectError < shape.ringError * 0.7
      // The work is around the scan's centre: a track whose own centre is far from it is another work's side.
      if (Math.hypot((rectangle ? shape.cx : shape.ringCx) - cx, (rectangle ? shape.cy : shape.ringCy) - cy) > shape.radius * 0.35) continue
      const ring = !rectangle && shape.ringError < 0.12
      if (!rectangle && !ring) continue
      const completeness = best.hits / K, fit = rectangle ? shape.rectError : shape.ringError
      // What tells a work from a track through unrelated ridges: an even height, the
      // ridge being the main one of its ray, a radius that changes smoothly, ground
      // lower (a bank) or higher (a ditch) on both its sides, and its companion: the
      // ditch a bank was dug from, the bank a ditch was thrown up into.
      let sq = 0, peaks = 0, out = 0, inn = 0, sides = 0, pairOut = 0, pairIn = 0
      const jit = [], slopes = []
      for (let k = 0; k < K; k++) {
        peaks += peakAll[k]
        const r = best.track[k]
        if (r !== r) continue
        sq += (best.value[k] - heightM) ** 2
        const a = best.track[(k + K - 1) % K], b = best.track[(k + 1) % K]
        if (a === a && b === b) jit.push(Math.abs(a + b - 2 * r) / r)
        const [dx, dy] = dirs[k]
        const here = at(B, cx + dx * r, cy + dy * r), outer = at(B, cx + dx * (r + reach), cy + dy * (r + reach)), inner = at(B, cx + dx * (r - reach), cy + dy * (r - reach))
        if (here === here && outer === outer && inner === inner) { out += sign * (here - outer); inn += sign * (here - inner); sides++ }
        const line = rays.subarray(k * L, k * L + rayLen[k])
        let lo = 0, li = 0
        for (let j = Math.round(r) + near; j <= Math.min(line.length - 1, Math.round(r) + far); j++) if (-line[j] > lo) lo = -line[j]
        for (let j = Math.max(0, Math.round(r) - far); j <= Math.round(r) - near; j++) if (-line[j] > li) li = -line[j]
        pairOut += lo; pairIn += li
        if (slope) { const v = at(slope, cx + dx * r, cy + dy * r); if (v === v) slopes.push(v) }
      }
      const f = {
        completeness, gap: best.longestGap / K, heightM, fit, heightCv: Math.sqrt(sq / best.hits) / heightM, dominance, jitter: medianOf(jit) || 0,
        twoSided: sides ? Math.min(out, inn) / sides : 0, pair: Math.max(pairOut, pairIn) / best.hits, slopeDeg: slopes.length ? medianOf(slopes) : 0, peaksPerRay: peaks / K, snr,
      }
      const score = scoreOf(f, weights)
      const long = Math.max(shape.a, shape.b), short = Math.min(shape.a, shape.b)
      found.push(rectangle
        ? { kind: "rectangle", polarity, x: shape.cx, y: shape.cy, sizeM: 2 * long * pixelM, widthM: 2 * short * pixelM, angle: shape.a >= shape.b ? shape.angle : shape.angle + 90, ...f, score }
        : { kind: "ring", polarity, x: shape.ringCx, y: shape.ringCy, sizeM: 2 * shape.radius * pixelM, ...f, score })
    }
  }
  return found
}

/** The answer from the tracks: the kinds asked, best first, one per work, rounded. */
function finishTracks(found, pixelM, { kinds = ["rings", "rectangles"], minScore = 0, features = false, dedupe = true, hasSlope = false, nested = 1.6, besideM = 9 } = {}) {
  const wanted = found.filter((f) => f.score >= minScore && kinds.includes(f.kind === "ring" ? "rings" : "rectangles"))
  wanted.sort((a, b) => b.score - a.score)
  // One answer per outline: a bank and the ditch beside it are one place to look
  // at. The best stays and says how many tracks it stands for. A work inside
  // another more than `nested` times its size and more than `besideM` metres
  // from its outline (a moat in its plot) stays apart.
  const kept = []
  for (const f of wanted) {
    const same = dedupe && kept.find((k) => Math.hypot(k.x - f.x, k.y - f.y) * pixelM < Math.max(k.sizeM, f.sizeM) * 0.5 && (Math.abs(k.sizeM - f.sizeM) <= 2 * besideM || Math.max(k.sizeM, f.sizeM) <= nested * Math.min(k.sizeM, f.sizeM)))
    if (same) { same.tracks++; continue }
    kept.push({ ...f, tracks: 1 })
  }
  const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d
  return kept.map(({ gap, heightCv, dominance, jitter, twoSided, pair, peaksPerRay, snr, slopeDeg, coarse: _coarse, ...f }) => ({
    ...f, x: round(f.x, 1), y: round(f.y, 1), sizeM: round(f.sizeM, 1), ...(f.widthM ? { widthM: round(f.widthM, 1) } : {}), heightM: round(f.heightM), completeness: round(f.completeness), fit: round(f.fit, 3), score: round(f.score, 3),
    ...(hasSlope ? { slopeDeg: round(slopeDeg, 1) } : {}),
    ...(features ? { gap: round(gap, 3), heightCv: round(heightCv, 3), dominance: round(dominance, 3), jitter: round(jitter, 4), twoSided: round(twoSided, 3), pair: round(pair, 3), peaksPerRay: round(peaksPerRay), snr: round(snr), slopeDeg: round(slopeDeg, 1) } : {}),
  }))
}

/** A grid at half the resolution: the mean of each 2 x 2 block (holes left out). */
function halve(grid, width, height) {
  const w = width >> 1, h = height >> 1, out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0, n = 0
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const v = grid[(2 * y + j) * width + 2 * x + i]; if (v === v) { sum += v; n++ } }
    out[y * w + x] = n ? sum / n : NaN
  }
  return { grid: out, width: w, height: h }
}

/** The same from a grid of heights: the fine relief (4 m), the broad one
 *  (16 m) and the slope are computed here. Works wider than 140 m, up to
 *  `maxSizeM`, are looked for on the grid at half the resolution, where
 *  their banks are still a few pixels wide and the rays half as long.
 *  @param {Float32Array} heights @param {number} width @param {number} height @param {number} pixelM
 *  @param {Parameters<typeof detectEnclosures>[4] & { maxSizeM?: number }} [options] */
export function detectEarthworks(heights, width, height, pixelM, options = {}) {
  const { maxSizeM = 200, ...rest } = options
  const scan = (h, w, hh, px, more) => scanTracks(fineRelief(h, w, hh, px), w, hh, px, { ...rest, ...more, broad: fineRelief(h, w, hh, px, 16), slope: slopeDegrees(h, w, hh, px) })
  const maxRadiusM = Math.min(rest.maxRadiusM ?? 70, maxSizeM / 2)
  const found = scan(heights, width, height, pixelM, { maxRadiusM })
  if (maxSizeM / 2 > maxRadiusM) {
    const half = halve(heights, width, height)
    for (const f of scan(half.grid, half.width, half.height, pixelM * 2, { minRadiusM: maxRadiusM * 0.8, maxRadiusM: maxSizeM / 2, strideM: 2 * (rest.strideM ?? 3) })) found.push({ ...f, x: f.x * 2 + 0.5, y: f.y * 2 + 0.5, coarse: true })
  }
  return finishTracks(found, pixelM, { ...rest, hasSlope: true })
}
