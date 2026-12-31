// Terrain shading and cast shadows taken out of an aerial or satellite image,
// with the elevation the app already loads. The pure part: no DOM, no fetch.
//
// Credit: the idea (take terrain shadows out of imagery with an elevation
// model, find the sun by scoring candidate suns against the image) comes from
// Mapshaper's experimental `-deshadow` command by Matthew Bloch
// (https://github.com/mbloch/mapshaper, MPL-2.0), described in its notes:
// https://github.com/mbloch/mapshaper/blob/master/docs/development/deshadow-notes.md
// None of Mapshaper's code is here: this file was written from the method,
// not from its source (src/rasters/mapshaper-deshadow.mjs), and a line by
// line comparison on 2026-12-30 found no line in common. The light model is
// the C-correction of Teillet, Guindon and Goodenough (1982).
// The docs: docs/content/docs/features/shadow-removal.mdx.
//
// The light model (the "C-correction" of Teillet, Guindon and Goodenough,
// 1982), per band, in linear light:
//
//   value = albedo x (sun x E + sky)        E = cos(incidence) x visible
//
// E is the cosine of the angle between the ground's normal and the sun, zero
// where the terrain hides the sun (a cast shadow) or the slope faces away.
// With c = sky / sun, flat open ground has E = sin(altitude), so
//
//   corrected = value x (sin(altitude) + c) / (E + c)
//
// gives every pixel the light flat ground gets. A larger c means more sky
// light: shadows are lifted less. Blue has a larger c than red (the sky is
// blue), which also takes the blue cast out of shadows.
//
// Grids: row 0 is north, column 0 west, square cells of `cellM` metres.
// Azimuth is where the sun is, degrees clockwise from north; altitude is
// degrees above the horizon (the app's illuminationDir / illuminationAlt).

const DEG = Math.PI / 180

export interface Sun { azimuthDeg: number; altitudeDeg: number }

/** The sky share of each band for one "sky light" setting: red gets less sky
 *  light than green, blue more. Measured on the docs' test places (the fitted
 *  band values over the fitted luminance value), rounded. */
export const SKY_BAND_FACTORS: readonly [number, number, number] = [0.8, 1, 1.35]
export const SKY_DEFAULT = 0.3
export const SKY_MIN = 0.05
export const SKY_MAX = 2
/** Linear luminance under which a pixel is noise more than ground (about 8-bit
 *  level 6), and where the full gain is reached (about level 24). */
const NOISE_FLOOR_LO = 0.0018
const NOISE_FLOOR_HI = 0.0091
/** Past the tile's mean sunlit brightness a lifted pixel only keeps this
 *  power of its gain: where the DEM's shadow reaches past the image's (a
 *  coarse DEM, a sun a few degrees off), sunlit ground would be lifted as if
 *  it were in shadow, and draw a white rim around every shadow. A power, not a
 *  ceiling: a ceiling paints the rim one flat tone. */
const LIFT_KNEE_POWER = 0.25
/** Under this linear luminance (about level 75) a pixel's own colour is not
 *  trusted once lifted (one band is often clipped to zero in a deep shadow,
 *  and the lift turns that into a green or purple cast): it takes the colour
 *  of the tile's sunlit ground, in full under the lower bound (level 28). */
const CHROMA_TRUST_LO = 0.012
const CHROMA_TRUST_HI = 0.07
/** Pixels lit at least this share of flat ground make the sunlit reference. */
const LIT_SHARE = 0.7
/** The diffuse share used while searching the sun (the fit of c comes after). */
const SEARCH_SKY = 0.3
/** Blocks whose root mean square slope is under this are left out of the fit. */
const MIN_BLOCK_SLOPE = Math.tan(4 * DEG)
const LOG_EPS = 0.004

// ─── sRGB ───────────────────────────────────────────────────────────────────

const TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) { const v = i / 255; TO_LINEAR[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
const TO_SRGB_N = 4096
const TO_SRGB = new Uint8Array(TO_SRGB_N + 1)
for (let i = 0; i <= TO_SRGB_N; i++) { const v = i / TO_SRGB_N; TO_SRGB[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)) }

/** Linear luminance (0..1) of RGBA pixels; NaN where the pixel is transparent
 *  or clipped white (snow, cloud: no shading left to read). */
export function linearLuminance(rgba: Uint8ClampedArray | Uint8Array, count = rgba.length >> 2): Float32Array {
  const out = new Float32Array(count)
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2]
    out[i] = rgba[p + 3] < 128 || (r >= 252 && g >= 252 && b >= 252) ? NaN : 0.2126 * TO_LINEAR[r] + 0.7152 * TO_LINEAR[g] + 0.0722 * TO_LINEAR[b]
  }
  return out
}

// ─── terrain lighting ───────────────────────────────────────────────────────

/** The slope of a grid as (p, q, inv): p and q are the ground's fall toward
 *  the east and the north (minus the gradient), inv is 1 / |(p, q, 1)|.
 *  Central differences, one-sided on the border. */
export function gridSlopes(z: Float32Array, w: number, h: number, cellM: number): { p: Float32Array; q: Float32Array; inv: Float32Array } {
  const p = new Float32Array(w * h), q = new Float32Array(w * h), inv = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const yn = y > 0 ? y - 1 : y, ys = y < h - 1 ? y + 1 : y
    const dyM = (ys - yn) * cellM
    for (let x = 0; x < w; x++) {
      const xw = x > 0 ? x - 1 : x, xe = x < w - 1 ? x + 1 : x
      const i = y * w + x
      const dzdx = (z[y * w + xe] - z[y * w + xw]) / ((xe - xw) * cellM)
      // North is up the rows: the northward gradient is (north - south) / d.
      const dzdy = (z[yn * w + x] - z[ys * w + x]) / dyM
      p[i] = -dzdx; q[i] = -dzdy
      inv[i] = 1 / Math.sqrt(1 + dzdx * dzdx + dzdy * dzdy)
    }
  }
  return { p, q, inv }
}

/** The unit vector toward the sun: east, north, up. */
export function sunVector(sun: Sun): [number, number, number] {
  const az = sun.azimuthDeg * DEG, alt = sun.altitudeDeg * DEG
  return [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)]
}

// Distances, in cells, at which the terrain toward the sun is looked at:
// every cell near, then steps growing by a quarter.
function marchDistances(maxCells: number): Float32Array {
  const d: number[] = []
  for (let k = 1; k <= maxCells; k = k < 12 ? k + 1 : Math.ceil(k * 1.25)) d.push(k)
  return Float32Array.from(d)
}

/** For each cell, the tangent of the horizon's height toward `azimuthDeg`:
 *  the sun is hidden there when tan(altitude) is smaller. `maxCells` is how
 *  far the terrain is looked at. Nearest sampling at growing steps: a search
 *  tool, not a renderer (the map's tiles use the app's shadow kernel). */
export function horizonTan(z: Float32Array, w: number, h: number, cellM: number, azimuthDeg: number, maxCells = 160, out = new Float32Array(w * h)): Float32Array {
  const dx = Math.sin(azimuthDeg * DEG), dy = -Math.cos(azimuthDeg * DEG)
  const dist = marchDistances(maxCells), n = dist.length
  const ox = new Int32Array(n), oy = new Int32Array(n), invM = new Float32Array(n)
  for (let k = 0; k < n; k++) { ox[k] = Math.round(dx * dist[k]); oy[k] = Math.round(dy * dist[k]); invM[k] = 1 / (dist[k] * cellM) }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, z0 = z[i]
      let best = 0
      for (let k = 0; k < n; k++) {
        const xx = x + ox[k], yy = y + oy[k]
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) break
        const t = (z[yy * w + xx] - z0) * invM[k]
        if (t > best) best = t
      }
      out[i] = best
    }
  }
  return out
}

/** E of every cell for one sun: cos(incidence), zero in cast shadow.
 *  `horizon` is horizonTan for the sun's azimuth (omit it for shading alone). */
export function directLight(slopes: { p: Float32Array; q: Float32Array; inv: Float32Array }, sun: Sun, horizon?: Float32Array | null, out = new Float32Array(slopes.p.length)): Float32Array {
  const [sx, sy, sz] = sunVector(sun)
  const tanAlt = Math.tan(sun.altitudeDeg * DEG)
  const { p, q, inv } = slopes
  for (let i = 0; i < out.length; i++) {
    const e = (p[i] * sx + q[i] * sy + sz) * inv[i]
    out[i] = e <= 0 || (horizon && horizon[i] > tanAlt) ? 0 : e
  }
  return out
}

/** E of an n x n tile as bytes (0..255 for 0..1), from its elevations padded
 *  by `halo` >= 1 cells (the app's padded grid) and, when given, the shadow
 *  kernel's RGBA (alpha 255 in shadow). The shadow edge is softened over three
 *  cells: the image's edge never falls exactly on the DEM's. */
export function tileLight(padded: Float32Array, stride: number, n: number, halo: number, cellM: number, sun: Sun, shadowRgba?: Uint8ClampedArray | Uint8Array | null): Uint8Array {
  const [sx, sy, sz] = sunVector(sun)
  const out = new Uint8Array(n * n)
  const inv2 = 1 / (2 * cellM)
  const lit = (x: number, y: number) => (x < 0 || y < 0 || x >= n || y >= n ? -1 : shadowRgba![(y * n + x) * 4 + 3] > 127 ? 0 : 1)
  for (let y = 0; y < n; y++) {
    const row = (y + halo) * stride + halo
    for (let x = 0; x < n; x++) {
      const i = row + x
      const dzdx = (padded[i + 1] - padded[i - 1]) * inv2
      const dzdy = (padded[i - stride] - padded[i + stride]) * inv2
      let e = (-dzdx * sx - dzdy * sy + sz) / Math.sqrt(1 + dzdx * dzdx + dzdy * dzdy)
      // A slope that faces away keeps one level, so the light view can tell
      // it from a cast shadow (0); to the correction the two are the same.
      if (e <= 0) { out[y * n + x] = 1; continue }
      if (shadowRgba) {
        let sum = 0, count = 0
        for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) { const v = lit(x + k, y + j); if (v >= 0) { sum += v; count++ } }
        e *= sum / count
      }
      out[y * n + x] = Math.min(255, Math.round(e * 255))
      if (!shadowRgba && out[y * n + x] === 0) out[y * n + x] = 1
    }
  }
  return out
}

/** Buildings stood on a grid of elevations, in place: every cell whose centre
 *  is inside a footprint is raised to the ground there plus the building's
 *  height (the highest, where footprints overlap). `ground` is the grid as
 *  it was. Rings are in grid coordinates (cell centres at half integers),
 *  outer ring and holes together, filled by the even-odd rule. Roofs are
 *  flat: a terrain model with boxes on it, enough for the shadows they cast. */
export function addBuildingHeights(grid: Float32Array, ground: Float32Array, w: number, h: number, buildings: Iterable<{ rings: ArrayLike<ArrayLike<number>>[]; height: number }>): number {
  let raised = 0
  const xs: number[] = []
  for (const b of buildings) {
    if (!(b.height > 0)) continue
    let y0 = Infinity, y1 = -Infinity
    for (const ring of b.rings) for (let i = 0; i < ring.length; i++) { const y = ring[i][1]; if (y < y0) y0 = y; if (y > y1) y1 = y }
    const ra = Math.max(0, Math.ceil(y0 - 0.5)), rb = Math.min(h - 1, Math.floor(y1 - 0.5))
    for (let row = ra; row <= rb; row++) {
      const yc = row + 0.5
      xs.length = 0
      for (const ring of b.rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ya = ring[j][1], yb = ring[i][1]
        if ((ya <= yc) !== (yb <= yc)) xs.push(ring[j][0] + ((yc - ya) / (yb - ya)) * (ring[i][0] - ring[j][0]))
      }
      xs.sort((a, c) => a - c)
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const ca = Math.max(0, Math.ceil(xs[k] - 0.5)), cb = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5))
        for (let col = ca; col <= cb; col++) {
          const i = row * w + col, top = ground[i] + b.height
          if (top > grid[i]) { grid[i] = top; raised++ }
        }
      }
    }
  }
  return raised
}

// ─── the correction ─────────────────────────────────────────────────────────

/** How the light is taken out of a pixel (docs: features/shadow-removal).
 *  - `c`: the C-correction, value x (sin(alt) + c) / (E + c), c per band, with the guards.
 *  - `ratio`: a plain division by the light, value x sin(alt) / max(E, floor);
 *    the "sky light" setting is the floor, the same for the three bands.
 *  - `log`: the light's log taken from the pixel's log, on the brightness
 *    alone (one gain for the three bands, so the hue is kept).
 *  - `full`: the C-correction with the guards turned off: what the data holds, noise and all. */
export type DeshadowMethod = "c" | "ratio" | "log" | "full"
export const DESHADOW_METHODS: readonly DeshadowMethod[] = ["c", "ratio", "log", "full"]
export const STRENGTH_MAX = 2

export interface CorrectionParams {
  /** Sun altitude, degrees: sets what flat ground receives. */
  altitudeDeg: number
  /** Sky light over sunlight (c), for luminance; the bands scale it. */
  sky: number
  /** 0 leaves the image as it is, 1 is the full correction, up to 2 overdoes it. */
  strength: number
  method?: DeshadowMethod
  /** The sunlit reference at the tile's four corners (NW, NE, SW, SE; four
   *  numbers each, see SunlitRef), shared with the neighbouring tiles. Without
   *  it the reference is the tile's own sunlit ground. */
  ref?: Float32Array | null
}

/** The gain of one band for a light E (0..1). */
export function bandGain(e: number, altitudeDeg: number, c: number, strength = 1): number {
  const g = (Math.sin(altitudeDeg * DEG) + c) / (e + c)
  return strength === 1 ? g : Math.pow(g, strength)
}

/** Where the E of an image pixel is read in a light grid: pixel (i, j) reads
 *  the grid at (x0 + (i + 0.5) * scale - 0.5, y0 + (j + 0.5) * scale - 0.5),
 *  bilinear, clamped at the grid's edge. */
export interface LightWindow { light: Uint8Array | Float32Array; width: number; height: number; x0: number; y0: number; scale: number }

let lightScratch = new Float32Array(0)

/** The light of every pixel of a w x h image, into a scratch array that the
 *  next call reuses. */
function pixelLight(w: number, h: number, win: LightWindow): Float32Array {
  const { light, width: lw, height: lh, x0, y0, scale } = win
  const lightScale = light instanceof Uint8Array ? 1 / 255 : 1
  // Horizontal taps once per tile.
  const tx0 = new Int32Array(w), tx1 = new Int32Array(w), tfx = new Float32Array(w)
  for (let i = 0; i < w; i++) {
    const gx = Math.min(lw - 1, Math.max(0, x0 + (i + 0.5) * scale - 0.5))
    const a = Math.floor(gx)
    tx0[i] = a; tx1[i] = Math.min(lw - 1, a + 1); tfx[i] = gx - a
  }
  if (lightScratch.length < w * h) lightScratch = new Float32Array(w * h)
  const eOf = lightScratch
  for (let j = 0; j < h; j++) {
    const gy = Math.min(lh - 1, Math.max(0, y0 + (j + 0.5) * scale - 0.5))
    const ya = Math.floor(gy), yb = Math.min(lh - 1, ya + 1), fy = gy - ya
    const ra = ya * lw, rb = yb * lw
    for (let i = 0, q = j * w; i < w; i++, q++) {
      const fx = tfx[i], a = tx0[i], b = tx1[i]
      const top = light[ra + a] + (light[ra + b] - light[ra + a]) * fx
      const bottom = light[rb + a] + (light[rb + b] - light[rb + a]) * fx
      eOf[q] = (top + (bottom - top) * fy) * lightScale
    }
  }
  return eOf
}

/** The sunlit ground of an image: sums of the linear red, green and blue of
 *  the pixels lit at least LIT_SHARE of flat ground, their count, and the
 *  count of opaque pixels. Sums, so that several images add up. */
export type LitStats = [r: number, g: number, b: number, lit: number, opaque: number]

function litStatsOf(rgba: Uint8ClampedArray | Uint8Array, count: number, eOf: Float32Array, sinAlt: number): LitStats {
  const litMin = LIT_SHARE * sinAlt
  let litR = 0, litG = 0, litB = 0, litCount = 0, opaque = 0
  for (let q = 0, p = 0; q < count; q++, p += 4) {
    if (rgba[p + 3] === 0) continue
    opaque++
    if (eOf[q] >= litMin) { litR += TO_LINEAR[rgba[p]]; litG += TO_LINEAR[rgba[p + 1]]; litB += TO_LINEAR[rgba[p + 2]]; litCount++ }
  }
  return [litR, litG, litB, litCount, opaque]
}

export function litStats(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, win: LightWindow, altitudeDeg: number): LitStats {
  return litStatsOf(rgba, w * h, pixelLight(w, h, win), Math.sin(altitudeDeg * DEG))
}

/** What sunlit ground looks like: its mean linear luminance (`knee`, 0 when
 *  there is too little sunlit ground to say) and its colour as three factors
 *  of that luminance, drawn toward neutral grey as the sunlit share falls. */
export type SunlitRef = [knee: number, r: number, g: number, b: number]

export function sunlitRef(stats: LitStats): SunlitRef {
  const [litR, litG, litB, litCount, opaque] = stats
  const litLum = 0.2126 * litR + 0.7152 * litG + 0.0722 * litB
  if (!(litCount >= 0.02 * opaque && litCount >= 16 && litLum > 0)) return [0, 1, 1, 1]
  const wt = Math.min(1, litCount / (0.25 * opaque))
  return [litLum / litCount, 1 + (litR / litLum - 1) * wt, 1 + (litG / litLum - 1) * wt, 1 + (litB / litLum - 1) * wt]
}

/** The sunlit reference at the four corners of a tile from the statistics of
 *  wider tiles around it (`statsAt(i, j)` for the tile at column i, row j of
 *  a lattice `span` tiles wide each; null where there is none): each corner
 *  takes the bilinear mix of the four lattice tiles whose centres surround
 *  it. Two tiles that share a corner get the same reference there, so the
 *  reference has no step at a tile edge. null when no corner has one. */
export function cornerRefs(x: number, y: number, span: number, statsAt: (i: number, j: number) => LitStats | null | undefined): Float32Array | null {
  const out = new Float32Array(16)
  let valid = 0
  const mean: SunlitRef = [0, 0, 0, 0]
  for (let c = 0; c < 4; c++) {
    const u = (x + (c & 1)) / span - 0.5, v = (y + (c >> 1)) / span - 0.5
    const i0 = Math.floor(u), j0 = Math.floor(v), fu = u - i0, fv = v - j0
    const sum: LitStats = [0, 0, 0, 0, 0]
    for (let k = 0; k < 4; k++) {
      const wgt = (k & 1 ? fu : 1 - fu) * (k >> 1 ? fv : 1 - fv)
      if (wgt <= 0) continue
      const st = statsAt(i0 + (k & 1), j0 + (k >> 1))
      if (st) for (let m = 0; m < 5; m++) sum[m] += st[m] * wgt
    }
    const ref = sunlitRef(sum)
    out.set(ref, c * 4)
    if (ref[0] > 0) { valid++; for (let m = 0; m < 4; m++) mean[m] += ref[m] }
  }
  if (!valid) return null
  // A corner with no sunlit ground around it takes the mean of the others.
  if (valid < 4) for (let c = 0; c < 4; c++) if (!(out[c * 4] > 0)) for (let m = 0; m < 4; m++) out[c * 4 + m] = mean[m] / valid
  return out
}

/** Corrects RGBA pixels in place. Transparent pixels are left alone. The
 *  guards (not in the `full` method): pixels near black keep part of their
 *  darkness (a gain on noise shows the noise); a lifted pixel is held back
 *  past the sunlit brightness, and a dark one takes the sunlit ground's colour. */
export function correctPixels(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, win: LightWindow, params: CorrectionParams): void {
  const sinAlt = Math.sin(params.altitudeDeg * DEG)
  const sky = Math.min(SKY_MAX, Math.max(SKY_MIN, params.sky))
  const s = Math.min(STRENGTH_MAX, Math.max(0, params.strength))
  if (s === 0) return
  const method = params.method ?? "c"
  const guards = method !== "full"
  const perBand = method === "c" || method === "full"
  const borrow = method === "c" || method === "ratio"
  const cr = perBand ? sky * SKY_BAND_FACTORS[0] : sky, cg = sky, cb = perBand ? sky * SKY_BAND_FACTORS[2] : sky
  const floorSpan = 1 / (NOISE_FLOOR_HI - NOISE_FLOOR_LO)
  const eOf = pixelLight(w, h, win)
  // The sunlit reference: the shared field when given, else the tile's own.
  const field = guards && params.ref && params.ref.length >= 16 ? params.ref : null
  const own = guards && !field ? sunlitRef(litStatsOf(rgba, w * h, eOf, sinAlt)) : null
  let knee = own && own[0] > 0 ? own[0] : Infinity, refR = own ? own[1] : 1, refG = own ? own[2] : 1, refB = own ? own[3] : 1
  const chromaSpan = 1 / (CHROMA_TRUST_HI - CHROMA_TRUST_LO)
  for (let j = 0, q = 0, p = 0; j < h; j++) {
    const fy = (j + 0.5) / h
    for (let i = 0; i < w; i++, q++, p += 4) {
      if (rgba[p + 3] === 0) continue
      const e = eOf[q]
      const r = TO_LINEAR[rgba[p]], g = TO_LINEAR[rgba[p + 1]], bl = TO_LINEAR[rgba[p + 2]]
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl
      // Near black the gain fades to 1.
      let k = s
      if (guards && lum < NOISE_FLOOR_HI) { const t = Math.max(0, (lum - NOISE_FLOOR_LO) * floorSpan); k = s * t * t * (3 - 2 * t) }
      if (k === 0) continue
      let gr: number, gg: number, gb: number
      if (method === "ratio") gr = gg = gb = sinAlt / Math.max(e, sky)
      else if (method === "log") gr = gg = gb = (sinAlt + cg) / (e + cg)
      else { gr = (sinAlt + cr) / (e + cr); gg = (sinAlt + cg) / (e + cg); gb = (sinAlt + cb) / (e + cb) }
      if (k !== 1) { gr = Math.pow(gr, k); gg = Math.pow(gg, k); gb = Math.pow(gb, k) }
      let or = r * gr, og = g * gg, ob = bl * gb
      if (guards && gg > 1) {
        if (field) {
          const fx = (i + 0.5) / w, a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy
          knee = field[0] * a + field[4] * b + field[8] * c + field[12] * d
          refR = field[1] * a + field[5] * b + field[9] * c + field[13] * d
          refG = field[2] * a + field[6] * b + field[10] * c + field[14] * d
          refB = field[3] * a + field[7] * b + field[11] * c + field[15] * d
        }
        let outLum = 0.2126 * or + 0.7152 * og + 0.0722 * ob
        if (outLum > knee && outLum > lum) {
          // Past the sunlit reference: a power of the rest, never under the pixel's own brightness.
          const f = Math.max(lum, knee * Math.pow(outLum / knee, LIFT_KNEE_POWER)) / outLum
          or *= f; og *= f; ob *= f; outLum *= f
        }
        const lift = outLum / lum
        if (borrow && lift > 1.2) {
          // A dark pixel, lifted: the colour of the sunlit ground, by how dark
          // it was and how much it was lifted; and half of it for any pixel
          // lifted more than four times (a blue shadow on snow comes out cyan).
          const t = Math.min(1, Math.max(0, (CHROMA_TRUST_HI - lum) * chromaSpan))
          const u = Math.min(1, (lift - 1.2) / 1.3)
          const v = Math.min(1, Math.max(0, (lift - 2) / 2))
          const wt = Math.max(t * t * (3 - 2 * t) * u, 0.5 * v)
          or += (outLum * refR - or) * wt; og += (outLum * refG - og) * wt; ob += (outLum * refB - ob) * wt
        }
      }
      rgba[p] = TO_SRGB[Math.min(TO_SRGB_N, (or * TO_SRGB_N + 0.5) | 0)]
      rgba[p + 1] = TO_SRGB[Math.min(TO_SRGB_N, (og * TO_SRGB_N + 0.5) | 0)]
      rgba[p + 2] = TO_SRGB[Math.min(TO_SRGB_N, (ob * TO_SRGB_N + 0.5) | 0)]
    }
  }
}

/** The modelled light as a picture, in place of the image: grey by the light
 *  a pixel gets over what flat ground gets (flat ground is level 150, a slope
 *  facing the sun lighter), and dark blue wherever the sun does not reach: a
 *  cast shadow, or a slope turned away from the sun. One colour for both,
 *  because in the image both are shadow: the blue is what to hold against
 *  the image's dark ground. Transparent pixels stay transparent. */
export function paintLight(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, win: LightWindow, altitudeDeg: number): void {
  const eOf = pixelLight(w, h, win)
  const k = 150 / Math.sin(altitudeDeg * DEG)
  for (let q = 0, p = 0, count = w * h; q < count; q++, p += 4) {
    if (rgba[p + 3] === 0) continue
    const e = eOf[q]
    const v = Math.min(255, e * k)
    // Up to one level of light is no sun at all (tileLight keeps level 1 for
    // a slope turned away, 0 for a cast shadow); blue fades out by level 2.
    const t = Math.min(1, Math.max(0, 2 - e * 255))
    rgba[p] = v + (24 - v) * t; rgba[p + 1] = v + (40 - v) * t; rgba[p + 2] = v + (110 - v) * t
  }
}

/** How far a tile's blur reads into its neighbours, in pixels: the kernel's
 *  half width at the largest radius (4 px x 2.5). */
export const SHARPEN_HALO = 10

/** The brightness of a tile's four sides, SHARPEN_HALO pixels deep: what a
 *  neighbouring tile's blur needs from it. `top` and `bottom` are HALO rows
 *  of w, `left` and `right` h rows of HALO, all in the tile's own order. */
export interface TileEdges { w: number; h: number; top: Float32Array; bottom: Float32Array; left: Float32Array; right: Float32Array }

const lumaOf = (rgba: Uint8ClampedArray | Uint8Array, p: number) => 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]

export function tileEdges(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): TileEdges {
  const H = SHARPEN_HALO
  const top = new Float32Array(H * w), bottom = new Float32Array(H * w), left = new Float32Array(h * H), right = new Float32Array(h * H)
  if (w < H || h < H) return { w, h, top, bottom, left, right }
  for (let j = 0; j < H; j++) for (let x = 0; x < w; x++) { top[j * w + x] = lumaOf(rgba, (j * w + x) * 4); bottom[j * w + x] = lumaOf(rgba, ((h - H + j) * w + x) * 4) }
  for (let y = 0; y < h; y++) for (let i = 0; i < H; i++) { left[y * H + i] = lumaOf(rgba, (y * w + i) * 4); right[y * H + i] = lumaOf(rgba, (y * w + w - H + i) * 4) }
  return { w, h, top, bottom, left, right }
}

/** Unsharp mask, in place: the brightness minus its Gaussian blur (`radius`
 *  is the blur's sigma, in pixels), times `amount`, added to the three bands.
 *  On the brightness alone, so edges get no colour fringe.
 *
 *  `around` is the sides of the eight neighbouring tiles (NW, N, NE, W, E,
 *  SW, S, SE; null where there is none): the blur then reads across the
 *  tile's edge, and two neighbouring tiles compute the same blur on both
 *  sides of the edge they share, so no line shows there. Without it (or for
 *  a missing neighbour, or one of another size) the blur repeats the tile's
 *  last pixel, and the sharpening differs on the two sides of an edge. */
export function unsharpMask(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, amount: number, radius: number, around?: readonly (TileEdges | null | undefined)[] | null): void {
  if (!(amount > 0) || !(radius > 0)) return
  const half = Math.min(SHARPEN_HALO, Math.max(1, Math.ceil(radius * 2.5)))
  const kernel = new Float32Array(half + 1)
  let sum = 0
  for (let i = 0; i <= half; i++) { kernel[i] = Math.exp(-(i * i) / (2 * radius * radius)); sum += i ? 2 * kernel[i] : kernel[i] }
  for (let i = 0; i <= half; i++) kernel[i] /= sum
  // The brightness with `half` pixels around it.
  const H = half, pw = w + 2 * H, ph = h + 2 * H, HALO = SHARPEN_HALO
  const lum = new Float32Array(pw * ph)
  for (let y = 0; y < h; y++) for (let x = 0, q = (y + H) * pw + H, p = y * w * 4; x < w; x++, q++, p += 4) lum[q] = lumaOf(rgba, p)
  const side = (k: number) => { const e = around?.[k]; return e && e.w === w && e.h === h && w >= HALO && h >= HALO ? e : null }
  const n = side(1), s = side(6), we = side(3), ea = side(4)
  for (let j = 0; j < H; j++) for (let x = 0; x < w; x++) {
    // Row j above the tile is the row H - j from the bottom of the tile above.
    lum[j * pw + H + x] = n ? n.bottom[(HALO - H + j) * w + x] : lum[H * pw + H + x]
    lum[(H + h + j) * pw + H + x] = s ? s.top[j * w + x] : lum[(H + h - 1) * pw + H + x]
  }
  for (let y = 0; y < h; y++) for (let i = 0; i < H; i++) {
    lum[(y + H) * pw + i] = we ? we.right[y * HALO + HALO - H + i] : lum[(y + H) * pw + H]
    lum[(y + H) * pw + H + w + i] = ea ? ea.left[y * HALO + i] : lum[(y + H) * pw + H + w - 1]
  }
  // Corners: the diagonal neighbour, else the nearest pixel that is filled
  // (of the neighbour beside, of the one above or below, of the tile).
  const corners: [number, boolean, boolean][] = [[0, false, false], [2, false, true], [5, true, false], [7, true, true]]
  for (const [k, south, east] of corners) {
    const e = side(k)
    for (let j = 0; j < H; j++) for (let i = 0; i < H; i++) {
      const row = south ? H + h + j : j, col = east ? H + w + i : i
      let v: number
      if (e) {
        const strip = south ? e.top : e.bottom, sr = south ? j : HALO - H + j, sc = east ? i : w - H + i
        v = strip[sr * w + sc]
      } else if (east ? ea : we) v = lum[(south ? H + h - 1 : H) * pw + col] // down or up the neighbour beside
      else v = lum[row * pw + (east ? H + w - 1 : H)]
      lum[row * pw + col] = v
    }
  }
  const tmp = new Float32Array(w * ph), blur = new Float32Array(w * h)
  for (let y = 0; y < ph; y++) {
    const row = y * pw + H
    for (let x = 0; x < w; x++) {
      let acc = lum[row + x] * kernel[0]
      for (let i = 1; i <= half; i++) acc += (lum[row + x - i] + lum[row + x + i]) * kernel[i]
      tmp[y * w + x] = acc
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = (y + H) * w + x
      let acc = tmp[c] * kernel[0]
      for (let i = 1; i <= half; i++) acc += (tmp[c - i * w] + tmp[c + i * w]) * kernel[i]
      blur[y * w + x] = acc
    }
  }
  for (let y = 0, q = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, q++, p += 4) {
    if (rgba[p + 3] === 0) continue
    const d = amount * (lum[(y + H) * pw + H + x] - blur[q])
    // Rounded here: a clamped array rounds halves to even, a plain one cuts.
    rgba[p] = Math.min(255, Math.max(0, Math.round(rgba[p] + d))); rgba[p + 1] = Math.min(255, Math.max(0, Math.round(rgba[p + 1] + d))); rgba[p + 2] = Math.min(255, Math.max(0, Math.round(rgba[p + 2] + d)))
  }
}

// ─── fitting: the sun and the sky light ─────────────────────────────────────

/** Block-pooled statistics of log(image) against log(E + c): the image and
 *  the model are compared inside small blocks, each around its own mean,
 *  because the ground's own brightness (forest, rock, snow) changes across a
 *  scene far more than the light does. */
export interface FitStats {
  /** Correlation of the two, -1..1: how well this light explains the image. */
  r: number
  /** Slope of log(image) on log(E + c): 1 when the model's contrast is the image's. */
  slope: number
  /** Cells that took part. */
  cells: number
}

export interface FitGrid {
  w: number; h: number
  /** log(luminance + eps); NaN where the pixel does not count. */
  logLum: Float32Array
  slopes: { p: Float32Array; q: Float32Array; inv: Float32Array }
  /** Block size in cells and, per block, whether it is steep enough to count. */
  block: number
  steep: Uint8Array
  bw: number; bh: number
}

export function makeFitGrid(lum: Float32Array, z: Float32Array, w: number, h: number, cellM: number, block = 16): FitGrid {
  const slopes = gridSlopes(z, w, h, cellM)
  const logLum = new Float32Array(w * h)
  for (let i = 0; i < logLum.length; i++) logLum[i] = Math.log(lum[i] + LOG_EPS)
  const bw = Math.ceil(w / block), bh = Math.ceil(h / block)
  const sum = new Float64Array(bw * bh), count = new Uint32Array(bw * bh)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, b = ((y / block) | 0) * bw + ((x / block) | 0)
    sum[b] += slopes.p[i] * slopes.p[i] + slopes.q[i] * slopes.q[i]; count[b]++
  }
  const steep = new Uint8Array(bw * bh)
  for (let b = 0; b < steep.length; b++) steep[b] = count[b] > 0 && Math.sqrt(sum[b] / count[b]) >= MIN_BLOCK_SLOPE ? 1 : 0
  return { w, h, logLum, slopes, block, steep, bw, bh }
}

/** The share of the grid's blocks that are steep enough to say anything. */
export function steepShare(grid: FitGrid): number {
  let n = 0
  for (let b = 0; b < grid.steep.length; b++) n += grid.steep[b]
  return grid.steep.length ? n / grid.steep.length : 0
}

/** Compares the image with a light E (one value per cell) for a sky share c,
 *  over the blocks of `part` when given (one flag per block). */
export function fitStats(grid: FitGrid, light: Float32Array, c: number, part?: Uint8Array | null): FitStats {
  const { w, h, logLum, block, steep, bw } = grid
  let sLL = 0, sMM = 0, sLM = 0, cells = 0
  const nb = steep.length
  const n = new Float64Array(nb), sl = new Float64Array(nb), sm = new Float64Array(nb), ll = new Float64Array(nb), mm = new Float64Array(nb), lm = new Float64Array(nb)
  for (let y = 0; y < h; y++) {
    const brow = ((y / block) | 0) * bw
    for (let x = 0; x < w; x++) {
      const b = brow + ((x / block) | 0)
      if (!steep[b] || (part && !part[b])) continue
      const i = y * w + x, l = logLum[i]
      if (l !== l) continue
      const m = Math.log(light[i] + c)
      n[b]++; sl[b] += l; sm[b] += m; ll[b] += l * l; mm[b] += m * m; lm[b] += l * m
    }
  }
  for (let b = 0; b < nb; b++) {
    if (n[b] < 8) continue
    sLL += ll[b] - (sl[b] * sl[b]) / n[b]
    sMM += mm[b] - (sm[b] * sm[b]) / n[b]
    sLM += lm[b] - (sl[b] * sm[b]) / n[b]
    cells += n[b]
  }
  const r = sLL > 0 && sMM > 0 ? sLM / Math.sqrt(sLL * sMM) : 0
  return { r, slope: sMM > 0 ? sLM / sMM : 0, cells }
}

/** Whether the sun can be at this place in the sky at this latitude on some
 *  day of the year (declination within 23.44 degrees, a degree of slack). */
export function sunIsPossible(latDeg: number, sun: Sun, slackDeg = 1): boolean {
  const lat = latDeg * DEG, az = sun.azimuthDeg * DEG, alt = sun.altitudeDeg * DEG
  const sinDec = Math.sin(lat) * Math.sin(alt) + Math.cos(lat) * Math.cos(alt) * Math.cos(az)
  return Math.abs(Math.asin(Math.min(1, Math.max(-1, sinDec)))) <= (23.44 + slackDeg) * DEG
}

/** The sun's declination on a day of the year (1..365), degrees. */
export function solarDeclination(dayOfYear: number): number {
  return 23.44 * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365)
}

/** The sun at a latitude, a declination and a local solar hour (12 = noon). */
export function sunAt(latDeg: number, declinationDeg: number, solarHour: number): Sun {
  const lat = latDeg * DEG, dec = declinationDeg * DEG, H = (solarHour - 12) * 15 * DEG
  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H)
  const alt = Math.asin(Math.min(1, Math.max(-1, sinAlt)))
  const east = -Math.cos(dec) * Math.sin(H)
  const north = Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(H)
  return { azimuthDeg: (Math.atan2(east, north) / DEG + 360) % 360, altitudeDeg: alt / DEG }
}

/** The sun at a place at a time (epoch ms, UTC): the day's declination, and
 *  the local solar hour from the longitude and the equation of time. Good to
 *  about a degree, which is finer than the estimate from an image. */
export function sunAtTime(latDeg: number, lngDeg: number, timeMs: number): Sun {
  const d = new Date(timeMs)
  const day = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000
  const b = (2 * Math.PI * (day - 81)) / 364
  const equationMin = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)
  const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600
  const solarHour = (((utcHours + lngDeg / 15 + equationMin / 60) % 24) + 24) % 24
  return sunAt(latDeg, solarDeclination(day), solarHour)
}

/** The suns of one day, every quarter of an hour, at least `minAltitudeDeg` high. */
export function sunPath(latDeg: number, dayOfYear: number, minAltitudeDeg = 8, stepHours = 0.25): Sun[] {
  const dec = solarDeclination(dayOfYear), out: Sun[] = []
  for (let hour = 4; hour <= 20; hour += stepHours) { const s = sunAt(latDeg, dec, hour); if (s.altitudeDeg >= minAltitudeDeg) out.push(s) }
  return out
}

/** The angle between two suns in the sky, degrees. */
export function sunSeparationDeg(a: Sun, b: Sun): number {
  const u = sunVector(a), v = sunVector(b)
  return Math.acos(Math.min(1, Math.max(-1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))) / DEG
}

/** One image of a mosaic inside the view, with the sun found for it. */
export interface SunPatch extends Sun {
  /** Correlation of the image with this sun's light, over the patch. */
  r: number
  /** The patch's share of the view's steep ground, 0..1. */
  share: number
  /** Its bounding box in the grid, as fractions: west, north, east, south. */
  box: [number, number, number, number]
}

export interface SunEstimate extends Sun {
  /** Sky light over sunlight for this sun (fitSky). */
  sky: number
  /** Correlation of the image with this sun's light, and with the best sun a
   *  quarter turn or more away: a clear winner has a clear margin. */
  r: number
  runnerUpR: number
  /** How well the image's dark ground falls where this sun's cast shadows
   *  fall, among the ground that faces the sun: correlation, -1..1. */
  shadowFit: number
  /** How well the altitude is held: the altitudes, below and above the one
   *  found, at which the score has lost 0.03. A narrow span is a sure altitude. */
  altitudeSpan: [number, number]
  /** False when the image says too little: flat ground, or no sun stands out. */
  confident: boolean
  /** Why not, for the interface. */
  reason?: "flat" | "weak"
  cells: number
  candidates: number
  /** When the view holds images taken under different suns (a mosaic): each
   *  part with its sun, the largest first. The estimate is the first one's. */
  patches?: SunPatch[]
}

export interface EstimateOptions {
  latDeg: number
  cellM: number
  /** Elevations, for the horizons. */
  z: Float32Array
  /** A known day of the year: only that day's suns are tried. */
  dayOfYear?: number
  /** How far the terrain is looked at for cast shadows, in cells. */
  maxCells?: number
}

/** The shadow term looks at ground lit at least this share of flat ground, and
 *  weighs this much beside the shading term. */
const SHADOW_FACING = 0.5
const SHADOW_WEIGHT = 0.5
/** A view's parts are scored in regions of this many blocks a side. */
const REGION_BLOCKS = 6
/** A region joins a patch when the patch's sun scores within this of the
 *  region's own best sun. */
const PATCH_TOLERANCE = 0.06
/** A second patch counts from this share of the view's telling regions, when
 *  its sun is this far from the first one's and scores this much better there. */
const PATCH_MIN_SHARE = 0.1
/** A region is given to a second patch only when that patch's sun scores at
 *  least this there: forest and gentle ground follow no sun, and are not
 *  another image. */
const PATCH_MIN_SCORE = 0.4
const PATCH_MIN_SEPARATION = 15
const PATCH_MIN_GAIN = 0.08

/** Finds the sun that explains the image's brightness best. Every candidate
 *  sun gets a score of two terms, both taken inside blocks:
 *  - shading (r): the correlation of the image with the light this sun gives
 *    (incidence, zero in cast shadow). It says which slopes are bright, so it
 *    holds the azimuth; the incidence alone hardly moves with the altitude
 *    (measured: 0.01 of correlation for 20 degrees);
 *  - shadow: among the ground that faces the sun, the correlation of the
 *    image with lit / cast shadow. A shadow's length is the terrain's height
 *    over tan(altitude), so this term holds the altitude (measured: 0.12 to
 *    0.2 lost for 8 degrees, against 0.05 to 0.08 for the first term).
 *    Ground turned away is left out of it: it is dark under any sun on that
 *    side, and counting it as shadow pulls the altitude down.
 *  The score is r + SHADOW_WEIGHT x shadow. A coarse pass over the sky the
 *  sun can be in at this latitude, then three finer ones around the best. A
 *  basemap is a mosaic: the coarse pass is also scored region by region, and
 *  touching regions that another sun explains clearly better make a second
 *  patch, searched on its own (SunEstimate.patches). */
export function estimateSun(grid: FitGrid, opts: EstimateOptions): SunEstimate {
  const { w, h, logLum, block, steep, bw, bh } = grid
  const { z, cellM, latDeg } = opts
  const nb = steep.length
  // The block of every cell that counts, and the image's own sums per block.
  const cellBlock = new Int32Array(w * h).fill(-1)
  const bn = new Float64Array(nb), bl = new Float64Array(nb), bll = new Float64Array(nb)
  for (let y = 0; y < h; y++) {
    const brow = ((y / block) | 0) * bw
    for (let x = 0; x < w; x++) {
      const b = brow + ((x / block) | 0), i = y * w + x, l = logLum[i]
      if (!steep[b] || l !== l) continue
      cellBlock[i] = b; bn[b]++; bl[b] += l; bll[b] += l * l
    }
  }
  /** Per block, for one sun: sums of the model m = log(E + c), of m squared
   *  and of image x m; and, over the cells that face the sun (see SHADOW_FACING),
   *  their count, the image's sums, the count of those the terrain leaves lit
   *  and the image's sum over them. */
  interface Candidate { sun: Sun; sm: Float64Array; mm: Float64Array; lm: Float64Array; fn: Float64Array; fl: Float64Array; fll: Float64Array; k: Float64Array; kl: Float64Array }
  const horizons = new Map<number, Float32Array>()
  const light = new Float32Array(w * h)
  const candidates = new Map<string, Candidate>()
  const horizonOf = (azimuthDeg: number): Float32Array => {
    const azKey = Math.round(azimuthDeg * 100)
    let hz = horizons.get(azKey)
    if (!hz) { hz = horizonTan(z, w, h, cellM, azimuthDeg, opts.maxCells); horizons.set(azKey, hz) }
    return hz
  }
  const lightOf = (sun: Sun): Float32Array => directLight(grid.slopes, sun, horizonOf(sun.azimuthDeg), light)
  const logSky = Math.log(SEARCH_SKY)
  const { p: slopeP, q: slopeQ, inv: slopeInv } = grid.slopes
  const candidate = (sun: Sun): Candidate => {
    const key = `${sun.azimuthDeg.toFixed(2)}/${sun.altitudeDeg.toFixed(2)}`
    const known = candidates.get(key)
    if (known) return known
    const hz = horizonOf(sun.azimuthDeg), tanAlt = Math.tan(sun.altitudeDeg * DEG)
    const [sx, sy, sz] = sunVector(sun)
    const facing = SHADOW_FACING * sz
    const c: Candidate = { sun, sm: new Float64Array(nb), mm: new Float64Array(nb), lm: new Float64Array(nb), fn: new Float64Array(nb), fl: new Float64Array(nb), fll: new Float64Array(nb), k: new Float64Array(nb), kl: new Float64Array(nb) }
    for (let i = 0; i < cellBlock.length; i++) {
      const b = cellBlock[i]
      if (b < 0) continue
      const l = logLum[i]
      const e = (slopeP[i] * sx + slopeQ[i] * sy + sz) * slopeInv[i], cast = hz[i] > tanAlt
      const m = e > 0 && !cast ? Math.log(e + SEARCH_SKY) : logSky
      c.sm[b] += m; c.mm[b] += m * m; c.lm[b] += l * m
      if (e >= facing) { c.fn[b]++; c.fl[b] += l; c.fll[b] += l * l; if (!cast) { c.k[b]++; c.kl[b] += l } }
    }
    candidates.set(key, c)
    return c
  }
  /** The score of a candidate over the blocks of `part` (all, when absent). */
  const scoreOf = (c: Candidate, part?: Uint8Array | null): { s: number; r: number; shadow: number; cells: number } => {
    let sLL = 0, sMM = 0, sLM = 0, fLL = 0, sKK = 0, sLK = 0, cells = 0
    for (let b = 0; b < nb; b++) {
      const n = bn[b]
      if (n < 8 || (part && !part[b])) continue
      sLL += bll[b] - (bl[b] * bl[b]) / n
      sMM += c.mm[b] - (c.sm[b] * c.sm[b]) / n
      sLM += c.lm[b] - (bl[b] * c.sm[b]) / n
      cells += n
      const f = c.fn[b]
      if (f < 8) continue
      fLL += c.fll[b] - (c.fl[b] * c.fl[b]) / f
      sKK += c.k[b] - (c.k[b] * c.k[b]) / f
      sLK += c.kl[b] - (c.fl[b] * c.k[b]) / f
    }
    const r = sLL > 0 && sMM > 0 ? sLM / Math.sqrt(sLL * sMM) : 0
    const shadow = fLL > 0 && sKK > 0 ? sLK / Math.sqrt(fLL * sKK) : 0
    return { s: r + SHADOW_WEIGHT * shadow, r, shadow, cells }
  }
  const empty = (reason: "flat" | "weak"): SunEstimate => ({ azimuthDeg: 135, altitudeDeg: 45, sky: SKY_DEFAULT, r: 0, runnerUpR: 0, shadowFit: 0, altitudeSpan: [8, 85], confident: false, reason, cells: 0, candidates: candidates.size })
  if (steepShare(grid) < 0.05) return empty("flat")

  const coarse: Candidate[] = []
  if (opts.dayOfYear != null) {
    for (const sun of sunPath(latDeg, opts.dayOfYear)) coarse.push(candidate(sun))
  } else {
    for (let az = 0; az < 360; az += 15) for (let alt = 15; alt <= 75; alt += 10) {
      const sun = { azimuthDeg: az, altitudeDeg: alt }
      if (sunIsPossible(latDeg, sun, 4)) coarse.push(candidate(sun))
    }
  }
  /** The best sun over a part: the best coarse candidate, then finer steps. */
  const search = (part?: Uint8Array | null): Candidate | null => {
    let best: Candidate | null = null, bestS = -Infinity
    const consider = (c: Candidate) => { const s = scoreOf(c, part).s; if (s > bestS) { bestS = s; best = c } }
    for (const c of coarse) consider(c)
    if (opts.dayOfYear != null) return best
    for (const [step, span] of [[5, 10], [2, 4], [1, 1]] as const) {
      if (!best) break
      const centre: Sun = (best as Candidate).sun
      for (let da = -span; da <= span; da += step) for (let dl = -span; dl <= span; dl += step) {
        const sun = { azimuthDeg: (centre.azimuthDeg + da + 360) % 360, altitudeDeg: Math.min(85, Math.max(8, centre.altitudeDeg + dl)) }
        if (sunIsPossible(latDeg, sun, 4)) consider(candidate(sun))
      }
    }
    return best
  }

  // The view's parts: regions that the first sun does not explain and that
  // agree on another one are another image of the mosaic.
  let part: Uint8Array | null = null
  let patches: SunPatch[] | undefined
  if (opts.dayOfYear == null && coarse.length) {
    const cols = Math.max(1, Math.round(bw / REGION_BLOCKS)), rows = Math.max(1, Math.round(bh / REGION_BLOCKS))
    const regionOf = (b: number) => Math.min(rows - 1, ((((b / bw) | 0) * rows) / bh) | 0) * cols + Math.min(cols - 1, (((b % bw) * cols) / bw) | 0)
    const regions = Array.from({ length: cols * rows }, () => new Uint8Array(nb))
    const steepIn = new Float64Array(cols * rows), blocksIn = new Float64Array(cols * rows)
    for (let b = 0; b < nb; b++) { const g = regionOf(b); regions[g][b] = 1; blocksIn[g]++; if (steep[b] && bn[b] >= 8) steepIn[g]++ }
    // A region tells something when a third of it is steep and a sun stands out.
    const scores = regions.map((blocks, g) => (steepIn[g] >= blocksIn[g] / 3 ? coarse.map((c) => scoreOf(c, blocks).s) : null))
    const telling: number[] = []
    for (let g = 0; g < scores.length; g++) if (scores[g] && Math.max(...scores[g]!) >= 0.25) telling.push(g)
    const weight = (g: number) => steepIn[g]
    let total = 0
    for (const g of telling) total += weight(g)
    /** The candidate that scores best over some regions. */
    const bestOver = (members: number[]): number => {
      let at = 0, top = -Infinity
      for (let ci = 0; ci < coarse.length; ci++) { let sum = 0; for (const g of members) sum += weight(g) * scores[g]![ci]; if (sum > top) { top = sum; at = ci } }
      return at
    }
    // One sun for all, then another where it gains: the sun that adds most
    // over the regions it explains better, kept when those regions are a
    // real share of the view and it is another sun, not the same one nearby.
    const suns: number[] = telling.length ? [bestOver(telling)] : []
    const sunOf = new Int32Array(scores.length).fill(-1)
    for (const g of telling) sunOf[g] = 0
    while (suns.length && suns.length < 3) {
      const cur = (g: number) => scores[g]![suns[sunOf[g]]]
      let add = -1, gain = 0
      for (let ci = 0; ci < coarse.length; ci++) {
        let sum = 0
        for (const g of telling) sum += weight(g) * Math.max(0, scores[g]![ci] - cur(g) - PATCH_TOLERANCE)
        if (sum > gain) { gain = sum; add = ci }
      }
      if (add < 0) break
      const trial = [...suns, add], assign = Int32Array.from(sunOf), k = trial.length - 1
      for (let pass = 0; pass < 3; pass++) {
        // A region moves to the new sun when that sun explains it well, and
        // clearly better than the one it has.
        for (const g of telling) {
          const sc = scores[g]!, own = sunOf[g]
          assign[g] = sc[trial[k]] >= PATCH_MIN_SCORE && sc[trial[k]] > sc[trial[own]] + PATCH_TOLERANCE ? k : own
        }
        const moved = telling.filter((g) => assign[g] === k)
        if (moved.length) trial[k] = bestOver(moved)
      }
      // An image of a mosaic is one piece of ground: the largest set of
      // touching regions is kept, the others go back to the sun they had.
      let members: number[] = []
      const seen = new Uint8Array(scores.length)
      for (const start of telling) {
        if (assign[start] !== k || seen[start]) continue
        const piece: number[] = [], queue = [start]
        seen[start] = 1
        while (queue.length) {
          const g = queue.pop()!, gx = g % cols, gy = (g / cols) | 0
          piece.push(g)
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const x = gx + dx, y = gy + dy, o = y * cols + x
            if (x < 0 || y < 0 || x >= cols || y >= rows || seen[o] || assign[o] !== k) continue
            seen[o] = 1; queue.push(o)
          }
        }
        if (piece.length > members.length) members = piece
      }
      for (const g of telling) if (assign[g] === k && !members.includes(g)) assign[g] = sunOf[g]
      let share = 0, better = 0
      for (const g of members) { share += weight(g); let other = -Infinity; for (let j = 0; j < k; j++) other = Math.max(other, scores[g]![trial[j]]); better += weight(g) * (scores[g]![trial[k]] - other) }
      const apart = trial.slice(0, k).every((ci) => sunSeparationDeg(coarse[ci].sun, coarse[trial[k]].sun) >= PATCH_MIN_SEPARATION)
      if (!(members.length >= 2 && share >= PATCH_MIN_SHARE * total && apart && better / share >= PATCH_MIN_GAIN)) break
      suns.length = 0; suns.push(...trial); sunOf.set(assign)
    }
    const found: { blocks: Uint8Array; members: number[]; share: number; c: Candidate }[] = []
    for (let j = 0; j < suns.length && suns.length > 1; j++) {
      const members = telling.filter((g) => sunOf[g] === j)
      if (!members.length) continue
      const blocks = new Uint8Array(nb)
      let share = 0
      for (const g of members) { share += weight(g) / total; for (let b = 0; b < nb; b++) if (regions[g][b]) blocks[b] = 1 }
      found.push({ blocks, members, share, c: coarse[suns[j]] })
    }
    if (found.length > 1) {
      // Each patch searched over its own ground; the largest first.
      found.sort((a, b) => b.share - a.share)
      patches = found.map((f) => {
        const c = search(f.blocks) ?? f.c
        let x0 = cols, y0 = rows, x1 = 0, y1 = 0
        for (const g of f.members) { const gx = g % cols, gy = (g / cols) | 0; x0 = Math.min(x0, gx); x1 = Math.max(x1, gx + 1); y0 = Math.min(y0, gy); y1 = Math.max(y1, gy + 1) }
        return { ...c.sun, r: scoreOf(c, f.blocks).r, share: f.share, box: [x0 / cols, y0 / rows, x1 / cols, y1 / rows] as [number, number, number, number] }
      })
      part = found[0].blocks
    }
  }

  const best = search(part)
  if (!best) return empty("weak")
  const found: Sun = best.sun
  const top = scoreOf(best, part)
  let runnerUpR = -1
  for (const c of candidates.values()) if (sunSeparationDeg(c.sun, found) >= 60) { const r = scoreOf(c, part).r; if (r > runnerUpR) runnerUpR = r }
  // How well the altitude is held: where the score has lost 0.03, either way.
  const span: [number, number] = [found.altitudeDeg, found.altitudeDeg]
  if (opts.dayOfYear == null) {
    for (const dir of [-1, 1]) for (let alt = found.altitudeDeg + dir * 2; alt >= 8 && alt <= 85; alt += dir * 2) {
      span[dir < 0 ? 0 : 1] = alt
      if (top.s - scoreOf(candidate({ azimuthDeg: found.azimuthDeg, altitudeDeg: alt }), part).s >= 0.03) break
    }
  }
  const sky = fitSky(grid, lightOf(found), part)
  const confident = top.r >= 0.15 && top.r - Math.max(0, runnerUpR) >= 0.05
  return {
    ...found, sky, r: top.r, runnerUpR, shadowFit: top.shadow, altitudeSpan: span, confident, ...(confident ? {} : { reason: "weak" as const }),
    cells: top.cells, candidates: candidates.size, ...(patches ? { patches } : {}),
  }
}

/** The sky share c for which the model's contrast is the image's: the slope
 *  of log(image) on log(E + c) is 1. More c flattens the model, so the slope
 *  grows with c; a bisection on log c. Clamped to SKY_MIN..SKY_MAX. */
export function fitSky(grid: FitGrid, light: Float32Array, part?: Uint8Array | null): number {
  let lo = Math.log(SKY_MIN), hi = Math.log(SKY_MAX)
  if (fitStats(grid, light, SKY_MIN, part).slope >= 1) return SKY_MIN
  if (fitStats(grid, light, SKY_MAX, part).slope <= 1) return SKY_MAX
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2
    if (fitStats(grid, light, Math.exp(mid), part).slope < 1) lo = mid; else hi = mid
  }
  return Math.round(Math.exp((lo + hi) / 2) * 100) / 100
}

// ─── measuring ──────────────────────────────────────────────────────────────

export interface SlopeContrast {
  /** Mean 8-bit brightness (sRGB luminance) of slopes lit more than flat ground. */
  sunny: number
  /** Of slopes lit less than half of flat ground, cast shadows included. */
  shaded: number
  /** Of cast shadows alone (NaN when there are none). */
  shadow: number
  sunnyCells: number; shadedCells: number; shadowCells: number
}

/** Mean brightness of sunny and shaded slopes (over 10 degrees), for the
 *  light E of a sun and its horizon: the before and after figure of the docs. */
export function slopeContrast(rgba: Uint8ClampedArray | Uint8Array, grid: FitGrid, light: Float32Array, sun: Sun, horizon?: Float32Array | null): SlopeContrast {
  const sinAlt = Math.sin(sun.altitudeDeg * DEG), tanAlt = Math.tan(sun.altitudeDeg * DEG)
  const minInv = Math.cos(10 * DEG)
  const acc = { sunny: 0, shaded: 0, shadow: 0, sunnyCells: 0, shadedCells: 0, shadowCells: 0 }
  for (let i = 0, p = 0; i < light.length; i++, p += 4) {
    if (rgba[p + 3] < 128 || grid.slopes.inv[i] > minInv) continue
    const y = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]
    if (light[i] >= sinAlt) { acc.sunny += y; acc.sunnyCells++ }
    else if (light[i] <= 0.5 * sinAlt) { acc.shaded += y; acc.shadedCells++ }
    if (horizon && horizon[i] > tanAlt) { acc.shadow += y; acc.shadowCells++ }
  }
  return {
    sunny: acc.sunny / acc.sunnyCells, shaded: acc.shaded / acc.shadedCells, shadow: acc.shadowCells ? acc.shadow / acc.shadowCells : NaN,
    sunnyCells: acc.sunnyCells, shadedCells: acc.shadedCells, shadowCells: acc.shadowCells,
  }
}

// ─── tile addresses ─────────────────────────────────────────────────────────

/** The tile zoom MapLibre draws a raster source at for a view's zoom:
 *  floor(zoom + log2(512 / tile size)), capped by the source. Rounding
 *  instead read one zoom deeper for half of the views, and a basemap's next
 *  zoom is often another picture, taken under another sun. */
export function imageZoomFor(viewZoom: number, tileSize: number, maxzoom = 22): number {
  return Math.max(0, Math.min(maxzoom, Math.floor(viewZoom + Math.log2(512 / tileSize) + 1e-9)))
}

/** Where a patch lies in the view, in words, from its box (SunPatch.box). */
export function patchPlace(box: readonly [number, number, number, number]): string {
  const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2
  const ns = cy < 0.4 ? "north" : cy > 0.6 ? "south" : "", ew = cx < 0.4 ? "west" : cx > 0.6 ? "east" : ""
  return ns && ew ? `${ns}-${ew}` : ns || ew || "middle"
}

/** The DEM tile that lights an image tile: the same tile down to `maxLightZoom`,
 *  its ancestor past it, with the image tile's window in it (in pixels of an
 *  n-pixel DEM tile). null when the DEM starts finer than the image tile. */
export function lightTileFor(z: number, x: number, y: number, n: number, demMinzoom: number, maxLightZoom: number): { z: number; x: number; y: number; x0: number; y0: number; size: number } | null {
  const lz = Math.min(z, maxLightZoom)
  if (lz < demMinzoom) return null
  const k = z - lz, span = 1 << k
  const lx = x >> k, ly = y >> k
  return { z: lz, x: lx, y: ly, x0: ((x - (lx << k)) / span) * n, y0: ((y - (ly << k)) / span) * n, size: n / span }
}
