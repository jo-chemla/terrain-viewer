// The Landmarks' 3D models, from five open catalogs merged in one. The maplibre-landmarks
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
//   - OpenCities (opencities.dev): its places are ODbL 1.0, each model under a licence of its
//     own (MIT, CC BY 4.0, ODbL). Its models are in a format of its own, so they are converted
//     by scripts/build-landmarks-opencities.mjs and served from this site: a list
//     (landmarks/opencities.json) and one file of every model (landmarks/opencities.bin, read a
//     slice at a time). Neither is in the repository; without them the catalog is empty. The
//     full desktop app carries both and reads them from a port of its own; the light one reads
//     them from the website.
//   - EveryLandmark (github.com/AlbertAZ1992/every-landmark): each model MIT. "Unplaced
//     studies": no position and no heading. scripts/build-landmarks-everylandmark.mjs places
//     the ones its catalog file clears for download (Wikidata's point, OpenStreetMap's outline,
//     the heading that fits it) and writes them to lib/landmark-index.json, each with the date
//     its rights review lapses: past that date the model is not drawn. The files are read
//     from jsDelivr at a pinned commit (from GitHub's raw host when jsDelivr refuses), checked
//     against the SHA-256 the catalog states, and turned to their heading here
//     (lib/glb-turn.ts), since the library has none.
//
// An outline (replacementFootprint) is what tells the library which buildings to hide: those
// whose center, or 40 % of whose area, is inside. Without one it hides the whole rectangle
// around the model, neighbors included. The index is built by scripts/build-landmark-index.mjs.
//
// The same building in two catalogs is drawn once: see mergeLandmarks. Which one is settled from
// the lists, before any model is fetched, and never again while the layer is there: see landmarksFetch.
//
//   node scripts/test-lib.mjs lib/landmark-sources.test.ts   (offline)

import { turnGlb } from "./glb-turn"
import { isDesktop, ONLINE_SITE } from "./online-asset-fallback"

export type LandmarkSourceId = "open" | "codriver" | "barrelman" | "opencities" | "everylandmark"

export interface LandmarkSource { id: LandmarkSourceId; name: string; url: string; licence: string; licenceUrl: string; about: string; /** What a person finds at `url`. */ page: string; /** Who the credit line names, when not the catalog itself. */ credit?: string }

/** The catalogs, the preferred one first: it wins a building that two have. Open Landmarks is
 *  the only one with reviewed models. Barrelman before Codriver: side by side on six places (2026-12-16) its models looked
 *  better or as good nearly everywhere (the Colosseum's arches, the spires of Cologne, the colors of
 *  Tower Bridge; Codriver's Shard is the better one), they are lighter (2,300 triangles at the
 *  median against 6,000 far and 18,500 near), and their outlines are the very buildings replaced.
 *  OpenCities third (five places side by side, 2026-12-26): hand-made and the finest up close on
 *  St Paul's and the Elizabeth Tower, behind Barrelman on the Colosseum and Tokyo Tower, ahead of
 *  Codriver on the Colosseum and St Paul's and level on the Gherkin. Not above Barrelman: a detailed
 *  model is 136 KB at the median against 30, and it is a copy of one day where the two above are
 *  read live. 95 of its 167 models are drawn when all four are on.
 *  EveryLandmark last (four places side by side, 2026-12-31: the Eiffel Tower, Tower Bridge, Hagia
 *  Sophia, the Statue of Liberty): its models are studies in flat colors, simpler than Barrelman's
 *  and Codriver's on the Eiffel Tower and Tower Bridge and level with Barrelman's on Hagia Sophia and the
 *  statue, and it is the one catalog whose positions and headings are ours (fitted to OpenStreetMap's
 *  outline by scripts/build-landmarks-everylandmark.mjs), not its authors'. So it only fills what the
 *  others lack: 25 of its 70 models are drawn when all five are on (release v1.3.0, 2027-01-01:
 *  pagodas of China and Japan, the Forbidden City's gates and halls, the Potala, the Bayon,
 *  Samarkand, Bukhara, Humayun's Tomb, the Holstentor, Ulm Minster, St Basil's, Cape Hatteras,
 *  the Castillo de San Marcos). */
export const LANDMARK_SOURCES: readonly LandmarkSource[] = [
  { id: "open", name: "Open Landmarks", url: "https://open-landmarks.benmaps.fr/", licence: "CC BY 4.0", licenceUrl: "https://open-landmarks.benmaps.fr/licenses/", about: "88 models, mostly Paris, then San Francisco and London", page: "Gallery of the models" },
  { id: "barrelman", name: "Barrelman Landmarks", url: "https://landmarks.barrelman.dev/", licence: "CC0", licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/", about: "over 3,700 models, two thirds of them in North America", page: "Map and viewer of the models" },
  { id: "opencities", name: "OpenCities", url: "https://opencities.dev/", licence: "ODbL 1.0", licenceUrl: "https://github.com/william-wei-zhu/opencities/blob/main/DATA-LICENSE.md", about: "167 hand-made models in 19 places: Warsaw, London, Tokyo, Prague, Düsseldorf, Baghdad", page: "The cities, to walk through" },
  { id: "codriver", name: "Codriver", url: "https://3d-assets.codriver.io/", licence: "CC BY 4.0", licenceUrl: "https://creativecommons.org/licenses/by/4.0/", about: "675 landmarks and bridges in 217 cities", page: "Gallery of the models" },
  { id: "everylandmark", name: "EveryLandmark", credit: "EveryLandmark contributors", url: "https://everylandmark.7mlstudio.com/", licence: "MIT", licenceUrl: "https://github.com/AlbertAZ1992/every-landmark/blob/v1.3.0/LICENSE.md", about: "70 study models of monuments worldwide, placed here on OpenStreetMap's outlines", page: "Gallery of the models, with its rights ledger" },
]
export const LANDMARK_SOURCE_IDS = ["open", "barrelman", "opencities", "codriver", "everylandmark"] as const satisfies readonly LandmarkSourceId[]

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

/** `make`'s result for an object, kept as long as the object: the outlines of a tile are compared
 *  again for each tile around it (470 ms of a blocked page over central Paris before this). */
function remembered<K extends object, V>(make: (key: K) => V): (key: K) => V {
  const known = new WeakMap<K, V>()
  return (key) => {
    let value = known.get(key)
    if (value === undefined) known.set(key, (value = make(key)))
    return value
  }
}
const boxCache = remembered(boxOf)
/** The points of a 32 by 32 grid that fall inside an outline. */
const samplesOf = remembered((polygons: Polygons): LngLat[] => {
  const [w, s, e, n] = boxCache(polygons), N = 32, out: LngLat[] = []
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = w + ((i + 0.5) / N) * (e - w), y = s + ((j + 0.5) / N) * (n - s)
    if (inPolygons(x, y, polygons)) out.push([x, y])
  }
  return out
})
const sharesOf = remembered((_: Polygons) => new WeakMap<Polygons, number>())

/** Share of `a`'s outline inside `b`'s, 0 to 1, by samples: enough to tell one building from its neighbor. */
export function shareInside(a: Polygons, b: Polygons): number {
  const [w, s, e, n] = boxCache(a), bb = boxCache(b)
  if (w > bb[2] || e < bb[0] || s > bb[3] || n < bb[1] || isNothing(a) || isNothing(b)) return 0
  const known = sharesOf(a).get(b)
  if (known !== undefined) return known
  const all = samplesOf(a)
  const both = all.filter(([x, y]) => x >= bb[0] && x <= bb[2] && y >= bb[1] && y <= bb[3] && inPolygons(x, y, b)).length
  const share = all.length ? both / all.length : 0
  sharesOf(a).set(b, share)
  return share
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

interface CodriverModel { id: string; name: string; folder: string; anchor: LngLat; bounds: Bounds; height: number; bytes: [number, number]; outline: string[] }
/** A row of the index: a CodriverModel's values in that order, its folder as a place in `folders`. */
type CodriverRow = [id: string, name: string, folder: number, anchor: LngLat, bounds: Bounds, height: number, bytes: [number, number], outline: string[]]
/** An EveryLandmark model as scripts/build-landmarks-everylandmark.mjs placed it. `heading`: degrees
 *  clockwise from north. `bytes` and `sha256`: the far file, then the near one. `placedBy`: the
 *  Wikidata id and the OpenStreetMap outline the place comes from, and what settled the heading
 *  when the outline alone did not. `revision` and `expires`: the catalog's own, the day (UTC,
 *  yyyy-mm-dd) its rights review lapses; a row without a date is never drawn. */
export interface EveryLandmarkModel { id: string; name: string; anchor: LngLat; heading: number; bounds: Bounds; height: number; bytes: [number, number]; sha256: [string, string]; author: string; confidence: "high" | "medium"; placedBy: string; outline: string[]; revision: number; expires: string }
type EveryLandmarkRow = [id: string, name: string, anchor: LngLat, heading: number, bounds: Bounds, height: number, bytes: [number, number], sha256: [string, string], author: number, confidence: "high" | "medium", placedBy: string, outline: string[], revision?: number, expires?: string]
interface EveryLandmarkPart { tag: string; commit: string; catalog?: string; built: string; reviewBy: string; count: number; authors: string[]; fields: string[]; models: EveryLandmarkRow[] }
interface LandmarkIndex {
  built: string
  barrelman: { release: string; count: number; outlines: Record<string, string[]> }
  codriver: { count: number; fields: string[]; folders: string[]; models: CodriverRow[] }
  everylandmark?: EveryLandmarkPart
}
/** Codriver's list out of the index, a row made a model again. Exported for its test. */
export const codriverModels = ({ folders, models }: { folders: string[]; models: unknown[] }): CodriverModel[] =>
  (models as CodriverRow[]).map(([id, name, folder, anchor, bounds, height, bytes, outline]) => ({ id, name, folder: folders[folder], anchor, bounds, height, bytes, outline }))
/** EveryLandmark's list out of the index, a row made a model again. Exported for its test. */
export const everyLandmarkModels = ({ authors, models }: { authors: string[]; models: unknown[] }): EveryLandmarkModel[] =>
  (models as EveryLandmarkRow[]).map(([id, name, anchor, heading, bounds, height, bytes, sha256, author, confidence, placedBy, outline, revision, expires]) => ({ id, name, anchor, heading, bounds, height, bytes, sha256, author: authors[author] ?? "", confidence, placedBy, outline, revision: revision ?? 0, expires: expires ?? "" }))
/** Whether a model may still be drawn on `today` (yyyy-mm-dd, UTC): the catalog's own test,
 *  `rights.expires > today`. Decided here, when the page runs, and not only when the index is
 *  built: the site stays deployed for months, and a model must stop being drawn on the day its
 *  review lapses even if nobody rebuilds. It comes back with a rebuild once the catalog has a
 *  later date (the build warns 60 days ahead). */
export const everyLandmarkCleared = (m: Pick<EveryLandmarkModel, "expires">, today: string) => m.expires > today
let indexPromise: Promise<LandmarkIndex> | null = null
/** Fetched once, when a source that needs it is first on (about 330 KB compressed). */
const loadIndex = () => (indexPromise ??= import("./landmark-index.json").then((m) => m.default as unknown as LandmarkIndex, (err) => { indexPromise = null; throw err }))

// --- The catalogs --------------------------------------------------------------------------

const CELL_ZOOM = 12
export function cellOf([lng, lat]: LngLat, zoom = CELL_ZOOM): string {
  const n = 2 ** zoom, r = (lat * Math.PI) / 180
  return `${Math.floor(((lng + 180) / 360) * n)}/${Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)}`
}

interface Catalog { release: string; maxHeightM: number; occupied: Set<string>; cell: (key: string) => Promise<LandmarkAsset[]> }

/** A file named by its own hash, or of one release, never changes. Barrelman's host (GitHub Pages)
 *  lets a browser keep it for ten minutes only: after that, each of the 48 models in view was asked
 *  about again before it was drawn. The browser's copy is used as it is, however old. */
const neverChanges = (url: string) => /\/[0-9a-f]{64}\/|\/api\/v1\/releases\//.test(url)
const keepCopy = (url: string, init?: RequestInit): RequestInit | undefined => (neverChanges(url) ? { ...init, cache: "force-cache" } : init)

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, keepCopy(url))
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

type RawAsset = { id: string; revision: string; name?: string; anchor: LngLat; bounds?: Bounds; minZoom?: number; detailZoom?: number; lods: { low: LodRef; detail?: LodRef }; osm?: unknown; attribution?: string; replacementFootprint?: { type: string; coordinates: unknown } | null }

const absolute = (base: string, lod: LodRef): LodRef => ({
  url: new URL(lod.url, base).href, bytes: lod.bytes,
  ...(lod.gzip ? { gzip: { url: new URL(lod.gzip.url, base).href, bytes: lod.gzip.bytes } } : {}),
})

// --- OpenCities: converted models, served from this site -----------------------------------

interface OpenCitiesIndex {
  commit: string
  pack: { bytes: number; sha256: string }
  credits: string[]
  /** `far` and `near`: where the gzipped GLB is in the pack, its length there, its length once read. */
  models: { id: string; name: string; anchor: LngLat; bounds: Bounds; height: number; far: [number, number, number]; near?: [number, number, number]; credit: number; outline: string[] }[]
}
/** Where the list and the pack are read on the network: this site, or the website from the desktop
 *  app, whose own scheme (views://) serves a file whole, never a slice (29 MB in memory for one model). */
const openCitiesSite = () => `${isDesktop() ? `${ONLINE_SITE}/` : (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/"}landmarks/`

/** The full desktop app carries the list and the pack (desktop/gen-config.mjs), and its main process
 *  serves them from a port of this computer that honours Range (desktop/src/bun/index.ts,
 *  serveLandmarks): the page asks for the address over the host channel and is answered by a
 *  "tv-desktop-landmarks" event, `url` empty in the light build, which carries neither. Null
 *  anywhere else, and when no answer comes in time (asked again next time). */
let localAnswer: Promise<string | null> | null = null
const LOCAL_WAIT_MS = 1500
function openCitiesLocal(): Promise<string | null> {
  if (localAnswer) return localAnswer
  const host = globalThis as unknown as { __electrobunSendToHost?: (message: unknown) => void; addEventListener?: (type: string, listener: (ev: Event) => void) => void; removeEventListener?: (type: string, listener: (ev: Event) => void) => void }
  if (!isDesktop() || !host.__electrobunSendToHost || !host.addEventListener) return Promise.resolve(null)
  const asked = new Promise<string | null>((done) => {
    const heard = (ev: Event) => { finish((ev as CustomEvent<{ url?: string }>).detail?.url || null, true) }
    const finish = (url: string | null, answered: boolean) => {
      clearTimeout(timer)
      host.removeEventListener?.("tv-desktop-landmarks", heard)
      if (!answered) localAnswer = null
      done(url)
    }
    const timer = setTimeout(() => finish(null, false), LOCAL_WAIT_MS)
    host.addEventListener!("tv-desktop-landmarks", heard)
    host.__electrobunSendToHost!({ type: "landmarks-local" })
  })
  return (localAnswer = asked)
}

/** The base each pack was listed at, by the start of its hash: a model is read where its list was. */
const packBases = new Map<string, string>()

/** The list at `base`, or null where the files were not put (a checkout without them). */
async function openCitiesListAt(base: string): Promise<OpenCitiesIndex | null> {
  const res = await fetch(`${base}opencities.json`, { cache: "no-cache" })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status} for landmarks/opencities.json`)
  // A server that answers every unknown address with the page itself.
  try { const body = await res.json() as OpenCitiesIndex; return Array.isArray(body?.models) ? body : null } catch { return null }
}

/** The list, or null without the files: the catalog is then empty, not broken. From the desktop
 *  app's own copy when it has one, else (or when that read fails) from the site. */
async function openCitiesIndex(): Promise<OpenCitiesIndex | null> {
  const local = await openCitiesLocal()
  const own = local ? await openCitiesListAt(local).catch(() => null) : null
  const index = own ?? await openCitiesListAt(openCitiesSite())
  if (index?.pack?.sha256) packBases.set(index.pack.sha256.slice(0, 12), own ? local! : openCitiesSite())
  return index
}

/** Whether the website's pack is the one with this hash: asked once, when the desktop app's own copy cannot be read. */
const sitePacks = new Map<string, Promise<boolean>>()
function siteHasPack(hash: string): Promise<boolean> {
  let job = sitePacks.get(hash)
  if (!job) {
    sitePacks.set(hash, (job = openCitiesListAt(openCitiesSite()).then((list) => list?.pack?.sha256?.startsWith(hash) === true)))
    job.catch(() => sitePacks.delete(hash))
  }
  return job
}

/** OpenCities as a catalog. Exported for its test: the page opens it through catalogOf. */
export async function openCitiesCatalog(): Promise<Catalog> {
  const index = await openCitiesIndex()
  const cells = new Map<string, LandmarkAsset[]>()
  let maxHeightM = 0
  for (const m of index?.models ?? []) {
    maxHeightM = Math.max(maxHeightM, m.height)
    // The pack's hash in the address: a slice kept by the browser is never one of an older pack.
    const lod = ([at, length, bytes]: [number, number, number]): LodRef => ({ url: `${OPENCITIES_MODEL}${index!.pack.sha256.slice(0, 12)}/${at}-${length}.glb`, bytes })
    const key = cellOf(m.anchor)
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key)!.push({
      id: `opencities:${m.id}`, source: "opencities", revision: index!.commit.slice(0, 12), name: m.name, anchor: m.anchor, bounds: m.bounds, minZoom: 15, detailZoom: m.near ? 17 : 99,
      lods: { low: lod(m.far), ...(m.near ? { detail: lod(m.near) } : {}) },
      // The buildings replaced, as OpenStreetMap draws them (139 of 167): the margin back, or the thin parts along a
      // front stay (138 buttresses of the Palace of Westminster). The few drawn from the model get it a second time.
      replacementFootprint: { type: "MultiPolygon", coordinates: m.outline.length ? withMarginBack(decodeOutline(m.outline)) : nothingAt(m.anchor) },
      attribution: index!.credits[m.credit] ?? "",
    })
  }
  return { release: index?.commit.slice(0, 8) ?? "", maxHeightM, occupied: new Set(cells.keys()), cell: async (key) => cells.get(key) ?? [] }
}

// A server that ignores Range sends the whole pack: read once, then cut from memory.
const wholePacks = new Map<string, Promise<ArrayBuffer>>()
/** `size` bytes of the pack at `base` from `from`, still gzipped; or the status of the answer that gave none. */
async function openCitiesSlice(base: string, hash: string, from: number, size: number, signal?: AbortSignal | null): Promise<ReadableStream<Uint8Array> | number> {
  const pack = `${base}opencities.bin?v=${hash}`
  const cut = async (all: Promise<ArrayBuffer>) => new Blob([(await all).slice(from, from + size)]).stream()
  const known = wholePacks.get(pack)
  if (known) return cut(known)
  // From another origin (the desktop app), a webview that asks the server's leave before a Range
  // gets none from a static host, and the request fails: asked again whole.
  // The desktop app's own copy is never kept by the webview: its cache cannot hold a slice without
  // a validator, and failed two of 23 asked together (ERR_CACHE_OPERATION_NOT_SUPPORTED).
  const own: RequestInit = base === openCitiesSite() ? {} : { cache: "no-store" }
  const res = await fetch(pack, { ...own, signal, headers: { Range: `bytes=${from}-${from + size - 1}` } })
    .catch((err) => { if (signal?.aborted || !isDesktop() || base !== openCitiesSite()) throw err; return fetch(pack, { signal }) })
  if (res.status === 206) return res.body ?? 502
  if (!res.ok) return res.status
  const all = res.arrayBuffer()
  wholePacks.set(pack, all)
  all.catch(() => wholePacks.delete(pack))
  return cut(all)
}

/** One model out of the pack: the address names its slice ("<hash>/<offset>-<length>.glb"), stored gzipped. */
async function openCitiesModel(url: string, init?: RequestInit): Promise<Response> {
  const [, hash, at, length] = /\/opencities\/([0-9a-f]+)\/(\d+)-(\d+)\.glb$/.exec(url) ?? []
  if (!hash) return new Response("", { status: 404 })
  const site = openCitiesSite(), base = packBases.get(hash) ?? site, [from, size] = [Number(at), Number(length)]
  let body = base === site ? await openCitiesSlice(site, hash, from, size, init?.signal)
    // The desktop app's own copy; when it cannot be read (its port gone), the website's, if it has the same pack.
    : await openCitiesSlice(base, hash, from, size, init?.signal).catch((err) => { if (init?.signal?.aborted) throw err; return 502 })
  if (typeof body === "number" && base !== site && await siteHasPack(hash).catch(() => false)) {
    packBases.set(hash, site)
    body = await openCitiesSlice(site, hash, from, size, init?.signal)
  }
  if (typeof body === "number") return new Response("", { status: body })
  return new Response(body.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>), { headers: { "content-type": "model/gltf-binary" } })
}

/** A hole of an outline is kept from this area on: the same in scripts/landmark-outline.mjs. */
const MIN_HOLE_M2 = 5000
function ringAreaM2(ring: number[][]): number {
  let twice = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) twice += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  return (Math.abs(twice) / 2) * M_PER_DEG * M_PER_DEG * Math.cos(((ring[0]?.[1] ?? 0) * Math.PI) / 180)
}
/** An outline with its small holes filled. A catalog's outline is the buildings its model replaces,
 *  as OpenStreetMap draws them, and a hole in one is rarely an empty yard under a model: it is
 *  what is mapped apart inside the building. Under Tokyo Tower, each face of the four legs is a
 *  red "roof" 40 m high in a hole of the hall, and those stood through the model, dark red boxes at its
 *  foot. Only a large yard is left open, where other buildings stand (the Louvre, a stadium's
 *  field): the rule of the outlines drawn from a model. Exported for its test. */
export const withoutSmallHoles = (polygons: Polygons): Polygons => polygons.map(([outer, ...holes]) => [outer, ...holes.filter((h) => ringAreaM2(h) >= MIN_HOLE_M2)])

/** What the library takes off every outline before it looks for the buildings inside (its `footprintInsetM`). */
const LIBRARY_INSET_M = 1.5
/** An outline that is the very buildings replaced, made larger by what the library takes off: each
 *  corner moved away from the middle of its ring (a hole's toward it), the library's own shrinking
 *  backwards. Without it, a thin building along the edge of its own outline has its center just
 *  outside the shrunk one and stays: the outer faces of Tokyo Tower's legs, 0.1 to 0.5 m out. */
export function withMarginBack(polygons: Polygons, margin = LIBRARY_INSET_M): Polygons {
  const moved = (ring: number[][], by: number) => {
    const pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring
    if (pts.length < 3) return ring
    const cx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length, cy = pts.reduce((sum, p) => sum + p[1], 0) / pts.length
    const kx = M_PER_DEG * Math.cos((cy * Math.PI) / 180)
    const out = pts.map(([x, y]) => {
      const d = Math.hypot((x - cx) * kx, (y - cy) * M_PER_DEG)
      const f = d > 0 ? Math.max(0, d + by) / d : 1
      return [cx + (x - cx) * f, cy + (y - cy) * f]
    })
    return [...out, out[0]]
  }
  return polygons.map(([outer, ...holes]) => [moved(outer, margin), ...holes.map((h) => moved(h, -margin))])
}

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
    own?.type === "Polygon" ? withoutSmallHoles([own.coordinates as number[][][]])
    : own?.type === "MultiPolygon" ? withoutSmallHoles(own.coordinates as Polygons)
    : outlines?.[raw.id] ? withMarginBack(withoutSmallHoles(decodeOutline(outlines[raw.id])))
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
  const { built, codriver } = await loadIndex()
  const models = codriverModels(codriver)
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

// --- EveryLandmark: placed here, read from a pinned commit, turned to its heading -----------

/** Where a package's files are read: jsDelivr's copy of the repository at one commit, which never
 *  changes and allows a read from another site (the release assets on github.com do not), then
 *  GitHub's own raw host at the same commit. The second is there because jsDelivr answers 403
 *  ("Package size exceeded the configured limit of 50 MB") to some first reads of release v1.3.0
 *  and 200 to the same file later (2027-01-01); the hash check makes either copy the same file. */
const everyLandmarkFile = (commit: string, id: string, lod: string) => [
  `https://cdn.jsdelivr.net/gh/AlbertAZ1992/every-landmark@${commit}/models/${id}/${lod}.glb`,
  `https://raw.githubusercontent.com/AlbertAZ1992/every-landmark/${commit}/models/${id}/${lod}.glb`,
]
/** Who a model is credited to beyond the catalog's own line. */
const EVERYLANDMARK_CREDIT = "EveryLandmark contributors"
/** What landmarksFetch needs to answer for a model: where it is, its heading, what it must hash to. */
const everyLandmarkFiles = new Map<string, { urls: string[]; heading: number; sha256: string }>()

/** EveryLandmark as a catalog, without the models whose rights review has lapsed on `today`.
 *  Exported for its test: the page opens it through catalogOf. */
export async function everyLandmarkCatalog(part?: EveryLandmarkPart, today = new Date().toISOString().slice(0, 10)): Promise<Catalog> {
  const list = part ?? (await loadIndex()).everylandmark
  const cells = new Map<string, LandmarkAsset[]>()
  let maxHeightM = 0
  for (const m of list ? everyLandmarkModels(list) : []) {
    if (!everyLandmarkCleared(m, today)) continue
    maxHeightM = Math.max(maxHeightM, m.height)
    const lod = (name: "far" | "near", i: 0 | 1): LodRef => {
      const url = `${EVERYLANDMARK_MODEL}${list!.commit.slice(0, 12)}/${m.id}/${name}.glb`
      everyLandmarkFiles.set(url, { urls: everyLandmarkFile(list!.commit, m.id, name), heading: m.heading, sha256: m.sha256[i] })
      return { url, bytes: m.bytes[i] }
    }
    const key = cellOf(m.anchor)
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key)!.push({
      id: `everylandmark:${m.id}`, source: "everylandmark", revision: list!.commit.slice(0, 12), name: m.name, anchor: m.anchor, bounds: m.bounds, minZoom: 15, detailZoom: 17,
      lods: { low: lod("far", 0), detail: lod("near", 1) },
      // OpenStreetMap's building where one was matched, and the model seen from above (many stand on a terrace).
      replacementFootprint: { type: "MultiPolygon", coordinates: m.outline.length ? withMarginBack(decodeOutline(m.outline)) : nothingAt(m.anchor) },
      attribution: m.author === EVERYLANDMARK_CREDIT ? "" : `${m.author} (EveryLandmark)`,
    })
  }
  return { release: list ? `everylandmark-${list.tag}` : "", maxHeightM, occupied: new Set(cells.keys()), cell: async (key) => cells.get(key) ?? [] }
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("")

/** One model: its file as published, checked against the hash the catalog states, then turned to
 *  its heading. A file that is not the one that was placed is refused (502), never drawn. The
 *  check needs `crypto.subtle`, which a page has over https and on localhost. The second address
 *  is asked only when the first does not answer with a file. */
async function everyLandmarkModel(url: string, init?: RequestInit): Promise<Response> {
  const file = everyLandmarkFiles.get(url)
  if (!file) return new Response("", { status: 404 })
  let status = 502
  for (const from of file.urls) {
    let res: Response
    try { res = await fetch(from, { signal: init?.signal, cache: "force-cache" }) } catch (err) { if (init?.signal?.aborted) throw err; continue }
    if (!res.ok) { status = res.status; continue }
    const bytes = await res.arrayBuffer()
    const subtle = globalThis.crypto?.subtle
    if (subtle && hex(await subtle.digest("SHA-256", bytes)) !== file.sha256) {
      console.warn(`[landmarks] everylandmark: ${from} is not the file that was placed`)
      return new Response("", { status: 502 })
    }
    return new Response(turnGlb(bytes, file.heading), { headers: { "content-type": "model/gltf-binary" } })
  }
  return new Response("", { status })
}

const CATALOGS: Record<LandmarkSourceId, () => Promise<Catalog>> = {
  open: () => remoteCatalog("open", "https://open-landmarks.benmaps.fr", "preview"),
  codriver: codriverCatalog,
  barrelman: () => remoteCatalog("barrelman", "https://landmarks.barrelman.dev", "latest"),
  opencities: openCitiesCatalog,
  everylandmark: () => everyLandmarkCatalog(),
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

/** Opens the catalogs, and reads their tiles around `center` if given, before the library (and
 *  three.js) is there to ask: the same answers serve it. Failures are left to landmarksFetch. */
export function warmLandmarks(sources: readonly LandmarkSourceId[], center?: LngLat): void {
  const keys = center ? [cellOf(center), ...neighborsNear(cellOf(center), [center], WARM_M)] : []
  for (const id of sources) catalogOf(id).then((c) => Promise.all(keys.map(c.cell))).catch(() => {})
}
const WARM_M = 2000

// --- The merged catalog the library reads --------------------------------------------------

const MERGED = "https://landmarks.terrain-viewer.invalid"
/** Where the library is told OpenCities' models are: openCitiesModel answers. */
const OPENCITIES_MODEL = `${MERGED}/opencities/`
/** Where the library is told EveryLandmark's models are: everyLandmarkModel answers. */
const EVERYLANDMARK_MODEL = `${MERGED}/everylandmark/`
/** The `catalogueUrl` to give the library with landmarksFetch: no server has it. */
export const MERGED_CATALOGUE_URL = `${MERGED}/catalogue.json`
/** The library looks for models past the view's edge by the height of the tallest, more as the map
 *  is tilted: a tower whose foot is out of view. The Burj Khalifa's 828 m made it load 40 models over
 *  one Paris square, 1.6 km around; Open Landmarks' own maximum (the Eiffel Tower) is enough. */
const MAX_HEIGHT_M = 330
/** Nearer than this to a tile's edge, a model may have its double in the next tile. */
const EDGE_M = 400

/** The tiles around `key` that a model of it is near to. */
export function neighborsNear(key: string, anchors: readonly LngLat[], within = EDGE_M): string[] {
  const out = new Set<string>()
  for (const [lng, lat] of anchors) {
    const dLat = within / M_PER_DEG, dLng = dLat / Math.cos((lat * Math.PI) / 180)
    for (const dx of [-dLng, 0, dLng]) for (const dy of [-dLat, 0, dLat]) out.add(cellOf([lng + dx, lat + dy]))
  }
  out.delete(key)
  return [...out]
}

/** How long the other catalogs are waited for once one has answered. */
export const CATALOG_WAIT_MS = 4000

/** Every job's result, null for those that failed or that take over `wait` ms more than the first to succeed. */
async function together<T>(jobs: readonly Promise<T>[], failed: (err: unknown, i: number) => void, wait: number): Promise<(T | null)[]> {
  const out: (T | null)[] = jobs.map(() => null)
  const open = new Set(jobs.keys())
  let timer: ReturnType<typeof setTimeout> | undefined
  await new Promise<void>((done) => {
    const settle = (i: number) => { open.delete(i); if (!open.size) done() }
    if (!jobs.length) done()
    jobs.forEach((job, i) => job.then((value) => {
      if (!open.has(i)) return // too late
      out[i] = value
      settle(i)
      timer ??= setTimeout(() => { for (const late of [...open]) { failed(new Error(`no answer ${wait / 1000} s after the others`), late); settle(late) } }, wait)
    }, (err) => { if (open.has(i)) { failed(err, i); settle(i) } }))
  })
  clearTimeout(timer)
  return out
}

/** A `fetch` for the library: the merged catalogue of `sources`, its tiles, and every other address as it is.
 *
 *  One per layer, and what it has answered stays: a model drawn is never replaced by another
 *  catalog's. So a tile is answered once all the catalogs have answered for it, or `wait` ms after
 *  the first. A catalog that is down or slower than that is left out (of the whole layer if its list
 *  is missing, else of the tile), the others draw in its place, and it comes back with the next
 *  layer: Landmarks turned on again, a catalog checked, the page reloaded. */
export function landmarksFetch(sources: readonly LandmarkSourceId[], onError: (err: unknown, source: LandmarkSourceId) => void = () => {}, wait = CATALOG_WAIT_MS): typeof fetch {
  const ids = LANDMARK_SOURCE_IDS.filter((id) => sources.includes(id))
  const all = async () => (await together(ids.map(catalogOf), (err, i) => onError(err, ids[i]), wait)).flatMap((c, i) => (c ? [{ id: ids[i], ...c }] : []))
  let catalogs: ReturnType<typeof all> | null = null
  // Kept, failures included: a tile is also read for its neighbors, which must see the same models.
  const cells = new Map<string, Promise<LandmarkAsset[]>>()
  const cellOfAll = (key: string) => {
    let job = cells.get(key)
    if (!job) cells.set(key, (job = (async () => {
      const list = await (catalogs ??= all())
      return (await together(list.map((c) => c.cell(key)), (err, i) => onError(err, list[i].id), wait)).flatMap((assets) => assets ?? [])
    })()))
    return job
  }
  const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(MERGED)) return fetch(input, keepCopy(url, init))
    if (url.startsWith(OPENCITIES_MODEL)) return openCitiesModel(url, init)
    if (url.startsWith(EVERYLANDMARK_MODEL)) return everyLandmarkModel(url, init)
    if (url === MERGED_CATALOGUE_URL) {
      const list = await (catalogs ??= all())
      if (!list.length) { catalogs = null; throw new Error("no landmark catalog answered") }
      return answer({
        release: list.map((c) => c.release).filter(Boolean).join("+"), maxHeightM: Math.min(MAX_HEIGHT_M, Math.max(...list.map((c) => c.maxHeightM))), attribution: "",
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
  const parts = LANDMARK_SOURCES.filter((s) => models.some((m) => m.id.startsWith(`${s.id}:`))).map((s) => `${link(s.url, s.credit ?? s.name)} (${link(s.licenceUrl, s.licence)})`)
  const extra = new Set(models.flatMap((m) => (m.attribution ?? "").split("; ")).map((t) => t.replace(/\. Contains © OpenStreetMap contributors.*$/, "").trim()).filter((t) => t && !/^(undefined$|Open Landmarks$|factual)/.test(t) && !/^contains © OpenStreetMap/i.test(t)))
  return [...parts, ...[...extra].map(escapeHtml), `${link("https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors")} (ODbL)`].join(", ")
}
