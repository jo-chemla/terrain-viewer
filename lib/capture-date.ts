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
export interface CaptureDateFound { date: string; from: string }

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

/** A STAC item's (or STAC-like JSON's) date: properties.datetime, else
 *  start_datetime, else `acquired` (Planet), at the top level too. */
export function captureDateFromStac(json: unknown, now = Date.now()): string | null {
  if (!json || typeof json !== "object") return null
  const o = json as Record<string, unknown>
  const p = (o.properties && typeof o.properties === "object" ? o.properties : {}) as Record<string, unknown>
  for (const src of [p, o]) {
    for (const k of ["datetime", "start_datetime", "acquired"]) {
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
      const d = normalizeCaptureDate(items.get(name), now)
      if (d) return { date: d, from: name === "TIFFTAG_DATETIME" ? "the file's TIFFTAG_DATETIME (may be when it was written)" : `GDAL metadata ${name}` }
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
  if (d) return { date: d, from: "the TIFF DateTime tag (may be when the file was written)" }
  return null
}

/** The STAC item a file may have beside it: scene.tif -> scene.json. Null
 *  for an address that is not an http(s) .tif/.tiff. */
export function stacSidecarUrl(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null
  const m = /^([^?#]*)\.tiff?([?#].*)?$/i.exec(url)
  return m ? `${m[1]}.json${m[2] ?? ""}` : null
}
