// Registers `meteofrance://<layer>/{z}/{x}/{y}` (lib/meteofrance.ts) with
// MapLibre and the app's protocol registry, and holds the one fetch every
// Météo-France call goes through (tiles, capabilities, the BERA card, the key
// test). Imported for its side effect by MapSources.tsx: no request is made
// until a tile of the scheme is asked for.
//
// A tile is cut from ONE picture of the layer's whole domain (domainRequest)
// for the current run and hour at the level of detail its zoom needs: a map
// of 9 overlays at zoom 4 sends 9 GetMaps and 4 GetCapabilities, where it sent
// one GetMap per tile and layer (about 60) and as many CORS preflights in the
// same second, which got this browser's address flagged by the firewall in
// front of the gateway (see lib/meteofrance.ts). The pictures are kept in
// memory (decoded, MEM_BUDGET bytes) and in IndexedDB (the PNG, a day).
//
// Every request: the key as `?apikey=` (no preflight), one line for the whole
// host (2 at a time, 250 ms apart), the free tier's 50 a minute per API, one
// retry after a 429 at the next minute. An HTML answer (or a fetch the
// browser refused, which is what that HTML looks like from a page: no CORS
// headers) pauses every Météo-France request for firewallPauseMs, with one
// toast, and nothing retries in a loop.
import { getDefaultStore } from "jotai"
import { pushToast } from "@/components/ui/toast"
import { registerProtocol } from "./protocol-registry"
import { meteoFranceKeyAtom } from "./settings-atoms"
import { toTileImage } from "./tile-image"
import {
  METEOFRANCE_SCHEME, MF_LAYERS, createQueue, createRateLimiter, domainRequest, firewallPauseMs, getCapabilitiesUrl, getMapUrl,
  intersectBbox, isFirewallAnswer, layerDimensions, levelForZoom, parseMeteoFranceUrl, pickDims, resampleToMercator, tileBbox, withKey,
  type MfApi, type MfDims, type MfLayer,
} from "./meteofrance"

/** The size the entries declare (tileSize 512). */
const TILE = 512
const CAPS_TTL_MS = 10 * 60_000
/** Decoded pictures kept in memory: the finest over France is ~24 MB. */
const MEM_BUDGET = 160 * 1024 * 1024
const IDB_TTL_MS = 24 * 3600_000

const queue = createQueue(2, 250)
const limiters = new Map<MfApi, ReturnType<typeof createRateLimiter>>()
const limiterOf = (api: MfApi) => {
  let l = limiters.get(api)
  if (!l) { l = createRateLimiter(); limiters.set(api, l) }
  return l
}

export const meteoFranceKey = (): string => getDefaultStore().get(meteoFranceKeyAtom).trim()

// ── The firewall pause ──────────────────────────────────────────────────────

const PAUSE_KEY = "tv-meteofrance-firewall"
let pause: { until: number; strikes: number } = (() => {
  try { const v = JSON.parse(localStorage.getItem(PAUSE_KEY) ?? "null"); if (v && typeof v.until === "number") return v } catch { /* no storage */ }
  return { until: 0, strikes: 0 }
})()

/** Thrown, without a request, while the overlays are paused. */
export class MfBlockedError extends Error {
  constructor(public until: number) {
    super(`Météo-France's firewall is blocking this browser; retry after ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`)
  }
}

/** Until when Météo-France requests are paused (0 when they are not). */
export const meteoFrancePausedUntil = () => (pause.until > Date.now() ? pause.until : 0)

function tripFirewall() {
  if (pause.until > Date.now()) return
  // A block soon after the last pause ended counts as one more in a row.
  const strikes = Date.now() - pause.until < 30 * 60_000 ? pause.strikes + 1 : 1
  pause = { until: Date.now() + firewallPauseMs(strikes), strikes }
  try { localStorage.setItem(PAUSE_KEY, JSON.stringify(pause)) } catch { /* no storage */ }
  const min = Math.round(firewallPauseMs(strikes) / 60_000)
  pushToast({
    key: "meteofrance-firewall", tone: "warn", duration: 20000,
    title: "Météo-France's firewall is rate-limiting this browser",
    body: `Its bot protection answered a challenge page instead of the data, for every Météo-France request from this address (also in other tabs and scripts). The app stops asking for ${min} min; then switch the overlays off and on. Fewer Météo-France overlays at once helps.`,
  })
}

/** A Météo-France request with the key from Settings (see the file's top). */
export async function mfFetch(url: string, signal?: AbortSignal, key = meteoFranceKey()): Promise<Response> {
  if (!key) throw new Error("Météo-France: no API key (Settings, API keys)")
  const api = (new URL(url).pathname.split("/")[2] ?? "") as MfApi
  for (let attempt = 0; ; attempt++) {
    if (meteoFrancePausedUntil()) throw new MfBlockedError(pause.until)
    await limiterOf(api)(signal)
    let r: Response
    try {
      r = await queue(() => {
        if (meteoFrancePausedUntil()) throw new MfBlockedError(pause.until)
        signal?.throwIfAborted()
        return fetch(withKey(url, key), { signal, credentials: "omit", referrerPolicy: "no-referrer" })
      })
    } catch (e) {
      // From a page the challenge page is a refused fetch (no CORS headers).
      if (e instanceof TypeError && !signal?.aborted && (typeof navigator === "undefined" || navigator.onLine !== false)) tripFirewall()
      throw e
    }
    if (isFirewallAnswer(r.headers.get("content-type"))) {
      tripFirewall()
      throw new MfBlockedError(pause.until)
    }
    if (r.ok && pause.strikes) { pause = { until: 0, strikes: 0 }; try { localStorage.removeItem(PAUSE_KEY) } catch { /* no storage */ } }
    if (r.status !== 429 || attempt > 0) return r
    await new Promise<void>((res) => {
      const id = setTimeout(done, 60_000 - (Date.now() % 60_000) + 1000)
      function done() { clearTimeout(id); signal?.removeEventListener("abort", done); res() }
      signal?.addEventListener("abort", done, { once: true })
    })
  }
}

// ── Capabilities: the run and the hour ──────────────────────────────────────

const caps = new Map<string, { at: number; key: string; xml: Promise<string> }>()

function capabilities(service: string, key: string): Promise<string> {
  const hit = caps.get(service)
  if (hit && hit.key === key && Date.now() - hit.at < CAPS_TTL_MS) return hit.xml
  const xml = mfFetch(getCapabilitiesUrl(service), undefined, key).then((r) => {
    if (!r.ok) throw new Error(`Météo-France GetCapabilities: HTTP ${r.status}`)
    return r.text()
  })
  const entry = { at: Date.now(), key, xml }
  caps.set(service, entry)
  xml.catch(() => { if (caps.get(service) === entry) caps.delete(service) })
  return xml
}

/** The layer name and dimensions to ask for now; the bare name and the
 *  service's defaults when the capabilities do not answer or do not list it. */
async function resolve(layer: MfLayer, key: string): Promise<{ name: string; dims: MfDims }> {
  try {
    const found = layerDimensions(await capabilities(layer.service, key), layer.layer)
    if (found) return { name: found.name, dims: pickDims(found.dims, Date.now(), layer.elevation) }
  } catch (e) {
    if (e instanceof MfBlockedError || /HTTP 40[13]/.test(String(e))) throw e
  }
  return { name: layer.layer, dims: layer.elevation !== undefined ? { elevation: String(layer.elevation) } : {} }
}

// ── The pictures: memory, IndexedDB, then one GetMap ────────────────────────

interface Picture { data: Uint8ClampedArray; width: number; height: number; bbox: [number, number, number, number] }

const mem = new Map<string, Promise<Picture>>()
const memBytes = new Map<string, number>()
function remember(id: string, p: Promise<Picture>) {
  mem.set(id, p)
  p.then((pic) => {
    if (mem.get(id) !== p) return
    memBytes.set(id, pic.data.byteLength)
    let total = 0
    for (const b of memBytes.values()) total += b
    // Oldest first (a Map keeps insertion order; a hit re-inserts).
    for (const old of [...memBytes.keys()]) {
      if (total <= MEM_BUDGET || old === id) break
      total -= memBytes.get(old)!
      memBytes.delete(old); mem.delete(old)
    }
  }, () => { if (mem.get(id) === p) mem.delete(id) })
}

const DB_NAME = "terrain-viewer-meteofrance", STORE = "pictures"
let dbp: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise<IDBDatabase>((res, rej) => {
    if (typeof indexedDB === "undefined") { rej(new Error("no IndexedDB")); return }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" })
    req.onsuccess = () => {
      const d = req.result
      // Drop what is older than a day: earlier runs and hours.
      try {
        const tx = d.transaction(STORE, "readwrite")
        const cur = tx.objectStore(STORE).openCursor()
        cur.onsuccess = () => { const c = cur.result; if (!c) return; if (Date.now() - c.value.at > IDB_TTL_MS) c.delete(); c.continue() }
      } catch { /* best effort */ }
      res(d)
    }
    req.onerror = () => rej(req.error)
  })
  return dbp
}
async function idbGet(id: string): Promise<Blob | null> {
  try {
    const d = await db()
    return await new Promise((res) => {
      const req = d.transaction(STORE).objectStore(STORE).get(id)
      req.onsuccess = () => res(req.result?.blob ?? null)
      req.onerror = () => res(null)
    })
  } catch { return null }
}
async function idbPut(id: string, blob: Blob) {
  try { (await db()).transaction(STORE, "readwrite").objectStore(STORE).put({ id, blob, at: Date.now() }) } catch { /* best effort */ }
}

async function decode(blob: Blob, width: number, height: number): Promise<Uint8ClampedArray> {
  const bmp = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(bmp, 0, 0, width, height)
  bmp.close()
  return ctx.getImageData(0, 0, width, height).data
}

function picture(layer: MfLayer, name: string, dims: MfDims, level: number, key: string): Promise<Picture> {
  const id = [layer.service, name, layer.style ?? "", dims.elevation ?? "", dims.reference_time ?? "", dims.time ?? "", level].join("|")
  const hit = mem.get(id)
  if (hit) {
    // Most recently used last, in both maps (eviction walks memBytes).
    mem.delete(id); mem.set(id, hit)
    const b = memBytes.get(id)
    if (b !== undefined) { memBytes.delete(id); memBytes.set(id, b) }
    return hit
  }
  const { bbox, width, height } = domainRequest(layer.bounds, level)
  const p = (async () => {
    let blob = await idbGet(id)
    if (!blob) {
      // Shared by every tile of the layer: not cancelled with any of them.
      const r = await mfFetch(getMapUrl({ service: layer.service, layer: name, style: layer.style }, bbox, width, height, dims), undefined, key)
      if (!r.ok) throw Object.assign(new Error(`Météo-France GetMap: HTTP ${r.status}`), { status: r.status })
      blob = await r.blob()
      if (!/^image\//.test(blob.type)) throw new Error(`Météo-France GetMap: ${blob.type || "no picture"}`)
      void idbPut(id, blob)
    }
    return { data: await decode(blob, width, height), width, height, bbox }
  })()
  remember(id, p)
  return p
}

const empty = () => toTileImage(new Uint8ClampedArray(TILE * TILE * 4), TILE)

registerProtocol(METEOFRANCE_SCHEME, async (params, controller) => {
  const t = parseMeteoFranceUrl(params.url)
  if (!t) throw new Error(`meteofrance: bad address ${params.url.slice(0, 120)}`)
  const layer = MF_LAYERS[t.id]
  if (!layer) throw new Error(`meteofrance: unknown layer ${t.id}`)
  const key = meteoFranceKey()
  if (!key) throw new Error("meteofrance: needs a Météo-France API key (Settings, API keys)")
  const tile = tileBbox(t.z, t.x, t.y)
  if (!intersectBbox(tile, layer.bounds)) return { data: await empty() }
  try {
    const { name, dims } = await resolve(layer, key)
    const pic = await picture(layer, name, dims, levelForZoom(layer.bounds, t.z, TILE), key)
    controller.signal.throwIfAborted()
    return { data: await toTileImage(resampleToMercator(pic.data, pic.width, pic.height, pic.bbox, t.z, t.x, t.y, TILE), TILE) }
  } catch (e) {
    // A failed tile stays empty; MapLibre asks again when the view next needs
    // it. The map's error handler (TerrainViewer onMapError) toasts a 429.
    const status = (e as { status?: number }).status
    throw Object.assign(new Error(`meteofrance ${t.id}: ${e instanceof Error ? e.message : e}`), { status, url: params.url })
  }
})
