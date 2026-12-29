// Shadow removal for an imagery basemap, registered as `deshadow://`: the
// image tile is fetched, the light the terrain received from one sun is
// computed from the DEM the view already reads (shading and cast shadows),
// and the image is divided by it (lib/deshadow.ts has the model, the docs
// page features/shadow-removal the method and its limits).
//
//   deshadow://<azimuth>/<altitude>/<sky>/<strength>/<encoding>/<dem tile size>/<dem minzoom>/<light maxzoom>/<xyz|tms>/<encoded DEM template>/<encoded image template>/{z}/{x}/{y}
//
// The light of a DEM tile is computed once (the app's shadow kernel in its
// worker pool, plus the incidence) and kept: every image tile over it, at any
// deeper zoom, reads its window in it. The image tile itself is fetched,
// decoded, corrected and turned into a bitmap in lib/deshadow-worker.ts.
import { appDemCore, formatUrlNumber, type UpstreamEncoding } from "./normal-derived-protocol"
import { customScheme, fetchTileBitmap } from "./protocol-registry"
import { computeShadowTile } from "./shadow-kernel"
import { shadowInput } from "@iconem/maplibre-dem-modes/lighting"
import { lightTileFor, tileLight, type CorrectionParams, type Sun } from "./deshadow"
import type { DeshadowEstimateJob, DeshadowEstimateResult, DeshadowJob, DeshadowReply } from "./deshadow-worker"

const DESHADOW_URL_RE = /^deshadow:\/\/(-?[\d.]+)\/(-?[\d.]+)\/([\d.]+)\/([\d.]+)\/(terrarium|mapbox)\/(\d+)\/(\d+)\/(\d+)\/(xyz|tms)\/([^/]+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

/** Under this zoom an image tile is passed through: a tile spans whole
 *  ranges, and what is drawn there is a composite of many days. */
export const DESHADOW_MIN_ZOOM = 8
/** The finest DEM zoom the light is computed at, for 512 px DEM tiles (one
 *  more for 256 px ones): about 5 m a pixel at 45 degrees of latitude, with
 *  shadows followed 2.5 km toward the sun. Finer, shadows would stop short. */
const LIGHT_MAXZOOM_512 = 14
const LIGHTS_KEPT = 48

export interface DeshadowDem { template: string; encoding: UpstreamEncoding; tileSize: number; minzoom?: number; maxzoom?: number }
export interface DeshadowSettings extends Sun { sky: number; strength: number }

export function lightMaxzoom(dem: Pick<DeshadowDem, "tileSize" | "maxzoom">): number {
  return Math.min(dem.maxzoom ?? 22, LIGHT_MAXZOOM_512 + (dem.tileSize >= 512 ? 0 : 1))
}

const settingsKey = (s: DeshadowSettings) => `${formatUrlNumber(s.azimuthDeg)}/${formatUrlNumber(s.altitudeDeg)}/${formatUrlNumber(s.sky)}/${formatUrlNumber(s.strength)}`

export function buildDeshadowUrl(imageTemplate: string, scheme: "xyz" | "tms" | undefined, dem: DeshadowDem, s: DeshadowSettings): string {
  return `deshadow://${settingsKey(s)}/${dem.encoding}/${dem.tileSize}/${dem.minzoom ?? 0}/${lightMaxzoom(dem)}/${scheme === "tms" ? "tms" : "xyz"}/${encodeURIComponent(dem.template)}/${encodeURIComponent(imageTemplate)}/{z}/{x}/{y}`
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
function run(job: JobBody, transfer: Transferable[], signal?: AbortSignal): Promise<DeshadowReply> {
  const id = nextId++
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

// ─── the light of a DEM tile ────────────────────────────────────────────────

const lights = new Map<string, Promise<Uint8Array | null>>()

/** E (bytes) of one DEM tile for one sun, n x n; null where the DEM has no
 *  tile. Kept: the image tiles over it share it. */
export function demTileLight(dem: DeshadowDem, z: number, x: number, y: number, sun: Sun): Promise<Uint8Array | null> {
  const key = `${dem.template}|${dem.encoding}|${dem.tileSize}|${z}/${x}/${y}|${formatUrlNumber(sun.azimuthDeg)}/${formatUrlNumber(sun.altitudeDeg)}`
  const hit = lights.get(key)
  if (hit) { lights.delete(key); lights.set(key, hit); return hit }
  const n = dem.tileSize
  const job = (async () => {
    // Its own signal: the tiles sharing this light come and go.
    const signal = new AbortController().signal
    const options = { azimuthDeg: sun.azimuthDeg, altitudeDeg: sun.altitudeDeg, radiusPx: n }
    const input = await shadowInput({ core: appDemCore, tiles: dem.template, encoding: dem.encoding, tileSize: n }, z, x, y, options, signal)
    let shadow: Uint8ClampedArray
    if (appDemCore.pool.inWorker()) shadow = await appDemCore.pool.compute("shadow", input)
    else { shadow = new Uint8ClampedArray(n * n * 4); computeShadowTile(input, shadow) }
    return tileLight(input.padded, input.stride, n, input.radiusPx, input.groundResM, sun, shadow)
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

// ─── the protocol ───────────────────────────────────────────────────────────

const aborted = () => new DOMException("Aborted", "AbortError")

export async function deshadowProtocol(params: { url: string }, abortController: AbortController): Promise<{ data: ImageBitmap }> {
  const m = params.url.match(DESHADOW_URL_RE)
  if (!m) throw new Error(`Invalid deshadow protocol URL: ${params.url.slice(0, 160)}`)
  const [, az, alt, sky, strength, encoding, nStr, demMin, lightMax, scheme, demEnc, imageEnc, zStr, xStr, yStr] = m
  const signal = abortController.signal
  const key = `${az}/${alt}/${sky}/${strength}`
  const stale = () => signal.aborted || (!!currentKey && key !== currentKey)
  const z = +zStr, x = +xStr, y = +yStr, n = +nStr
  const sun: Sun = { azimuthDeg: +az, altitudeDeg: +alt }
  const correction: CorrectionParams = { altitudeDeg: sun.altitudeDeg, sky: +sky, strength: +strength }
  const dem: DeshadowDem = { template: decodeURIComponent(demEnc), encoding: encoding as UpstreamEncoding, tileSize: n }
  const imageUrl = expandTileTemplate(decodeURIComponent(imageEnc), z, x, y, scheme === "tms")

  const asServed = async (): Promise<{ data: ImageBitmap }> => {
    const bitmap = await fetchTileBitmap(imageUrl, signal)
    if (!bitmap) throw new Error(`deshadow: no image tile at ${z}/${x}/${y}`)
    note({ passed: status.passed + 1 })
    return { data: bitmap }
  }

  const lt = z >= DESHADOW_MIN_ZOOM ? lightTileFor(z, x, y, n, +demMin, +lightMax) : null
  if (!lt) return asServed()
  const light = await demTileLight(dem, lt.z, lt.x, lt.y, sun)
  if (stale()) throw aborted()
  if (!light) return asServed()

  const win = lightWindow(light, n, lt.x0, lt.y0, lt.size)
  const own = customScheme(imageUrl)
  // A scheme of ours is read on the page (its handler lives here); an
  // http(s) tile is fetched and decoded in the worker.
  const bitmap = own ? await fetchTileBitmap(imageUrl, signal) : null
  if (own && !bitmap) throw new Error(`deshadow: no image tile at ${z}/${x}/${y}`)
  if (stale()) { bitmap?.close(); throw aborted() }
  const reply = await run({ kind: "tile", ...(bitmap ? { bitmap } : { url: imageUrl }), ...win, size: lt.size, params: correction }, bitmap ? [bitmap, win.light.buffer] : [win.light.buffer], signal)
  if ("bitmap" in reply) {
    if (stale()) { reply.bitmap.close(); throw aborted() }
    msTotal += reply.ms
    note({ tiles: status.tiles + 1, msPerTile: msTotal / (status.tiles + 1) })
    return { data: reply.bitmap }
  }
  const error = "error" in reply ? reply.error : "no tile"
  if (signal.aborted || /AbortError/.test(error)) throw aborted()
  // A missing tile (404 past the imagery's coverage) is not a failure to
  // report; a refused read is (TypeError: the server sends no CORS header).
  if (!("status" in reply && reply.status)) note({ failed: status.failed + 1, lastError: error })
  throw new Error(`deshadow: ${error}`)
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
