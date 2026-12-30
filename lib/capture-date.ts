// A capture date for the user's own rasters (a COG added by its address or
// as a local file, a STAC asset), read from what the file says about
// itself, so the source gets a tick on the historical timeline
// (RasterSourceEntry.captureDate, "YYYY-MM-DD").
//
// Where a date is looked for, best first:
//   1. GDAL_METADATA (TIFF tag 42112), the items GDAL and the satellite
//      operators write: ACQUISITIONDATETIME (Pleiades, SPOT, GDAL's IMAGERY
//      domain), ACQUISITION_DATE, DATE_ACQUIRED (Landsat), SENSING_TIME,
//      CAPTURE_DATE, DATETIME, then TIFFTAG_DATETIME (the file's date);
//   2. ImageDescription (tag 270) when it is JSON with a STAC-like datetime
//      (a drone tool's export, a STAC item pasted in);
//   3. DateTime (tag 306), "YYYY:MM:DD HH:MM:SS": by the TIFF spec the date
//      the file was written, often the capture for a camera or a drone
//      ortho, the processing date for a reprojected export, hence last;
//   4. a STAC item beside the file (scene.json next to scene.tif): its
//      properties.datetime, else start_datetime (lib/cog-capture-date.ts
//      fetches it).
// Pure, tested by lib/capture-date.test.ts.

/** The capture date found, and where it was read (shown in the edit dialog). */
export interface CaptureDateFound {
  date: string
  from: string
  /** The file's own DateTime, which may be when it was written: offered in
   *  the dialog, where it can be read and changed, and never set on its own. */
  weak?: true
}

const pad = (n: number) => String(n).padStart(2, "0")

/** A date as files write it -> "YYYY-MM-DD", or null when it is not one (or
 *  not a plausible capture: before 1800, or more than a day in the future).
 *  Reads ISO dates and timestamps, the TIFF form "2019:07:15 08:54:45",
 *  "2019/07/15", "20190715", "20190715T085445". */
export function normalizeCaptureDate(value: unknown, now = Date.now()): string | null {
  if (typeof value !== "string") return null
  const s = value.trim()
  const m = /^(\d{4})[-:/]?(\d{2})[-:/]?(\d{2})(?:$|[T\s_])/.exec(s)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1) return null
  const daysIn = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  if (d > daysIn) return null
  // "0000:00:00 00:00:00" is a common "no date"; the month check above drops it.
  if (y < 1800 || Date.UTC(y, mo - 1, d) > now + 86_400_000) return null
  return `${y}-${pad(mo)}-${pad(d)}`
}

/** The GDAL_METADATA items, by upper-case name (the first of a name wins):
 *  `<Item name="ACQUISITIONDATETIME" domain="IMAGERY">2019-07-15T…</Item>`. */
export function gdalMetadataItems(xml: string): Map<string, string> {
  const out = new Map<string, string>()
  const re = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/gi
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const name = /\bname\s*=\s*"([^"]*)"/i.exec(m[1])?.[1]
    if (!name) continue
    const key = name.toUpperCase()
    if (!out.has(key)) out.set(key, m[2].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim())
  }
  return out
}

/** GDAL_METADATA item names that hold a capture date, best first. */
const GDAL_DATE_ITEMS = [
  "ACQUISITIONDATETIME", "ACQUISITION_DATETIME", "ACQUISITIONDATE", "ACQUISITION_DATE", "DATE_ACQUIRED", "ACQUIRED",
  "SENSING_TIME", "SENSINGTIME", "CAPTURE_DATE", "CAPTUREDATE", "DATETIME_ORIGINAL", "DATETIMEORIGINAL", "DATETIME", "DATE",
  "TIFFTAG_DATETIME",
]

/** "2020-01-01" or its midnight: how catalogs and files write "2020". The
 *  timeline reads such a date as the year alone, so it is no capture day. */
export const isYearAlone = (value: unknown): boolean =>
  typeof value === "string" && /^\s*\d{4}[-:/]?01[-:/]?01(?:[T\s_]00:?00(?::?00(?:\.0+)?)?)?\s*(?:Z|[+-]00:?00)?\s*$/.test(value)

/** An interval longer than this is a period (a yearly or seasonal mosaic),
 *  not a capture: no day stands for it. */
const MAX_CAPTURE_INTERVAL_MS = 31 * 86_400_000

/** A STAC item's (or STAC-like JSON's) date: properties.datetime, else
 *  start_datetime, else `acquired` (Planet), at the top level too. None for
 *  an item that covers more than a month, nor for a bare 1 January. */
/** What a STAC item says of the sun it was taken under: its acquisition
 *  time when `datetime` has a time of day (midnight sharp is a date alone),
 *  and the sun's place when the view extension gives it (view:sun_azimuth,
 *  degrees clockwise from north; view:sun_elevation, degrees above the
 *  horizon). Empty for an item that says neither. */
export function captureSunFromStac(json: unknown): { captureTimeMs?: number; captureSun?: { azimuthDeg: number; altitudeDeg: number } } {
  if (!json || typeof json !== "object") return {}
  const o = json as Record<string, unknown>
  const p = (o.properties && typeof o.properties === "object" ? o.properties : o) as Record<string, unknown>
  const out: { captureTimeMs?: number; captureSun?: { azimuthDeg: number; altitudeDeg: number } } = {}
  const dt = typeof p.datetime === "string" ? p.datetime : ""
  const t = Date.parse(dt)
  if (/T\d{2}:\d{2}/.test(dt) && Number.isFinite(t) && t % 86_400_000 !== 0) out.captureTimeMs = t
  const az = p["view:sun_azimuth"], el = p["view:sun_elevation"]
  if (typeof az === "number" && typeof el === "number" && Number.isFinite(az) && el > 0 && el <= 90) out.captureSun = { azimuthDeg: ((az % 360) + 360) % 360, altitudeDeg: el }
  return out
}

export function captureDateFromStac(json: unknown, now = Date.now()): string | null {
  if (!json || typeof json !== "object") return null
  const o = json as Record<string, unknown>
  const p = (o.properties && typeof o.properties === "object" ? o.properties : {}) as Record<string, unknown>
  for (const src of [p, o]) {
    const from = Date.parse(String(src.start_datetime)), to = Date.parse(String(src.end_datetime))
    if (to - from > MAX_CAPTURE_INTERVAL_MS) return null
    for (const k of ["datetime", "start_datetime", "acquired"]) {
      if (isYearAlone(src[k])) continue
      const d = normalizeCaptureDate(src[k], now)
      if (d) return d
    }
  }
  return null
}

/** The capture date a GeoTIFF's header tags give, or null. */
export function captureDateFromTiffTags(tags: { gdalMetadata?: string | null; imageDescription?: string | null; dateTime?: string | null }, now = Date.now()): CaptureDateFound | null {
  if (tags.gdalMetadata) {
    const items = gdalMetadataItems(tags.gdalMetadata)
    for (const name of GDAL_DATE_ITEMS) {
      if (isYearAlone(items.get(name))) continue
      const d = normalizeCaptureDate(items.get(name), now)
      if (d) return name === "TIFFTAG_DATETIME" ? { date: d, from: "the file's TIFFTAG_DATETIME (may be when it was written)", weak: true } : { date: d, from: `GDAL metadata ${name}` }
    }
  }
  const desc = tags.imageDescription?.trim()
  if (desc && desc.startsWith("{")) {
    try {
      const d = captureDateFromStac(JSON.parse(desc), now)
      if (d) return { date: d, from: "the image description's datetime" }
    } catch { /* not JSON */ }
  }
  const d = normalizeCaptureDate(tags.dateTime, now)
  if (d) return { date: d, from: "the TIFF DateTime tag (may be when the file was written)", weak: true }
  return null
}

/** Whether a source's file is still to be asked for its date, in the
 *  background (lib/use-cog-capture-dates.ts): the user's own GeoTIFFs with
 *  none, once. Not a class raster (an annual land cover), nor an address with
 *  a placeholder in it. */
export const needsCaptureDateRead = (s: { type: string; url: string; captureDate?: string; captureDateRead?: boolean; transient?: boolean; categorical?: boolean }): boolean =>
  (s.type === "cog" || s.type === "cog-local") && !s.captureDate && !s.captureDateRead && !s.transient && !s.categorical && !!s.url && !s.url.includes("{")

/** The STAC item a file may have beside it: scene.tif -> scene.json. Null
 *  for an address that is not an http(s) .tif/.tiff. */
export function stacSidecarUrl(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null
  const m = /^([^?#]*)\.tiff?([?#].*)?$/i.exec(url)
  return m ? `${m[1]}.json${m[2] ?? ""}` : null
}
