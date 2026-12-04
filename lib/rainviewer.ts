// RainViewer's radar mosaic as a fixed Library address: `rainviewer://{z}/{x}/{y}`.
//
// RainViewer's tiles hold a per-frame hash in their path, listed in
// https://api.rainviewer.com/public/weather-maps.json (13 past frames, 10
// minutes apart, renewed every 10 minutes; no `latest` alias). The scheme
// reads that list, keeps it FRAME_TTL_MS, and fetches the tile of the latest
// past frame. A tile MapLibre already holds keeps its frame; a tile asked
// later (a pan, the overlay switched off and on) gets the frame of the moment,
// so neighbouring tiles can be one frame (10 minutes) apart.
//
// Terms (rainviewer.com/api.html, checked 2026-12-04): free, no key, credit
// "RainViewer" with a link; zoom 7 at most (deeper tiles answer a picture
// reading "Zoom Level Not Supported", so the Library entry stops at 7 and
// MapLibre overzooms); one color scheme left on the free API (any number
// returns Universal Blue); 500 tiles a minute per address.
//
// No MapLibre import here (lib/rainviewer.test.ts runs it in Node): the
// scheme is registered by lib/rainviewer-protocol.ts.

export const RAINVIEWER_SCHEME = "rainviewer"
export const RAINVIEWER_FRAMES_URL = "https://api.rainviewer.com/public/weather-maps.json"
export const RAINVIEWER_MAX_ZOOM = 7
/** How long a frame list is kept before the next tile asks for a new one. */
export const FRAME_TTL_MS = 5 * 60_000
/** Universal Blue (2), smoothed (1), snow in its own colors (1). */
const COLOR = 2
const OPTIONS = "1_1"

export type RainviewerFrame = { host: string; path: string; time: number }

type FramesJson = { host?: unknown; radar?: { past?: { time?: unknown; path?: unknown }[] } }

/** The latest past radar frame of a weather-maps.json answer, null when there is none. */
export function latestRadarFrame(json: unknown): RainviewerFrame | null {
  const j = json as FramesJson
  if (!j || typeof j.host !== "string" || !Array.isArray(j.radar?.past)) return null
  let best: RainviewerFrame | null = null
  for (const f of j.radar.past) {
    if (typeof f?.path !== "string" || typeof f.time !== "number") continue
    if (!best || f.time > best.time) best = { host: j.host, path: f.path, time: f.time }
  }
  return best
}

/** The address of one tile of a frame (256 px, Web Mercator). */
export function rainviewerTileUrl(frame: RainviewerFrame, z: number, x: number, y: number): string {
  return `${frame.host}${frame.path}/256/${z}/${x}/${y}/${COLOR}/${OPTIONS}.png`
}

const URL_RE = /^rainviewer:\/\/(\d+)\/(\d+)\/(\d+)\/?$/

/** z, x, y of a `rainviewer://{z}/{x}/{y}` address, null when it is not one. */
export function parseRainviewerUrl(url: string): { z: number; x: number; y: number } | null {
  const m = URL_RE.exec(url)
  return m ? { z: +m[1], x: +m[2], y: +m[3] } : null
}

/** A frame list kept `ttlMs`, read again on the first request after that.
 *  A failed read is not kept: the next tile tries again. */
export function createFrameSource(fetchFn: typeof fetch = (...a) => fetch(...a), now: () => number = Date.now, ttlMs = FRAME_TTL_MS) {
  let kept: { at: number; frame: Promise<RainviewerFrame> } | null = null
  return function latest(): Promise<RainviewerFrame> {
    if (kept && now() - kept.at < ttlMs) return kept.frame
    const frame = fetchFn(RAINVIEWER_FRAMES_URL, { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error(`RainViewer frame list: HTTP ${r.status}`); return r.json() })
      .then((j) => { const f = latestRadarFrame(j); if (!f) throw new Error("RainViewer frame list: no past radar frame"); return f })
    const entry = { at: now(), frame }
    kept = entry
    frame.catch(() => { if (kept === entry) kept = null })
    return frame
  }
}

/** The tile behind a `rainviewer://` address: its bytes (PNG). */
export async function fetchRainviewerTile(url: string, latest: () => Promise<RainviewerFrame>, fetchFn: typeof fetch = (...a) => fetch(...a), signal?: AbortSignal): Promise<ArrayBuffer> {
  const t = parseRainviewerUrl(url)
  if (!t) throw new Error(`rainviewer: bad address ${url.slice(0, 120)}`)
  if (t.z > RAINVIEWER_MAX_ZOOM) throw new Error(`rainviewer: zoom ${t.z} is past RainViewer's ${RAINVIEWER_MAX_ZOOM}`)
  const r = await fetchFn(rainviewerTileUrl(await latest(), t.z, t.x, t.y), { signal })
  if (!r.ok) throw new Error(`rainviewer: HTTP ${r.status}`)
  return r.arrayBuffer()
}
