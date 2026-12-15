// The outline of a catalog item on the map: the STAC item's own Polygon or
// MultiPolygon (a rotated scene, a drone flight's ragged edge), or its bbox
// when it has none. Pure, tested by lib/item-footprint.test.ts.
//
// What a catalog sends is cleaned once per geometry object and the result
// kept with it (a WeakMap, so it goes when the item does): the timeline
// rebuilds its ticks after every page of a search and every batch of a
// crawl, and the same outlines come back each time.
//   - a third coordinate, unclosed rings, repeated points, values that are
//     no longitude or latitude, rings with no area: dropped or repaired;
//   - a ring of many points (OpenAerialMap's trace the ortho's edge: 200 on
//     average, up to 7,000) is thinned to what shows at the item's size;
//   - a ring over the antimeridian (179 then -179) is unrolled past 180, the
//     form MapLibre draws on both sides of the line.
// An outline with nothing left gives way to the bbox.
import type { MultiPolygon, Polygon, Position } from "geojson"

export type Bbox = [number, number, number, number]
export type Outline = Polygon | MultiPolygon

/** Rings longer than this are thinned. */
const MAX_RING_POINTS = 64
/** The thinning's tolerance, as a share of the ring's larger side. */
const THIN_SHARE = 1 / 400

/** A STAC bbox as [west, south, east, north]: a 3D one ([w, s, zmin, e, n,
 *  zmax]) loses its heights, one over the antimeridian (west > east) has its
 *  east past 180. Undefined when it is no extent. */
export function bbox2d(b: unknown): Bbox | undefined {
  if (!Array.isArray(b) || (b.length !== 4 && b.length !== 6) || !b.every((v) => typeof v === "number" && Number.isFinite(v))) return undefined
  const [w, s, e, n] = (b.length === 6 ? [b[0], b[1], b[3], b[4]] : b) as Bbox
  const east = e < w && w <= 180 && e >= -180 ? e + 360 : e
  return east >= w && n >= s ? [w, s, east, n] : undefined
}

/** Whether two extents meet, one possibly given past 180 (a scene over the
 *  antimeridian, a view east of it). */
export const boxesMeet = (a: Bbox, b: Bbox): boolean =>
  a[1] <= b[3] && a[3] >= b[1] && [-360, 0, 360].some((k) => a[0] + k <= b[2] && a[2] + k >= b[0])

export const bboxOutline = ([w, s, e, n]: Bbox): Polygon => ({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] })

/** Twice a closed ring's area, in square degrees, whichever way it turns. */
const ringArea = (r: Position[]): number => {
  let a = 0
  for (let i = 1; i < r.length; i++) a += (r[i - 1][0] - r[0][0]) * (r[i][1] - r[0][1]) - (r[i][0] - r[0][0]) * (r[i - 1][1] - r[0][1])
  return Math.abs(a)
}

/** Douglas-Peucker on a closed ring, `tol` in degrees of latitude. */
function thinRing(r: Position[], tol: number): Position[] {
  const kx = Math.max(0.05, Math.cos((r[0][1] * Math.PI) / 180))
  const keep = new Uint8Array(r.length)
  // The ring split at the point farthest from its start: a closed ring's
  // first and last points are the same, no line to measure from.
  let far = 0, best = -1
  for (let i = 1; i < r.length - 1; i++) { const d = ((r[i][0] - r[0][0]) * kx) ** 2 + (r[i][1] - r[0][1]) ** 2; if (d > best) { best = d; far = i } }
  keep[0] = keep[far] = keep[r.length - 1] = 1
  const stack: [number, number][] = [[0, far], [far, r.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const ax = r[a][0] * kx, ay = r[a][1], dx = r[b][0] * kx - ax, dy = r[b][1] - ay, len2 = dx * dx + dy * dy
    let at = -1, max = tol * tol
    for (let i = a + 1; i < b; i++) {
      const px = r[i][0] * kx - ax, py = r[i][1] - ay
      const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2
      if (d > max) { max = d; at = i }
    }
    if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]) }
  }
  return r.filter((_, i) => keep[i])
}

function cleanRing(raw: unknown): Position[] | null {
  if (!Array.isArray(raw)) return null
  const r: Position[] = []
  let shift = 0
  for (const p of raw) {
    if (!Array.isArray(p) || typeof p[0] !== "number" || typeof p[1] !== "number" || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[1]) > 90 || Math.abs(p[0]) > 540) return null
    const last = r[r.length - 1]
    if (last) {
      // Over the antimeridian: the short way round. A step of the whole
      // world is a worldwide box's own edge, left as it is.
      const step = p[0] + shift - last[0]
      if (Math.abs(step) > 180 && Math.abs(step) < 359.9) shift -= Math.sign(step) * 360
    }
    const q: Position = [p[0] + shift, p[1]]
    if (!last || last[0] !== q[0] || last[1] !== q[1]) r.push(q)
  }
  if (r.length < 3) return null
  const [a, z] = [r[0], r[r.length - 1]]
  if (a[0] !== z[0] || a[1] !== z[1]) {
    // Rolled once round a pole: no outline on a flat map.
    if (Math.abs(a[0] - z[0]) > 359) return null
    r.push([a[0], a[1]])
  }
  if (r.length < 4) return null
  const [w, s, e, n] = positionsBounds(r)
  const size = Math.max(e - w, n - s)
  const out = r.length > MAX_RING_POINTS ? thinRing(r, size * THIN_SHARE) : r
  // A line, or a sliver no wider than a ten-thousandth of its length.
  return out.length >= 4 && ringArea(out) > size * size * 1e-4 ? out : null
}

function positionsBounds(r: Position[]): Bbox {
  const b: Bbox = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of r) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y }
  return b
}

const cleaned = new WeakMap<object, Outline | null>()
/** A catalog's geometry as an outline to draw and measure, or null when it
 *  is not a usable Polygon or MultiPolygon. */
export function outlineOf(geometry: unknown): Outline | null {
  if (!geometry || typeof geometry !== "object") return null
  const known = cleaned.get(geometry)
  if (known !== undefined) return known
  const g = geometry as { type?: string; coordinates?: unknown }
  const polys = !Array.isArray(g.coordinates) ? [] : g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []
  const out: Position[][][] = []
  for (const poly of polys as unknown[]) {
    if (!Array.isArray(poly)) continue
    const shell = cleanRing(poly[0])
    if (!shell) continue
    const at = shell[0][0]
    // A hole unrolled on the other side of the line follows its shell.
    const holes = poly.slice(1).flatMap((h) => {
      const r = cleanRing(h)
      if (!r) return []
      const k = Math.round((at - r[0][0]) / 360) * 360
      return [k ? r.map(([x, y]): Position => [x + k, y]) : r]
    })
    out.push([shell, ...holes])
  }
  const result: Outline | null = !out.length ? null : out.length === 1 ? { type: "Polygon", coordinates: out[0] } : { type: "MultiPolygon", coordinates: out }
  cleaned.set(geometry, result)
  return result
}

export const outlinePolygons = (o: Outline): Position[][][] => (o.type === "Polygon" ? [o.coordinates] : o.coordinates)

export function outlineBounds(o: Outline): Bbox {
  return positionsBounds(outlinePolygons(o).map((p) => positionsBounds(p[0])).flatMap((b): Position[] => [[b[0], b[1]], [b[2], b[3]]]))
}

export interface FootprintItem { geometry?: unknown; bbox?: unknown }

/** The outline of a capture: every item's polygons, an item without a usable
 *  one by its bbox. Undefined when no item has a polygon of its own: the
 *  capture's bounds already say all there is. */
export function captureOutline(items: readonly FootprintItem[]): Outline | undefined {
  if (items.length === 1) return outlineOf(items[0].geometry) ?? undefined
  let own = false
  const polys: Position[][][] = []
  for (const it of items) {
    const o = outlineOf(it.geometry)
    if (o) { own = true; polys.push(...outlinePolygons(o)) }
    else { const b = bbox2d(it.bbox); if (b) polys.push(bboxOutline(b).coordinates) }
  }
  if (!own) return undefined
  return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys }
}

/** An item's extent: its bbox, else its geometry's. */
export function itemBounds(it: FootprintItem): Bbox | undefined {
  const b = bbox2d(it.bbox)
  if (b) return b
  const o = outlineOf(it.geometry)
  return o ? outlineBounds(o) : undefined
}
