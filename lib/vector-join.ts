// Values fetched at view time and joined to a vector overlay's features by
// an id: the shapes are fixed (avalanche warning regions, a PMTiles archive),
// what is said about them changes every day (the danger level of each).
//
// An entry states it with `join` (lib/source-schema.ts): a feed, its address
// with a `{date}` token and the feature property holding the id. The token is
// today's date, then the days before when the file is not there yet (404).
// The rows that come back are used twice:
//
//   joinedEntry       the entry's categories (written on a joined property,
//                     "danger" = "3") rewritten on the id itself (id in […]),
//                     which is what a tile's features carry: the colors
//   joinedProperties  a clicked feature's properties plus its row: the card
//
// No MapLibre import and no DOM: node scripts/test-lib.mjs lib/vector-join.test.ts
import type { VectorCategory, VectorSourceEntry } from "./source-schema"

/** What a feed says of each feature id, as text a card can show. */
export type JoinRows = Record<string, Record<string, string>>
export interface VectorJoinData { date: string; rows: JoinRows }

/** How many days back a `{date}` address is tried when the day's file is
 *  missing (a bulletin is published the evening before the day it is for). */
export const JOIN_DAYS_BACK = 2

/** A Date as the local calendar day, "2026-12-04". */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** The addresses to try for a `{date}` template, today first; a template
 *  without the token is its own single address. */
export function datedUrls(template: string, now: Date = new Date(), daysBack: number = JOIN_DAYS_BACK): { date: string; url: string }[] {
  const today = localDay(now)
  if (!template.includes("{date}")) return [{ date: today, url: template }]
  const out: { date: string; url: string }[] = []
  for (let i = 0; i <= daysBack; i++) {
    const date = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i))
    out.push({ date, url: template.split("{date}").join(date) })
  }
  return out
}

/** The first of the dated addresses that answers, as JSON, with its date;
 *  null when none does. A day that answers anything but 200 is skipped. */
export async function fetchDated(template: string, now: Date = new Date(), fetcher: typeof fetch = fetch, daysBack: number = JOIN_DAYS_BACK): Promise<{ date: string; json: unknown } | null> {
  for (const { date, url } of datedUrls(template, now, daysBack)) {
    try {
      const res = await fetcher(url)
      if (res.ok) return { date, json: await res.json() }
    } catch { /* the next day */ }
  }
  return null
}

// ── EAWS avalanche danger ratings ───────────────────────────────────────────

/** The European avalanche danger scale: level, word, the standard color. */
export const DANGER_SCALE: readonly { level: string; word: string; color: string }[] = [
  { level: "1", word: "low", color: "#ccff66" },
  { level: "2", word: "moderate", color: "#ffff00" },
  { level: "3", word: "considerable", color: "#ff9900" },
  { level: "4", word: "high", color: "#ff0000" },
  { level: "5", word: "very high", color: "#000000" },
]
const DANGER_WORD = new Map(DANGER_SCALE.map((d) => [d.level, `${d.level} ${d.word}`]))

/** Who publishes the bulletin of a region, by the start of its id (the
 *  longest match wins), and the page to read it on: `{date}` and `{id}` are
 *  filled. Names and addresses are the ones each service states in its own
 *  CAAML bulletin (checked 2026-12-04). */
export const EAWS_PROVIDERS: readonly { prefix: string; name: string; url: string }[] = [
  { prefix: "AD", name: "Servei Meteorològic d'Andorra", url: "https://www.meteo.ad/en/snowstate" },
  { prefix: "AT-02", name: "LWD Kärnten", url: "https://lawinenwarndienst.ktn.gv.at/?lang=en" },
  { prefix: "AT-05", name: "LWD Salzburg", url: "https://lawine.salzburg.at/en" },
  { prefix: "AT-06", name: "LWD Steiermark", url: "https://www.lawine-steiermark.at" },
  { prefix: "AT-07", name: "LWD Tirol (avalanche.report)", url: "https://avalanche.report/bulletin/{date}?region={id}" },
  { prefix: "AT-08", name: "LWD Vorarlberg", url: "https://warnung.vorarlberg.at/vtgdb/dist/index.html#//lwd_lagebericht_en.html" },
  { prefix: "CH", name: "WSL Institute for Snow and Avalanche Research SLF", url: "https://whiterisk.ch/en/conditions" },
  { prefix: "DE-BY", name: "Lawinenwarndienst Bayern", url: "https://lawinenwarndienst.bayern.de/" },
  { prefix: "ES-CT", name: "ICGC (Catalunya)", url: "https://bpa.icgc.cat" },
  { prefix: "ES-CT-L", name: "Centre de Lauegi d'Aran", url: "https://lauegi.report/en" },
  { prefix: "FI", name: "Finnish Meteorological Institute", url: "https://en.ilmatieteenlaitos.fi/avalanche-forecast" },
  { prefix: "FR", name: "Météo-France", url: "https://meteofrance.com/meteo-montagne" },
  { prefix: "GB", name: "Scottish Avalanche Information Service", url: "https://www.sais.gov.uk" },
  { prefix: "IT", name: "AINEVA", url: "https://bollettini-en.aineva.it" },
  { prefix: "IT-25-SO-LI", name: "ALPSOLUT (Livigno)", url: "https://www.livigno.eu/en/avalanche-bulletin" },
  { prefix: "IT-32-BZ", name: "Lawinenwarndienst Südtirol (avalanche.report)", url: "https://avalanche.report/bulletin/{date}?region={id}" },
  { prefix: "IT-32-TN", name: "Trentino (avalanche.report)", url: "https://avalanche.report/bulletin/{date}?region={id}" },
  { prefix: "IT-MeteoMont", name: "Meteomont (Carabinieri)", url: "https://meteomont.carabinieri.it/home?lang=en" },
  { prefix: "NO", name: "NVE (Varsom)", url: "https://www.varsom.no/en/avalanches/avalanche-warnings/" },
  { prefix: "PL", name: "GOPR", url: "https://lawiny.gopr.pl/" },
  { prefix: "PL-12", name: "TOPR", url: "https://lawiny.topr.pl/en/home-english/" },
  { prefix: "RO", name: "Administrația Națională de Meteorologie", url: "https://www.meteoromania.ro/Upload-Produse/nivologie/nivologie.pdf" },
  { prefix: "SI", name: "ARSO", url: "https://meteo.arso.gov.si/met/en/weather/bulletin/mountain/avalanche/bulletin/" },
  { prefix: "SK", name: "Horská záchranná služba", url: "https://avalanches.sk/" },
]

/** The service of a region id: the longest prefix that is the id or ends at
 *  one of its dashes ("IT-32-BZ-01" is IT-32-BZ, not IT). */
export function eawsProvider(id: string): { prefix: string; name: string; url: string } | null {
  let best: (typeof EAWS_PROVIDERS)[number] | null = null
  for (const p of EAWS_PROVIDERS) {
    if ((id === p.prefix || id.startsWith(p.prefix + "-")) && (!best || p.prefix.length > best.prefix.length)) best = p
  }
  return best
}

/** Météo-France's avalanche risk page (the BERA, bulletin d'estimation du
 *  risque d'avalanche) of the range a French massif belongs to, by its
 *  number: FR-01 to 15 northern Alps, 16 to 23 southern Alps, 40 and 41
 *  Corsica, 64 to 74 Pyrenees. Null for anything else. */
export function beraUrl(id: string): string | null {
  const m = /^FR-(\d{2})$/.exec(id)
  if (!m) return null
  const n = Number(m[1])
  const range = n >= 1 && n <= 15 ? "alpes-du-nord" : n >= 16 && n <= 23 ? "alpes-du-sud" : n === 40 || n === 41 ? "corse" : n >= 64 && n <= 74 ? "pyrenees" : null
  return range ? `https://meteofrance.com/meteo-montagne/${range}/risques-avalanche` : null
}

const level = (v: unknown): string => (typeof v === "number" && v >= 1 && v <= 5 ? String(Math.round(v)) : "")

/** The rows of a day's ratings file of avalanche.report's collection of
 *  European bulletins (`{ maxDangerRatings: { "FR-01": 2, "FR-01:high": 2,
 *  "FR-01:low": 1, "FR-01:am": …, "FR-01:pm": … } }`; 0 and -1 are "no
 *  rating"). Per region:
 *
 *    danger        the day's highest level, "1" to "5" (absent: no rating)
 *    danger_text   "2 moderate"
 *    danger_high / danger_low   above and below the bulletin's elevation
 *                  limit, when the two differ
 *    danger_am / danger_pm      when the day's two halves differ
 *    valid         the day the ratings are for
 *    region        the region's name, when `names` has it
 *    provider      the warning service
 *    bulletin      the service's page (http); for a French massif `bera`
 *                  instead, Météo-France's avalanche risk page of its range
 *    bulletin_data the full bulletin as CAAML v6 JSON, when `dataUrl` is given
 *                  ("…/{date}/{date}-{provider}.json")
 */
export function eawsRows(ratings: unknown, date: string, names: Record<string, string> = {}, dataUrl?: string): JoinRows {
  const max = (ratings as { maxDangerRatings?: Record<string, unknown> } | null)?.maxDangerRatings
  const rows: JoinRows = {}
  if (!max || typeof max !== "object") return rows
  for (const id of Object.keys(max)) {
    if (id.includes(":")) continue
    const row: Record<string, string> = { valid: date }
    const danger = level(max[id])
    if (danger) { row.danger = danger; row.danger_text = DANGER_WORD.get(danger) ?? danger }
    else row.danger_text = "no rating"
    const pair = (a: string, b: string, ka: string, kb: string) => {
      const x = level(max[`${id}:${a}`]), y = level(max[`${id}:${b}`])
      if (x && y && x !== y) { row[ka] = DANGER_WORD.get(x) ?? x; row[kb] = DANGER_WORD.get(y) ?? y }
    }
    pair("high", "low", "danger_high", "danger_low")
    pair("am", "pm", "danger_am", "danger_pm")
    if (typeof names[id] === "string" && names[id]) row.region = names[id]
    const provider = eawsProvider(id)
    const bera = beraUrl(id)
    if (provider) {
      row.provider = provider.name
      if (!bera) row.bulletin = provider.url.split("{date}").join(date).split("{id}").join(encodeURIComponent(id))
      if (dataUrl) row.bulletin_data = dataUrl.split("{date}").join(date).split("{provider}").join(provider.prefix)
    }
    if (bera) row.bera = bera
    rows[id] = row
  }
  return rows
}

// ── Loading ─────────────────────────────────────────────────────────────────

const loaded = new Map<string, VectorJoinData>()
const loading = new Map<string, Promise<VectorJoinData | null>>()

/** The join of an entry, fetched once per entry and day; null when the entry
 *  has none or the feed does not answer (asked again on the next call). */
export function loadVectorJoin(entry: Pick<VectorSourceEntry, "id" | "join">, now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<VectorJoinData | null> {
  const join = entry.join
  if (!join) return Promise.resolve(null)
  const key = `${entry.id}|${localDay(now)}`
  let p = loading.get(key)
  if (!p) {
    p = (async () => {
      const [day, names] = await Promise.all([
        fetchDated(join.url, now, fetcher),
        join.names ? fetcher(join.names).then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : {})).catch(() => ({})) : Promise.resolve({}),
      ])
      if (!day) return null
      const data: VectorJoinData = { date: day.date, rows: join.feed === "eaws-ratings" ? eawsRows(day.json, day.date, names as Record<string, string>, join.dataUrl) : {} }
      loaded.set(entry.id, data)
      return data
    })().then((d) => { if (!d) loading.delete(key); return d }, () => { loading.delete(key); return null })
    loading.set(key, p)
  }
  return p
}

/** The join already loaded for an entry id (a click reads it at once). */
export const loadedVectorJoin = (id: string): VectorJoinData | undefined => loaded.get(id)

/** For tests: forget what was loaded. */
export function resetVectorJoins() { loaded.clear(); loading.clear() }

// ── Joining ─────────────────────────────────────────────────────────────────

const matches = (c: VectorCategory, value: string | undefined): boolean => {
  if (!value) return false
  if (c.value === undefined) return true
  return Array.isArray(c.value) ? c.value.includes(value) : c.value === value
}

/** The entry as it is drawn: each category written on a joined property
 *  becomes "the id is one of these" (the ids whose row matches it; none
 *  before the feed has answered, so every feature takes the single color).
 *  A category on the id itself is left alone.
 *  An entry without a join comes back as it is. */
export function joinedEntry(entry: VectorSourceEntry, data: VectorJoinData | null | undefined): VectorSourceEntry {
  const join = entry.join
  if (!join || !entry.categories?.length) return entry
  const categories = entry.categories.map((c) => {
    if (c.field === join.field) return c
    const ids = data ? Object.keys(data.rows).filter((id) => matches(c, data.rows[id][c.field])) : []
    return { label: c.label, color: c.color, field: join.field, value: ids }
  })
  return { ...entry, categories }
}

/** A feature's properties with its row of the join; its own win. */
export function joinedProperties(entry: Pick<VectorSourceEntry, "join">, data: VectorJoinData | null | undefined, properties: Record<string, unknown>): Record<string, unknown> {
  const field = entry.join?.field
  if (!field || !data) return properties
  const id = properties[field]
  const row = typeof id === "string" || typeof id === "number" ? data.rows[String(id)] : undefined
  return row ? { ...row, ...properties } : properties
}
