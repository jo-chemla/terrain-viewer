// Plain geometry for the tools that return GeoJSON: no network, no terrain
// maths (the values come from the tile service's engine, ../tile-server).
//   - marks: what a model sends, made into a valid FeatureCollection;
//   - a mask of pixels made into polygons (outlines traced, simplified);
//   - rings wound by the right-hand rule (RFC 7946), boxes, a camera fit.

const R6 = (v) => Math.round(v * 1e6) / 1e6

/** Twice the signed area of a ring in its own axes: positive when counter-clockwise (y up). */
export function ringArea2(ring) {
  let a = 0
  for (let i = 0, n = ring.length - 1; i < n; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
  return a
}

/** A polygon's rings by the right-hand rule: the outer ring counter-clockwise, the holes clockwise. */
export function rewind(rings) {
  return rings.map((ring, i) => ((ringArea2(ring) > 0) === (i === 0) ? ring : [...ring].reverse()))
}

/** Douglas-Peucker on an open line, tolerance in the line's own unit. */
export function simplifyLine(points, tolerance) {
  if (points.length <= 2 || !(tolerance > 0)) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  const t2 = tolerance * tolerance
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = points[a], [bx, by] = points[b]
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy
    let worst = 0, at = -1
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax, py = points[i][1] - ay
      let d2
      if (len2 === 0) d2 = px * px + py * py
      else { const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2)); const ex = px - t * dx, ey = py - t * dy; d2 = ex * ex + ey * ey }
      if (d2 > worst) { worst = d2; at = i }
    }
    if (worst > t2) { keep[at] = 1; stack.push([a, at], [at, b]) }
  }
  return points.filter((_, i) => keep[i])
}

/** The same on a closed ring (first point repeated last): cut at its first
 *  point and at the point farthest from it. Null when fewer than three
 *  corners are left. */
export function simplifyRing(ring, tolerance) {
  if (!(tolerance > 0) || ring.length <= 4) return ring
  const open = ring.slice(0, -1)
  let far = 0, best = -1
  for (let i = 1; i < open.length; i++) { const d = (open[i][0] - open[0][0]) ** 2 + (open[i][1] - open[0][1]) ** 2; if (d > best) { best = d; far = i } }
  const a = simplifyLine(open.slice(0, far + 1), tolerance), b = simplifyLine([...open.slice(far), open[0]], tolerance)
  const out = [...a, ...b.slice(1)]
  return out.length >= 4 ? out : null
}

/**
 * The connected groups of a mask (4 neighbours), largest first.
 * `mask`: Uint8Array of width × height, 1 where the pixel passes.
 * `weight(row)`: the ground area of one pixel of that row.
 * Returns `{ groups: [{ pixels: Int32Array, area }], total }`: every group
 * of at least `minArea`, the `keep` largest kept.
 */
export function maskGroups(mask, width, height, { weight = () => 1, minArea = 0, keep = Infinity } = {}) {
  const seen = new Uint8Array(mask.length), stack = new Int32Array(mask.length)
  const groups = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue
    let top = 0, n = 0, area = 0
    stack[top++] = start; seen[start] = 1
    const first = []
    while (top) {
      const p = stack[--top]
      first.push(p); n++
      const x = p % width, y = (p - x) / width
      area += weight(y)
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1 }
      if (x < width - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1 }
      if (y > 0 && mask[p - width] && !seen[p - width]) { seen[p - width] = 1; stack[top++] = p - width }
      if (y < height - 1 && mask[p + width] && !seen[p + width]) { seen[p + width] = 1; stack[top++] = p + width }
    }
    if (area >= minArea) groups.push({ pixels: Int32Array.from(first), area })
  }
  groups.sort((a, b) => b.area - a.area)
  return { groups: groups.slice(0, keep), total: groups.length }
}

/**
 * The outline of one group of pixels, on the grid of pixel corners (x to the
 * right, y down): `[outer, ...holes]`, each a closed ring of corners, only
 * the corners where the outline turns. Each pixel side that borders the
 * outside is walked with the group on the right; where two pixels of the
 * group touch by a corner only, the walk turns right and stays with the
 * pixel it follows, so a ring never crosses itself.
 */
export function traceGroup(pixels, width) {
  const inside = new Set(pixels)
  const W1 = width + 1
  // vertex -> outgoing directions (0 right, 1 down, 2 left, 3 up), as bits.
  const out = new Map()
  const add = (vx, vy, dir) => { const v = vy * W1 + vx; out.set(v, (out.get(v) ?? 0) | (1 << dir)) }
  for (const p of pixels) {
    const x = p % width, y = (p - x) / width
    if (!inside.has(p - width)) add(x, y, 0)
    if (x === width - 1 || !inside.has(p + 1)) add(x + 1, y, 1)
    if (!inside.has(p + width)) add(x + 1, y + 1, 2)
    if (x === 0 || !inside.has(p - 1)) add(x, y + 1, 3)
  }
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1]
  const rings = []
  for (const v0 of [...out.keys()]) {
    while (out.get(v0)) {
      const bits0 = out.get(v0)
      const startDir = bits0 & 1 ? 0 : bits0 & 2 ? 1 : bits0 & 4 ? 2 : 3
      let dir = startDir, v = v0, last = -1
      const ring = []
      for (;;) {
        const left = out.get(v) & ~(1 << dir)
        if (left) out.set(v, left); else out.delete(v)
        if (dir !== last) ring.push([v % W1, Math.floor(v / W1)])
        last = dir
        v += DX[dir] + DY[dir] * W1
        // Right turn first, then straight on, then left. Back at the start,
        // the ring closes when the turn it would take is its first side.
        const open = (out.get(v) ?? 0) | (v === v0 ? 1 << startDir : 0)
        const pick = [(dir + 1) % 4, dir, (dir + 3) % 4].find((d) => open & (1 << d))
        if (pick === undefined || (v === v0 && pick === startDir)) break
        dir = pick
      }
      // The first corner is dropped when the walk passes straight through it.
      if (ring.length >= 3 && last === startDir) ring.shift()
      if (ring.length >= 3) { ring.push(ring[0]); rings.push(ring) }
    }
  }
  // With y down, the walk with the group on the right gives a positive area
  // to the outer ring and a negative one to holes. One outer ring a group.
  rings.sort((a, b) => ringArea2(b) - ringArea2(a))
  return rings
}

// ── Marks ───────────────────────────────────────────────────────────────────

export const MARK_LIMITS = { features: 2000, vertices: 50000, bytes: 400 * 1024, properties: 16, text: 240 }
const GEOMETRY_TYPES = ["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon", "GeometryCollection"]
const bad = (msg) => Object.assign(new Error(msg), { marks: true })

/**
 * What a model sends (a FeatureCollection, a Feature, a bare geometry, a
 * list of labelled points) as a FeatureCollection that is valid by RFC
 * 7946: longitude then latitude, six decimals, no third coordinate, rings
 * closed and wound by the right-hand rule, properties kept when they are
 * plain values. Each feature gets `label` (its own, or the property named
 * by `labelProperty`, or `name` / `title`) and `color` when one is given.
 * Throws with what to change when the input is wrong or too large.
 */
export function normalizeMarks({ geojson, points, color, labelProperty } = {}, limits = MARK_LIMITS) {
  let vertices = 0
  const pos = (c, where) => {
    if (!Array.isArray(c) || c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) throw bad(`${where}: a position is [longitude, latitude], two numbers.`)
    if (Math.abs(c[1]) > 90) throw bad(`${where}: latitude ${c[1]} is outside -90..90. GeoJSON positions are [longitude, latitude], in that order.`)
    if (Math.abs(c[0]) > 180) throw bad(`${where}: longitude ${c[0]} is outside -180..180 (degrees, WGS 84).`)
    vertices++
    return [R6(c[0]), R6(c[1])]
  }
  const line = (cs, where, min) => {
    if (!Array.isArray(cs) || cs.length < min) throw bad(`${where}: needs at least ${min} positions.`)
    return cs.map((c) => pos(c, where))
  }
  const polygon = (rs, where) => {
    if (!Array.isArray(rs) || !rs.length) throw bad(`${where}: a Polygon is a list of rings, the outer one first.`)
    return rewind(rs.map((r) => {
      const ring = line(r, where, 3)
      const a = ring[0], b = ring[ring.length - 1]
      if (a[0] !== b[0] || a[1] !== b[1]) ring.push([...a])
      if (ring.length < 4) throw bad(`${where}: a ring needs at least three different positions.`)
      return ring
    }))
  }
  const geometry = (g, where) => {
    if (!g || !GEOMETRY_TYPES.includes(g.type)) throw bad(`${where}: geometry type must be one of ${GEOMETRY_TYPES.join(", ")}.`)
    switch (g.type) {
      case "Point": return { type: g.type, coordinates: pos(g.coordinates, where) }
      case "MultiPoint": return { type: g.type, coordinates: line(g.coordinates, where, 1) }
      case "LineString": return { type: g.type, coordinates: line(g.coordinates, where, 2) }
      case "MultiLineString": return { type: g.type, coordinates: (g.coordinates ?? []).map((l) => line(l, where, 2)) }
      case "Polygon": return { type: g.type, coordinates: polygon(g.coordinates, where) }
      case "MultiPolygon": return { type: g.type, coordinates: (g.coordinates ?? []).map((p) => polygon(p, where)) }
      default: return { type: g.type, geometries: (g.geometries ?? []).map((m) => geometry(m, where)) }
    }
  }
  const text = (v) => String(v).slice(0, limits.text)
  const properties = (given) => {
    const out = {}
    for (const [k, v] of Object.entries(given ?? {})) {
      if (Object.keys(out).length >= limits.properties) break
      if (typeof v === "number" ? Number.isFinite(v) : typeof v === "boolean") out[k] = v
      else if (typeof v === "string") out[k] = text(v)
    }
    const label = out.label ?? (labelProperty ? given?.[labelProperty] : undefined) ?? out.name ?? out.title
    if (label !== undefined && label !== "") out.label = text(label)
    if (color) out.color = color
    return out
  }

  let raw = []
  if (geojson) {
    if (typeof geojson !== "object") throw bad("geojson must be an object: a FeatureCollection, a Feature or a geometry.")
    if (geojson.type === "FeatureCollection") { if (!Array.isArray(geojson.features)) throw bad("A FeatureCollection needs a features list."); raw = geojson.features }
    else if (geojson.type === "Feature") raw = [geojson]
    else if (GEOMETRY_TYPES.includes(geojson.type)) raw = [{ type: "Feature", properties: {}, geometry: geojson }]
    else throw bad(`geojson.type "${String(geojson.type).slice(0, 40)}" is not GeoJSON: give a FeatureCollection, a Feature or a geometry.`)
  }
  const features = raw.map((f, i) => {
    if (!f || f.type !== "Feature") throw bad(`features[${i}] is not a Feature ({ type: "Feature", geometry, properties }).`)
    return { type: "Feature", properties: properties(f.properties), geometry: geometry(f.geometry, `features[${i}]`) }
  })
  for (const [i, p] of (points ?? []).entries()) {
    features.push({ type: "Feature", properties: properties({ ...(p.label ? { label: p.label } : {}) }), geometry: { type: "Point", coordinates: pos([p.lng, p.lat], `points[${i}]`) } })
  }
  if (!features.length) throw bad("Nothing to mark: give geojson (a FeatureCollection, a Feature or a geometry) or points ([{ lat, lng, label }]).")
  if (features.length > limits.features) throw bad(`${features.length} features: ${limits.features} at most in one call. Send fewer, or merge them.`)
  if (vertices > limits.vertices) throw bad(`${vertices} positions: ${limits.vertices} at most in one call. Simplify the outlines.`)
  const collection = { type: "FeatureCollection", features }
  const bytes = Buffer.byteLength(JSON.stringify(collection))
  if (bytes > limits.bytes) throw bad(`The marks are ${Math.round(bytes / 1024)} KB of GeoJSON: ${Math.round(limits.bytes / 1024)} KB at most. Simplify the outlines or drop properties.`)
  return { collection, vertices, bytes }
}

/** [west, south, east, north] of a FeatureCollection. */
export function bboxOf(collection) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  const walk = (c) => {
    if (typeof c[0] === "number") { if (c[0] < w) w = c[0]; if (c[0] > e) e = c[0]; if (c[1] < s) s = c[1]; if (c[1] > n) n = c[1]; return }
    for (const m of c) walk(m)
  }
  const geom = (g) => { if (!g) return; if (g.type === "GeometryCollection") g.geometries.forEach(geom); else walk(g.coordinates) }
  for (const f of collection.features) geom(f.geometry)
  return Number.isFinite(w) ? [w, s, e, n] : null
}

const mercY = (lat) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2
const latOfY = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

/** The camera that frames a box in a view of `width` × `height` pixels (the view in a conversation is about 860 by 520)
 *  (MapLibre's zoom, 512 px tiles), with a margin; a single point at zoom 15. */
export function fitBox([w, s, e, n], { width = 820, height = 500, margin = 0.78, maxZoom = 17 } = {}) {
  const fx = Math.max((e - w) / 360, 1e-9), y0 = mercY(Math.min(85, n)), y1 = mercY(Math.max(-85, s)), fy = Math.max(y1 - y0, 1e-9)
  const point = e - w < 1e-7 && n - s < 1e-7
  const zoom = point ? 15 : Math.min(maxZoom, Math.log2(Math.min((width * margin) / (512 * fx), (height * margin) / (512 * fy))))
  return { lat: R6(latOfY((y0 + y1) / 2)), lng: R6((w + e) / 2), zoom: Math.max(1, Math.round(zoom * 100) / 100) }
}

/** How many of each geometry type, for the text of a result. */
export function countTypes(collection) {
  const n = { points: 0, lines: 0, polygons: 0 }
  const geom = (g) => {
    if (g.type === "GeometryCollection") return g.geometries.forEach(geom)
    const many = g.type.startsWith("Multi") ? g.coordinates.length : 1
    n[/Point/.test(g.type) ? "points" : /Line/.test(g.type) ? "lines" : "polygons"] += many
  }
  for (const f of collection.features) geom(f.geometry)
  return n
}
