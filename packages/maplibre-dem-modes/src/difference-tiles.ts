// The difference of two elevation sources, tile by tile: minuend minus
// subtrahend. The usual one is a normalised height model, surface minus
// ground: what stands on the ground (canopy, buildings), so 0 is bare earth
// and 25 m is a 25 m tree, whatever the terrain underneath. Two dates of one
// place give a change layer.
//
// Both operands are read through the core's decoded-tile cache at the same
// z/x/y, so the two grids line up pixel for pixel whatever their native
// resolutions; an operand with no tile that deep is read from its nearest
// ancestor tile and upsampled bilinearly. A pixel missing from either side
// is no data.
import { fetchDecodedTile, pixelView, writeTerrainrgbPx, type DecodedTile, type DemCore, type UpstreamEncoding } from "@iconem/dem-core"

export const fillTileTemplate = (u: string, z: number, x: number, y: number) => u.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))

/** An operand's tile at z/x/y, or - when the source has no tile that deep
 *  (a 30 m DEM under a 0.5 m DSM) - the nearest ancestor that exists, with
 *  the sub-window to read: the coarser side is then upsampled bilinearly
 *  on the fly, up to 6 levels, instead of going missing above its maxzoom. */
export type Operand = { tile: DecodedTile; scale: number; ox: number; oy: number }

// Where a source stops, remembered: a tile that came back missing while a
// coarser ancestor exists. In a pyramid, nothing exists below a missing tile,
// so every later request under it skips straight to the level that answered
// (one z13 miss covers 256 z17 tiles) instead of one failed request per level
// per tile; misses are not cached anywhere else. Kept per place, not per
// source: Mapterhorn is z12 worldwide and z17 over Switzerland. Entries expire
// (a miss may have been a network error) and the map is bounded.
const MISS_TTL_MS = 10 * 60_000
const MISS_MAX = 4000
const missingTiles = new Map<string, number>()
const missKey = (template: string, z: number, x: number, y: number) => `${z}/${x}/${y}|${template}`
function knownMissing(template: string, z: number, x: number, y: number, now: number): boolean {
  // The tile itself or any ancestor up to 8 levels.
  for (let u = 0; u <= 8 && z - u >= 0; u++) {
    const key = missKey(template, z - u, x >> u, y >> u)
    const at = missingTiles.get(key)
    if (at === undefined) continue
    if (now - at < MISS_TTL_MS) return true
    missingTiles.delete(key)
  }
  return false
}
function rememberMissing(template: string, z: number, x: number, y: number, now: number): void {
  if (missingTiles.size >= MISS_MAX) {
    let drop = MISS_MAX >> 2
    for (const key of missingTiles.keys()) { missingTiles.delete(key); if (--drop <= 0) break }
  }
  missingTiles.set(missKey(template, z, x, y), now)
}

export async function fetchOperand(core: DemCore, template: string, enc: UpstreamEncoding, z: number, x: number, y: number, signal: AbortSignal, startDepth = 0): Promise<Operand | null> {
  const now = Date.now()
  const missed: number[] = []
  for (let d = startDepth; d <= startDepth + 6 && z - d >= 0; d++) {
    // The last level of the walk is always asked, so a stale memory cannot
    // turn a tile that exists into nodata.
    const last = d === startDepth + 6 || z - d === 0
    if (!last && knownMissing(template, z - d, x >> d, y >> d, now)) continue
    const tile = await fetchDecodedTile(core, fillTileTemplate(template, z - d, x >> d, y >> d), enc, signal)
    if (tile) {
      for (const m of missed) rememberMissing(template, z - m, x >> m, y >> m, now)
      const scale = 1 << d
      return { tile, scale, ox: x - ((x >> d) << d), oy: y - ((y >> d) << d) }
    }
    if (signal.aborted) return null
    missed.push(d)
  }
  return null
}

/** Bilinear sample of an operand at output pixel (row, col) of an n-px tile,
 *  honouring the validity mask and the DEM sentinels. */
export function sampleOperand(op: Operand | null, row: number, col: number, n: number): number {
  if (!op) return NaN
  const { tile: t, scale, ox, oy } = op
  // Position in the ancestor tile, in its own pixels.
  const fx = ((col + 0.5) / n + ox) / scale * t.width - 0.5
  const fy = ((row + 0.5) / n + oy) / scale * t.height - 0.5
  const x0 = Math.max(0, Math.min(t.width - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(t.height - 1, Math.floor(fy)))
  const x1 = Math.min(t.width - 1, x0 + 1), y1 = Math.min(t.height - 1, y0 + 1)
  const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0))
  const at = (xx: number, yy: number) => {
    const i = yy * t.width + xx
    if (t.valid && !t.valid[i]) return NaN
    const v = t.data[i]
    return v < -1000 || v > 10000 ? NaN : v
  }
  const v00 = at(x0, y0), v10 = at(x1, y0), v01 = at(x0, y1), v11 = at(x1, y1)
  if (![v00, v10, v01, v11].every(Number.isFinite)) return Number.isFinite(v00) ? v00 : NaN
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty
}

/** sampleOperand for every pixel of an n-px tile at once (NaN = nodata).
 *  A pixel's two source columns and their weight depend on its column alone,
 *  and likewise for rows, so they are worked out once per column and per row;
 *  the arithmetic per pixel is sampleOperand's own, in the same order, so the
 *  values are identical. Float64, as sampleOperand returns. */
export function sampleOperandTile(op: Operand | null, n: number): Float64Array {
  const out = new Float64Array(n * n)
  if (!op) return out.fill(NaN)
  const { tile: t, scale, ox, oy } = op
  const { data, valid, width, height } = t
  const X0 = new Int32Array(n), X1 = new Int32Array(n), TX = new Float64Array(n)
  for (let col = 0; col < n; col++) {
    const fx = ((col + 0.5) / n + ox) / scale * width - 0.5
    const x0 = Math.max(0, Math.min(width - 1, Math.floor(fx)))
    X0[col] = x0; X1[col] = Math.min(width - 1, x0 + 1); TX[col] = Math.max(0, Math.min(1, fx - x0))
  }
  for (let row = 0; row < n; row++) {
    const fy = ((row + 0.5) / n + oy) / scale * height - 0.5
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(fy)))
    const y1 = Math.min(height - 1, y0 + 1)
    const ty = Math.max(0, Math.min(1, fy - y0))
    const r0 = y0 * width, r1 = y1 * width
    for (let col = 0; col < n; col++) {
      const i00 = r0 + X0[col], i10 = r0 + X1[col], i01 = r1 + X0[col], i11 = r1 + X1[col]
      const v00 = data[i00], v10 = data[i10], v01 = data[i01], v11 = data[i11]
      // A cell counts when it is not masked and inside the DEM range (the
      // comparisons are false for NaN, as Number.isFinite was).
      const ok00 = !(valid && !valid[i00]) && v00 >= -1000 && v00 <= 10000
      if (ok00 && !(valid && !valid[i10]) && v10 >= -1000 && v10 <= 10000
        && !(valid && !valid[i01]) && v01 >= -1000 && v01 <= 10000
        && !(valid && !valid[i11]) && v11 >= -1000 && v11 <= 10000) {
        const tx = TX[col]
        out[row * n + col] = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty
      } else {
        out[row * n + col] = ok00 ? v00 : NaN
      }
    }
  }
  return out
}

/** One side of a difference: where its tiles are and how they are read. */
export interface DifferenceOperand {
  /** The tile address, with {z}, {x} and {y}. */
  tiles: string
  encoding: UpstreamEncoding
  /** Levels above the asked tile to start reading at: an operand whose
   *  tiles are larger than the output's is read from its ancestor, at its
   *  own pixel density, and one known to stop at a zoom is not asked below
   *  it. Default 0. */
  startDepth?: number
}

export interface DifferenceOptions {
  /** Metres added to every difference. Default 0. */
  offset?: number
  /** Differences smaller than this many metres either way (offset included)
   *  are not drawn; 0 = off. */
  deadband?: number
}

/** The difference of two operands on an n-px tile, in metres (minuend minus
 *  subtrahend plus the offset); NaN where either side has no data. Float64,
 *  as the samples are. */
export async function differenceValues(
  core: DemCore, minuend: DifferenceOperand, subtrahend: DifferenceOperand, n: number, z: number, x: number, y: number,
  options: DifferenceOptions, signal: AbortSignal,
): Promise<Float64Array> {
  const [a, b] = await Promise.all([
    fetchOperand(core, minuend.tiles, minuend.encoding, z, x, y, signal, minuend.startDepth ?? 0),
    fetchOperand(core, subtrahend.tiles, subtrahend.encoding, z, x, y, signal, subtrahend.startDepth ?? 0),
  ])
  if (signal.aborted) throw new Error("aborted")
  const gridA = sampleOperandTile(a, n), gridB = sampleOperandTile(b, n)
  const offset = options.offset ?? 0
  for (let p = 0; p < n * n; p++) gridA[p] = gridA[p] - gridB[p] + offset
  return gridA
}

/** The difference as a Terrain-RGB tile (RGBA, n x n), so it is a terrain
 *  like any other: 3D terrain shows the heights and every mode reads the
 *  difference as if it were elevation.
 *
 *  A hole is written as 0 m with alpha 254: MapLibre reads the colour
 *  channels and keeps the terrain flat there (a transparent floor pixel made
 *  a 10 km pit along every edge of the data), while a decoder that looks at
 *  the alpha still sees the cell as invalid. Inside the dead band: the
 *  Terrain-RGB floor (-10000 m), transparent, which a colour ramp paints as
 *  nothing. */
export async function differenceTile(
  core: DemCore, minuend: DifferenceOperand, subtrahend: DifferenceOperand, n: number, z: number, x: number, y: number,
  options: DifferenceOptions, signal: AbortSignal,
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const [a, b] = await Promise.all([
    fetchOperand(core, minuend.tiles, minuend.encoding, z, x, y, signal, minuend.startDepth ?? 0),
    fetchOperand(core, subtrahend.tiles, subtrahend.encoding, z, x, y, signal, subtrahend.startDepth ?? 0),
  ])
  if (signal.aborted) throw new Error("aborted")
  const offset = options.offset ?? 0, deadband = options.deadband ?? 0
  const gridA = sampleOperandTile(a, n), gridB = sampleOperandTile(b, n)
  const out = new Uint8ClampedArray(n * n * 4)
  const out32 = pixelView(out)
  for (let p = 0; p < n * n; p++) {
    const va = gridA[p], vb = gridB[p]
    const hole = !(Number.isFinite(va) && Number.isFinite(vb))
    if (hole) { writeTerrainrgbPx(out, out32, p, 0, 254); continue }
    const d = va - vb + offset
    if (deadband > 0 && Math.abs(d) < deadband) writeTerrainrgbPx(out, out32, p, -10000, 0)
    else writeTerrainrgbPx(out, out32, p, d, 255)
  }
  return out
}
