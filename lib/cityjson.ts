// CityJSON (and CityJSONSeq) buildings to GeoJSON roof parts, for the
// "cityjson" vector overlays (lib/cityjson-loader.ts reads the tiles, the
// map draws them with the overlays' fill-extrusion path).
//
// What it makes of a LoD2.2 building (roofer's output, 3DBAG): one polygon
// per roof surface, its outline seen from above, with `height` the height
// of that surface above the building's ground (the plane of the surface at
// its centroid, minus the lowest point of the ground surface). Extruded
// from the terrain to that height, the roof parts tile the footprint and
// stand as the building with its roof in steps: a flat roof is exact, a
// sloped face becomes a step at its mean height. No absolute height is
// used, so the vertical datum of the file (NAP, NGF-IGN69, ellipsoidal)
// does not matter and the buildings stand on whatever terrain is shown.
//
// A building without roof semantics (LoD1, an unlabelled LoD2) gives its
// upward-facing surfaces instead; an LoD0 footprint alone gives nothing.
// Where a building has parts (3DBAG's Building and BuildingPart), the parts
// carry the geometry and the building's attributes.
//
// No proj4 and no DOM: the caller passes the projection to lon/lat, so the
// tests run under Node:  node scripts/test-lib.mjs lib/cityjson.test.ts
import type { Feature, FeatureCollection, Polygon } from "geojson"

/** The part of a CityJSON document (or of one CityJSONSeq line) read here. */
export interface CityJsonDoc {
  type?: string
  version?: string
  transform?: { scale: [number, number, number]; translate: [number, number, number] }
  metadata?: { referenceSystem?: string; [k: string]: unknown }
  CityObjects?: Record<string, CityObject>
  vertices?: number[][]
}
interface CityObject {
  type: string
  attributes?: Record<string, unknown>
  geometry?: CityGeometry[]
  parents?: string[]
  children?: string[]
}
interface CityGeometry {
  type: string
  lod?: string | number
  boundaries: unknown
  semantics?: { surfaces?: { type?: string }[]; values?: unknown }
}

/** (x, y) in the file's CRS to [lon, lat]. */
export type Projector = (x: number, y: number) => [number, number]

/** The EPSG code a CityJSON referenceSystem names, its horizontal part for
 *  a compound one (7415, RD New + NAP: 28992), or null.
 *  "https://www.opengis.net/def/crs/EPSG/0/7415", "urn:ogc:def:crs:EPSG::2154". */
export function cityJsonEpsg(referenceSystem: unknown): number | null {
  if (typeof referenceSystem !== "string") return null
  const m = /EPSG(?:\/\d+(?:\.\d+)*\/|::?|:)(\d+)/i.exec(referenceSystem)
  if (!m) return null
  const code = Number(m[1])
  return COMPOUND_HORIZONTAL[code] ?? code
}

/** Compound CRSs (a projection and a vertical datum) to their horizontal part. */
const COMPOUND_HORIZONTAL: Record<number, number> = {
  7415: 28992, // Amersfoort / RD New + NAP height (3DBAG)
  5698: 2154, // RGF93 / Lambert-93 + NGF-IGN69 height
  5699: 2154, // RGF93 / Lambert-93 + NGF-IGN78 height
  9518: 4326, // WGS 84 + EGM2008 height
  4979: 4326, // WGS 84 3D
  7423: 4258, // ETRS89 + EVRF2007 height
  3903: 3067, // ETRS89 / TM35FIN + N2000 height
}

/** proj4 definitions of the CRSs the open LoD2 datasets use, so that the
 *  common cases need no lookup (anything else is asked of epsg.io). */
export const CITYJSON_PROJ_DEFS: Record<number, string> = {
  28992: "+proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +towgs84=565.4171,50.3319,465.5524,1.9342,-1.6677,9.1019,4.0725 +units=m +no_defs",
  2154: "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
  3857: "+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs",
  4326: "+proj=longlat +datum=WGS84 +no_defs",
}

/** Web Mercator metres to lon/lat, without proj4. */
export const mercatorToLonLat: Projector = (x, y) => [(x / 6378137) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * (180 / Math.PI)]

const lodNumber = (lod: unknown) => { const n = Number(lod); return Number.isFinite(n) ? n : -1 }

/** The geometry a building is drawn with: its finest level of detail. */
function finestGeometry(o: CityObject): CityGeometry | null {
  let best: CityGeometry | null = null
  for (const g of o.geometry ?? []) {
    if (g.type === "GeometryInstance") continue
    if (!best || lodNumber(g.lod) > lodNumber(best.lod)) best = g
  }
  return best
}

type Ring = number[]
interface Surface { rings: Ring[]; semantic: string | null; attrs: Record<string, unknown> | null }

/** A geometry's surfaces, whatever its nesting (MultiSurface, Solid,
 *  MultiSolid), each with its semantic type. */
function surfacesOf(g: CityGeometry): Surface[] {
  const out: Surface[] = []
  const sem = g.semantics
  const at = (values: unknown, path: number[]): { type: string | null; attrs: Record<string, unknown> | null } => {
    let v: unknown = values
    for (const i of path) { if (!Array.isArray(v)) break; v = v[i] }
    const s = typeof v === "number" ? sem?.surfaces?.[v] : undefined
    return { type: s?.type ?? null, attrs: s ? (s as Record<string, unknown>) : null }
  }
  const push = (surface: unknown, path: number[]) => {
    if (!Array.isArray(surface) || !surface.length) return
    const s = at(sem?.values, path)
    out.push({ rings: surface as Ring[], semantic: s.type, attrs: s.attrs })
  }
  const b = g.boundaries as unknown[]
  if (!Array.isArray(b)) return out
  switch (g.type) {
    case "MultiSurface": case "CompositeSurface":
      b.forEach((s, i) => push(s, [i])); break
    case "Solid":
      b.forEach((shell, i) => (shell as unknown[]).forEach((s, j) => push(s, [i, j]))); break
    case "MultiSolid": case "CompositeSolid":
      b.forEach((solid, i) => (solid as unknown[]).forEach((shell, j) => (shell as unknown[]).forEach((s, k) => push(s, [i, j, k])))); break
  }
  return out
}

/** Primitive values only (a feature property holds no object). */
function primitives(attrs: Record<string, unknown> | undefined, into: Record<string, unknown>) {
  if (!attrs) return
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean") into[k] = v
  }
}

export interface CityJsonConvertOptions {
  /** Feature properties from the building's attributes: all (default), or
   *  none (lighter: hundreds of 3DBAG attributes per roof part). */
  attributes?: "all" | "none"
}

/**
 * The roof parts of a CityJSON document as GeoJSON polygons in lon/lat.
 * `project` maps the document's (x, y), after its transform, to lon/lat.
 * A CityJSONSeq line (a CityJSONFeature) is read with the transform of its
 * first line, passed as `transform`.
 *
 * Properties of each part: `id` (the building, the parent of a part),
 * `part` (the CityObject), `lod`, `height` (metres above the building's
 * ground), `roof_z` and `ground_z` (in the file's vertical datum), `slope`
 * and `azimuth` (degrees) of the surface, and the building's attributes.
 */
export function cityJsonRoofParts(doc: CityJsonDoc, project: Projector, opts: CityJsonConvertOptions & { transform?: CityJsonDoc["transform"] } = {}): Feature<Polygon>[] {
  const objects = doc.CityObjects ?? {}
  const verts = doc.vertices ?? []
  const t = doc.transform ?? opts.transform
  const [sx, sy, sz] = t?.scale ?? [1, 1, 1]
  const [tx, ty, tz] = t?.translate ?? [0, 0, 0]
  const X = (i: number) => verts[i][0] * sx + tx
  const Y = (i: number) => verts[i][1] * sy + ty
  const Z = (i: number) => verts[i][2] * sz + tz
  // Each vertex is projected once, however many surfaces share it.
  const lonLat = new Map<number, [number, number]>()
  const ll = (i: number) => { let p = lonLat.get(i); if (!p) { p = project(X(i), Y(i)); lonLat.set(i, p) } return p }
  const out: Feature<Polygon>[] = []

  for (const [id, o] of Object.entries(objects)) {
    const g = finestGeometry(o)
    if (!g || lodNumber(g.lod) < 1) continue
    const surfaces = surfacesOf(g)
    if (!surfaces.length) continue
    const parentId = o.parents?.[0]
    const props: Record<string, unknown> = {}
    if (opts.attributes !== "none") {
      primitives(parentId ? objects[parentId]?.attributes : undefined, props)
      primitives(o.attributes, props)
    }
    // The ground: the lowest point of the ground surface, else of the whole.
    let ground = Infinity, lowest = Infinity
    for (const s of surfaces) for (const r of s.rings) for (const i of r) {
      if (!verts[i]) continue
      const z = Z(i)
      if (z < lowest) lowest = z
      if (s.semantic === "GroundSurface" && z < ground) ground = z
    }
    if (!Number.isFinite(ground)) ground = lowest
    if (!Number.isFinite(ground)) continue
    const labelled = surfaces.some((s) => s.semantic === "RoofSurface")

    surfaces.forEach((s, si) => {
      const outer = s.rings[0]
      if (!outer || outer.length < 3 || outer.some((i) => !verts[i])) return
      // Newell's normal of the outer ring, in the file's metres.
      let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0
      for (let k = 0; k < outer.length; k++) {
        const a = outer[k], b = outer[(k + 1) % outer.length]
        const ax = X(a), ay = Y(a), az = Z(a), bx = X(b), by = Y(b), bz = Z(b)
        nx += (ay - by) * (az + bz); ny += (az - bz) * (ax + bx); nz += (ax - bx) * (ay + by)
        cx += ax; cy += ay; cz += az
      }
      const len = Math.hypot(nx, ny, nz)
      if (!(len > 0)) return
      nx /= len; ny /= len; nz /= len
      const roof = labelled ? s.semantic === "RoofSurface" : (s.semantic === null || s.semantic === "RoofSurface") && nz > 0.2
      // A vertical face has no outline from above.
      if (!roof || Math.abs(nz) < 0.02) return
      cx /= outer.length; cy /= outer.length; cz /= outer.length
      // The surface's plane at the 2D centroid of its outline (the mean of
      // its corners is close enough to the centroid for a roof face).
      const roofZ = cz
      const height = roofZ - ground
      if (!(height > 0.2)) return
      const rings = s.rings.map((r) => {
        const ring = r.map(ll)
        if (ring.length) ring.push(ring[0])
        return ring
      }).filter((r) => r.length >= 4)
      if (!rings.length) return
      const slope = (Math.acos(Math.min(1, Math.abs(nz))) * 180) / Math.PI
      // Downhill direction, clockwise from north (the file's grid north).
      const azimuth = slope < 0.5 ? null : ((Math.atan2(nx * Math.sign(nz), ny * Math.sign(nz)) * 180) / Math.PI + 360) % 360
      out.push({
        type: "Feature",
        properties: {
          ...props,
          id: parentId ?? id, part: id, surface: si, lod: String(g.lod ?? ""),
          height: round2(height), roof_z: round2(roofZ), ground_z: round2(ground),
          slope: round1(slope), ...(azimuth === null ? {} : { azimuth: round1(azimuth) }),
        },
        geometry: { type: "Polygon", coordinates: rings },
      })
    })
  }
  return out
}

const round1 = (n: number) => Math.round(n * 10) / 10
const round2 = (n: number) => Math.round(n * 100) / 100

/** A CityJSON or CityJSONSeq text as documents to convert: the document
 *  itself, or the first line (the header: transform, CRS) and each feature
 *  line after it. A 3DBAG API answer ({ metadata, features }) reads as a
 *  sequence too. */
export function parseCityJsonText(text: string): { header: CityJsonDoc; docs: CityJsonDoc[] } {
  const trimmed = text.trimStart()
  // CityJSONSeq: one JSON object per line, the first a CityJSON header.
  const firstEnd = trimmed.indexOf("\n")
  if (firstEnd > 0 && /^\{[^\n]*"type"\s*:\s*"CityJSON"[^\n]*\}\s*$/.test(trimmed.slice(0, firstEnd))) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim())
    const header = JSON.parse(lines[0]) as CityJsonDoc
    if (lines.length > 1 && /"type"\s*:\s*"CityJSONFeature"/.test(lines[1])) return { header, docs: lines.slice(1).map((l) => JSON.parse(l) as CityJsonDoc) }
  }
  const json = JSON.parse(text) as CityJsonDoc & { features?: CityJsonDoc[] }
  if (json.type === "CityJSON") return { header: json, docs: [json] }
  if (json.type === "CityJSONFeature") return { header: {}, docs: [json] }
  if (Array.isArray(json.features) && json.metadata && typeof json.metadata === "object" && (json.metadata as CityJsonDoc).type === "CityJSON") {
    return { header: json.metadata as CityJsonDoc, docs: json.features }
  }
  throw new Error("Not CityJSON: neither a CityJSON document, a CityJSONSeq nor a CityJSONFeature.")
}

/** The EPSG code of a parsed text: its header's referenceSystem, else `fallback`. */
export function cityJsonCrs(header: CityJsonDoc, fallback?: number): number | null {
  return cityJsonEpsg(header.metadata?.referenceSystem) ?? fallback ?? null
}

/** All roof parts of a parsed text as one FeatureCollection. */
export function cityJsonToGeoJSON(parsed: { header: CityJsonDoc; docs: CityJsonDoc[] }, project: Projector, opts: CityJsonConvertOptions = {}): FeatureCollection<Polygon> {
  const features: Feature<Polygon>[] = []
  for (const d of parsed.docs) for (const f of cityJsonRoofParts(d, project, { ...opts, transform: d.transform ?? parsed.header.transform })) features.push(f)
  return { type: "FeatureCollection", features }
}

// ── Tiles over the view ─────────────────────────────────────────────────────

/** The XYZ tiles at `z` over a lon/lat box, nearest the center first, at
 *  most `max` of them (a pitched view's box reaches the horizon). */
export function tilesOver(bounds: [number, number, number, number], center: [number, number], z: number, max: number): [number, number, number][] {
  const n = 2 ** z
  const tx = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)))
  const ty = (lat: number) => {
    const r = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
    return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)))
  }
  const [w, s, e, nn] = bounds
  const x0 = tx(w), x1 = tx(e), y0 = ty(nn), y1 = ty(s)
  const cx = ((center[0] + 180) / 360) * n
  const cr = (center[1] * Math.PI) / 180
  const cy = ((1 - Math.log(Math.tan(cr) + 1 / Math.cos(cr)) / Math.PI) / 2) * n
  const out: [number, number, number, number][] = []
  // A box wider than the world (or crossing the antimeridian) is not walked.
  if (x1 - x0 > 4 * max || y1 - y0 > 4 * max) {
    const fx = Math.floor(cx), fy = Math.floor(cy), r = Math.ceil(Math.sqrt(max))
    for (let x = fx - r; x <= fx + r; x++) for (let y = fy - r; y <= fy + r; y++) if (x >= 0 && y >= 0 && x < n && y < n) out.push([z, x, y, (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2])
  } else {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([z, x, y, (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2])
  }
  return out.sort((a, b) => a[3] - b[3]).slice(0, max).map(([tz, x, y]) => [tz, x, y])
}

/** One tile of a tile index (3DBAG's tile_index.fgb): its box in the index's
 *  CRS and the address of its CityJSON. */
export interface CityJsonIndexTile { bbox: [number, number, number, number]; url: string }

/** The index tiles a box (in the index's CRS) touches, nearest `center`
 *  first, at most `max`. */
export function indexTilesOver(tiles: readonly CityJsonIndexTile[], box: [number, number, number, number], center: [number, number], max: number): CityJsonIndexTile[] {
  const [w, s, e, n] = box
  return tiles
    .filter((t) => t.bbox[0] <= e && t.bbox[2] >= w && t.bbox[1] <= n && t.bbox[3] >= s)
    .map((t) => ({ t, d: ((t.bbox[0] + t.bbox[2]) / 2 - center[0]) ** 2 + ((t.bbox[1] + t.bbox[3]) / 2 - center[1]) ** 2 }))
    .sort((a, b) => a.d - b.d)
    .slice(0, max)
    .map((x) => x.t)
}

/** How a "cityjson" entry's address is read: a {z}/{x}/{y} tile template,
 *  a FlatGeobuf tile index (one CityJSON per tile), or one file. */
export function cityJsonAddressKind(url: string): "template" | "index" | "file" {
  if (/\{z\}/.test(url)) return "template"
  if (/\.fgb($|[?#])/i.test(url)) return "index"
  return "file"
}
