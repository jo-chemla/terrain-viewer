// Météo-France's keyed public API (portail-api.meteofrance.fr): the AROME,
// AROME-PI and ARPEGE forecast models as map overlays, and the day's BERA
// (avalanche bulletin) per massif. Read with a key the visitor types into
// Settings, API keys (meteoFranceKeyAtom); nothing here works without it.
//
// What was checked on 2026-12-06 (curl, and the portal's own WSO2 devportal
// REST API, which is public: /api/am/devportal/v3/apis and .../{id}/swagger):
//
// - Gateway: https://public-api.meteofrance.fr/public/<api>/... (WSO2 API
//   Manager). Every call answers 401 without credentials, WITH CORS open
//   (`Access-Control-Allow-Origin: *`, preflight allows the `apikey` and
//   `Authorization` headers), so a browser can call it directly.
// - Credentials: an API key of the portal's "API Key" type, sent as the
//   `apikey` header (the gateway's own 401 says so); an OAuth token as
//   `Authorization: Bearer` also works but expires hourly. The gateway also
//   reads `?apikey=` in the query (an invalid key there answers "Invalid
//   Credentials", 900901, where none answers "Missing Credentials", 900902).
//   Since 2026-12-07 the app sends it in the query (withKey: no CORS
//   preflight), never in the page's own address.
// - A firewall (F5 BIG-IP ASM: `TS…` cookies, a `bobcmn` script, "Your
//   support ID is …", an image captcha) sits in front of the gateway. Once it
//   flags an address, every GET from it, keyed or not and to any API, gets
//   its HTML challenge with a 200 and no CORS headers (the browser shows CORS
//   errors), while the preflight still passes. Seen 2026-12-07 after a map of
//   9 overlays sent ~60 GetMaps plus their preflights in a second. Hence one
//   picture per layer and hour (domainRequest), one line for the whole host
//   (createQueue) and a pause with a toast when the firewall answers.
// - Each API is subscribed separately on the portal (AROME, AROME-PI, ARPEGE,
//   DonneesPubliquesBRA). Unsubscribed: 403 (900908). The free tier is
//   "50PerMin": 50 requests a minute per API (the devportal lists that tier,
//   and only that one, on AROME and DPBRA). Over it: 429.
// - WMS (from the swagger): version 1.3.0 only, CRS EPSG:4326 only (so the
//   bbox is lat,lon: "37.5,-12,55.4,16"), PNG only; `reference_time` (the
//   run), `time` (the forecast instant), `elevation` (a height level) and
//   `styles` are optional and listed by GetCapabilities.
// - Read with a real key on 2026-12-07 (trimmed copies in
//   lib/fixtures/meteofrance-caps-*.xml): every layer name below is listed;
//   `reference_time` and `time` are plain comma lists of ISO instants
//   (`2026-12-07T03:00:00Z`, no intervals), about four days of runs (AROME
//   every 3 h, ARPEGE every 6 h, AROME-PI every 15 min), `default` = the
//   latest run and the current hour; the gusts list `elevation` 10 only and
//   the temperature 2 only; MaxWidth 3072, MaxHeight 2048. A GetMap answers
//   in 0.2-1 s. Pixels are square in degrees (see partRequest).
// - The 5-minute radar mosaic (DonneesPubliquesRadar, DPPaquetRadar) is HDF5
//   only: no picture the map can draw without an HDF5 decoder. AROME-PI's
//   precipitation rate (15-minute nowcast steps, 1.3 km) stands in for it.
//
// No MapLibre or DOM here (lib/meteofrance.test.ts runs it in Node): the
// scheme is registered by lib/meteofrance-protocol.ts, the BERA card is
// components/LayersAndSources/BeraCard.tsx.

export const MF_API = "https://public-api.meteofrance.fr/public"
export const MF_PORTAL_URL = "https://portail-api.meteofrance.fr/"
export const METEOFRANCE_SCHEME = "meteofrance"
/** The free tier's limit, per API (per subscription). */
export const MF_REQUESTS_PER_MINUTE = 50

/** [west, south, east, north] in degrees. */
export type Bbox = [number, number, number, number]

/** The APIs this file uses, by the context the gateway serves them under. */
export type MfApi = "arome" | "aromepi" | "arpege" | "DPBRA"

const AROME_001 = "arome/1.0/wms/MF-NWP-HIGHRES-AROME-001-FRANCE-WMS"
const AROME_0025 = "arome/1.0/wms/MF-NWP-HIGHRES-AROME-0025-FRANCE-WMS"
const AROMEPI_001 = "aromepi/1.0/wms/MF-NWP-HIGHRES-AROMEPI-001-FRANCE-WMS"
const ARPEGE_01_EUROPE = "arpege/1.0/wms/MF-NWP-GLOBAL-ARPEGE-01-EUROPE-WMS"
/** The domains of the swagger's example bbox per service. */
const FRANCE: Bbox = [-12, 37.5, 16, 55.4]
const EUROPE: Bbox = [-32, 20, 42, 72]

export interface MfLayer {
  /** The WMS service, relative to MF_API (…/GetMap, …/GetCapabilities follow). */
  service: string
  layer: string
  /** The WMS style: the filled one where the layer lists several (its
   *  default is often isolines only). */
  style?: string
  /** A height level (`elevation`), metres above ground: 10 for the gusts. */
  elevation?: number
  /** The model's domain: tiles outside it are not asked for. */
  bounds: Bbox
}

/** The Library's Météo-France overlays, by the id in their address
 *  (`meteofrance://<id>/{z}/{x}/{y}`). */
export const MF_LAYERS: Record<string, MfLayer> = {
  "arome-snow-depth": { service: AROME_001, layer: "SNOW_DEPTH__GROUND_OR_WATER_SURFACE", bounds: FRANCE },
  // Its default style (NEIGE__GROUND__NO_SHADING) draws isolines only.
  "arome-snowfall": { service: AROME_001, layer: "TOTAL_SNOW_PRECIPITATION__GROUND_OR_WATER_SURFACE", style: "NEIGE__GROUND__RADAR_SHADING", bounds: FRANCE },
  "arome-gust": { service: AROME_001, layer: "WIND_SPEED_GUST__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND", style: "FF_RAF__HEIGHT__SHADING", elevation: 10, bounds: FRANCE },
  "arome-temperature": { service: AROME_001, layer: "TEMPERATURE__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND", style: "T__HEIGHT__SHADING", elevation: 2, bounds: FRANCE },
  // The 0 °C isotherm is on the 2.5 km grid only (not in the 1.3 km layer
  // list). No style listed: labelled isolines every 300 m, no fill.
  "arome-freezing-level": { service: AROME_0025, layer: "ALTITUDE_TEMPERATURE__ISOTHERMAL_LEVEL_27315", bounds: FRANCE },
  "aromepi-precipitation-rate": { service: AROMEPI_001, layer: "TOTAL_PRECIPITATION_RATE__GROUND_OR_WATER_SURFACE", style: "RFLCTVT_MAX__GROUND__SHADING", bounds: FRANCE },
  "arpege-snow-depth": { service: ARPEGE_01_EUROPE, layer: "SNOW_DEPTH__GROUND_OR_WATER_SURFACE", bounds: EUROPE },
  "arpege-gust": { service: ARPEGE_01_EUROPE, layer: "WIND_SPEED_GUST__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND", style: "FF_RAF__HEIGHT__SHADING", elevation: 10, bounds: EUROPE },
  "arpege-freezing-level": { service: ARPEGE_01_EUROPE, layer: "ALTITUDE_TEMPERATURE__ISOTHERMAL_LEVEL_27315", bounds: EUROPE },
}

/** The API (and so the rate limit and subscription) of a service path. */
export const apiOf = (service: string): MfApi => service.split("/")[0] as MfApi

// ── Addresses ───────────────────────────────────────────────────────────────

const URL_RE = /^meteofrance:\/\/([a-z0-9-]+)\/(\d+)\/(\d+)\/(\d+)\/?$/

/** Layer id, z, x, y of a `meteofrance://<id>/{z}/{x}/{y}` address. */
export function parseMeteoFranceUrl(url: string): { id: string; z: number; x: number; y: number } | null {
  const m = URL_RE.exec(url)
  return m ? { id: m[1], z: +m[2], x: +m[3], y: +m[4] } : null
}

const tile2lon = (x: number, n: number) => (x / n) * 360 - 180
const tile2lat = (y: number, n: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI

/** A Web Mercator tile's extent in degrees. */
export function tileBbox(z: number, x: number, y: number): Bbox {
  const n = 2 ** z
  return [tile2lon(x, n), tile2lat(y + 1, n), tile2lon(x + 1, n), tile2lat(y, n)]
}

/** The overlap of two extents, null when they do not meet. */
export function intersectBbox(a: Bbox, b: Bbox): Bbox | null {
  const w = Math.max(a[0], b[0]), s = Math.max(a[1], b[1]), e = Math.min(a[2], b[2]), n = Math.min(a[3], b[3])
  return w < e && s < n ? [w, s, e, n] : null
}

export interface MfDims { reference_time?: string; time?: string; elevation?: string }

/** A GetMap of a lon/lat extent: WMS 1.3.0 in EPSG:4326, so the bbox is
 *  south,west,north,east. No `request` parameter: the path names it. */
export function getMapUrl(layer: Pick<MfLayer, "service" | "layer" | "style">, bbox: Bbox, width: number, height: number, dims: MfDims = {}): string {
  const q = new URLSearchParams({
    service: "WMS", version: "1.3.0", layers: layer.layer, styles: layer.style ?? "", crs: "EPSG:4326",
    bbox: [bbox[1], bbox[0], bbox[3], bbox[2]].map((v) => +v.toFixed(6)).join(","),
    width: String(width), height: String(height), format: "image/png", transparent: "true",
  })
  for (const k of ["reference_time", "time", "elevation"] as const) if (dims[k]) q.set(k, dims[k]!)
  return `${MF_API}/${layer.service}/GetMap?${q}`
}

export function getCapabilitiesUrl(service: string): string {
  return `${MF_API}/${service}/GetCapabilities?service=WMS&version=1.3.0&language=eng`
}

/** The services' MaxWidth and MaxHeight (GetCapabilities, all four). */
export const MF_MAX_WIDTH = 3072
export const MF_MAX_HEIGHT = 2048

/** The GetMap for the part `part` of a tile `tile` drawn at `size` px.
 *
 *  Météo-France's WMS keeps its pixels square in degrees: asked for a box
 *  whose width/height in pixels differs from its lon/lat ratio, it draws the
 *  whole box at the scale of the tighter side, anchored bottom-left, and
 *  leaves the rest transparent (a 512 x 512 tile at 46° N came back with its
 *  top 155 rows empty and the map squashed under them: checked 2026-12-07).
 *  So the pixel is one size in degrees both ways (the finer of the tile's
 *  two, so neither direction is coarser than the tile; capped by the service
 *  maximum), and the box grows north and east to whole pixels. */
export function partRequest(tile: Bbox, part: Bbox, size: number): { bbox: Bbox; width: number; height: number } {
  const lon = part[2] - part[0], lat = part[3] - part[1]
  const deg = Math.max(Math.min((tile[2] - tile[0]) / size, (tile[3] - tile[1]) / size), lon / MF_MAX_WIDTH, lat / MF_MAX_HEIGHT)
  const width = Math.max(1, Math.ceil(lon / deg - 1e-6)), height = Math.max(1, Math.ceil(lat / deg - 1e-6))
  return { bbox: [part[0], part[1], part[0] + width * deg, part[1] + height * deg], width, height }
}

// ── One picture per layer and hour ──────────────────────────────────────────
//
// The tiles are cut in the browser from ONE GetMap of the model's whole domain
// per layer, run, hour and level of detail, never one GetMap per tile.
// Seen 2026-12-07: a map of 9 overlays at zoom 4 asked for about 60
// GetMaps in the same second (plus as many CORS preflights, one per distinct
// address), and the F5 firewall in front of the gateway then answered every
// request from that address, keyed or not, with its HTML bot challenge (no
// CORS headers, so the browser reports CORS errors). Three levels per layer:
// the finest is the service's largest picture (3072 x 2048), which over France
// is 0.0091° a pixel, about the AROME grid (0.01°): it covers zoom 6 and 7.

/** Levels of detail per layer: 0 is the service maximum, each next one half. */
export const MF_LEVELS = 3

/** The GetMap of a model's whole domain at a level: square pixels in degrees
 *  (as partRequest), the box grown north and east to whole pixels. */
export function domainRequest(domain: Bbox, level: number): { bbox: Bbox; width: number; height: number; deg: number } {
  const lon = domain[2] - domain[0], lat = domain[3] - domain[1]
  const deg = Math.max(lon / MF_MAX_WIDTH, lat / MF_MAX_HEIGHT) * 2 ** level
  const width = Math.max(1, Math.ceil(lon / deg - 1e-6)), height = Math.max(1, Math.ceil(lat / deg - 1e-6))
  return { bbox: [domain[0], domain[1], domain[0] + width * deg, domain[1] + height * deg], width, height, deg }
}

/** The coarsest level still about as fine as a tile of zoom `z` drawn at
 *  `size` px (its longitude pixel, a quarter coarser allowed). */
export function levelForZoom(domain: Bbox, z: number, size: number): number {
  const tileDeg = 360 / 2 ** z / size
  for (let k = MF_LEVELS - 1; k > 0; k--) if (domainRequest(domain, k).deg <= tileDeg * 1.25) return k
  return 0
}

/** The address with the key as `apikey` in the query, which the gateway
 *  reads as well as the header: a GET with no custom header is a CORS
 *  "simple request", with no preflight (an OPTIONS before every distinct
 *  address, which doubled the requests the firewall saw). The key shows in
 *  this browser's network panel only: the page's own address never holds it,
 *  and the request goes to Météo-France alone. */
export function withKey(url: string, key: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}apikey=${encodeURIComponent(key)}`
}

/** Whether an answer is the firewall's bot challenge rather than the API's:
 *  an HTML page (the gateway itself answers JSON errors, XML or pictures). */
export function isFirewallAnswer(contentType: string | null, body = ""): boolean {
  return /text\/html/i.test(contentType ?? "") || /window\["bobcmn"\]|Your support ID is/.test(body)
}

/** How long the overlays pause after the firewall answered: 10 minutes the
 *  first time, doubled at each new block in a row, an hour at most. */
export const firewallPauseMs = (strikes: number) => Math.min(60, 10 * 2 ** Math.max(0, strikes - 1)) * 60_000

/** At most `concurrency` tasks at once, each started `gapMs` after the one
 *  before: the whole host in one line, so a map never sends a burst. */
export function createQueue(concurrency = 2, gapMs = 250, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let running = 0, lastStart = -Infinity
  const waiting: (() => void)[] = []
  const next = () => { if (running < concurrency && waiting.length) { running++; waiting.shift()!() } }
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    await new Promise<void>((res) => { waiting.push(res); next() })
    try {
      const wait = lastStart + gapMs - now()
      if (wait > 0) { lastStart += gapMs; await sleep(wait) } else lastStart = now()
      return await task()
    } finally {
      running--
      next()
    }
  }
}

/** A plate carrée picture of `src` (lon/lat extent) resampled onto the Web
 *  Mercator tile z/x/y at `size` px: nearest pixel, transparent outside. */
export function resampleToMercator(src: Uint8ClampedArray, sw: number, sh: number, srcBbox: Bbox, z: number, x: number, y: number, size: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(size * size * 4)
  const n = 2 ** z
  const [w, s, e, nn] = srcBbox
  const cols = new Int32Array(size)
  for (let c = 0; c < size; c++) {
    const lon = tile2lon(x + (c + 0.5) / size, n)
    const sc = Math.floor(((lon - w) / (e - w)) * sw)
    cols[c] = sc >= 0 && sc < sw ? sc : -1
  }
  for (let r = 0; r < size; r++) {
    const lat = tile2lat(y + (r + 0.5) / size, n)
    const sr = Math.floor(((nn - lat) / (nn - s)) * sh)
    if (sr < 0 || sr >= sh) continue
    for (let c = 0; c < size; c++) {
      const sc = cols[c]
      if (sc < 0) continue
      const i = (sr * sw + sc) * 4, o = (r * size + c) * 4
      out[o] = src[i]; out[o + 1] = src[i + 1]; out[o + 2] = src[i + 2]; out[o + 3] = src[i + 3]
    }
  }
  return out
}

// ── GetCapabilities: the run and the hour to draw ───────────────────────────

const ISO_DURATION_RE = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/

function durationMs(p: string): number {
  const m = ISO_DURATION_RE.exec(p)
  if (!m) return 0
  return (((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 60 + +(m[3] ?? 0)) * 60 + +(m[4] ?? 0)) * 1000
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z")

/** The values of a WMS dimension: a comma list of values and of
 *  start/end/period intervals (expanded, `cap` values at most). */
export function dimensionValues(text: string, cap = 2000): string[] {
  const out: string[] = []
  for (const raw of text.split(",")) {
    const item = raw.trim()
    if (!item) continue
    const parts = item.split("/")
    if (parts.length === 3) {
      const a = Date.parse(parts[0]), b = Date.parse(parts[1]), step = durationMs(parts[2])
      if (Number.isFinite(a) && Number.isFinite(b) && step > 0) {
        for (let t = a; t <= b && out.length < cap; t += step) out.push(iso(t))
        continue
      }
    }
    if (out.length < cap) out.push(item)
  }
  return out
}

export interface CapsDimension { default?: string; values: string[] }

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")

/** The dimensions of a named layer of a WMS 1.3.0 capabilities document
 *  (the layer's own block), and the layer's exact name. Layers named `<name>___<run>`
 *  (the WCS coverage pattern) count as the named layer, the latest run kept. */
export function layerDimensions(xml: string, name: string): { name: string; dims: Record<string, CapsDimension> } | null {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const nameRe = new RegExp(`<Name>\\s*(${esc}(?:___[^<\\s]+)?)\\s*</Name>`, "g")
  let found: { at: number; name: string } | null = null
  for (let m = nameRe.exec(xml); m; m = nameRe.exec(xml)) {
    if (!found || m[1] > found.name) found = { at: m.index, name: m[1] }
  }
  if (!found) return null
  const end = xml.indexOf("</Layer>", found.at)
  const own = xml.slice(found.at, end < 0 ? undefined : end)
  const dims: Record<string, CapsDimension> = {}
  const read = (block: string) => {
    const re = /<Dimension\b([^>]*)>([^<]*)<\/Dimension>/g
    for (let m = re.exec(block); m; m = re.exec(block)) {
      const key = /\bname="([^"]+)"/i.exec(m[1])?.[1]?.toLowerCase()
      if (!key || dims[key]) continue
      const def = /\bdefault="([^"]*)"/i.exec(m[1])?.[1]
      dims[key] = { ...(def ? { default: decode(def) } : {}), values: dimensionValues(decode(m[2])) }
    }
  }
  // Its own dimensions only: Météo-France's root layer has none, and a
  // fallback to the whole document would hand it another layer's.
  read(own)
  return { name: found.name, dims }
}

/** The run and the instant to ask for: the run the service names as its
 *  default, else the latest it lists; the listed instant nearest `nowMs` not
 *  before that run; the height level asked for, else the nearest listed. */
export function pickDims(dims: Record<string, CapsDimension>, nowMs: number, elevation?: number): MfDims {
  const out: MfDims = {}
  const ref = dims["reference_time"]
  if (ref?.values.length || ref?.default) {
    out.reference_time = ref.default || [...ref.values].sort().at(-1)
  }
  const time = dims["time"]
  if (time?.values.length) {
    const refMs = out.reference_time ? Date.parse(out.reference_time) : -Infinity
    const ok = time.values.filter((v) => Number.isFinite(Date.parse(v)) && Date.parse(v) >= refMs)
    const list = ok.length ? ok : time.values
    let best = list[0], bestD = Infinity
    for (const v of list) {
      const d = Math.abs(Date.parse(v) - nowMs)
      if (d < bestD) { best = v; bestD = d }
    }
    out.time = best
  } else if (time?.default) out.time = time.default
  if (elevation !== undefined) {
    const el = dims["elevation"]?.values.map(Number).filter(Number.isFinite) ?? []
    out.elevation = String(el.length && !el.includes(elevation) ? el.reduce((a, b) => (Math.abs(b - elevation) < Math.abs(a - elevation) ? b : a)) : elevation)
  }
  return out
}

// ── Rate limit ──────────────────────────────────────────────────────────────

/** A sliding one-minute window of `perMinute` requests: `acquire()` resolves
 *  when one more fits. One per API, since the free tier counts per API.
 *
 *  A request whose `signal` aborts while it waits (a tile MapLibre dropped
 *  because the map moved on) leaves the queue without taking a slot, so a
 *  pan across France does not spend the next minutes on tiles no longer in
 *  view. Without that, every tile asked for on the way stayed in line and
 *  took its slot after it had been cancelled. */
export function createRateLimiter(perMinute = MF_REQUESTS_PER_MINUTE, now: () => number = Date.now, sleep: (ms: number, signal?: AbortSignal) => Promise<void> = abortableSleep) {
  const sent: number[] = []
  let chain: Promise<void> = Promise.resolve()
  return function acquire(signal?: AbortSignal): Promise<void> {
    const turn = chain.then(async () => {
      for (;;) {
        signal?.throwIfAborted()
        const t = now()
        while (sent.length && t - sent[0] >= 60_000) sent.shift()
        if (sent.length < perMinute) { sent.push(t); return }
        await sleep(60_000 - (t - sent[0]) + 5, signal)
      }
    })
    chain = turn.catch(() => {})
    return turn
  }
}

/** setTimeout as a promise that ends early (resolving) when `signal` aborts:
 *  the caller's loop then sees the abort. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const id = setTimeout(done, ms)
    function done() { clearTimeout(id); signal?.removeEventListener("abort", done); resolve() }
    signal?.addEventListener("abort", done, { once: true })
  })
}

// ── The key test ────────────────────────────────────────────────────────────

/** One cheap request per API, to tell whether the key opens it. Checked
 *  with a real key on 2026-12-07: the three GetMaps without a layer answer
 *  the backend's 400 "Check parameters error" (234 bytes), the BERA of a
 *  massif that does not exist its 404 "no matching blob" (29 bytes; the list
 *  of massifs it replaced is 375 KB); a wrong key answers 401 (900901). */
export const MF_KEY_PROBES: { api: MfApi; label: string; url: string }[] = [
  { api: "arome", label: "AROME", url: `${MF_API}/${AROME_001}/GetMap?service=WMS&version=1.3.0` },
  { api: "aromepi", label: "AROME-PI", url: `${MF_API}/${AROMEPI_001}/GetMap?service=WMS&version=1.3.0` },
  { api: "arpege", label: "ARPEGE", url: `${MF_API}/${ARPEGE_01_EUROPE}/GetMap?service=WMS&version=1.3.0` },
  { api: "DPBRA", label: "BERA (DonneesPubliquesBRA)", url: `${MF_API}/DPBRA/v1/massif/BRA?id-massif=0&format=xml` },
]

export type ProbeResult = "ok" | "bad-key" | "not-subscribed" | "throttled" | "blocked" | "error"

/** Whether a probe's result is worth asking once more: a server error or no
 *  answer at all (ARPEGE once answered a 5xx to a good key), never a refusal. */
export const retryProbe = (r: ProbeResult) => r === "error"

/** What a probe's answer says. The gateway's codes: 900901/900902 bad or
 *  missing credentials (401), 900908 not subscribed (403), 900800/900802
 *  throttled (429). Anything the gateway let through (200, or the backend's
 *  400 for the probe's missing parameters) means the key opens that API. */
export function classifyProbe(status: number, body = "", contentType: string | null = null): ProbeResult {
  if (isFirewallAnswer(contentType, body)) return "blocked"
  if (status === 401 || /"code"\s*:\s*"?90090[12]/.test(body)) return "bad-key"
  if (status === 403 || /"code"\s*:\s*"?900908/.test(body)) return "not-subscribed"
  if (status === 429) return "throttled"
  if (status >= 200 && status < 500) return "ok"
  // 5xx, or 0 for a request that got no answer (network, CORS on an error page).
  return "error"
}

// ── BERA ────────────────────────────────────────────────────────────────────

/** Météo-France's massif number of an EAWS region id (FR-03 → 3), null for
 *  any other region: EAWS numbers the French massifs as Météo-France does. */
export function beraMassifNumber(eawsId: string): number | null {
  const m = /^FR-(\d{2})$/.exec(eawsId)
  return m ? Number(m[1]) : null
}

/** The day's bulletin of a massif, through the keyed API. */
export function beraApiUrl(massif: number, format: "xml" | "pdf"): string {
  return `${MF_API}/DPBRA/v1/massif/BRA?id-massif=${massif}&format=${format}`
}

export interface BeraSummary {
  massif: string
  /** When it was issued, and until when it holds (local time, no zone). */
  issued: string
  validUntil: string
  /** The levels: one, or one below and one above `altitude` m; `evolution`
   *  is the level it turns to later in the day (EVOLURISQUE), when given. */
  levels: { level: number; where: string; evolution?: number }[]
  maxLevel: number | null
  altitude?: number
  riskComment: string
  /** The aspects the bulletin marks (N, NE, …), all eight when all are. */
  aspects: string[]
  /** The forecaster's note on the aspects (PENTE COMMENTAIRE), often empty. */
  aspectsComment: string
  /** The typical avalanche situations (SitAvalTyp SAT1, SAT2), as EAWS
   *  avalanche problems. */
  problems: string[]
  /** Spontaneous and skier-triggered avalanches, in a line each. */
  natural: string
  accidental: string
  /** The snowpack stability title and its full text. */
  stabilityTitle: string
  stabilityText: string
  snowQuality: string
  /** Snow depth by elevation, cm on the north and south sides. */
  snowDepth: { altitude: number; north: number; south: number }[]
  snowLimit: { north?: number; south?: number }
  /** The next day: its highest level and the trend. */
  nextDay: { maxLevel: number | null; text: string; comment: string; date: string }
  /** The 0 °C isotherm forecast, metres, by time. */
  freezingLevel: { at: string; metres: number }[]
}

const ASPECTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]

/** Météo-France's typical avalanche situations (SitAvalTyp), numbered in
 *  the order of the EAWS avalanche problems. Checked against the live
 *  bulletins of 2026-12-06: Mont-Blanc SAT1=2, SAT2=5 with a text on wind
 *  slabs and glide avalanches ("plaques de fond"); Pays-Basque SAT1=6 with
 *  level 1 and nothing to report. */
export const BERA_PROBLEMS: Record<string, string> = {
  "1": "new snow", "2": "wind slab", "3": "persistent weak layers", "4": "wet snow", "5": "gliding snow", "6": "favourable situation",
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z0-9_]+)="([^"]*)"/g
  for (let m = re.exec(tag); m; m = re.exec(tag)) out[m[1]] = decode(m[2])
  return out
}
const firstTag = (xml: string, name: string) => new RegExp(`<${name}\\b([^>]*?)/?>`).exec(xml)?.[1] ?? null
function text(xml: string, name: string): string {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(xml)
  if (!m) return ""
  const body = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  return decode(body).replace(/\r\n?/g, "\n").trim()
}
const num = (v: string | undefined) => (v !== undefined && v !== "" && Number.isFinite(+v) ? +v : null)

/** The parts of a BERA (Météo-France's XML, the same file as the archive's)
 *  the massif card shows. Null when the text is not a bulletin. */
export function parseBera(xml: string): BeraSummary | null {
  const root = firstTag(xml, "BULLETINS_NEIGE_AVALANCHE")
  if (root === null) return null
  const r = attrs(root)
  const risk = attrs(firstTag(xml, "RISQUE") ?? "")
  const levels: BeraSummary["levels"] = []
  const l1 = num(risk.RISQUE1), l2 = num(risk.RISQUE2)
  const evo = (v: string | undefined) => { const n = num(v); return n !== null && n > 0 ? { evolution: n } : {} }
  if (l1 !== null && l1 > 0) levels.push({ level: l1, where: risk.LOC1 ?? "", ...evo(risk.EVOLURISQUE1) })
  if (l2 !== null && l2 > 0) levels.push({ level: l2, where: risk.LOC2 ?? "", ...evo(risk.EVOLURISQUE2) })
  const sat = attrs(firstTag(xml, "SitAvalTyp") ?? "")
  const slope = attrs(firstTag(xml, "PENTE") ?? "")
  const stab = /<STABILITE>([\s\S]*?)<\/STABILITE>/.exec(xml)?.[1] ?? ""
  const qual = /<QUALITE>([\s\S]*?)<\/QUALITE>/.exec(xml)?.[1] ?? ""
  const snow = /<ENNEIGEMENT\b([^>]*)>([\s\S]*?)<\/ENNEIGEMENT>/.exec(xml)
  const snowAttrs = attrs(snow?.[1] ?? "")
  const snowDepth = [...(snow?.[2] ?? "").matchAll(/<NIVEAU\b([^>]*)\/>/g)].map((m) => attrs(m[1]))
    .map((a) => ({ altitude: num(a.ALTI) ?? NaN, north: num(a.N) ?? NaN, south: num(a.S) ?? NaN }))
    .filter((d) => Number.isFinite(d.altitude))
  // The forecast (<METEO> of the bulletin itself, not the past week's <BSH>).
  const meteo = /<METEO\b[^>]*>([\s\S]*?)<\/METEO>/.exec(xml.replace(/<BSH>[\s\S]*?<\/BSH>/, ""))?.[1] ?? ""
  const freezingLevel = [...meteo.matchAll(/<ECHEANCE\b([^>]*)\/>/g)].map((m) => attrs(m[1]))
    .map((a) => ({ at: a.DATE ?? "", metres: num(a.ISO0) ?? NaN })).filter((f) => f.at && Number.isFinite(f.metres) && f.metres >= 0)
  return {
    massif: r.MASSIF ?? "",
    issued: r.DATEBULLETIN ?? "",
    validUntil: r.DATEVALIDITE ?? text(xml, "DateValidite"),
    levels,
    maxLevel: num(risk.RISQUEMAXI),
    ...(num(risk.ALTITUDE) ? { altitude: num(risk.ALTITUDE)! } : {}),
    riskComment: risk.COMMENTAIRE ?? "",
    aspects: ASPECTS.filter((a) => slope[a] === "true"),
    aspectsComment: slope.COMMENTAIRE ?? "",
    problems: [sat.SAT1, sat.SAT2].filter((v): v is string => !!v && v in BERA_PROBLEMS).map((v) => BERA_PROBLEMS[v]),
    natural: text(xml, "NATUREL"),
    accidental: text(xml, "ACCIDENTEL"),
    stabilityTitle: text(stab, "TITRE"),
    stabilityText: text(stab, "TEXTESANSTITRE") || text(stab, "TEXTE"),
    snowQuality: text(qual, "TEXTE"),
    snowDepth,
    snowLimit: { ...(num(snowAttrs.LimiteNord) !== null ? { north: num(snowAttrs.LimiteNord)! } : {}), ...(num(snowAttrs.LimiteSud) !== null ? { south: num(snowAttrs.LimiteSud)! } : {}) },
    nextDay: { maxLevel: num(risk.RISQUEMAXIJ2), text: text(xml, "RisqueJ2"), comment: text(xml, "CommentaireRisqueJ2"), date: risk.DATE_RISQUE_J2 ?? "" },
    freezingLevel,
  }
}
