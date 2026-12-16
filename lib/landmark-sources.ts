// The Landmarks' 3D models, from several open catalogs merged in one. The maplibre-landmarks
// library reads one catalog in the Open Landmarks format: a catalogue, then one small file of
// models per zoom 12 tile. Two LandmarksLayers would both wrap the paint of the same walls, so
// there is one layer, given a `fetch` (landmarksFetch) that answers an address of its own with
// the merged catalogue and merged tiles, and lets the models through to their own servers:
//
//   - Open Landmarks (open-landmarks.benmaps.fr): CC BY 4.0, its "preview" channel (every
//     model; the "latest" one holds only the approved third). Gives its own outlines.
//   - Barrelman Landmarks (landmarks.barrelman.dev): CC0, the same format as Open Landmarks,
//     read live; its outlines are in lib/landmark-index.json.
//   - Codriver (3d-assets.codriver.io): CC BY 4.0. Its list is in lib/landmark-index.json,
//     with outlines drawn from the models.
//
// An outline (replacementFootprint) is what tells the library which buildings to hide: those
// whose center, or 40 % of whose area, is inside. Without one it hides the whole rectangle
// around the model, neighbors included. The index is built by scripts/build-landmark-index.mjs.
//
// The same building in two catalogs is drawn once: see mergeLandmarks.
//
//   node scripts/test-lib.mjs lib/landmark-sources.test.ts   (offline)

export type LandmarkSourceId = "open" | "codriver" | "barrelman"

export interface LandmarkSource { id: LandmarkSourceId; name: string; url: string; licence: string; licenceUrl: string; about: string }

/** The catalogs, the preferred one first: it wins a building that two have. Open Landmarks is
 *  the only one with reviewed models. Barrelman before Codriver: side by side on six places (2026-12-16) its models looked
 *  better or as good nearly everywhere (the Colosseum's arches, the spires of Cologne, the colors of
 *  Tower Bridge; Codriver's Shard is the better one), they are lighter (2,300 triangles at the
 *  median against 6,000 far and 18,500 near), and their outlines are the very buildings replaced. */
export const LANDMARK_SOURCES: readonly LandmarkSource[] = [
  { id: "open", name: "Open Landmarks", url: "https://open-landmarks.benmaps.fr/", licence: "CC BY 4.0", licenceUrl: "https://open-landmarks.benmaps.fr/licenses/", about: "88 models, mostly Paris, then San Francisco and London" },
  { id: "barrelman", name: "Barrelman Landmarks", url: "https://landmarks.barrelman.dev/", licence: "CC0", licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/", about: "over 3,100 models, three quarters of them in North America" },
  { id: "codriver", name: "Codriver", url: "https://3d-assets.codriver.io/", licence: "CC BY 4.0", licenceUrl: "https://creativecommons.org/licenses/by/4.0/", about: "675 landmarks and bridges in 217 cities" },
]
export const LANDMARK_SOURCE_IDS = ["open", "barrelman", "codriver"] as const satisfies readonly LandmarkSourceId[]

type LngLat = [number, number]
type Bounds = [number, number, number, number]
type Polygons = number[][][][]
interface LodRef { url: string; bytes: number; gzip?: { url: string; bytes: number } }
/** A model as the library reads it, its id prefixed with its source ("codriver:the-shard"). */
export interface LandmarkAsset {
  id: string
  source: LandmarkSourceId
  revision: string
  name?: string
  anchor: LngLat
  bounds: Bounds
  minZoom: number
  detailZoom: number
  lods: { low: LodRef; detail?: LodRef }
  replacementFootprint: { type: "MultiPolygon"; coordinates: Polygons }
  attribution: string
}

const M_PER_DEG = (2 * Math.PI * 6378137) / 360
const distanceM = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]) * M_PER_DEG
const diagonalM = (b: Bounds) => distanceM([b[0], b[1]], [b[2], b[3]])

/** No building to hide: a point, not null, which the library reads as "the whole rectangle". */
const nothingAt = (p: LngLat): Polygons => [[[p, p, p, p]]]
const isNothing = (polygons: Polygons) => polygons.every(([outer]) => outer.every((p) => p[0] === outer[0][0] && p[1] === outer[0][1]))

// --- One building, one model ---------------------------------------------------------------

const inRing = (x: number, y: number, ring: number[][]) => {
  let odd = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd
  }
  return odd
}
const inPolygons = (x: number, y: number, polygons: Polygons) => polygons.some(([outer, ...holes]) => inRing(x, y, outer) && !holes.some((h) => inRing(x, y, h)))

function boxOf(polygons: Polygons): Bounds {
  const b: Bounds = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [outer] of polygons) for (const [x, y] of outer) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y) }
  return b
}

/** Share of `a`'s outline inside `b`'s, 0 to 1, sampled on a grid: enough to tell one building from its neighbor. */
export function shareInside(a: Polygons, b: Polygons): number {
  if (isNothing(a) || isNothing(b)) return 0
  const [w, s, e, n] = boxOf(a), bb = boxOf(b)
  if (w > bb[2] || e < bb[0] || s > bb[3] || n < bb[1]) return 0
  const N = 32
  let all = 0, both = 0
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = w + ((i + 0.5) / N) * (e - w), y = s + ((j + 0.5) / N) * (n - s)
    if (!inPolygons(x, y, a)) continue
    all++
    if (inPolygons(x, y, b)) both++
  }
  return all ? both / all : 0
}

/** Over this share of the smaller outline, two models stand for the same place. */
const SAME_PLACE = 0.3
/** Under this share, a new model is mostly something else than the smaller ones it contains. */
const MOSTLY_NEW = 0.25

const plainName = (name = "") => name.normalize("NFD").replace(/[^a-z0-9]/gi, "").toLowerCase()

/** Two models of different catalogs on the same building. Their outlines overlap; or, for what
 *  hides no building (a bridge, a statue), they stand at the same point, are of about one size
 *  at about one place, or have the same name close by. */
export function samePlace(a: LandmarkAsset, b: LandmarkAsset): boolean {
  const [pa, pb] = [a.replacementFootprint.coordinates, b.replacementFootprint.coordinates]
  if (Math.max(shareInside(pa, pb), shareInside(pb, pa)) >= SAME_PLACE) return true
  const apart = distanceM(a.anchor, b.anchor)
  if (apart <= 5 || (apart <= 250 && plainName(a.name) !== "" && plainName(a.name) === plainName(b.name))) return true
  const [da, db] = [diagonalM(a.bounds), diagonalM(b.bounds)]
  const [small, large] = da < db ? [da, db] : [db, da]
  return small >= 0.4 * large && apart <= Math.min(150, Math.max(15, 0.1 * small))
}

/** The models to draw out of several catalogs: a place is drawn once, from the catalog that
 *  comes first in `order`. Except when that model is a small part of the other one (the White
 *  Tower in a model of the whole Tower of London): the whole one then takes its place. Models of
 *  one catalog never push each other out. */
export function mergeLandmarks(assets: readonly LandmarkAsset[], order: readonly LandmarkSourceId[] = LANDMARK_SOURCE_IDS): LandmarkAsset[] {
  const rank = new Map(order.map((id, i) => [id, i]))
  const sorted = [...assets].sort((a, b) => (rank.get(a.source) ?? 99) - (rank.get(b.source) ?? 99) || (a.id < b.id ? -1 : 1))
  let kept: LandmarkAsset[] = []
  for (const a of sorted) {
    const rivals = kept.filter((k) => k.source !== a.source && distanceM(a.anchor, k.anchor) < 3000 && samePlace(a, k))
    if (!rivals.length) { kept.push(a); continue }
    const own = a.replacementFootprint.coordinates
    const covered = rivals.reduce((sum, k) => sum + shareInside(own, k.replacementFootprint.coordinates), 0)
    const contained = rivals.every((k) => shareInside(k.replacementFootprint.coordinates, own) >= SAME_PLACE && diagonalM(k.bounds) < 0.6 * diagonalM(a.bounds))
    if (contained && covered < MOSTLY_NEW) kept = [...kept.filter((k) => !rivals.includes(k)), a]
  }
  return kept
}

// --- Outlines ------------------------------------------------------------------------------

const STEPS = 2e5 // the same in scripts/build-landmark-index.mjs

/** The polygons of an index entry: polylines in Google's encoding, a string per polygon, its rings separated by a space. */
export function decodeOutline(encoded: readonly string[]): Polygons {
  return encoded.map((polygon) => polygon.split(" ").map((text) => {
    const ring: number[][] = []
    let i = 0, x = 0, y = 0
    const next = () => {
      let shift = 0, value = 0, c: number
      do { c = text.charCodeAt(i++) - 63; value |= (c & 0x1f) << shift; shift += 5 } while (c >= 0x20)
      return value & 1 ? ~(value >> 1) : value >> 1
    }
    while (i < text.length) { y += next(); x += next(); ring.push([x / STEPS, y / STEPS]) }
    ring.push(ring[0])
    return ring
  }))
}

interface LandmarkIndex {
  built: string
  barrelman: { release: string; count: number; outlines: Record<string, string[]> }
  codriver: { count: number; models: { id: string; name: string; folder: string; anchor: LngLat; bounds: Bounds; height: number; bytes: [number, number]; outline: string[] }[] }
}
let indexPromise: Promise<LandmarkIndex> | null = null
/** Fetched once, when a source that needs it is first on (about 320 KB compressed). */
const loadIndex = () => (indexPromise ??= import("./landmark-index.json").then((m) => m.default as unknown as LandmarkIndex, (err) => { indexPromise = null; throw err }))

// --- The catalogs --------------------------------------------------------------------------

const CELL_ZOOM = 12
export function cellOf([lng, lat]: LngLat, zoom = CELL_ZOOM): string {
  const n = 2 ** zoom, r = (lat * Math.PI) / 180
  return `${Math.floor(((lng + 180) / 360) * n)}/${Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)}`
}

interface Catalog { release: string; maxHeightM: number; occupied: Set<string>; cell: (key: string) => Promise<LandmarkAsset[]> }

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

type RawAsset = { id: string; revision: string; name?: string; anchor: LngLat; bounds?: Bounds; minZoom?: number; detailZoom?: number; lods: { low: LodRef; detail?: LodRef }; osm?: unknown; attribution?: string; replacementFootprint?: { type: string; coordinates: unknown } | null }

const absolute = (base: string, lod: LodRef): LodRef => ({
  url: new URL(lod.url, base).href, bytes: lod.bytes,
  ...(lod.gzip ? { gzip: { url: new URL(lod.gzip.url, base).href, bytes: lod.gzip.bytes } } : {}),
})

/** A Barrelman model newer than the index: no outline yet, so the middle of its rectangle. */
function middleOf([w, s, e, n]: Bounds): Polygons {
  const [dx, dy] = [(e - w) * 0.15, (n - s) * 0.15]
  return [[[[w + dx, s + dy], [e - dx, s + dy], [e - dx, n - dy], [w + dx, n - dy], [w + dx, s + dy]]]]
}

/** An asset of a server in the Open Landmarks format, with the outline found for it. */
function assetOf(source: "open" | "barrelman", base: string, raw: RawAsset, outlines: Record<string, string[]> | null): LandmarkAsset {
  const bounds = raw.bounds ?? [raw.anchor[0], raw.anchor[1], raw.anchor[0], raw.anchor[1]]
  const own = raw.replacementFootprint
  const polygons: Polygons =
    own?.type === "Polygon" ? [own.coordinates as number[][][]]
    : own?.type === "MultiPolygon" ? own.coordinates as Polygons
    : outlines?.[raw.id] ? decodeOutline(outlines[raw.id])
    // Barrelman names the OpenStreetMap element a model replaces; a statue has none.
    : raw.osm ? middleOf(bounds)
    : nothingAt(raw.anchor)
  return {
    id: `${source}:${raw.id}`, source, revision: raw.revision, name: raw.name, anchor: raw.anchor, bounds,
    minZoom: raw.minZoom ?? 15,
    // One level of detail only: never ask for the finer one, the same file again.
    detailZoom: raw.lods.detail ? raw.detailZoom ?? 17 : 99,
    lods: { low: absolute(base, raw.lods.low), ...(raw.lods.detail ? { detail: absolute(base, raw.lods.detail) } : {}) },
    replacementFootprint: { type: "MultiPolygon", coordinates: polygons },
    attribution: raw.attribution ?? "",
  }
}

async function remoteCatalog(source: "open" | "barrelman", base: string, channel: string): Promise<Catalog> {
  const [pointer, index] = await Promise.all([
    getJson(`${base}/api/v1/${channel}.json`) as Promise<{ catalogue: string }>,
    source === "barrelman" ? loadIndex() : null,
  ])
  const raw = await getJson(new URL(pointer.catalogue, base).href) as { release: string; maxHeightM?: number; index: { zoom: number; template: string; occupied: string[] } }
  if (raw.index.zoom !== CELL_ZOOM) throw new Error(`${source}: index at zoom ${raw.index.zoom}`)
  const occupied = new Set(raw.index.occupied)
  return {
    release: raw.release, maxHeightM: raw.maxHeightM ?? 0, occupied,
    cell: async (key) => {
      if (!occupied.has(key)) return []
      const [x, y] = key.split("/")
      const body = await getJson(new URL(raw.index.template.replace("{x}", x).replace("{y}", y), base).href) as { assets?: RawAsset[] }
      return (body.assets ?? []).map((a) => assetOf(source, base, a, index?.barrelman.outlines ?? null))
    },
  }
}

async function codriverCatalog(): Promise<Catalog> {
  const { built, codriver: { models } } = await loadIndex()
  const cells = new Map<string, LandmarkAsset[]>()
  let maxHeightM = 0
  for (const m of models) {
    maxHeightM = Math.max(maxHeightM, m.height)
    const url = (lod: string) => `https://3d-assets.codriver.io/models/${m.folder}/${m.id}-${lod}.glb`
    const key = cellOf(m.anchor)
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key)!.push({
      id: `codriver:${m.id}`, source: "codriver", revision: built, name: m.name, anchor: m.anchor, bounds: m.bounds, minZoom: 15, detailZoom: 17,
      lods: { low: { url: url("far"), bytes: m.bytes[0] }, detail: { url: url("near"), bytes: m.bytes[1] } },
      replacementFootprint: { type: "MultiPolygon", coordinates: m.outline.length ? decodeOutline(m.outline) : nothingAt(m.anchor) },
      attribution: "",
    })
  }
  return { release: built, maxHeightM, occupied: new Set(cells.keys()), cell: async (key) => cells.get(key) ?? [] }
}

const CATALOGS: Record<LandmarkSourceId, () => Promise<Catalog>> = {
  open: () => remoteCatalog("open", "https://open-landmarks.benmaps.fr", "preview"),
  codriver: codriverCatalog,
  barrelman: () => remoteCatalog("barrelman", "https://landmarks.barrelman.dev", "latest"),
}
// Read once for every view and every choice of sources; a failure is asked again next time.
const opened = new Map<LandmarkSourceId, Promise<Catalog>>()
function catalogOf(id: LandmarkSourceId): Promise<Catalog> {
  let p = opened.get(id)
  if (!p) {
    const cells = new Map<string, Promise<LandmarkAsset[]>>()
    p = CATALOGS[id]().then((c) => ({
      ...c,
      cell: (key) => {
        let job = cells.get(key)
        if (!job) { cells.set(key, (job = c.cell(key))); job.catch(() => cells.delete(key)) }
        return job
      },
    }))
    opened.set(id, p)
    p.catch(() => opened.delete(id))
  }
  return p
}

// --- The merged catalog the library reads --------------------------------------------------

const MERGED = "https://landmarks.terrain-viewer.invalid"
/** The `catalogueUrl` to give the library with landmarksFetch: no server has it. */
export const MERGED_CATALOGUE_URL = `${MERGED}/catalogue.json`
/** The library looks for models past the view's edge by the height of the tallest, more as the map
 *  is tilted: a tower whose foot is out of view. The Burj Khalifa's 828 m made it load 40 models over
 *  one Paris square, 1.6 km around; Open Landmarks' own maximum (the Eiffel Tower) is enough. */
const MAX_HEIGHT_M = 330
/** Nearer than this to a tile's edge, a model may have its double in the next tile. */
const EDGE_M = 400

/** The tiles around `key` that a model of it is near to. */
export function neighborsNear(key: string, anchors: readonly LngLat[]): string[] {
  const out = new Set<string>()
  for (const [lng, lat] of anchors) {
    const dLat = EDGE_M / M_PER_DEG, dLng = dLat / Math.cos((lat * Math.PI) / 180)
    for (const dx of [-dLng, 0, dLng]) for (const dy of [-dLat, 0, dLat]) out.add(cellOf([lng + dx, lat + dy]))
  }
  out.delete(key)
  return [...out]
}

/** A `fetch` for the library: the merged catalogue of `sources`, its tiles, and every other address as it is. */
export function landmarksFetch(sources: readonly LandmarkSourceId[], onError: (err: unknown, source: LandmarkSourceId) => void = () => {}): typeof fetch {
  const ids = LANDMARK_SOURCE_IDS.filter((id) => sources.includes(id))
  // A server that does not answer leaves the others.
  const all = () => Promise.all(ids.map((id) => catalogOf(id).catch((err) => { onError(err, id); return null }))).then((list) => list.flatMap((c, i) => (c ? [{ id: ids[i], ...c }] : [])))
  let catalogs: ReturnType<typeof all> | null = null
  const cellOfAll = async (key: string) => (await Promise.all((await (catalogs ??= all())).map((c) => c.cell(key).catch((err) => { onError(err, c.id); return [] })))).flat()
  const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(MERGED)) return fetch(input, init)
    if (url === MERGED_CATALOGUE_URL) {
      const list = await (catalogs = all())
      if (!list.length) { catalogs = null; throw new Error("no landmark catalog answered") }
      return answer({
        release: list.map((c) => c.release).join("+"), maxHeightM: Math.min(MAX_HEIGHT_M, Math.max(...list.map((c) => c.maxHeightM))), attribution: "",
        index: { zoom: CELL_ZOOM, template: `${MERGED}/cell/{x}/{y}`, occupied: [...new Set(list.flatMap((c) => [...c.occupied]))] },
      })
    }
    const key = url.slice(`${MERGED}/cell/`.length)
    const own = await cellOfAll(key)
    // One source only: nothing to compare.
    if (ids.length < 2) return answer({ assets: own })
    const around = (await Promise.all(neighborsNear(key, own.map((a) => a.anchor)).map(cellOfAll))).flat()
    const here = new Set(own.map((a) => a.id))
    return answer({ assets: mergeLandmarks([...own, ...around]).filter((a) => here.has(a.id)) })
  }
}

// --- Credits -------------------------------------------------------------------------------

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
const link = (url: string, text: string) => `<a href="${url}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`

/** The source of a model id ("codriver:the-shard"). */
export const landmarkSourceOf = (modelId: string) => LANDMARK_SOURCES.find((s) => modelId.startsWith(`${s.id}:`))

/** The credit line (HTML) of the models on the map: their catalogs only, what a model states
 *  beyond its catalog's own credit, and OpenStreetMap, where every position comes from. */
export function landmarksCredit(models: readonly { id: string; attribution?: string }[]): string {
  if (!models.length) return ""
  const parts = LANDMARK_SOURCES.filter((s) => models.some((m) => m.id.startsWith(`${s.id}:`))).map((s) => `${link(s.url, s.name)} (${link(s.licenceUrl, s.licence)})`)
  const extra = new Set(models.flatMap((m) => (m.attribution ?? "").split("; ")).map((t) => t.replace(/\. Contains © OpenStreetMap contributors.*$/, "").trim()).filter((t) => t && !/^(undefined$|Open Landmarks$|factual)/.test(t) && !/^contains © OpenStreetMap/i.test(t)))
  return [...parts, ...[...extra].map(escapeHtml), `${link("https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors")} (ODbL)`].join(", ")
}
