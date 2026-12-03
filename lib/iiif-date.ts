// The date of a digitised map, from its IIIF manifest or, failing that, its
// title: what the timeline places an old map at. Pure, so it is tested
// offline against recorded manifests (lib/iiif-date.test.ts).
//
// Where archives put it, as seen in the manifests Allmaps maps point to:
//   - the manifest's metadata (IIIF 2 and 3): BnF and Gallica "Date",
//     Leiden "Published", UvA "Publication year", archive.org "date",
//     Northwestern "Date: circa 1917 to 1919", Digital Commonwealth "[1739?]";
//   - the first canvas's metadata: David Rumsey's LUNA manifests carry
//     "Date" and "Pub Date" there and nothing at the manifest level;
//   - navDate (rare among map archives, but the standard's own field).
// Dates of the digital copy are not the map's: "Date de mise en ligne",
// "Date issued" (Leiden's 2022), "addeddate", "Date created" are skipped.
// Several dated fields: the earliest year wins ("1850 [reprint 1920]" and a
// map dated 1850 in an atlas published 1855 both give 1850).

export interface ItemDate {
  /** The (first) year. */
  year: number
  /** The last year of a range ("1917 to 1919", "179." for the 1790s). */
  endYear?: number
  /** "navDate", "metadata: Pub Date", "title". */
  source: string
  /** A guess: "[1739?]", "circa", a decade, or a year read in the title. */
  approximate?: boolean
}

const YEAR_MIN = 1400
const nowYear = () => new Date().getUTCFullYear()

/** Plain text of an IIIF 2 or 3 label or value: a string, a list, a
 *  {"@value"} object or a language map; HTML tags dropped. */
export function iiifText(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "string") return v.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
  if (typeof v === "number") return String(v)
  if (Array.isArray(v)) return v.map(iiifText).filter(Boolean).join(" | ")
  if (typeof v === "object") {
    const o = v as Record<string, unknown>
    if ("@value" in o) return iiifText(o["@value"])
    return Object.values(o).map(iiifText).filter(Boolean).join(" | ")
  }
  return ""
}

/** A year, a range or a decade in free text: "1885", "[1739?]", "circa
 *  1917 to 1919", "1850-60", "179." or "18--" (a decade or a century). */
export function parseYearText(text: string | null | undefined): { year: number; endYear?: number; approximate?: boolean } | null {
  if (!text) return null
  const t = String(text)
  const max = nowYear()
  const approx = /\?|\bca\.?\s|\bcirca\b|\bc\.\s?\d|\bc\d{4}|\bvers\b|\benviron\b|\bum\s+\d|\[\s*\d/i.test(t)
  // A full year ("1790s" a decade), then an optional range end (4 or 2 digits).
  const re = /(?<!\d)(1[4-9]\d\d|20\d\d)(s\b)?(?:\s*(?:-|–|—|\/|to|à|bis)\s*(\d{4}|\d{2})(?!\d))?/g
  let best: { year: number; endYear?: number; decade?: boolean } | null = null
  // Several different years outside one range ("published in 1657, depicts
  // Paris after 1638", "1777 | 1900"): the earliest, marked approximate.
  const seen = new Set<number>()
  for (const m of t.matchAll(re)) {
    const year = Number(m[1])
    if (year < YEAR_MIN || year > max) continue
    seen.add(year)
    let endYear: number | undefined
    const decade = !!m[2] && year % 10 === 0
    if (decade) endYear = Math.min(year + 9, max)
    else if (m[3]) {
      const e = m[3].length === 2 ? Math.floor(year / 100) * 100 + Number(m[3]) : Number(m[3])
      if (e > year && e <= max && e - year <= 200) endYear = e
    }
    if (!best || year < best.year) best = { year, ...(endYear ? { endYear } : {}), ...(decade ? { decade } : {}) }
  }
  if (best) {
    const { decade, ...out } = best
    return approx || decade || seen.size > 1 ? { ...out, approximate: true } : out
  }
  // "179." / "179-" / "179?" (a decade), "17.." / "17--" (a century).
  const dec = /(?<!\d)(1[4-9]\d)[.\-?_x](?!\d)/i.exec(t)
  if (dec) { const year = Number(dec[1]) * 10; if (year <= max) return { year, endYear: Math.min(year + 9, max), approximate: true } }
  const cen = /(?<!\d)(1[4-9])(?:\.\.|--|\?\?|xx)(?!\d)/i.exec(t)
  if (cen) { const year = Number(cen[1]) * 100; return { year, endYear: Math.min(year + 99, max), approximate: true } }
  return null
}

/** Labels naming the map's own date, in any of the archives' languages. */
const DATE_LABEL = /\bdate\b|\bdates\b|\bdatum\b|\bdatering\b|\bdata\b|année|annee|\byear\b|\bjahr\b|jaar|erschienen|\bpublished\b|\bpublication\b|publié|\bpub\.?\s*date\b|\bimprint\b|\btemporal\b|\bcoverage\b|période|period/i
/** Labels naming the digital copy's dates, or no date at all. */
const NOT_MAP_DATE = /online|en ligne|digiti|numéris|numeris|scan|added|upload|modif|creat|catalog|record|accession|harvest|issued|licen|rights|access|available|indexed|update|metadata|source|place|location|lieu|ort\b|author|auteur|publisher|éditeur|editeur|uitgever|verlag|note|title|titre/i

interface Row { label: string; value: string }
/** What is read of a IIIF Presentation 2 or 3 manifest (untrusted JSON:
 *  language maps and strings both pass through iiifText). */
export interface IiifManifestLike {
  label?: unknown
  navDate?: unknown
  metadata?: unknown
  sequences?: { canvases?: { metadata?: unknown }[] }[]
  items?: unknown
}
function rowsOf(list: unknown): Row[] {
  if (!Array.isArray(list)) return []
  return list.map((r: { label?: unknown; value?: unknown } | null) => ({ label: iiifText(r?.label), value: iiifText(r?.value) })).filter((r) => r.label && r.value)
}
/** The metadata rows of a manifest and of its first canvas (IIIF 2 and 3). */
export function iiifMetadataRows(m: IiifManifestLike | null | undefined): Row[] {
  if (!m || typeof m !== "object") return []
  const canvas: { metadata?: unknown } | undefined = m.sequences?.[0]?.canvases?.[0] ?? (Array.isArray(m.items) ? m.items[0] : undefined)
  return [...rowsOf(m.metadata), ...rowsOf(canvas?.metadata)]
}

/** The map's date from its manifest: navDate, else the earliest year of its
 *  dated metadata rows (manifest, then first canvas); null when it names none. */
export function iiifManifestDate(m: IiifManifestLike | null | undefined): ItemDate | null {
  if (!m || typeof m !== "object") return null
  let best: ItemDate | null = null
  const consider = (text: string, source: string) => {
    const p = parseYearText(text)
    if (p && (!best || p.year < best.year)) best = { ...p, source }
  }
  for (const r of iiifMetadataRows(m)) {
    if (!DATE_LABEL.test(r.label) || NOT_MAP_DATE.test(r.label)) continue
    // "Pub Date", "Publication year" are dates; "Publication Author" is not
    // (caught above), and a long note naming a year in passing is not either.
    if (r.value.length > 120) continue
    consider(r.value, `metadata: ${r.label.split(" | ")[0]}`)
  }
  if (!best && typeof m.navDate === "string") consider(m.navDate.slice(0, 4), "navDate")
  return best
}

/** The manifest's title (IIIF 2 or 3 label), for maps whose Allmaps record
 *  carries none (David Rumsey's). */
export function iiifManifestTitle(m: IiifManifestLike | null | undefined): string | undefined {
  const t = iiifText(m?.label).split(" | ")[0]
  return t || undefined
}

/** A year in a title, as a last resort: approximate, and only before
 *  `before` (a later year in a title is as often the scan's or the edition's). */
export function titleYear(title: string | null | undefined, before = 1950): ItemDate | null {
  const p = parseYearText(title)
  if (!p || p.year >= before) return null
  return { ...p, source: "title", approximate: true }
}

/** "1885", "c. 1739", "1917-1919", "c. 1790-1799": how the timeline prints it. */
export function formatItemDate(d: ItemDate): string {
  const span = d.endYear ? `${d.year}-${d.endYear}` : String(d.year)
  return d.approximate ? `c. ${span}` : span
}

/** Where the manifest of an IIIF image is when the Allmaps record does not
 *  link it (resource.partOf missing), for the archives whose pattern is
 *  fixed: David Rumsey's LUNA, Gallica, CONTENTdm. Undefined otherwise. */
export function derivedManifestUrl(imageServiceId: string): string | undefined {
  const id = imageServiceId.replace(/\/info\.json$/, "").replace(/\/+$/, "")
  let m = /^https?:\/\/www\.davidrumsey\.com\/luna\/servlet\/iiif\/(RUMSEY~[0-9~]+)$/i.exec(id)
  if (m) return `https://www.davidrumsey.com/luna/servlet/iiif/m/${m[1]}/manifest`
  m = /^(https?:\/\/gallica\.bnf\.fr\/iiif\/ark:\/12148\/[a-z0-9]+)\/f\d+$/i.exec(id)
  if (m) return `${m[1]}/manifest.json`
  m = /^(https?:\/\/[a-z0-9-]+\.contentdm\.oclc\.org\/iiif\/2\/[A-Za-z0-9_-]+:\d+)$/.exec(id)
  if (m) return `${m[1]}/manifest.json`
  return undefined
}

/** The date of a Wikimedia Commons file from its extmetadata
 *  DateTimeOriginal (the "date" of its information template: the map's,
 *  for a scanned map; "1657", "[1807-1821]", "1790s"). */
export function commonsDate(extmetadata: Record<string, { value?: unknown }> | undefined): ItemDate | null {
  const p = parseYearText(iiifText(extmetadata?.DateTimeOriginal?.value))
  return p ? { ...p, source: "Commons date" } : null
}

/** A 256-px rendition of an IIIF image (Image API 2 and 3 both read `!w,h`). */
export const iiifThumbUrl = (imageServiceId: string, size = 256): string =>
  `${imageServiceId.replace(/\/info\.json$/, "").replace(/\/+$/, "")}/full/!${size},${size}/0/default.jpg`

/** A larger rendition of a thumbnail for a preview: an IIIF `/full/!w,h/`
 *  or `/full/w,/` request asks for `size` pixels instead; any other URL
 *  (a STAC thumbnail, an ArcGIS item picture) is returned as it is. */
export const largerThumbUrl = (thumb: string, size = 1024): string =>
  thumb.replace(/\/full\/!?\d*,\d*\/(\d+)\/(default|native|color|gray)\.(jpg|png|webp)$/, `/full/!${size},${size}/$1/$2.$3`)
