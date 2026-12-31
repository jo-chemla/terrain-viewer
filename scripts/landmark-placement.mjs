// Placing a model that comes without a position: the maths scripts/build-landmarks-everylandmark.mjs
// uses to turn an "unplaced study" (metres, +X east, +Y up, +Z south at heading 0) onto the
// OpenStreetMap outline of its building. Pure functions, tested by lib/landmark-placement.test.ts.
//
// A heading is in degrees clockwise from true north, seen from above: at heading h, what the
// model has toward its north (-Z) points to the compass bearing h.

export const M_PER_DEG = (2 * Math.PI * 6378137) / 360
const RAD = Math.PI / 180

/** Metres east and north of `origin` for a lng/lat, and back. */
export const toMetres = ([lng0, lat0], [lng, lat]) => [(lng - lng0) * M_PER_DEG * Math.cos(lat0 * RAD), (lat - lat0) * M_PER_DEG]
export const toLngLat = ([lng0, lat0], [x, y]) => [lng0 + x / (M_PER_DEG * Math.cos(lat0 * RAD)), lat0 + y / M_PER_DEG]

/** A point of the model (east, north) once the model is turned to `heading`. */
export function turned([x, y], heading) {
  const c = Math.cos(heading * RAD), s = Math.sin(heading * RAD)
  return [x * c + y * s, -x * s + y * c]
}

/** The smallest turn from heading `a` to heading `b`, -180 to 180. */
export const turnBetween = (a, b) => ((((b - a) % 360) + 540) % 360) - 180

// --- GLB -----------------------------------------------------------------------------------

/** Every triangle of a plain GLB (float positions, no node transform), nine numbers each (x east, y up, z south). */
export function glbTriangles(glb) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB")
  const jsonLength = view.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb.buffer, glb.byteOffset + 20, jsonLength)))
  const bin = glb.byteOffset + 20 + jsonLength + 8
  if ((json.nodes ?? []).some((n) => n.matrix || n.rotation || n.translation || n.scale)) throw new Error("a node with a transform")
  const read = (index) => {
    const a = json.accessors[index], bv = json.bufferViews[a.bufferView]
    if (a.sparse || bv.buffer !== 0) throw new Error("an accessor this reader does not know")
    const size = { SCALAR: 1, VEC3: 3 }[a.type], bytes = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 }[a.componentType]
    const stride = bv.byteStride ?? size * bytes, at = bin + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0)
    const get = { 5126: (o) => view.getFloat32(o - glb.byteOffset, true), 5125: (o) => view.getUint32(o - glb.byteOffset, true), 5123: (o) => view.getUint16(o - glb.byteOffset, true), 5121: (o) => view.getUint8(o - glb.byteOffset) }[a.componentType]
    const out = new Array(a.count * size)
    for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) out[i * size + k] = get(at + i * stride + k * bytes)
    return out
  }
  const triangles = []
  for (const node of json.nodes ?? []) {
    if (node.mesh === undefined) continue
    for (const p of json.meshes[node.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) continue
      const pos = read(p.attributes.POSITION)
      const index = p.indices === undefined ? pos.map((_, i) => i).slice(0, pos.length / 3) : read(p.indices)
      for (let i = 0; i + 2 < index.length; i += 3) {
        const t = []
        for (let k = 0; k < 3; k++) t.push(pos[index[i + k] * 3], pos[index[i + k] * 3 + 1], pos[index[i + k] * 3 + 2])
        triangles.push(t)
      }
    }
  }
  return triangles
}

// --- Shapes seen from above, as samples ----------------------------------------------------

const inRing = (x, y, ring) => {
  let odd = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd
  }
  return odd
}
/** Whether a point is inside polygons ([outer, ...holes] each). */
export const inPolygons = (x, y, polygons) => polygons.some(([outer, ...holes]) => inRing(x, y, outer) && !holes.some((h) => inRing(x, y, h)))

export const ringAreaM2 = (ring) => Math.abs(ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + p[0] * q[1] - q[0] * p[1] }, 0) / 2)
export const areaOf = (polygons) => polygons.reduce((sum, [outer, ...holes]) => sum + ringAreaM2(outer) - holes.reduce((s, h) => s + ringAreaM2(h), 0), 0)

/** A cell as one number: its column and row, each within 32,767 of zero. */
const cellKey = (i, j) => (i + 32768) * 65536 + (j + 32768)

/** The model from above: for each cell of `cell` metres that a triangle higher than `lowM` covers,
 *  its middle (east, north) and the highest point over it. `standing`: only triangles that
 *  reach the ground (a bridge's piers, not its deck). */
export function plan(triangles, cell, { lowM = 2.5, standing = false } = {}) {
  const heights = new Map()
  for (const t of triangles) {
    const low = Math.min(t[1], t[4], t[7]), high = Math.max(t[1], t[4], t[7])
    if (standing ? !(low < 3 && high > 6) : high <= lowM) continue
    const p = [[t[0] / cell, -t[2] / cell], [t[3] / cell, -t[5] / cell], [t[6] / cell, -t[8] / cell]]
    const top = Math.floor(Math.min(p[0][1], p[1][1], p[2][1])), bottom = Math.ceil(Math.max(p[0][1], p[1][1], p[2][1]))
    const put = (x, y) => { const k = cellKey(x, y); if ((heights.get(k) ?? -1) < high) heights.set(k, high) }
    // Its corners and edges too: a wall seen from above is a line, which no cell middle is inside of.
    for (let e = 0; e < 3; e++) {
      const [a, b] = [p[e], p[(e + 1) % 3]], steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2) || 1
      for (let s = 0; s <= steps; s++) put(Math.floor(a[0] + ((b[0] - a[0]) * s) / steps), Math.floor(a[1] + ((b[1] - a[1]) * s) / steps))
    }
    for (let y = top; y <= bottom; y++) {
      const c = y + 0.5, xs = []
      for (let e = 0; e < 3; e++) {
        const [a, b] = [p[e], p[(e + 1) % 3]]
        if ((a[1] > c) !== (b[1] > c)) xs.push(a[0] + ((c - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
      }
      if (xs.length === 2) for (let x = Math.ceil(Math.min(...xs) - 0.5); x + 0.5 <= Math.max(...xs); x++) put(x, y)
    }
  }
  return [...heights].map(([k, h]) => [(Math.floor(k / 65536) - 32768 + 0.5) * cell, ((k % 65536) - 32768 + 0.5) * cell, h])
}

/** A set of cells to look points up in. */
function gridOf(points, cell) {
  const cells = new Map()
  for (const [x, y, h] of points) cells.set(cellKey(Math.floor(x / cell), Math.floor(y / cell)), h ?? 1)
  return { size: cells.size, at: (x, y) => cells.get(cellKey(Math.floor(x / cell), Math.floor(y / cell))) }
}

/** The middles of the cells of `cell` metres inside polygons (metres). */
export function samplesInside(polygons, cell) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [outer] of polygons) for (const [x, y] of outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
  const out = []
  for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++) for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j++) {
    const x = (i + 0.5) * cell, y = (j + 0.5) * cell
    if (inPolygons(x, y, polygons)) out.push([x, y])
  }
  return out
}

const middle = (points) => { let x = 0, y = 0; for (const p of points) { x += p[0]; y += p[1] } return [x / points.length, y / points.length] }

/** How alike two shapes are, 0 to 1 (area in both over area in either), the model's samples turned
 *  to `heading` and moved by `shift` over the outline's cells. */
function overlap(model, grid, heading, shift) {
  const c = Math.cos(heading * RAD), s = Math.sin(heading * RAD)
  let both = 0
  for (const [x, y] of model) if (grid.at(x * c + y * s + shift[0], -x * s + y * c + shift[1]) !== undefined) both++
  return both / (model.length + grid.size - both)
}

/** How far the refinement may turn from where it starts, in degrees. */
const REFINE_WITHIN = 3

/** The best heading and place of a model's plan over an outline.
 *
 *  `model` are the samples of plan() and `outline` polygons in metres, both on cells of `cell`
 *  metres. Every degree is tried with the two shapes' middles one over the other, then every
 *  quarter of a degree around the best ones, each moved to its best place (a quarter of a cell).
 *  Returns the heading, where the model's origin goes (metres, in the outline's frame), the
 *  likeness there, and `others`: the best likeness found a quarter, a half and three quarters of
 *  a turn away, which says how sure the heading is (a square is as good four ways). */
export function fitPlan(model, outline, cell) {
  const inside = samplesInside(outline, cell), grid = gridOf(inside, cell)
  if (!model.length || !grid.size) return null
  const [mx, my] = middle(model), target = middle(inside)
  const shiftFor = (heading) => { const [x, y] = turned([mx, my], heading); return [target[0] - x, target[1] - y] }
  // The best place at one heading: from the middles one over the other, moved while it gets better.
  const settle = (heading) => {
    let best = { heading, shift: shiftFor(heading), likeness: 0 }
    best.likeness = overlap(model, grid, heading, best.shift)
    for (let step = 2; step >= 0.25; step /= 2) {
      for (let moved = true; moved; ) {
        moved = false
        for (const [dx, dy] of [[step * cell, 0], [-step * cell, 0], [0, step * cell], [0, -step * cell]]) {
          const shift = [best.shift[0] + dx, best.shift[1] + dy], likeness = overlap(model, grid, heading, shift)
          if (likeness > best.likeness + 1e-9) { best = { heading, shift, likeness }; moved = true }
        }
      }
    }
    return best
  }
  // Every quarter of a degree around a start, each at its best place: the samples are on a grid,
  // so the likeness is not smooth enough to climb in heading.
  const refine = (start) => {
    let best = null
    for (let heading = start - REFINE_WITHIN; heading <= start + REFINE_WITHIN; heading += 0.25) {
      const here = settle(heading)
      if (!best || here.likeness > best.likeness) best = here
    }
    return best
  }
  const coarse = Array.from({ length: 360 }, (_, heading) => ({ heading, likeness: overlap(model, grid, heading, shiftFor(heading)) }))
  const peak = (around, within) => {
    const near = coarse.filter((c) => Math.abs(turnBetween(around, c.heading)) <= within).sort((a, b) => b.likeness - a.likeness)
    return refine(near[0].heading)
  }
  const first = [...coarse].sort((a, b) => b.likeness - a.likeness)[0]
  const best = peak(first.heading, 3)
  const others = [90, 180, 270].map((turn) => { const p = peak(best.heading + turn, 20); return { turn, heading: ((p.heading % 360) + 360) % 360, origin: p.shift, likeness: p.likeness } })
  return { heading: ((best.heading % 360) + 360) % 360, origin: best.shift, likeness: best.likeness, others }
}

/** How much a model looks the same turned by `turn` degrees about its plan's middle: the share
 *  of its plan that falls on itself, and the mean difference of height there over its height. */
export function sameTurned(model, cell, turn) {
  const grid = gridOf(model, cell), [mx, my] = middle(model)
  const top = Math.max(...model.map((p) => p[2]))
  let both = 0, apart = 0
  for (const [x, y, h] of model) {
    const [tx, ty] = turned([x - mx, y - my], turn)
    const other = grid.at(tx + mx, ty + my)
    if (other === undefined) continue
    both++
    apart += Math.abs(other - h)
  }
  return { plan: both / (2 * model.length - both), height: both ? apart / both / top : 1 }
}

// --- OpenStreetMap elements ----------------------------------------------------------------

const same = (a, b) => a.lon === b.lon && a.lat === b.lat
/** Open ways joined end to end into closed rings. */
function joined(ways) {
  const rings = [], left = ways.map((w) => [...w])
  while (left.length) {
    let ring = left.pop()
    for (let grown = true; grown && !same(ring[0], ring[ring.length - 1]); ) {
      grown = false
      for (let i = 0; i < left.length; i++) {
        const w = left[i]
        if (same(w[0], ring[ring.length - 1])) ring = [...ring, ...w.slice(1)]
        else if (same(w[w.length - 1], ring[ring.length - 1])) ring = [...ring, ...[...w].reverse().slice(1)]
        else continue
        left.splice(i, 1); grown = true
        break
      }
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring)
  }
  return rings
}

/** The polygons (lng/lat, [outer, ...holes] each, rings not closed) of an Overpass element given
 *  with `out geom`: a closed way, or a relation's outer and inner members. Empty for a line or a node. */
export function polygonsOf(element) {
  const open = (ring) => ring.slice(0, -1).map((p) => [p.lon, p.lat])
  if (element.type === "way") {
    const g = element.geometry ?? []
    return g.length >= 4 && same(g[0], g[g.length - 1]) ? [[open(g)]] : []
  }
  if (element.type !== "relation") return []
  const members = (element.members ?? []).filter((m) => m.type === "way" && m.geometry)
  const outers = joined(members.filter((m) => m.role !== "inner").map((m) => m.geometry)).map(open)
  const inners = joined(members.filter((m) => m.role === "inner").map((m) => m.geometry)).map(open)
  return outers.map((outer) => [outer, ...inners.filter((h) => inRing(h[0][0], h[0][1], outer))])
}
