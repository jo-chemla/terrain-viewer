// Change volume over a polygon, from the nDSM / Difference mode's own
// difference: minuend − subtrahend + offset, with the Minimum Change applied
// (a difference smaller than it either way counts as no change, as the layer
// leaves it undrawn). Cut is the volume of negative change, fill of positive.
//
// Pure: the grids come from fetchOperand / sampleOperandTile (the demdiff
// protocol's own pair, so what is measured is what is drawn), the panel
// (ndsm-options-section.tsx) fetches them. Pixels are 256 per tile side on
// the Web Mercator grid; a pixel's ground area is its Mercator area times
// cos²(lat) at its center (Mercator scales both axes by 1/cos(lat)).
import { fetchOperand, sampleOperandTile } from "./demdiff-protocol"
import type { UpstreamEncoding } from "./normal-derived-protocol"

/** Web Mercator's equator, metres (2πR with R = 6 378 137 m). */
export const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137

export type LngLat = [number, number]

/** Fractional world pixel of a point at zoom z on an n-px tile grid. */
export function lngLatToWorldPx(lng: number, lat: number, z: number, n = 256): [number, number] {
  const size = n * 2 ** z
  const sn = Math.sin((Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180)
  return [((lng + 180) / 360) * size, (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * size]
}

/** Latitude of a world pixel row (fractional) at zoom z. */
export function worldPxToLat(y: number, z: number, n = 256): number {
  const m = Math.PI * (1 - (2 * y) / (n * 2 ** z))
  return (Math.atan(Math.sinh(m)) * 180) / Math.PI
}

/** Ground metres per pixel at a latitude (one side of a pixel). */
export function metresPerPixel(lat: number, z: number, n = 256): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (n * 2 ** z)
}

/** The tiles covering a polygon's bounding box at the deepest zoom from
 *  `zStart` down that keeps them at `maxTiles` or fewer. */
export function tilesForPolygon(rings: LngLat[][], zStart: number, maxTiles = 64): { z: number; tiles: [number, number][] } {
  const pts = rings.flat()
  const west = Math.min(...pts.map((p) => p[0])), east = Math.max(...pts.map((p) => p[0]))
  const south = Math.min(...pts.map((p) => p[1])), north = Math.max(...pts.map((p) => p[1]))
  for (let z = Math.max(0, Math.floor(zStart)); ; z--) {
    const k = 2 ** z
    const [ax, ay] = lngLatToWorldPx(west, north, z, 1), [bx, by] = lngLatToWorldPx(east, south, z, 1)
    const x0 = Math.max(0, Math.floor(ax)), y0 = Math.max(0, Math.floor(ay))
    // The far edges exclusive: a polygon ending on a tile edge takes no
    // tile past it.
    const x1 = Math.max(x0, Math.min(k - 1, Math.ceil(bx - 1e-9) - 1)), y1 = Math.max(y0, Math.min(k - 1, Math.ceil(by - 1e-9) - 1))
    const count = (x1 - x0 + 1) * (y1 - y0 + 1)
    if (count <= maxTiles || z === 0) {
      const tiles: [number, number][] = []
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([x, y])
      return { z, tiles }
    }
  }
}

export interface VolumeAccumulator {
  /** Ground area of the pixels inside the polygon, m². */
  areaM2: number
  /** Of it, the pixels where both sources have a value, m². */
  validAreaM2: number
  /** Volume below zero (positive number), m³. */
  cutM3: number
  /** Volume above zero, m³. */
  fillM3: number
  /** Area of negative and positive change (after the Minimum Change), m². */
  cutAreaM2: number
  fillAreaM2: number
  pixels: number
  validPixels: number
}

export const emptyVolume = (): VolumeAccumulator => ({ areaM2: 0, validAreaM2: 0, cutM3: 0, fillM3: 0, cutAreaM2: 0, fillAreaM2: 0, pixels: 0, validPixels: 0 })

/**
 * Adds one tile's pixels inside the polygon (even-odd over every ring, by
 * their centers) to `acc`. `a` and `b` are the minuend's and subtrahend's
 * values on the tile's n×n grid, NaN where a source has none.
 */
export function accumulateTileVolume(
  acc: VolumeAccumulator,
  rings: LngLat[][],
  z: number, tx: number, ty: number,
  a: ArrayLike<number>, b: ArrayLike<number>, n: number,
  opts: { offsetM?: number; deadbandM?: number } = {},
): VolumeAccumulator {
  const offset = opts.offsetM && Number.isFinite(opts.offsetM) ? opts.offsetM : 0
  const band = opts.deadbandM && Number.isFinite(opts.deadbandM) && opts.deadbandM > 0 ? opts.deadbandM : 0
  // Edges in world pixels of this grid.
  const edges: [number, number, number, number][] = []
  for (const ring of rings) {
    const px = ring.map(([lng, lat]) => lngLatToWorldPx(lng, lat, z, n))
    for (let i = 0; i < px.length; i++) {
      const p = px[i], q = px[(i + 1) % px.length]
      if (p[1] !== q[1]) edges.push([p[0], p[1], q[0], q[1]])
    }
  }
  const scale = EARTH_CIRCUMFERENCE_M / (n * 2 ** z)
  const xs: number[] = []
  for (let row = 0; row < n; row++) {
    const wy = ty * n + row + 0.5
    xs.length = 0
    for (const [x0, y0, x1, y1] of edges) {
      if ((y0 <= wy) !== (y1 <= wy)) xs.push(x0 + ((wy - y0) / (y1 - y0)) * (x1 - x0))
    }
    if (!xs.length) continue
    xs.sort((p, q) => p - q)
    const cos = Math.cos((worldPxToLat(wy, z, n) * Math.PI) / 180)
    const area = scale * scale * cos * cos
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // Pixel centers wx = tx*n + col + 0.5 inside [xs[k], xs[k+1]).
      const c0 = Math.max(0, Math.ceil(xs[k] - tx * n - 0.5))
      const c1 = Math.min(n - 1, Math.ceil(xs[k + 1] - tx * n - 0.5) - 1)
      for (let col = c0; col <= c1; col++) {
        acc.pixels++
        acc.areaM2 += area
        const va = a[row * n + col], vb = b[row * n + col]
        if (!(Number.isFinite(va) && Number.isFinite(vb))) continue
        acc.validPixels++
        acc.validAreaM2 += area
        const d = va - vb + offset
        if (band > 0 && Math.abs(d) < band) continue
        if (d > 0) { acc.fillM3 += d * area; acc.fillAreaM2 += area }
        else if (d < 0) { acc.cutM3 -= d * area; acc.cutAreaM2 += area }
      }
    }
  }
  return acc
}

export interface VolumeResult extends VolumeAccumulator {
  netM3: number
  /** Net volume over the valid area: the mean change, m. */
  meanM: number
  /** validAreaM2 / areaM2, 0..1. */
  coverage: number
}

export function finishVolume(acc: VolumeAccumulator): VolumeResult {
  const netM3 = acc.fillM3 - acc.cutM3
  return { ...acc, netM3, meanM: acc.validAreaM2 > 0 ? netM3 / acc.validAreaM2 : NaN, coverage: acc.areaM2 > 0 ? acc.validAreaM2 / acc.areaM2 : 0 }
}

/** The polygon's own area on the sphere, m² (the first ring minus the
 *  others). Checks the pixel sum in the tests. */
export function ringsAreaM2(rings: LngLat[][]): number {
  const R = 6378137
  const ringArea = (ring: LngLat[]) => {
    let s = 0
    for (let i = 0; i < ring.length; i++) {
      const [l1, p1] = ring[i], [l2, p2] = ring[(i + 1) % ring.length]
      s += ((l2 - l1) * Math.PI / 180) * (2 + Math.sin((p1 * Math.PI) / 180) + Math.sin((p2 * Math.PI) / 180))
    }
    return Math.abs((s * R * R) / 2)
  }
  return rings.reduce((sum, r, i) => sum + (i === 0 ? ringArea(r) : -ringArea(r)), 0)
}

/** A number with digits by magnitude: none from 100, one from 10, else two. */
export function formatAmount(v: number): string {
  const abs = Math.abs(v)
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2
  const out = v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 })
  return out === "-0" ? "0" : out
}

/** An area in readable units: m² below 1 ha (10 000 m²), ha below 1 km²,
 *  then km². */
export function formatArea(m2: number): string {
  const abs = Math.abs(m2)
  if (abs < 1e4) return `${formatAmount(m2)} m²`
  if (abs < 1e6) return `${formatAmount(m2 / 1e4)} ha`
  return `${formatAmount(m2 / 1e6)} km²`
}

/** A volume in earthworks notation: plain m³ with digit grouping below one
 *  million, rounded to 3 significant digits ("113,000 m³", "8,450 m³",
 *  "742 m³"; below 10 m³ two, so "3.2 m³"), then "1.24 million m³" and
 *  "billion m³". */
export function formatVolume(m3: number): string {
  const abs = Math.abs(m3)
  if (abs >= 1e9) return `${formatAmount(m3 / 1e9)} billion m³`
  if (abs >= 1e6) {
    // 999,999 rounds to 1,000,000 at 3 digits: it stays "1 million m³".
    return `${formatAmount(m3 / 1e6)} million m³`
  }
  const digits = abs < 10 ? 2 : 3
  const rounded = abs === 0 ? 0 : Number(m3.toPrecision(digits))
  if (Math.abs(rounded) >= 1e6) return `${formatAmount(rounded / 1e6)} million m³`
  const out = rounded.toLocaleString("en-US", { maximumFractionDigits: 2 })
  return `${out === "-0" ? "0" : out} m³`
}

/** One operand, as the mode's tiles read it. */
export type VolumeOperand = { template: string; encoding: UpstreamEncoding }

/**
 * Reads both sources over the polygon's tiles at zoom `zStart` or coarser
 * (64 tiles at most) and sums the change. `a` is the minuend (the mode's
 * Invert already applied by the caller).
 */
export async function measureChangeVolume(
  rings: LngLat[][], zStart: number, a: VolumeOperand, b: VolumeOperand,
  opts: { offsetM?: number; deadbandM?: number; maxTiles?: number; signal?: AbortSignal } = {},
): Promise<VolumeResult & { z: number; tiles: number; pixelM: number }> {
  const n = 256
  const { z, tiles } = tilesForPolygon(rings, zStart, opts.maxTiles ?? 64)
  const signal = opts.signal ?? new AbortController().signal
  const acc = emptyVolume()
  await Promise.all(tiles.map(async ([x, y]) => {
    const [ta, tb] = await Promise.all([
      fetchOperand(a.template, a.encoding, z, x, y, signal),
      fetchOperand(b.template, b.encoding, z, x, y, signal),
    ])
    if (signal.aborted) return
    accumulateTileVolume(acc, rings, z, x, y, sampleOperandTile(ta, n), sampleOperandTile(tb, n), n, opts)
  }))
  if (signal.aborted) throw new DOMException("aborted", "AbortError")
  const lats = rings[0].map((p) => p[1])
  const pixelM = metresPerPixel((Math.min(...lats) + Math.max(...lats)) / 2, z, n)
  return { ...finishVolume(acc), z, tiles: tiles.length, pixelM }
}
