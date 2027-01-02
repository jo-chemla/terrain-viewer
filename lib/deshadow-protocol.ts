// Shadow removal for an imagery basemap, registered as `deshadow://`: the
// image tile is fetched, the light the terrain received from one sun is
// computed from the DEM the view already reads (shading and cast shadows),
// and the image is divided by it (lib/deshadow.ts has the model, the docs
// page features/shadow-removal the method and its limits).
//
//   deshadow://<azimuth>/<altitude>/<sky>/<strength>/<method>,<show>,<sharpen>,<radius>,<buildings 0|1>/<encoding>/<dem tile size>/<dem minzoom>/<light maxzoom>/<xyz|tms>/<encoded DEM template>/<encoded image template>/{z}/{x}/{y}
//
// The light of a DEM tile is computed once (the app's shadow kernel in its
// worker pool, plus the incidence in the worker here) and kept: every image
// tile over it, at any deeper zoom, reads its window in it. The image tile
// itself is fetched, decoded, corrected and turned into a bitmap in
// lib/deshadow-worker.ts. The sunlit reference of the guards comes from the
// image two zooms up (tileStats, cornerRefs), so neighbouring tiles agree.
//
// The same pipeline sharpens (unsharp mask), with or without the removal:
// method `off` reads no elevation. The image is sharpened as served, before
// the correction, with the sides of its eight neighbours, so no line shows
// at a tile edge.
import { appDemCore, formatUrlNumber, type UpstreamEncoding } from "./normal-derived-protocol"
import { customScheme, fetchTileBitmap } from "./protocol-registry"
import { computeShadowTile } from "./shadow-kernel"
import { shadowInput } from "@iconem/maplibre-dem-modes/lighting"
import { requestOsmBuildingPolygons, BUILDING_TILE_ZOOM } from "./building-tiles"
import { addBuildingHeights, cornerRefs, lightTileFor, type CorrectionParams, type DeshadowMethod, type LitStats, type Sun } from "./deshadow"
import type { DeshadowEstimateJob, DeshadowEstimateResult, DeshadowJob, DeshadowReply } from "./deshadow-jobs"

const DESHADOW_URL_RE = /^deshadow:\/\/(-?[\d.]+)\/(-?[\d.]+)\/([\d.]+)\/([\d.]+)\/([a-z]+),([a-z]+),([\d.]+),([\d.]+),([01])\/(terrarium|mapbox)\/(\d+)\/(\d+)\/(\d+)\/(xyz|tms)\/([^/]+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

/** Under this zoom an image tile is passed through: a tile spans whole
 *  ranges, and what is drawn there is a composite of many days. */
export const DESHADOW_MIN_ZOOM = 8
/** The finest DEM zoom the light is computed at, for 512 px DEM tiles (one
 *  more for 256 px ones): about 5 m a pixel at 45 degrees of latitude, with
 *  shadows followed 2.5 km toward the sun. Finer, shadows would stop short. */
const LIGHT_MAXZOOM_512 = 14
const LIGHTS_KEPT = 48
/** The sunlit reference is read this many zooms above the image tile: a tile
 *  16 times its area, four of them mixed at each corner. */
const REF_ZOOMS_UP = 2
const STATS_KEPT = 256

export interface DeshadowDem { template: string; encoding: UpstreamEncoding; tileSize: number; minzoom?: number; maxzoom?: number }
/** What is drawn: the corrected image, the modelled light, or the image as served. */
export type DeshadowShow = "corrected" | "light" | "original"
export const DESHADOW_SHOWS: readonly DeshadowShow[] = ["corrected", "light", "original"]
export interface DeshadowSettings extends Sun {
  sky: number
  strength: number
  /** `off`: no shadow removal (sharpening alone). */
  method: DeshadowMethod | "off"
  show: DeshadowShow
  /** Unsharp mask: amount (0 is none) and radius in pixels. */
  sharpen: number
  sharpenRadius: number
  /** Zooms added to the light's finest zoom (lightMaxzoom). */
  detail?: number
  /** OpenStreetMap's buildings stood on the elevations before the light is
   *  computed (a terrain model holds none), from zoom 14 of the light. */
  buildings?: boolean
}
/** Whether these settings change the image at all. */
export const deshadowActive = (s: DeshadowSettings | null | undefined): s is DeshadowSettings => !!s && (s.method !== "off" || s.sharpen > 0)
const NO_DEM: DeshadowDem = { template: "none", encoding: "terrarium", tileSize: 256 }

/** `detail` zooms finer than the default: each one halves the light's cell
 *  and the distance shadows are followed (for buildings in a surface model). */
export const DESHADOW_DETAIL_MAX = 4
export function lightMaxzoom(dem: Pick<DeshadowDem, "tileSize" | "maxzoom">, detail = 0): number {
  return Math.min(dem.maxzoom ?? 22, LIGHT_MAXZOOM_512 + (dem.tileSize >= 512 ? 0 : 1) + Math.min(DESHADOW_DETAIL_MAX, Math.max(0, Math.round(detail))))
}

const settingsKey = (s: DeshadowSettings) => `${formatUrlNumber(s.azimuthDeg)}/${formatUrlNumber(s.altitudeDeg)}/${formatUrlNumber(s.sky)}/${formatUrlNumber(s.strength)}/${s.method},${s.show},${formatUrlNumber(s.sharpen)},${formatUrlNumber(s.sharpenRadius)},${s.buildings ? 1 : 0}`

/** `dem` null: no elevation to light the image with, the removal is left out. */
export function buildDeshadowUrl(imageTemplate: string, scheme: "xyz" | "tms" | undefined, demOrNull: DeshadowDem | null, settings: DeshadowSettings): string {
  const dem = demOrNull ?? NO_DEM
  const s: DeshadowSettings = demOrNull ? settings : { ...settings, method: "off" }
  return `deshadow://${settingsKey(s)}/${dem.encoding}/${dem.tileSize}/${dem.minzoom ?? 0}/${lightMaxzoom(dem, s.detail)}/${scheme === "tms" ? "tms" : "xyz"}/${encodeURIComponent(dem.template)}/${encodeURIComponent(imageTemplate)}/{z}/{x}/{y}`
}

/** Whether a source's tiles can go through deshadow://: one tile template
 *  (http(s), or a scheme of ours with {z}/{x}/{y}), not a TileJSON or a COG
 *  declared by `url`. */
export function deshadowableTiles(built: object | null): built is { tiles: string[]; scheme?: "xyz" | "tms" } {
  return !!built && "tiles" in built && Array.isArray(built.tiles) && built.tiles.length >= 1 && typeof built.tiles[0] === "string" && !built.tiles[0].startsWith("deshadow://")
}

// ─── tile addresses ─────────────────────────────────────────────────────────

const R = 6378137
function tileBbox3857(x: number, y: number, z: number): string {
  const span = (2 * Math.PI * R) / 2 ** z
  const west = x * span - Math.PI * R, north = Math.PI * R - y * span
  return `${west},${north - span},${west + span},${north}`
}
function quadkey(z: number, x: number, y: number): string {
  let key = ""
  for (let i = z; i > 0; i--) { const mask = 1 << (i - 1); key += (x & mask ? 1 : 0) + (y & mask ? 2 : 0) }
  return key
}
/** An image tile's address from its template: the placeholders MapLibre fills. */
export function expandTileTemplate(template: string, z: number, x: number, y: number, tms = false): string {
  const flipped = 2 ** z - 1 - y
  return template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(tms ? flipped : y)).replace("{-y}", String(flipped))
    .replace("{quadkey}", quadkey(z, x, y)).replace("{bbox-epsg-3857}", tileBbox3857(x, y, z)).replace("{ratio}", "").replace("{prefix}", (x % 16).toString(16) + (y % 16).toString(16))
}

// ─── status, for the sidebar ────────────────────────────────────────────────

/** What the protocol did since the settings last changed; read with
 *  useSyncExternalStore (the protocol runs outside React). */
export interface DeshadowStatus {
  tiles: number
  /** Tiles drawn as served: no elevation there, or under the minimum zoom. */
  passed: number
  /** Tiles that could not be read (the server refused, or the network). */
  failed: number
  lastError: string
  /** Mean time to correct one tile in the worker, ms (decode excluded). */
  msPerTile: number
}
let status: DeshadowStatus = { tiles: 0, passed: 0, failed: 0, lastError: "", msPerTile: 0 }
let msTotal = 0
const listeners = new Set<() => void>()
let notifyTimer: ReturnType<typeof setTimeout> | null = null
function note(patch: Partial<DeshadowStatus>): void {
  status = { ...status, ...patch }
  if (notifyTimer) return
  notifyTimer = setTimeout(() => { notifyTimer = null; for (const l of listeners) l() }, 250)
}
export const deshadowStatusStore = {
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
  getSnapshot: () => status,
}

// The settings the map's sources draw with now (noteMapDeshadow, called by
// RasterBasemapSource): MapLibre does not abort the requests of a source
// whose template changed, and keeps raster tiles by z/x/y, so a late tile of
// the old settings would repaint a slot the new ones already filled
// (lib/shadow-protocol.ts has the same guard).
let currentKey = ""
export function noteMapDeshadow(s: DeshadowSettings | null): void {
  const key = s ? settingsKey(s) : ""
  if (key === currentKey) return
  currentKey = key
  msTotal = 0
  note({ tiles: 0, passed: 0, failed: 0, lastError: "", msPerTile: 0 })
}

// ─── the worker ─────────────────────────────────────────────────────────────

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (r: DeshadowReply) => void }>()
function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./deshadow-worker.ts", import.meta.url), { type: "module" })
    worker.onmessage = (e: MessageEvent<DeshadowReply>) => {
      const entry = pending.get(e.data.id)
      if (!entry) return
      pending.delete(e.data.id)
      entry.resolve(e.data)
    }
    worker.onerror = (event) => {
      // The worker could not load or died: every waiting tile fails, the next
      // request starts a new one.
      const message = event.message || "the worker could not load"
      for (const [id, entry] of pending) entry.resolve({ id, error: message })
      pending.clear()
      worker?.terminate()
      worker = null
    }
  }
  return worker
}
type JobBody = DeshadowJob extends infer J ? (J extends { kind: "abort" } ? never : Omit<J, "id">) : never
type RunnableJob = Exclude<DeshadowJob, { kind: "abort" }>
/** Where there is no Worker (the tile service, in Node): the jobs run by this
 *  function instead, in the calling thread (runDeshadowJob of
 *  lib/deshadow-jobs.ts). The app never sets it. */
let jobRunner: ((job: RunnableJob, signal: AbortSignal) => Promise<{ reply: DeshadowReply }>) | null = null
export function setDeshadowJobRunner(runner: typeof jobRunner): void { jobRunner = runner }
function run(job: JobBody, transfer: Transferable[], signal?: AbortSignal): Promise<DeshadowReply> {
  const id = nextId++
  if (jobRunner) return jobRunner({ ...job, id } as RunnableJob, signal ?? new AbortController().signal).then((r) => r.reply)
  return new Promise((resolve) => {
    pending.set(id, { resolve })
    const w = getWorker()
    w.postMessage({ ...job, id }, transfer)
    signal?.addEventListener("abort", () => w.postMessage({ kind: "abort", id } satisfies DeshadowJob), { once: true })
  })
}

/** The sun estimate and its measures, in the worker (lib/deshadow-estimate.ts). */
export async function estimateInWorker(job: Omit<DeshadowEstimateJob, "id" | "kind">): Promise<DeshadowEstimateResult> {
  const reply = await run({ ...job, kind: "estimate" }, [job.rgba.buffer, job.z.buffer])
  if ("estimate" in reply) return reply.estimate
  throw new Error("error" in reply ? reply.error : "no estimate")
}

// ─── buildings on the elevations ────────────────────────────────────────────

/** Under this zoom of the light a cell is wider than a house. */
const BUILDINGS_MIN_LIGHT_ZOOM = 14
const buildingsOwner = {}

/** A copy of a padded grid (the tile z/x/y of n cells with `halo` cells
 *  around) with OpenStreetMap's buildings stood on it. */
async function withBuildings(padded: Float32Array, stride: number, n: number, halo: number, z: number, x: number, y: number): Promise<Float32Array> {
  const k = 2 ** (BUILDING_TILE_ZOOM - z), cells = 2 ** z * n
  // The grid's extent in building tiles.
  const bx0 = Math.floor((x - halo / n) * k), bx1 = Math.floor((x + 1 + halo / n) * k - 1e-9)
  const by0 = Math.floor((y - halo / n) * k), by1 = Math.floor((y + 1 + halo / n) * k - 1e-9)
  if ((bx1 - bx0 + 1) * (by1 - by0 + 1) > 36) return padded
  const world = 2 ** BUILDING_TILE_ZOOM
  const jobs: Promise<Awaited<ReturnType<typeof requestOsmBuildingPolygons>>>[] = []
  for (let ty = Math.max(0, by0); ty <= Math.min(world - 1, by1); ty++) for (let tx = bx0; tx <= bx1; tx++) jobs.push(requestOsmBuildingPolygons(((tx % world) + world) % world, ty, buildingsOwner))
  const lists = await Promise.all(jobs)
  const out = padded.slice()
  const ox = x * n - halo, oy = y * n - halo
  for (const list of lists) {
    if (!list) continue
    addBuildingHeights(out, padded, stride, stride, list.map((b) => ({ height: b.height, rings: b.rings.map((ring) => ring.map(([mx, my]) => [mx * cells - ox, my * cells - oy])) })))
  }
  return out
}

// ─── the light of a DEM tile ────────────────────────────────────────────────

const lights = new Map<string, Promise<Uint8Array | null>>()

/** Where several threads each run this protocol (the tile service's
 *  workers): a store the lights are read from and handed to, so a light one
 *  thread computed serves the others. `get` answers null for a light nobody
 *  has; the asker then computes it and must `set` it (null when it failed).
 *  The app never sets it. */
export interface DeshadowLightStore { get(key: string): Promise<Uint8Array | null>; set(key: string, light: Uint8Array | null): void }
let lightStore: DeshadowLightStore | null = null
export function setDeshadowLightStore(store: DeshadowLightStore | null): void { lightStore = store }

/** E (bytes) of one DEM tile for one sun, n x n; null where the DEM has no
 *  tile. Kept: the image tiles over it share it. */
export function demTileLight(dem: DeshadowDem, z: number, x: number, y: number, sun: Sun, buildings = false): Promise<Uint8Array | null> {
  const key = `${dem.template}|${dem.encoding}|${dem.tileSize}|${z}/${x}/${y}|${formatUrlNumber(sun.azimuthDeg)}/${formatUrlNumber(sun.altitudeDeg)}|${buildings ? "b" : ""}`
  const hit = lights.get(key)
  if (hit) { lights.delete(key); lights.set(key, hit); return hit }
  const n = dem.tileSize
  const compute = async (): Promise<Uint8Array | null> => {
    // Its own signal: the tiles sharing this light come and go.
    const signal = new AbortController().signal
    const options = { azimuthDeg: sun.azimuthDeg, altitudeDeg: sun.altitudeDeg, radiusPx: n }
    let input = await shadowInput({ core: appDemCore, tiles: dem.template, encoding: dem.encoding, tileSize: n }, z, x, y, options, signal)
    if (buildings && z >= BUILDINGS_MIN_LIGHT_ZOOM) input = { ...input, padded: await withBuildings(input.padded, input.stride, n, input.radiusPx, z, x, y) }
    let shadow: Uint8ClampedArray
    if (appDemCore.pool.inWorker()) shadow = await appDemCore.pool.compute("shadow", input)
    else { shadow = new Uint8ClampedArray(n * n * 4); computeShadowTile(input, shadow) }
    // The incidence in the worker: the elevations of the tile with one cell around.
    const side = n + 2, padded = new Float32Array(side * side), from = input.radiusPx - 1
    for (let row = 0; row < side; row++) padded.set(input.padded.subarray((from + row) * input.stride + from, (from + row) * input.stride + from + side), row * side)
    const reply = await run({ kind: "light", padded, n, cellM: input.groundResM, sun, shadow }, [padded.buffer])
    return "light" in reply ? reply.light : null
  }
  const job = (async () => {
    if (!lightStore) return compute()
    const kept = await lightStore.get(key)
    if (kept) return kept
    let light: Uint8Array | null = null
    try { light = await compute() } finally { lightStore.set(key, light) }
    return light
  })().catch(() => null)
  lights.set(key, job)
  // A failure is not kept: the DEM may answer the next time.
  void job.then((light) => { if (!light && lights.get(key) === job) lights.delete(key) })
  while (lights.size > LIGHTS_KEPT) lights.delete(lights.keys().next().value!)
  return job
}

/** The part of a light tile an image tile needs, with a pixel around it for
 *  the interpolation, and the tile's corner in that part. */
function lightWindow(light: Uint8Array, n: number, x0: number, y0: number, size: number): { light: Uint8Array; lightWidth: number; lightHeight: number; x0: number; y0: number } {
  const ax = Math.max(0, Math.floor(x0) - 1), ay = Math.max(0, Math.floor(y0) - 1)
  const bx = Math.min(n, Math.ceil(x0 + size) + 1), by = Math.min(n, Math.ceil(y0 + size) + 1)
  const w = bx - ax, h = by - ay
  const out = new Uint8Array(w * h)
  for (let row = 0; row < h; row++) out.set(light.subarray((ay + row) * n + ax, (ay + row) * n + bx), row * w)
  return { light: out, lightWidth: w, lightHeight: h, x0: x0 - ax, y0: y0 - ay }
}

// ─── the sunlit reference, shared by neighbouring tiles ─────────────────────

interface TileAddress { imageTemplate: string; tms: boolean; dem: DeshadowDem; demMin: number; lightMax: number; sun: Sun; buildings: boolean }

const tileStatsKept = new Map<string, Promise<LitStats | null>>()

/** The sunlit statistics of one image tile (lib/deshadow.ts, litStats); null
 *  where the image or the elevation has no tile. Kept: every image tile under
 *  it and beside it reads them. */
function tileStats(a: TileAddress, z: number, x: number, y: number): Promise<LitStats | null> {
  const n = a.dem.tileSize
  const key = `${a.imageTemplate}|${a.tms}|${a.dem.template}|${n}|${formatUrlNumber(a.sun.azimuthDeg)}/${formatUrlNumber(a.sun.altitudeDeg)}|${a.buildings ? "b" : ""}|${z}/${x}/${y}`
  const hit = tileStatsKept.get(key)
  if (hit) { tileStatsKept.delete(key); tileStatsKept.set(key, hit); return hit }
  const job = (async (): Promise<LitStats | null> => {
    const lt = lightTileFor(z, x, y, n, a.demMin, a.lightMax)
    if (!lt) return null
    const light = await demTileLight(a.dem, lt.z, lt.x, lt.y, a.sun, a.buildings)
    if (!light) return null
    const win = lightWindow(light, n, lt.x0, lt.y0, lt.size)
    const url = expandTileTemplate(a.imageTemplate, z, x, y, a.tms)
    const signal = new AbortController().signal
    const bitmap = customScheme(url) ? await fetchTileBitmap(url, signal) : null
    if (customScheme(url) && !bitmap) return null
    const reply = await run({ kind: "stats", ...(bitmap ? { bitmap } : { url }), ...win, size: lt.size, altitudeDeg: a.sun.altitudeDeg }, bitmap ? [bitmap, win.light.buffer] : [win.light.buffer])
    return "stats" in reply ? reply.stats : null
  })().catch(() => null)
  tileStatsKept.set(key, job)
  while (tileStatsKept.size > STATS_KEPT) tileStatsKept.delete(tileStatsKept.keys().next().value!)
  return job
}

/** The sunlit reference at the four corners of an image tile, from the image
 *  REF_ZOOMS_UP zooms above (never under the minimum zoom): null when there
 *  is no sunlit ground around, and the tile then uses its own. */
async function sharedReference(a: TileAddress, z: number, x: number, y: number): Promise<Float32Array | null> {
  const zr = Math.max(DESHADOW_MIN_ZOOM, z - REF_ZOOMS_UP), span = 1 << (z - zr), world = 1 << zr
  const wanted = new Map<string, Promise<LitStats | null>>()
  for (let c = 0; c < 4; c++) {
    const i0 = Math.floor((x + (c & 1)) / span - 0.5), j0 = Math.floor((y + (c >> 1)) / span - 0.5)
    for (let k = 0; k < 4; k++) {
      const i = i0 + (k & 1), j = j0 + (k >> 1)
      if (j < 0 || j >= world || wanted.has(`${i}/${j}`)) continue
      wanted.set(`${i}/${j}`, tileStats(a, zr, ((i % world) + world) % world, j))
    }
  }
  const got = new Map<string, LitStats | null>()
  await Promise.all([...wanted].map(async ([key, job]) => { got.set(key, await job) }))
  return cornerRefs(x, y, span, (i, j) => got.get(`${i}/${j}`))
}

/** Dev only, for measuring the seams: `window.__deshadowOwnRef = true` before
 *  the first tile puts every tile back on its own sunlit reference. */
const ownReferenceOnly = () => import.meta.env.DEV && (globalThis as { __deshadowOwnRef?: boolean }).__deshadowOwnRef === true
/** Dev only, for measuring the sharpening's line at tile edges:
 *  `window.__sharpenOwnTile = true` before the first tile stops the blur at
 *  each tile's edge, as it did before the neighbours' sides were read. */
const sharpenOwnTileOnly = () => import.meta.env.DEV && (globalThis as { __sharpenOwnTile?: boolean }).__sharpenOwnTile === true

// ─── the protocol ───────────────────────────────────────────────────────────

const aborted = () => new DOMException("Aborted", "AbortError")

export async function deshadowProtocol(params: { url: string }, abortController: AbortController): Promise<{ data: ImageBitmap }> {
  const m = params.url.match(DESHADOW_URL_RE)
  if (!m) throw new Error(`Invalid deshadow protocol URL: ${params.url.slice(0, 160)}`)
  const [, az, alt, sky, strength, method, show, sharpenStr, radiusStr, buildingsStr, encoding, nStr, demMin, lightMax, scheme, demEnc, imageEnc, zStr, xStr, yStr] = m
  const signal = abortController.signal
  const key = `${az}/${alt}/${sky}/${strength}/${method},${show},${sharpenStr},${radiusStr},${buildingsStr}`
  const buildings = buildingsStr === "1"
  const stale = () => signal.aborted || (!!currentKey && key !== currentKey)
  const z = +zStr, x = +xStr, y = +yStr, n = +nStr
  const sun: Sun = { azimuthDeg: +az, altitudeDeg: +alt }
  const sharpen = +sharpenStr, sharpenRadius = +radiusStr
  const dem: DeshadowDem = { template: decodeURIComponent(demEnc), encoding: encoding as UpstreamEncoding, tileSize: n }
  const imageTemplate = decodeURIComponent(imageEnc)
  const imageUrl = expandTileTemplate(imageTemplate, z, x, y, scheme === "tms")
  const own = customScheme(imageUrl)
  const failure = (reply: DeshadowReply): never => {
    const error = "error" in reply ? reply.error : "no tile"
    if (signal.aborted || /AbortError/.test(error)) throw aborted()
    // A missing tile (404 past the imagery's coverage) is not a failure to
    // report; a refused read is (TypeError: the server sends no CORS header).
    if (!("status" in reply && reply.status)) note({ failed: status.failed + 1, lastError: error })
    throw new Error(`deshadow: ${error}`)
  }
  // A scheme of ours is read on the page (its handler lives here); an
  // http(s) tile is fetched and decoded in the worker.
  const source = async (): Promise<{ bitmap: ImageBitmap } | { url: string }> => {
    if (!own) return { url: imageUrl }
    const bitmap = await fetchTileBitmap(imageUrl, signal)
    if (!bitmap) throw new Error(`deshadow: no image tile at ${z}/${x}/${y}`)
    if (stale()) { bitmap.close(); throw aborted() }
    return { bitmap }
  }

  // The tiles around this one, for the sharpening's blur across the edges:
  // only for tiles the worker fetches itself (a scheme of ours has no cache
  // to read a neighbour from twice: its blur stops at the tile's edge).
  const around = (): (string | null)[] | undefined => {
    if (!(sharpen > 0) || own || sharpenOwnTileOnly()) return undefined
    const world = 2 ** z, list: (string | null)[] = []
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue
      const ny = y + dy
      list.push(ny < 0 || ny >= world ? null : expandTileTemplate(imageTemplate, z, (((x + dx) % world) + world) % world, ny, scheme === "tms"))
    }
    return list
  }

  // The image as served: not lit, and sharpened when that is asked.
  const asServed = async (): Promise<{ data: ImageBitmap }> => {
    if (!(sharpen > 0)) {
      const bitmap = await fetchTileBitmap(imageUrl, signal)
      if (!bitmap) throw new Error(`deshadow: no image tile at ${z}/${x}/${y}`)
      note({ passed: status.passed + 1 })
      return { data: bitmap }
    }
    const src = await source()
    const reply = await run({ kind: "tile", ...src, lightWidth: 0, lightHeight: 0, x0: 0, y0: 0, size: 0, params: { altitudeDeg: 45, sky: 0, strength: 0 }, sharpen, sharpenRadius, around: around() }, "bitmap" in src ? [src.bitmap] : [], signal)
    if (!("bitmap" in reply)) return failure(reply)
    if (stale()) { reply.bitmap.close(); throw aborted() }
    if (method !== "off" && show !== "original") note({ passed: status.passed + 1 })
    return { data: reply.bitmap }
  }

  if (method === "off" || show === "original") return asServed()
  const lt = z >= DESHADOW_MIN_ZOOM ? lightTileFor(z, x, y, n, +demMin, +lightMax) : null
  if (!lt) return asServed()
  const address: TileAddress = { imageTemplate, tms: scheme === "tms", dem, demMin: +demMin, lightMax: +lightMax, sun, buildings }
  const paint = show === "light"
  const [light, ref] = await Promise.all([
    demTileLight(dem, lt.z, lt.x, lt.y, sun, buildings),
    // The `full` method has no guard, so no reference; nor has the light view.
    paint || method === "full" || ownReferenceOnly() ? null : sharedReference(address, z, x, y),
  ])
  if (stale()) throw aborted()
  if (!light) return asServed()

  const win = lightWindow(light, n, lt.x0, lt.y0, lt.size)
  const correction: CorrectionParams = { altitudeDeg: sun.altitudeDeg, sky: +sky, strength: +strength, method: method as DeshadowMethod, ref }
  const src = await source()
  const reply = await run({ kind: "tile", ...src, ...win, size: lt.size, params: correction, paintLight: paint, sharpen, sharpenRadius, around: paint ? undefined : around() }, "bitmap" in src ? [src.bitmap, win.light.buffer] : [win.light.buffer], signal)
  if (!("bitmap" in reply)) return failure(reply)
  if (stale()) { reply.bitmap.close(); throw aborted() }
  msTotal += reply.ms
  note({ tiles: status.tiles + 1, msPerTile: msTotal / (status.tiles + 1) })
  return { data: reply.bitmap }
}

// ─── what each view draws, for the sidebar ──────────────────────────────────

/** What a view's basemap offers the shadow removal: its image tiles and its
 *  elevations, or why it cannot be applied. Published by RasterBasemapSource
 *  (the one place that resolves both), read by the sidebar's control and by
 *  "Estimate from the image". */
export interface DeshadowView {
  image: { template: string; scheme?: "xyz" | "tms"; tileSize: number; maxzoom?: number } | null
  dem: DeshadowDem | null
  /** Why the removal is not applied to this view, when it is not. */
  reason?: "vector" | "no-tiles" | "no-dem" | "none"
  /** The day the image was taken, when the basemap's date is a real capture
   *  day (epoch ms): the estimate then stays on that day's sun path. */
  captureDayMs?: number
  /** The time it was taken (epoch ms) and the sun then, when the source's
   *  metadata gives them (a STAC item): no search is needed. */
  captureTimeMs?: number
  captureSun?: Sun
}
let views: Record<string, DeshadowView> = {}
const viewListeners = new Set<() => void>()
export function publishDeshadowView(viewId: string, view: DeshadowView | null): void {
  const next = { ...views }
  if (view) next[viewId] = view; else delete next[viewId]
  views = next
  for (const l of viewListeners) l()
}
export const deshadowViewStore = {
  subscribe: (l: () => void) => { viewListeners.add(l); return () => { viewListeners.delete(l) } },
  getSnapshot: () => views,
}
