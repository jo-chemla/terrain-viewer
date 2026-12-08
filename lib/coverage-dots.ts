import type { Feature, FeatureCollection, Point, Position } from "geojson"

/**
 * Dots for the footprints MapLibre's GeoJSON tiling cuts away.
 *
 * MapLibre cuts a GeoJSON source into tiles with geojson-vt (@maplibre/geojson-vt
 * 6.x under maplibre-gl 6.x). At tile zoom z, with the source's `tolerance` in
 * screen pixels (MapLibre's default 0.375, passed as 6 units of an 8192 extent
 * per 512 px tile), geojson-vt
 *  - drops a ring whose area (Web Mercator, shoelace) is under tolerance²
 *    (tile.ts `addLine`: `geom.size < sqTolerance`), and
 *  - keeps only the points whose Douglas-Peucker importance (squared distance,
 *    simplify.ts) is above tolerance², plus the first and last point.
 * A ring left with fewer than 4 points (first = last plus at most one other)
 * has no fill and at most a stub of outline. Each polygon part (MultiPolygon
 * patch) gets a dot at its bbox centre with `dotMaxZoom`, the zoom below which
 * its outer ring is dropped or collapsed; the circle layer's filter
 * `zoom < dotMaxZoom` is evaluated per tile at the tile's integer zoom, the
 * same zoom the polygon source tiles at, so the dot shows exactly where the
 * polygon is gone. At a collapse to 3 points the stub and the dot overlap
 * briefly, never a gap.
 *
 * At the source's maxzoom (MapLibre's default 18) geojson-vt simplifies
 * nothing, so dotMaxZoom never exceeds it.
 */

/** The coverage source's geojson-vt tolerance, in screen pixels (MapLibre's
 *  default, set explicitly on the source so the dots follow it). */
export const COVERAGE_TOLERANCE_PX = 0.375
/** The coverage source's maxzoom (MapLibre's GeoJSON default). */
export const COVERAGE_MAX_ZOOM = 18
/** MapLibre's tile size: a zoom-z world is 512 * 2^z pixels wide. */
const WORLD_PX_Z0 = 512

// geojson-vt's projection (convert.ts projectX / projectY), to the bit.
const projectX = (x: number) => x / 360 + 0.5
const projectY = (y: number) => {
  const sin = Math.sin(y * Math.PI / 180)
  const y2 = 0.5 - 0.25 * Math.log((1 + sin) / (1 - sin)) / Math.PI
  return y2 < 0 ? 0 : y2 > 1 ? 1 : y2
}

const sqSegDist = (px: number, py: number, x: number, y: number, bx: number, by: number) => {
  let dx = bx - x, dy = by - y
  if (dx !== 0 || dy !== 0) {
    const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy)
    if (t > 1) { x = bx; y = by } else if (t > 0) { x += dx * t; y += dy * t }
  }
  dx = px - x; dy = py - y
  return dx * dx + dy * dy
}

/** geojson-vt's Douglas-Peucker (simplify.ts), run to the end: each point's
 *  importance, the squared distance at which it would be simplified away. */
const importances = (xs: number[], ys: number[]): number[] => {
  const imp = new Array<number>(xs.length).fill(0)
  const n = xs.length
  if (n < 2) return imp
  imp[0] = imp[n - 1] = Infinity
  const stack = [0, n - 1]
  while (stack.length) {
    const last = stack.pop()!, first = stack.pop()!
    let maxSqDist = 0, index = -1
    const mid = first + ((last - first) >> 1)
    let minPosToMid = last - first
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(xs[i], ys[i], xs[first], ys[first], xs[last], ys[last])
      if (d > maxSqDist) { index = i; maxSqDist = d; continue }
      if (d === maxSqDist) {
        const posToMid = Math.abs(i - mid)
        if (posToMid < minPosToMid) { index = i; minPosToMid = posToMid }
      }
    }
    if (index < 0 || maxSqDist <= 0) continue
    imp[index] = maxSqDist
    if (index - first > 1) stack.push(first, index)
    if (last - index > 1) stack.push(index, last)
  }
  return imp
}

/** The zoom below which geojson-vt drops this ring or leaves it fewer than 4
 *  points, at `tolerancePx` (the source's `tolerance`); a tile at an integer
 *  zoom z keeps the ring as a polygon exactly when z >= the result. Capped at
 *  maxZoom (no simplification there); 99 for a ring of zero area, which never
 *  draws; -Infinity for an empty ring. */
export const dotMaxZoom = (ring: Position[], tolerancePx = COVERAGE_TOLERANCE_PX, maxZoom = COVERAGE_MAX_ZOOM): number => {
  if (!ring.length) return -Infinity
  const xs = ring.map((p) => projectX(p[0]))
  const ys = ring.map((p) => projectY(p[1]))
  // convert.ts: the shoelace sum over consecutive points (the ring is closed).
  let area = 0
  for (let j = 1; j < xs.length; j++) area += (xs[j - 1] * ys[j] - xs[j] * ys[j - 1]) / 2
  area = Math.abs(area)
  if (!(area > 0)) return 99
  // Tolerance at tile zoom z, in world units: tolerancePx / (512 * 2^z).
  const zoomFor = (sqWorld: number) => Math.log2(tolerancePx / (WORLD_PX_Z0 * Math.sqrt(sqWorld)))
  // Dropped while area < tol² (strict), so kept from z >= zArea.
  const zArea = zoomFor(area)
  // Four points need two interior points above tol² (strict): the second
  // largest importance among them. A ring of under 4 points never fills.
  const imp = importances(xs, ys).slice(1, -1).sort((a, b) => b - a)
  const zPoints = imp.length >= 2 ? zoomFor(imp[1]) : 99
  // At exactly zPoints the point is still dropped: a hair later, an overlap
  // rather than a gap.
  return Math.min(maxZoom, Math.max(zArea, zPoints + 1e-9))
}

const ringBbox = (ring: Position[]): [number, number, number, number] | null => {
  if (!ring.length) return null
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y }
  return [w, s, e, n]
}

/** One dot per polygon part (the outer ring's bbox centre) that geojson-vt
 *  cuts away at some zoom the map reaches (dotMaxZoom > 0), with the
 *  footprint's properties, so hovering or clicking the dot lists the footprint. */
export const footprintDots = (fc: FeatureCollection, tolerancePx = COVERAGE_TOLERANCE_PX, maxZoom = COVERAGE_MAX_ZOOM): FeatureCollection<Point> => {
  const features: Feature<Point>[] = []
  for (const f of fc.features) {
    const g = f.geometry
    if (!g) continue
    const parts = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : null
    if (!parts) continue
    for (const part of parts) {
      const bb = part[0] && ringBbox(part[0])
      if (!bb) continue
      const z = dotMaxZoom(part[0], tolerancePx, maxZoom)
      if (!(z > 0)) continue
      features.push({ type: "Feature", properties: { ...f.properties, dotMaxZoom: z }, geometry: { type: "Point", coordinates: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2] } })
    }
  }
  return { type: "FeatureCollection", features }
}
