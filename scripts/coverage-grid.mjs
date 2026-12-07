// Shared by the coverage builders that start from a tile index rather than
// from polygons: a set of grid cells in, a few dissolved polygons out.
//
// A national LiDAR index lists hundreds of thousands of 1 km tiles. Drawing
// them one by one is a 100 MB file whose internal edges hatch the map; a
// union through a polygon library is minutes of CPU. Cells on a grid have a
// cheaper exact union: give every cell its four edges with the same winding,
// drop each edge whose twin is there too (two cells share it), and what is
// left is the boundary, chained head to tail into rings. The Bing builder
// (docs/scripts/build-bing-3d-coverage.mjs) does the same on its tiles.
//
//   traceCells(cells)            cells: iterable of [x, y] integers -> rings in cell corners
//   cellsToFeatures(cells, toLonLat, opts)  -> GeoJSON Polygon features (holes assigned, simplified)
//   rasterizeLonLat(polygons, step)         -> Set of "ix,iy" keys of a lon/lat grid (cell centres inside)

import { simplify, truncate } from "@turf/turf"

const k = (x, y) => `${x},${y}`

/** Rings of the union of unit cells, in cell-corner coordinates, collinear
 *  points removed (so a straight run of 300 cells is one edge). */
export function traceCells(cells) {
  const edges = new Map() // "ax,ay|bx,by" -> [a, b]
  for (const [x, y] of cells) {
    const quad = [[[x, y], [x + 1, y]], [[x + 1, y], [x + 1, y + 1]], [[x + 1, y + 1], [x, y + 1]], [[x, y + 1], [x, y]]]
    for (const [a, b] of quad) {
      const twin = `${k(b[0], b[1])}|${k(a[0], a[1])}`
      if (edges.has(twin)) edges.delete(twin)
      else edges.set(`${k(a[0], a[1])}|${k(b[0], b[1])}`, [a, b])
    }
  }
  const from = new Map()
  for (const [key, [a]] of edges) {
    const s = k(a[0], a[1])
    if (!from.has(s)) from.set(s, [])
    from.get(s).push(key)
  }
  const rings = []
  while (edges.size) {
    const [k0, [a0, b0]] = edges.entries().next().value
    edges.delete(k0)
    const ring = [a0, b0]
    let cur = b0
    while (cur[0] !== a0[0] || cur[1] !== a0[1]) {
      const next = (from.get(k(cur[0], cur[1])) ?? []).find((e) => edges.has(e))
      if (!next) break
      const [, b] = edges.get(next)
      edges.delete(next)
      ring.push(b)
      cur = b
    }
    rings.push(dropCollinear(ring))
  }
  return rings.filter((r) => r.length >= 4)
}

function dropCollinear(ring) {
  const open = ring.slice(0, -1)
  const out = []
  for (let i = 0; i < open.length; i++) {
    const p = open[(i - 1 + open.length) % open.length], c = open[i], n = open[(i + 1) % open.length]
    if ((c[0] - p[0]) * (n[1] - c[1]) - (c[1] - p[1]) * (n[0] - c[0]) !== 0) out.push(c)
  }
  if (out.length) out.push(out[0])
  return out
}

const signedArea = (r) => { let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a / 2 }
function pointInRing(pt, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 2; i < ring.length - 1; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Cells -> dissolved Polygon features in lon/lat.
 * toLonLat([cx, cy]) maps a cell CORNER to [lon, lat].
 * opts.tolerance: simplification in degrees (default 0.005, ~500 m);
 * opts.minCells: outer rings smaller than this many cells are dropped (default 1, keep all);
 * opts.precision: decimals kept (default 4, ~10 m);
 * opts.properties: copied onto every feature.
 */
export function cellsToFeatures(cells, toLonLat, opts = {}) {
  const { tolerance = 0.005, minCells = 1, precision = 4, properties = {} } = opts
  const rings = traceCells(cells).map((r) => ({ grid: r, area: signedArea(r) }))
  if (!rings.length) return []
  // Every cell winds the same way, so outer rings share the sign of the biggest
  // ring and holes have the other one.
  const sign = Math.sign(rings.reduce((a, r) => (Math.abs(r.area) > Math.abs(a.area) ? r : a)).area)
  const outers = rings.filter((r) => Math.sign(r.area) === sign && Math.abs(r.area) >= minCells).sort((a, b) => Math.abs(a.area) - Math.abs(b.area))
  const holes = rings.filter((r) => Math.sign(r.area) !== sign)
  const polys = outers.map((o) => [o.grid])
  for (const h of holes) {
    const i = outers.findIndex((o) => pointInRing(h.grid[0], o.grid))
    if (i >= 0) polys[i].push(h.grid)
  }
  const features = []
  for (const p of polys) {
    // GeoJSON wants the outer ring counter-clockwise; reprojection keeps the
    // orientation of a conformal grid, so flip by the grid's own sign.
    const coords = p.map((r, i) => {
      const ll = r.map(toLonLat)
      const ccw = signedArea(ll) > 0
      return (i === 0) !== ccw ? ll.reverse() : ll
    })
    let f = { type: "Feature", properties: { ...properties }, geometry: { type: "Polygon", coordinates: coords } }
    if (tolerance > 0) f = simplify(f, { tolerance, highQuality: false })
    f = truncate(f, { precision, coordinates: 2 })
    f.geometry.coordinates = f.geometry.coordinates.filter((r) => r.length >= 4)
    if (f.geometry.coordinates.length) features.push(f)
  }
  return features
}

/**
 * Rasterize lon/lat polygons onto a grid of `step` degrees: a cell is in when
 * its centre is inside a polygon (even-odd per polygon, any polygon counts).
 * `polygons` is an array of Polygon coordinate arrays (rings of [lon, lat]).
 * A polygon wider than 180 degrees is taken to straddle the antimeridian and
 * shifted east (its western longitudes + 360), so the cells it yields can run
 * past 180; MapLibre draws those where they belong.
 * Returns a Set of "ix,iy" with lon = ix * step - 180, lat = iy * step - 90 at the cell's SW corner.
 */
export function rasterizeLonLat(polygons, step) {
  const out = new Set()
  for (let rings of polygons) {
    let w = Infinity, e = -Infinity
    for (const r of rings) for (const [x] of r) { if (x < w) w = x; if (x > e) e = x }
    if (e - w > 180) rings = rings.map((r) => r.map(([x, y]) => [x < 0 ? x + 360 : x, y]))
    let s = Infinity, n = -Infinity
    for (const r of rings) for (const [, y] of r) { if (y < s) s = y; if (y > n) n = y }
    const iy0 = Math.ceil((s + 90) / step - 0.5), iy1 = Math.floor((n + 90) / step - 0.5)
    for (let iy = iy0; iy <= iy1; iy++) {
      const lat = (iy + 0.5) * step - 90
      const xs = []
      for (const r of rings) {
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          const [xi, yi] = r[i], [xj, yj] = r[j]
          if ((yi > lat) !== (yj > lat)) xs.push(xi + ((lat - yi) * (xj - xi)) / (yj - yi))
        }
      }
      xs.sort((a, b) => a - b)
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const ix0 = Math.ceil((xs[i] + 180) / step - 0.5), ix1 = Math.floor((xs[i + 1] + 180) / step - 0.5)
        for (let ix = ix0; ix <= ix1; ix++) out.add(`${ix},${iy}`)
      }
    }
  }
  return out
}

/** "ix,iy" keys -> [ix, iy] pairs. */
export const keysToCells = (keys) => [...keys].map((s) => s.split(",").map(Number))
