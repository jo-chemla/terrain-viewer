// The credit and licence of every source the app lists, as rows: what the
// docs' Attribution page shows (docs/scripts/build-attribution.mjs writes them
// to docs/src/generated/attribution.json) and what lib/attribution-list.test.ts
// checks. Nothing is written here: each row reads its source's own record
// (lib/source-schema.ts), so a credit is corrected there and nowhere else.
import customSources from "./custom-sources.json"
import { BUILTIN_TERRAIN_SOURCES } from "./terrain-sources"
import { BUILTIN_BASEMAP_SOURCES } from "./basemap-sources"
import { STATIC_BASEMAP_ATTRIBUTIONS } from "./basemap-attribution"
import { DATED_IMAGERY_SOURCES, NATIONAL_DATED_SOURCES, STAC_DATED_SOURCES } from "./dated-imagery"
import { NATIONAL_SOURCES } from "./national-historical"
import { STAC_DATED_CATALOGS } from "./stac-dated"
import { ISO3_NAMES, TIMELINE_CATALOGS } from "./timeline-catalogs"
import { withOperandCredits } from "./source-credit"
import type { DatedImagerySource, SourceEntryBase } from "./source-schema"

export type AttributionKind = "terrain" | "imagery" | "historical" | "vector" | "weather"

/** A condition that matters when publishing a picture of the source. */
export type AttributionFlag =
  | "non-commercial" | "commercial-limits" | "no-resale" | "no-derivatives" | "share-alike"
  | "viewing-only" | "restricted" | "provider-terms" | "key" | "domain-locked" | "unstated"

export interface AttributionRow {
  id: string
  name: string
  kind: AttributionKind
  /** The country, "World", or the provider of a source with neither. */
  place: string
  /** The line to publish; absent when not found, or when `note` says that
   *  each item of the source has its own. */
  credit?: string
  /** What is left to add to the line (a year, the providers on screen). */
  note?: string
  /** The line is our "name, licence": the agency's own wording is not on record. */
  ourWording?: true
  licence?: string
  licenceUrl?: string
  infoUrl?: string
  doi?: string
  flags: AttributionFlag[]
}

type Entry = SourceEntryBase & { type?: string; domainLocked?: boolean; diffMinuendId?: string; diffSubtrahendId?: string }
const LIB = customSources as unknown as Record<"SAMPLE_TERRAIN_SOURCES" | "SAMPLE_TERRAIN_BROWSE_ONLY" | "SAMPLE_BASEMAPS_SOURCES" | "SAMPLE_VECTOR_SOURCES", Entry[]>

/** Deeds of the standard licences, for a record that only names one. */
const LICENCE_DEEDS: [RegExp, string][] = [
  [/^CC BY 4\.0$/, "https://creativecommons.org/licenses/by/4.0/"],
  [/^CC0( 1\.0)?$/, "https://creativecommons.org/publicdomain/zero/1.0/"],
  [/^DL-DE BY 2\.0$/, "https://www.govdata.de/dl-de/by-2-0"],
  [/^DL-DE Zero 2\.0$/, "https://www.govdata.de/dl-de/zero-2-0"],
  [/^Licence ouverte$/i, "https://www.etalab.gouv.fr/licence-ouverte-open-licence/"],
]

/** The conditions a licence's name states. */
export function licenceFlags(licence: string | undefined): AttributionFlag[] {
  const l = licence ?? ""
  const out: AttributionFlag[] = []
  if (/non-?commercial|\bBY-NC\b|personal use/i.test(l)) out.push("non-commercial")
  if (/limits on commercial/i.test(l)) out.push("commercial-limits")
  if (/re-?sale/i.test(l)) out.push("no-resale")
  if (/\bBY(-NC)?-ND\b|no derivatives/i.test(l)) out.push("no-derivatives")
  if (/-SA\b|(?<!or )ODbL/.test(l)) out.push("share-alike")
  if (/viewing only|no publication|^All rights reserved \(ask/i.test(l)) out.push("viewing-only")
  if (/^Restricted/i.test(l)) out.push("restricted")
  if (/^(Esri Master|Google geo|Mapbox Terms|MapTiler terms|Bing Maps terms|HERE platform|Planet terms|Cesium ion Terms|Stadia Maps terms|Yandex Maps terms|Strava terms)/.test(l)) out.push("provider-terms")
  if (!l || /^(Not stated|Not specified|No published)/i.test(l)) out.push("unstated")
  return out
}

const ISO_PREFIX = /^([A-Z]{3}) - /
const ISO_EXTRA: Record<string, string> = {
  ART: "Paintings", ATA: "Antarctica", EUR: "Europe", WLD: "World", FRO: "Faroe Islands", HTI: "Haiti", SYR: "Syria", URY: "Uruguay", IDN: "Indonesia", MEX: "Mexico", NPL: "Nepal", TZA: "Tanzania", GTM: "Guatemala", BLZ: "Belize",
  EST: "Estonia", FIN: "Finland", CZE: "Czechia", GRC: "Greece", GBR: "United Kingdom", IRL: "Ireland", HKG: "Hong Kong", NZL: "New Zealand", ISL: "Iceland", CHN: "China", POL: "Poland", SVK: "Slovakia", SWE: "Sweden", LTU: "Lithuania",
}
const country = (iso: string) => ISO3_NAMES[iso] ?? ISO_EXTRA[iso] ?? iso
function placeOf(name: string): string {
  const iso = ISO_PREFIX.exec(name)?.[1]
  if (iso) return country(iso)
  if (/^Europe - /.test(name)) return "Europe"
  return "World"
}
/** "FRA - IGN Lidar HD DTM - WMS raw Float32" without its country code. */
const plainName = (name: string) => name.replace(/^([A-Z]{3}|Global South|Global|Europe) - /, "")

const uniq = <T>(a: (T | undefined)[]) => [...new Set(a.filter((x): x is T => !!x))]

function fromEntry(e: Entry, kind: AttributionKind, place = placeOf(e.name)): AttributionRow {
  return {
    id: e.id, name: plainName(e.name), kind, place,
    credit: e.attribution, note: e.attributionNote, licence: e.licenseName, licenceUrl: e.licenseUrl, infoUrl: e.infoUrl, doi: e.doi,
    flags: [...licenceFlags(e.licenseName), ...(e.apiKey ? ["key" as const] : []), ...(e.domainLocked ? ["domain-locked" as const] : [])],
  }
}

const TERRAIN_BY_ID = new Map<string, Entry>([...BUILTIN_TERRAIN_SOURCES, ...LIB.SAMPLE_TERRAIN_SOURCES].map((s) => [s.id, s]))

/** A difference of two sources: both credits, both licences. */
function terrainRow(e: Entry): AttributionRow {
  const row = fromEntry(withOperandCredits(e, (id) => TERRAIN_BY_ID.get(id)), "terrain")
  if (!e.diffMinuendId || e.licenseName) return row
  const operands = [e.diffMinuendId, e.diffSubtrahendId!].map((id) => TERRAIN_BY_ID.get(id)).filter((o): o is Entry => !!o)
  return {
    ...row,
    licence: uniq(operands.map((o) => o.licenseName)).join("; ") || undefined,
    licenceUrl: operands.find((o) => o.licenseUrl)?.licenseUrl,
    note: uniq(operands.map((o) => o.attributionNote)).join(" ") || undefined,
    flags: uniq(operands.flatMap((o) => licenceFlags(o.licenseName))),
  }
}

function fromDated(s: DatedImagerySource, place: string, ourWording = false): AttributionRow {
  return {
    id: s.id, name: s.name, kind: "historical", place,
    credit: s.attribution, note: s.attributionNote, ...(ourWording ? { ourWording: true as const } : {}),
    licence: s.licence, licenceUrl: s.licenceUrl ?? LICENCE_DEEDS.find(([re]) => re.test(s.licence ?? ""))?.[1],
    infoUrl: s.infoUrl, doi: s.doi,
    flags: [...licenceFlags(s.licence), ...(s.apiKey ? ["key" as const] : [])],
  }
}

/** Every source, in the page's order: by kind, then place, then name. */
export function attributionRows(): AttributionRow[] {
  const weather = (e: Entry) => e.libraryGroup === "snow-weather"
  const nationalOwn = new Set(NATIONAL_SOURCES.filter((s) => s.attribution).map((s) => s.id))
  const catalogs = new Map(TIMELINE_CATALOGS.map((c) => [c.id, c]))
  const covered = new Set([...NATIONAL_DATED_SOURCES.map((s) => s.id), ...STAC_DATED_CATALOGS.map((c) => c.timelineCatalog)])
  const rows: AttributionRow[] = [
    ...[...BUILTIN_TERRAIN_SOURCES, ...LIB.SAMPLE_TERRAIN_SOURCES, ...LIB.SAMPLE_TERRAIN_BROWSE_ONLY].map((e) => terrainRow(e)),
    // OpenFreeMap's Liberty style is a vector basemap, with no record of its own.
    { id: "osm", name: "OpenStreetMap (OpenFreeMap Liberty)", kind: "imagery", place: "World", credit: STATIC_BASEMAP_ATTRIBUTIONS.osm, licence: "ODbL 1.0", licenceUrl: "https://www.openstreetmap.org/copyright", infoUrl: "https://openfreemap.org/", flags: licenceFlags("ODbL 1.0") },
    ...BUILTIN_BASEMAP_SOURCES.map((e) => fromEntry(e, "imagery")),
    ...LIB.SAMPLE_BASEMAPS_SOURCES.map((e) => fromEntry(e, weather(e) ? "weather" : e.libraryGroup === "timeatlas" ? "historical" : "imagery")),
    // Bing is listed once, with the built-in basemaps.
    ...DATED_IMAGERY_SOURCES.filter((s) => s.id !== "bing").map((s) => fromDated(s, "World")),
    ...NATIONAL_DATED_SOURCES.map((s) => fromDated(s, country(catalogs.get(s.id)?.iso3 || "WLD"), !nationalOwn.has(s.id))),
    ...STAC_DATED_SOURCES.map((s) => fromDated(s, "World")),
    ...TIMELINE_CATALOGS.filter((c) => !covered.has(c.id) && !c.disabled).map((c): AttributionRow => ({
      id: c.id, name: c.label, kind: "historical", place: c.iso3 ? country(c.iso3) : "World",
      credit: c.attribution, note: c.attributionNote, licence: c.licence, licenceUrl: c.licenceUrl, flags: c.licence || c.attribution ? licenceFlags(c.licence) : [],
    })),
    ...LIB.SAMPLE_VECTOR_SOURCES.map((e) => fromEntry(e, weather(e) ? "weather" : "vector")),
  ]
  const KINDS: AttributionKind[] = ["terrain", "imagery", "historical", "vector", "weather"]
  // World first, then Europe, then the countries by name.
  const rank = (p: string) => (p === "World" ? 0 : p === "Europe" ? 1 : 2)
  return rows.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || rank(a.place) - rank(b.place) || a.place.localeCompare(b.place, "en") || a.name.localeCompare(b.name, "en"))
}

/** Whether a row tells the reader what to write: a credit, or where each item's is. */
export const hasCredit = (r: AttributionRow) => !!(r.credit?.trim() || r.note?.trim())
