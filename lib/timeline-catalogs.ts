// Imagery and old-map catalogs on the historical timeline, picked from the
// panel's "Catalogs" tree rather than one pill each. Every loader takes the
// view's bbox and returns dated ticks; each tick stands for one basemap (a
// COG through titiler, a tile template or an ArcGIS export), registered here
// under an id with a fixed prefix so the timeline knows a view sitting on it
// is on a catalog item and keeps its handle (historical-timeline-panel.tsx).
//
//   HOT STAC (api.imagery.hotosm.org/stac, CORS-open): OpenAerialMap, Maxar
//     and Vantor open data, NOAA emergency response, one search per view.
//   Planet disaster data (Source Cooperative, static): events -> pre/post ->
//     one collection per acquisition with its extent; indexed once per session.
//   Map Warper (mapwarper.net): the maps intersecting the view, the ones
//     closest to its size first; a tick needs a depicted year, the undated
//     maps keep a footprint (catalogUndatedItems).
//   ArcGIS Online search: imagery services whose title names a year, sized to
//     the zoom (the search ranks world layers first).
//   Wikimaps Warper (warper.wmflabs.org): the same software and API as Map
//     Warper, over maps on Wikimedia Commons.
//   USGS historical topographic maps (Esri's ImageServer of the ~180,000
//     quads since 1884, US only): every edition covering the view centre,
//     each drawn alone through exportImage with a locked mosaic rule.
//   OSM Editor Layer Index: its dated layers whose coverage polygon touches
//     the view (lib/eli-timeline.ts); their ids keep ELI's own prefix.
//   National historical layers: IGN Géoplateforme (WMTS capabilities),
//     swisstopo time travel (identify at the view centre), Kartverket.
//   Old Maps Online: listed, disabled - no CORS and a Cloudflare challenge
//     (so are the Georeferencer API, David Rumsey's MapRank and loc.gov).
//   My catalogs: STAC catalogs the visitor attached (customTimelineCatalogsAtom,
//     a STAC API or a static catalog.json, optionally one collection), through
//     the same STAC loader as HOT; their ids carry the endpoint (stacCatalogId),
//     so a shared link resolves in a browser that never saved them.
import { captureTileUrl, hasCapture, updateCapture } from "./capture-mosaic"
import type { ViewId } from "./grid-layouts"
import { atom, getDefaultStore } from "jotai"
import type { FeatureCollection } from "geojson"
import { customTimelineCatalogsAtom, type CustomBasemapSource, type CustomTimelineCatalog } from "./settings-atoms"
import { trimSlash, type StacCut, type StacItem } from "./stac-crawl"
import { STAC_DATED_CATALOGS, searchStacItems, stacAssetHref } from "./stac-dated"
import { datedEliLayersInView, eliLayersToTicks } from "./eli-timeline"
import { loadAllmapsCoverage, allmapsMeta } from "./coverage-overlays"
import { commonsDate, formatItemDate, iiifManifestDate, iiifManifestTitle, iiifThumbUrl, parseYearText, titleYear, type IiifManifestLike, type ItemDate } from "./iiif-date"
import { createRecordReader, type RecordReader } from "./record-reader"
import { rumseyBatch, rumseyIdOf, type RumseyBatch } from "./rumsey-batch"
import { allmapsItemId, catalogItemRef, noteCatalogItemUrl } from "./catalog-item-ref"
import { bboxKey, createQueryCache } from "./query-cache"
import { captureOutline, itemBounds, outlineOf, type Outline } from "./item-footprint"
import { captureDateFromStac, captureSunFromStac } from "./capture-date"

const ALLMAPS_ANNOTATIONS = "https://annotations.allmaps.org"
import { gsdFromZoom } from "./gsd"
import { formatUtcDate, isoFromUtcMs, parseUtcMs } from "./date-input"
import { NATIONAL_SOURCES, NATIONAL_SOURCE_BY_ID, loadNationalLayers, type NatLayer, type NatSource } from "./national-historical"
import { nationalLayerBasemapId, nationalLayerTiles } from "./national-dated"
import { stacViewerUrl } from "./stac-viewers"

export const CATALOG_BASEMAP_PREFIX = "custom-basemap-cat-"

/** The footprints of the items the timeline found for the view, for
 *  CatalogFootprintsLayer; null when the picker's footprints switch is off. */
export const catalogFootprintsAtom = atom<FeatureCollection | null>(null)
/** Every catalog item the timeline holds for the view, with its extent,
 *  for the Sources Coverage search results (published by the panel). */
export interface CatalogItem { source: string; label: string; ref: string; dateMs: number; bounds: [number, number, number, number]; meta?: TickMeta }
export const catalogItemsAtom = atom<CatalogItem[]>([])
/** A catalog's map without a date, in the view: no tick (the timeline holds
 *  dated items), but its footprint is on the map and it is listed by a click
 *  ("Coverage under the cursor"), where the Dated filter decides. */
export interface UndatedCatalogItem { source: string; label: string; ref: string; bounds: [number, number, number, number]; meta?: TickMeta }
const undatedInView = new Map<string, UndatedCatalogItem[]>()
/** The undated maps the last load of this catalog found for the view (Map
 *  Warper, Wikimaps Warper); read when its ticks land. */
export const catalogUndatedItems = (catalog: string): UndatedCatalogItem[] => undatedInView.get(catalog) ?? []
/** The same, of every checked catalog, for the Sources Coverage search
 *  results (published by the panel beside catalogItemsAtom). */
export const catalogUndatedAtom = atom<UndatedCatalogItem[]>([])
const cutInView = new Map<string, StacCut>()
/** What the last load of this catalog left out of the view (a STAC search
 *  past STAC_ITEMS_MAX), undefined when everything in view is there. */
export const catalogCut = (catalog: string): StacCut | undefined => cutInView.get(catalog)
/** "Put this catalog item on the view" from the map's footprint click or
 *  the search results: the timeline panel owns the ticks and applies it. */
export const catalogPickRequestAtom = atom<{ ref: string; nonce: number; side?: ViewId } | null>(null)

export interface TimelineCatalog {
  id: string
  label: string
  /** Pill and caption text. */
  short: string
  group: string
  color: string
  note: string
  /** Why it cannot be queried from a browser, when it cannot. */
  disabled?: string
  /** The timeline's resolution filter; "vhr" when absent. */
  resClass?: "vhr" | "medium"
  /** Where it has anything: the tree dims it elsewhere. */
  bbox?: [number, number, number, number]
  /** A sub-heading inside the group (the country, for the national archives). */
  region?: string
  /** The national archives' tree: continent, then the country (ISO 3166-1 alpha-3). */
  continent?: string
  iso3?: string
  /** A catalog the visitor attached (My catalogs): removable from the tree. */
  custom?: true
  /** Its STAC endpoint, for the STAC loader. */
  stac?: StacSpec
  /** The credit and licence of everything in it, for the docs' Attribution
   *  page; a catalog whose items each have their own says so in
   *  `attributionNote` instead. The national series and the STAC catalogs
   *  with a dated source carry theirs on that source. */
  attribution?: string
  attributionNote?: string
  licence?: string
  licenceUrl?: string
}

/** What the STAC loader needs: an API root (one /search per view) or a
 *  static catalog.json (crawled), optionally one collection (an API
 *  collection id, or a child catalog URL of a static tree). */
export interface StacSpec { endpoint: string; kind: "api" | "static"; collection?: string; assetKeys?: string[]; licence?: string }

/** Country names for the national archives' headings, by ISO alpha-3. */
export const ISO3_NAMES: Record<string, string> = {
  AUT: "Austria", BEL: "Belgium", CHE: "Switzerland", DEU: "Germany", ESP: "Spain", FRA: "France", JPN: "Japan", LUX: "Luxembourg",
  NLD: "Netherlands", NOR: "Norway", PRT: "Portugal", USA: "United States", CAN: "Canada", AUS: "Australia", TWN: "Taiwan", ITA: "Italy", SVN: "Slovenia",
  LTU: "Lithuania", CYP: "Cyprus", SVK: "Slovakia", BRA: "Brazil",
}
const NAT_PLACE: Record<string, [string, string]> = {
  // Europe
  "cat-nat-icgc": ["Europe", "ESP"], "cat-nat-pnoa": ["Europe", "ESP"], "cat-nat-navarra": ["Europe", "ESP"], "cat-nat-balears": ["Europe", "ESP"], "cat-nat-madrid": ["Europe", "ESP"],
  "cat-nat-euskadi": ["Europe", "ESP"], "cat-nat-andalucia": ["Europe", "ESP"], "cat-nat-canarias": ["Europe", "ESP"], "cat-nat-valencia": ["Europe", "ESP"], "cat-nat-galicia": ["Europe", "ESP"],
  "cat-nat-cantabria": ["Europe", "ESP"], "cat-nat-asturias": ["Europe", "ESP"], "cat-nat-aragon": ["Europe", "ESP"], "cat-nat-portugal": ["Europe", "PRT"],
  "cat-nat-nrw": ["Europe", "DEU"], "cat-nat-hamburg": ["Europe", "DEU"], "cat-nat-bayern": ["Europe", "DEU"], "cat-nat-dop1953": ["Europe", "DEU"], "cat-nat-sachsen": ["Europe", "DEU"],
  "cat-nat-niedersachsen": ["Europe", "DEU"], "cat-nat-bw": ["Europe", "DEU"], "cat-nat-rlp": ["Europe", "DEU"], "cat-nat-berlin": ["Europe", "DEU"], "cat-nat-bremen": ["Europe", "DEU"],
  "cat-nat-spw": ["Europe", "BEL"], "cat-nat-vlaanderen": ["Europe", "BEL"], "cat-nat-ngi": ["Europe", "BEL"],
  "cat-nat-pdok": ["Europe", "NLD"], "cat-nat-lu": ["Europe", "LUX"],
  "cat-nat-wien": ["Europe", "AUT"], "cat-nat-tirol": ["Europe", "AUT"], "cat-nat-vorarlberg": ["Europe", "AUT"], "cat-nat-salzburg": ["Europe", "AUT"], "cat-nat-steiermark": ["Europe", "AUT"],
  "cat-nat-geneve": ["Europe", "CHE"], "cat-nat-zuerich": ["Europe", "CHE"], "cat-nat-stadt-zuerich": ["Europe", "CHE"], "cat-nat-basel": ["Europe", "CHE"],
  "cat-nat-slovenija": ["Europe", "SVN"], "cat-nat-lietuva": ["Europe", "LTU"], "cat-nat-cyprus": ["Europe", "CYP"], "cat-nat-slovensko": ["Europe", "SVK"],
  "cat-nat-suedtirol": ["Europe", "ITA"], "cat-nat-sardegna": ["Europe", "ITA"], "cat-nat-toscana": ["Europe", "ITA"], "cat-nat-lombardia": ["Europe", "ITA"], "cat-nat-emilia": ["Europe", "ITA"],
  "cat-nat-piemonte": ["Europe", "ITA"], "cat-nat-liguria": ["Europe", "ITA"],
  "cat-nat-craig": ["Europe", "FRA"], "cat-nat-strasbourg": ["Europe", "FRA"],
  // Elsewhere
  "cat-nat-gsi": ["Asia and Oceania", "JPN"], "cat-nat-nsw": ["Asia and Oceania", "AUS"], "cat-nat-sinica": ["Asia and Oceania", "TWN"], "cat-nat-nlsc": ["Asia and Oceania", "TWN"],
  "cat-nat-nyc": ["North America", "USA"], "cat-nat-toronto": ["North America", "CAN"], "cat-nat-ottawa": ["North America", "CAN"], "cat-nat-kingcounty": ["North America", "USA"],
  "cat-nat-dc": ["North America", "USA"], "cat-nat-massgis": ["North America", "USA"], "cat-nat-ctecco": ["North America", "USA"], "cat-nat-iowa": ["North America", "USA"],
  "cat-nat-chicagoland": ["North America", "USA"], "cat-nat-minnesota": ["North America", "USA"], "cat-nat-chatham": ["North America", "USA"], "cat-nat-florida1940": ["North America", "USA"],
  "cat-nat-saopaulo": ["South America", "BRA"],
  "cat-nat-weld": ["World", "WLD"], "cat-nat-gtimelapse": ["World", "WLD"], "cat-nat-mspc-landsat": ["World", "WLD"], "cat-nat-mspc-s2": ["World", "WLD"],
}
const COUNTRY_ISO: Record<string, string> = { Austria: "AUT", Belgium: "BEL", Germany: "DEU", Italy: "ITA", France: "FRA", Switzerland: "CHE", Netherlands: "NLD", Luxembourg: "LUX", Spain: "ESP", Portugal: "PRT", Norway: "NOR", Japan: "JPN", Taiwan: "TWN", Australia: "AUS", Canada: "CAN", Brazil: "BRA", Slovenia: "SVN", Lithuania: "LTU", Cyprus: "CYP", Slovakia: "SVK" }
const natPlace = (s: { id: string; group: string }): { continent: string; iso3: string } => {
  const p = NAT_PLACE[s.id]
  if (p) return { continent: p[0], iso3: p[1] }
  // A source added after this table: its group names the country or the
  // continent; an unknown one lands under its group's name.
  const g = s.group.replace(/^Historical · /, "")
  if (COUNTRY_ISO[g]) return { continent: /Japan|Taiwan|Australia/.test(g) ? "Asia and Oceania" : /Canada/.test(g) ? "North America" : /Brazil/.test(g) ? "South America" : "Europe", iso3: COUNTRY_ISO[g] }
  if (/Asia|Oceania/.test(g)) return { continent: "Asia and Oceania", iso3: "" }
  if (/North America/.test(g)) return { continent: "North America", iso3: "" }
  if (/South America/.test(g)) return { continent: "South America", iso3: "" }
  if (/Global|World/.test(g)) return { continent: "World", iso3: "WLD" }
  return { continent: "Europe", iso3: "" }
}

/** The picker's three root groups, by sub-group. */
export const CATALOG_ROOTS: Record<string, string> = {
  "Open data for post-crisis response": "Open data for post-crisis response",
  "Community indexes": "Community indexes",
  "Mapping agencies national catalogs": "Mapping agencies national catalogs",
  "Old maps": "Old maps, digitised and warped",
  "My STAC catalogs": "My STAC catalogs",
}
/** The group of the STAC catalogs: the ones the visitor attached
 *  (customTimelineCatalogsAtom) and the shipped ones below. */
export const MY_CATALOGS_ROOT = "My STAC catalogs"
export const PLANET_HERITAGE_STAC = "https://data.source.coop/planet/heritage-hackathon-2026/catalog.json"
/** The roots the Sources Coverage section shows under Basemaps · Historical;
 *  Community indexes (ELI, QMS, ArcGIS Online) sit under Basemaps · Static. */
export const HISTORICAL_TREE_ROOTS = ["Open data for post-crisis response", "Community indexes", "Mapping agencies national catalogs", "Old maps, digitised and warped", MY_CATALOGS_ROOT]
export const CATALOG_ROOT_ORDER = ["Open data for post-crisis response", "Community indexes", "Mapping agencies national catalogs", "Old maps, digitised and warped", MY_CATALOGS_ROOT]

export const TIMELINE_CATALOGS: TimelineCatalog[] = [
  { id: "eli", label: "OSM Editor Layer Index (ELI)", short: "ELI", group: "Community indexes", color: "#99f6e4", note: "Dated orthophotos and maps of the OSM Editor Layer Index whose coverage touches the view (about 1,300 layers carry a date); a year-only date sits at 1 January.",
    attributionNote: "Set by each layer: the index gives its credit, shown on the map and under Source Info." },
  { id: "cat-oam", label: "OpenAerialMap", short: "OAM", group: "Open data for post-crisis response", color: "#fde68a", note: "Open drone and aerial imagery uploaded to OpenAerialMap, from HOT's STAC API: one tick per upload covering the view, dated by its capture." },
  { id: "cat-maxar", label: "Maxar Open Data", short: "Maxar", group: "Open data for post-crisis response", color: "#fecaca", note: "Maxar's pre- and post-event 30-50 cm imagery for disasters (CC BY-NC 4.0), from HOT's STAC API: one tick per acquisition." },
  { id: "cat-vantor", label: "Vantor Open Data", short: "Vantor", group: "Open data for post-crisis response", color: "#fbcfe8", note: "Vantor (ex-Maxar) open data programme, 2025 onwards, from HOT's STAC API." },
  { id: "cat-noaa", label: "NOAA emergency response", short: "NOAA", group: "Open data for post-crisis response", color: "#bfdbfe", note: "NOAA's aerial imagery after hurricanes, tornadoes and floods, from HOT's STAC API." },
  { id: "cat-planet", label: "Planet disaster data", short: "Planet DD", group: "Open data for post-crisis response", color: "#fed7aa", note: "Planet Crisis Response Program releases on Source Cooperative: one tick per pre- or post-event acquisition covering the view.",
    attribution: "Image © Planet Labs PBC", attributionNote: "Add the year of the image.", licence: "CC BY-NC 4.0", licenceUrl: "https://creativecommons.org/licenses/by-nc/4.0/" },
  { id: "cat-mapwarper", label: "Map Warper", short: "MapWarper", group: "Old maps", color: "#e9d5ff", note: "Maps georeferenced by volunteers on mapwarper.net that touch the view, the ones closest to its size first; maps with a depicted year get a tick, the undated ones a footprint only.",
    attributionNote: "Set by each map: credit the library or person named on its Map Warper page." },
  { id: "cat-wikimaps", label: "Wikimaps Warper", short: "Wikimaps", group: "Old maps", color: "#ddd6fe", note: "Maps from Wikimedia Commons georeferenced on warper.wmflabs.org, sized to the zoom; only maps with a depicted year get a tick.",
    attributionNote: "Set by each map: credit the author and licence on its Wikimedia Commons file page." },
  { id: "cat-slub", label: "SLUB Kartenforum (Germany)", short: "Kartenforum", group: "Old maps", color: "#fde68a", note: "About 9,000 maps georeferenced by the SLUB Dresden Virtuelles Kartenforum (Messtischblätter, topographic maps, city plans), sized to the zoom.",
    attribution: "SLUB Dresden, Virtuelles Kartenforum", attributionNote: "Add the holder and licence on the map's own record." },
  { id: "cat-usgs-topo", label: "USGS historical topo maps", short: "USGS topo", group: "Old maps", color: "#d9f99d", note: "Every USGS topographic quad edition covering the view centre since 1884 (US only), from Esri's historical topo image service; dated by imprint year.",
    attribution: "U.S. Geological Survey, Historical Topographic Map Collection", licence: "Public domain (US Government)", licenceUrl: "https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits" },
  { id: "cat-oldmapsonline", label: "Old Maps Online", short: "OMO", group: "Old maps", color: "#e5e7eb", note: "Klokan's search engine over library map collections.", disabled: "Its API sends no CORS header and sits behind a Cloudflare challenge, so a browser cannot query it." },
  { id: "cat-corona", label: "CORONA Atlas (declassified satellite, 1963-72)", short: "CORONA", group: "Old maps", color: "#fef3c7", bbox: [20, 10, 75, 48], note: "The CORONA Atlas of the Middle East (CAST, University of Arkansas): 279 georeferenced KH-4 mosaics 1963-1972 over the Middle East, North Africa and Central Asia, served by CAST's GeoServer.", resClass: "vhr",
    attribution: "CORONA Atlas, Center for Advanced Spatial Technologies (CAST), University of Arkansas; imagery U.S. Geological Survey", licence: "CAST terms (USGS public domain imagery)", licenceUrl: "https://corona.cast.uark.edu/" },
  { id: "cat-agol", label: "ArcGIS Online imagery", short: "ArcGIS", group: "Community indexes", color: "#a7f3d0", note: "Public ArcGIS image and map services found by ArcGIS Online search over the view, whose title names a year (taken as the capture year), sized to the zoom.",
    attributionNote: "Set by each service: credit the owner and source on its ArcGIS Online item page." },
  // National and regional archives, last: IGN, swisstopo and Kartverket, then the generated regional series.
  { id: "cat-ign", label: "IGN Remonter le temps (France)", short: "IGN", group: "Mapping agencies national catalogs", region: "France", continent: "Europe", iso3: "FRA", color: "#c7d2fe", note: "IGN Géoplateforme's dated layers covering the view centre: aerial photos 1950-1995 and every year since 2000, SPOT and Pléiades years, Cassini, État-major, the 1950 map, departmental archives." , bbox: [-5.2, 41.3, 9.6, 51.1],
    attribution: "© IGN", licence: "Licence Ouverte / Open Licence 2.0 (Etalab)", licenceUrl: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/" },
  { id: "cat-swissimage", label: "swisstopo SWISSIMAGE Zeitreise", short: "SWISSIMAGE", group: "Mapping agencies national catalogs", region: "Switzerland", continent: "Europe", iso3: "CHE", color: "#fecdd3", note: "Swiss aerial imagery since 1926: one tick per flight year with imagery at the view centre." , bbox: [5.9, 45.8, 10.5, 47.85],
    attribution: "© swisstopo", licence: "swisstopo Open Government Data (free use with attribution)", licenceUrl: "https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices" },
  { id: "cat-swiss-maps", label: "swisstopo Zeitreise maps", short: "swisstopo maps", group: "Mapping agencies national catalogs", region: "Switzerland", continent: "Europe", iso3: "CHE", color: "#fde2e4", note: "Swiss national maps since 1844 (Dufour, Siegfried, Landeskarte): one tick per edition of the sheet at the view centre." , bbox: [5.9, 45.8, 10.5, 47.85],
    attribution: "© swisstopo", licence: "swisstopo Open Government Data (free use with attribution)", licenceUrl: "https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices" },
  { id: "cat-kartverket", label: "Kartverket Amtskart (Norway)", short: "Kartverket", group: "Mapping agencies national catalogs", region: "Norway", continent: "Europe", iso3: "NOR", color: "#bae6fd", note: "Norway's county maps, 1826-1916, the first regular map series of the country." , bbox: [4.0, 57.9, 31.2, 71.3],
    attribution: "© Kartverket", licence: "CC BY 4.0", licenceUrl: "https://creativecommons.org/licenses/by/4.0/" },
  // Regional series (lib/national-historical.ts).
  ...NATIONAL_SOURCES.map((s) => ({ id: s.id, label: s.label, short: s.short, group: "Mapping agencies national catalogs", region: s.group.replace(/^Historical · /, ""), ...natPlace(s), color: s.color, note: s.note, resClass: s.resClass, bbox: s.bbox })),
  // A shipped STAC catalog in the My STAC catalogs group, through the same loader as the attached ones.
  { id: "cat-planet-heritage", label: "Planet Eyes on Heritage 2026", short: "Heritage", group: MY_CATALOGS_ROOT, color: "#fdba74", bbox: [-9, 11, 64, 38], note: "Yearly Planet SkySat, Pelican and PlanetScope series 2017-2026 clipped to eight cultural heritage sites (Agadez, Aleppo, Damascus, Derna, Herat, Historic Cairo, Marrakesh, Timbuktu), released for the Eyes on Heritage hackathon on Source Cooperative (CC BY-NC 4.0): 145 scenes, one tick each; the 50 cm SkySat ones are VHR, the 3 m PlanetScope ones medium.", stac: { endpoint: PLANET_HERITAGE_STAC, kind: "static", licence: "CC BY-NC 4.0" },
    attribution: "Image © Planet Labs PBC", attributionNote: "Add the year of the image.", licence: "CC BY-NC 4.0", licenceUrl: "https://creativecommons.org/licenses/by-nc/4.0/" },
  { id: "cat-allmaps", label: "Allmaps, dated maps in view", short: "Allmaps", group: "Old maps", color: "#d946ef", note: "Georeferenced IIIF maps from the Allmaps annotations API dated by the archive's own record: the IIIF manifest's date (one read per map in view, the dates appearing as they come; reads that fail are asked again), else a year before 1950 in the title, marked c. (approximate); the georeferencing date is never used. One tick per map, draped as an overlay when picked.",
    attributionNote: "Set by each map: credit the institution and licence in its IIIF manifest." },
  { id: "cat-rumsey", label: "David Rumsey, dated maps in view", short: "Rumsey", group: "Old maps", color: "#c026d3", note: "The David Rumsey Map Collection's maps georeferenced in Allmaps, dated by Rumsey's own catalog (its Date field, 50 maps per LUNA call, one call at a time as Rumsey asks; a map the call misses is dated from its IIIF manifest; the dates appear as they come, reads that fail are asked again), with a thumbnail. One tick per map, draped as an overlay when picked.",
    attribution: "David Rumsey Map Collection, David Rumsey Map Center, Stanford University Libraries", licence: "CC BY-NC-SA 3.0", licenceUrl: "https://creativecommons.org/licenses/by-nc-sa/3.0/" },
]
const BUILTIN_CATALOG_BY_ID = Object.fromEntries(TIMELINE_CATALOGS.map((c) => [c.id, c])) as Record<string, TimelineCatalog>

// ── STAC catalogs the visitor attached ("My catalogs") ──────────────────────
// Their id carries the endpoint: "cat-stac-" + base64 of "kind|endpoint|
// collection" over the alphabet [A-Za-z0-9_.] (no "-", so the id never holds
// the "--" that separates a catalog from its item in a basemap id). A link
// that names one therefore resolves anywhere: the stored list only gives the
// picker its rows and the catalog its chosen label, short name and colour.
const STAC_ID_PREFIX = "cat-stac-"
export const isStacCatalogId = (id: string | undefined | null): boolean => !!id && id.startsWith(STAC_ID_PREFIX)
const b64enc = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "_").replace(/\//g, ".").replace(/=+$/, "")
const b64dec = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/_/g, "+").replace(/\./g, "/")), (c) => c.charCodeAt(0)))
export const stacCatalogId = (spec: Pick<StacSpec, "endpoint" | "kind" | "collection">): string =>
  `${STAC_ID_PREFIX}${b64enc(`${spec.kind}|${trimSlash(spec.endpoint)}|${spec.collection ?? ""}`)}`
export function stacSpecOfId(id: string): StacSpec | null {
  if (!isStacCatalogId(id)) return null
  try {
    const parts = b64dec(id.slice(STAC_ID_PREFIX.length)).split("|")
    const kind = parts.shift(), collection = parts.pop(), endpoint = parts.join("|")
    if ((kind !== "api" && kind !== "static") || !/^https?:\/\//.test(endpoint)) return null
    return { endpoint, kind, collection: collection || undefined }
  } catch { return null }
}
const STAC_PALETTE = ["#a3e635", "#f472b6", "#38bdf8", "#fb923c", "#c084fc", "#2dd4bf", "#facc15", "#f87171"]
/** The colour for the next attached catalog: the first of the palette not in use. */
export const nextStacCatalogColor = (used: { color: string }[]): string => STAC_PALETTE.find((c) => !used.some((u) => u.color === c)) ?? STAC_PALETTE[used.length % STAC_PALETTE.length]
const customDefs = new WeakMap<CustomTimelineCatalog, TimelineCatalog>()
const toTimelineCatalog = (c: CustomTimelineCatalog): TimelineCatalog => {
  let def = customDefs.get(c)
  if (!def) {
    def = { id: c.id, label: c.label, short: c.short, group: MY_CATALOGS_ROOT, color: c.color, custom: true,
      note: c.note ?? `${c.kind === "api" ? "STAC API" : "Static STAC catalog"} ${c.endpoint}${c.collection ? `, ${c.kind === "api" ? "collection" : "under"} ${c.collection}` : ""}: one tick per item covering the view.`,
      stac: { endpoint: c.endpoint, kind: c.kind, collection: c.collection, assetKeys: c.assetKeys } }
    customDefs.set(c, def)
  }
  return def
}
const synthesizedDefs = new Map<string, TimelineCatalog>()
/** The definition of an attached STAC catalog: the visitor's entry when the
 *  list has it, else one made from the id alone (a link from another browser). */
export function stacCatalogDef(id: string): TimelineCatalog | undefined {
  if (!isStacCatalogId(id)) return undefined
  const own = getDefaultStore().get(customTimelineCatalogsAtom).find((c) => c.id === id)
  if (own) return toTimelineCatalog(own)
  let def = synthesizedDefs.get(id)
  if (def) return def
  const spec = stacSpecOfId(id)
  if (!spec) return undefined
  const host = new URL(spec.endpoint).host
  const col = spec.collection ? spec.collection.split("/").filter((p) => p && !/^(catalog|collection)\.json$/.test(p)).pop() ?? "" : ""
  def = toTimelineCatalog({ id, label: col ? `${host} · ${col}` : host, short: (col || host).slice(0, 16), endpoint: spec.endpoint, kind: spec.kind, collection: spec.collection, color: STAC_PALETTE[0] })
  synthesizedDefs.set(id, def)
  return def
}
/** Every catalog by id: the built-in ones, and any attached STAC catalog
 *  (`in` and indexing both answer for a cat-stac- id, listed or not). */
export const TIMELINE_CATALOG_BY_ID: Record<string, TimelineCatalog> = new Proxy(BUILTIN_CATALOG_BY_ID, {
  get: (t, k) => (typeof k === "string" ? t[k] ?? stacCatalogDef(k) : undefined),
  has: (t, k) => typeof k === "string" && (k in t || !!stacCatalogDef(k)),
})
/** The built-in catalogs plus the visitor's attached ones, for the trees. */
export const timelineCatalogsAtom = atom<TimelineCatalog[]>((get) => [...TIMELINE_CATALOGS, ...get(customTimelineCatalogsAtom).map(toTimelineCatalog)])

export const isCatalogBasemapId = (id: string | undefined | null): boolean => !!id && id.startsWith(CATALOG_BASEMAP_PREFIX)
/** "custom-basemap-cat-cat-oam--<item>" -> "cat-oam". */
export const catalogOfBasemapId = (id: string): string => id.slice(CATALOG_BASEMAP_PREFIX.length).split("--")[0]

export interface CatalogTick { source: string; key: number; dateMs: number; label: string; ref: string; meta?: TickMeta }
/** How far a catalog load is: records (maps, pages, layers) read out of
 *  `total` when known. */
export interface CatalogProgress { done: number; total?: number }
/** The ticks found so far by a load still at it, and how far it is. */
export type PartialTicks = (ticks: CatalogTick[], progress?: CatalogProgress) => void
/** What a catalog knows about an item beyond its date, for the tick card. */
export interface TickMeta { gsd?: number; date?: string; licence?: string; url?: string; thumb?: string; /** A larger picture than `thumb` for the preview window (Map Warper's is 100 px). */ preview?: string; provider?: string; /** The item's extent when it is not a registered basemap's (ELI). */ bounds?: [number, number, number, number]
  /** The item's own outline, when its record has one (a STAC item's
   *  geometry, every tile's of a capture; a map sheet's): what the map draws
   *  and hits. Absent: its bounds say all there is. Cleaned and thinned by
   *  lib/item-footprint.ts. */
  footprint?: Outline
  /** The date is a guess (a year in the title, "[1739?]", a decade): printed "c. …". */ approximate?: boolean
  /** Where the date was read ("metadata: Pub Date", "title"). */ dateSource?: string
  /** Cloud cover, percent (STAC's eo:cloud_cover). */ cloud?: number
  /** The record the item was made from, elsewhere (a STAC item's `via` link). */ via?: { url: string; title?: string }
  /** The catalog lists the acquisition without publishing its image (a STAC
   *  item with no assets): a dashed tick and a footprint, never a basemap. */ noImage?: true }

/** Whether a tick can go on a view: not when its catalog publishes no image
 *  for it. The steps, the scrubbing, the automatic picks and the links only
 *  ever take such a tick; the others are shown and zoomed to. */
export const isPickableTick = (t: { meta?: { noImage?: true } }): boolean => !t.meta?.noImage
/** How many of a catalog's ticks have no image, for the trees' rows. */
export const countNoImage = (ticks: readonly { meta?: { noImage?: true } }[]): number => ticks.reduce((n, t) => n + (isPickableTick(t) ? 0 : 1), 0)

/** The timeline panel's loading state, for the trees in both places. */
/** The catalogs' load state for the trees: loading, tick counts, errors, and
 *  how far a loading catalog is (`progress`, set while it reads records). */
export const catalogStatusAtom = atom<{ loading: Record<string, boolean>; counts: Record<string, number>; errors: Record<string, string>; progress?: Record<string, CatalogProgress>; /** Of `counts`, the items whose image is not published. */ noImage?: Record<string, number>; /** The items of the view a load left out, said on the row and over the axis (stacCutText). */ cuts?: Record<string, StacCut> }>({ loading: {}, counts: {}, errors: {}, progress: {} })

/** Entries of the historical tree that draw footprints only: their maps
 *  carry no capture date, so no ticks. Toggled in coverageOverlays. */
export const COVERAGE_ONLY_ENTRIES: TimelineCatalog[] = [
  { id: "allmapsAll", label: "Old maps (Allmaps), every collection", short: "Allmaps", group: "Old maps", color: "#d946ef", note: "Georeferenced maps from the Allmaps annotations API: outlines of every map touching the view, no capture dates, click one to drape it." },
  { id: "allmapsRumsey", label: "David Rumsey Map Collection (Allmaps)", short: "Rumsey", group: "Old maps", color: "#d946ef", note: "David Rumsey's maps in Allmaps: outlines, with a thumbnail in the lists; their dates are on the timeline with David Rumsey, dated maps in view." },
  { id: "qmsAll", label: "NextGIS QMS services in view", short: "QMS", group: "Community indexes", color: "#0891b2", note: "Services from NextGIS Quick Map Services whose extent touches the view, sized to the zoom; outlines, no dates." },
]
type Bbox = [number, number, number, number]

/** The dated catalog behind an old-maps footprint row: switching the
 *  footprints on switches its dates on too, so the maps reach the timeline. */
export const OLD_MAP_DATED_COUNTERPART: Record<string, string> = { allmapsAll: "cat-allmaps", allmapsRumsey: "cat-rumsey" }

/** Whether any item of Sources Coverage's "Basemaps · Historical" group is
 *  on: a dated catalog of any of its roots (post-crisis open data, community
 *  indexes, national archives, old maps, a STAC catalog of My STAC catalogs)
 *  among the timeline catalogs, or one of its footprint rows (Allmaps,
 *  Rumsey, QMS: COVERAGE_ONLY_ENTRIES) among the coverage overlays. Such an
 *  item keeps the timeline shown in either app mode, with no view on
 *  historical imagery and the Raster Basemap mode off (a pick drapes the map
 *  and turns that mode on): switching one group off leaves it up while
 *  another item is still on. A catalog a browser cannot query (disabled)
 *  and an unknown id do not count. */
export function historicalTimelineGroupOn(timelineCatalogs: unknown, coverageOverlays?: unknown): boolean {
  const catalogOn = Array.isArray(timelineCatalogs) && timelineCatalogs.some((id) => {
    if (typeof id !== "string") return false
    if (isStacCatalogId(id)) return !!stacSpecOfId(id)
    const c = BUILTIN_CATALOG_BY_ID[id]
    return !!c && !c.disabled
  })
  if (catalogOn) return true
  return Array.isArray(coverageOverlays) && coverageOverlays.some((id) => COVERAGE_ONLY_ENTRIES.some((e) => e.id === id))
}

const basemaps = new Map<string, CustomBasemapSource>()
/** The basemap a catalog tick stands for (filled while ticks load). */
export const catalogBasemap = (id: string): CustomBasemapSource | undefined => basemaps.get(id)

const intersects = (a: Bbox, b: Bbox) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
const containsPt = (b: Bbox, x: number, y: number) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]
const areaKm2 = (b: Bbox) => Math.abs((b[2] - b[0]) * 111.32 * Math.cos(((b[1] + b[3]) / 2) * Math.PI / 180) * (b[3] - b[1]) * 110.54)
const YEAR_RE = /\b(1[4-9]\d\d|20\d\d)\b/
function yearOf(...texts: (string | undefined | null)[]): number | null {
  const now = new Date().getUTCFullYear()
  for (const t of texts) {
    const m = t ? YEAR_RE.exec(String(t)) : null
    if (m && Number(m[1]) <= now) return Number(m[1])
  }
  return null
}

/** Catalogs whose items are scanned map sheets: the paper removal applies. */
const SCANNED_MAP_CATALOGS = new Set(["cat-mapwarper", "cat-wikimaps", "cat-slub", "cat-usgs-topo", "cat-swiss-maps", "cat-kartverket", "cat-nat-ngi", "cat-nat-slovensko", "cat-nat-sinica"])

/** A catalog item without a date (a search hit): its basemap only, no
 *  tick; "Use" adds it to the view through the coverage use request. */
function registerUndated(catalog: string, itemKey: string, source: Omit<CustomBasemapSource, "id">): string {
  const id = `${CATALOG_BASEMAP_PREFIX}${catalog}--${itemKey.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90)}`
  noteCatalogItemUrl(id, source.url)
  basemaps.set(id, { ...source, id, transient: true, ...(SCANNED_MAP_CATALOGS.has(catalog) || source.type === "iiif" ? { oldMap: true } : {}) } as CustomBasemapSource)
  return id
}

/** Whether resolveCatalogSourceId can rebuild this id on its own. */
const NAT_ID_RE = /^custom-basemap-cat-(cat-[a-z0-9-]+?)--(.+)$/
export const isRebuildableCatalogId = (id: string) =>
  ((NAT_ID_RE.exec(id)?.[1] ?? "") in NATIONAL_SOURCE_BY_ID) ||
  /^custom-basemap-cat-cat-allmaps--(rumsey-RUMSEY_[0-9_]+|[0-9a-f]{16})$/.test(catalogItemRef(id)) || /^custom-basemap-cat-(cat-mapwarper|cat-wikimaps)--\d+$/.test(id)

/** A catalog source named in a link but not in this browser's list: its
 *  id says enough to rebuild it for the catalogs whose items are addressed
 *  by one key (an Allmaps map, a David Rumsey sheet through Allmaps, a Map
 *  Warper or Wikimaps map); null for the others (an ArcGIS Online item, a
 *  STAC scene), which a catalog query would have to find again. */
async function sha1Id(s: string) { return sha1IdImpl(s) }
export async function resolveCatalogSourceId(id: string): Promise<CustomBasemapSource | null> {
  const allmapsMap = (mapId: string, name: string, extra: Partial<CustomBasemapSource> = {}): CustomBasemapSource => ({
    id, name, url: `${ALLMAPS_ANNOTATIONS}/maps/${mapId}`, type: "iiif", role: "overlay", stack: "top", provider: "allmaps", oldMap: true,
    description: `Georeferenced IIIF map, Allmaps annotation ${mapId}`, infoUrl: `https://viewer.allmaps.org/?url=${encodeURIComponent(`${ALLMAPS_ANNOTATIONS}/maps/${mapId}`)}`, ...extra,
  } as CustomBasemapSource)
  let m = /^custom-basemap-cat-cat-allmaps--rumsey-(RUMSEY_[0-9_]+)$/.exec(id)
  if (m) {
    const luna = m[1].replace(/_/g, "~")
    const image = `https://www.davidrumsey.com/luna/servlet/iiif/${luna}`
    const url = `${ALLMAPS_ANNOTATIONS}/images/${await sha1Id(image)}`
    return { id, name: `David Rumsey ${luna}`, url, type: "iiif", role: "overlay", stack: "top", provider: "allmaps", oldMap: true, description: `David Rumsey Map Collection sheet ${luna}, georeferenced in Allmaps`, infoUrl: `https://www.davidrumsey.com/luna/servlet/detail/${luna}` } as CustomBasemapSource
  }
  // An Allmaps map, also under an id form from before 2026-12-14
  // (custom-basemap-allmaps-<map>, custom-basemap-cat-cat-rumsey--<map>),
  // which keeps its own id so the link's view finds it.
  m = /^custom-basemap-cat-cat-allmaps--([0-9a-f]{16})$/.exec(catalogItemRef(id))
  if (m) return allmapsMap(m[1], `Allmaps map ${m[1]}`)
  m = /^custom-basemap-cat-(cat-mapwarper|cat-wikimaps)--(\d+)$/.exec(id)
  if (m) {
    const { host, short } = WARPERS[m[1] as keyof typeof WARPERS]
    return { id, name: `${short} map ${m[2]}`, url: `${host}/maps/tile/${m[2]}/{z}/{x}/{y}.png`, type: "tms", role: "overlay", stack: "top", oldMap: true, description: `${TIMELINE_CATALOG_BY_ID[m[1]].label} map ${m[2]}`, infoUrl: `${host}/maps/${m[2]}`, maxzoom: 20 } as CustomBasemapSource
  }
  // A layer of a regional series (lib/national-historical.ts: a Google
  // Earth Timelapse year, an IGN or swisstopo flight): the series and the
  // layer key are in the id and the layers are static data, so a shared
  // link opens on the picture instead of on the basemap under it.
  m = NAT_ID_RE.exec(id)
  if (m && m[1] in NATIONAL_SOURCE_BY_ID) {
    const src = NATIONAL_SOURCE_BY_ID[m[1]]
    // The layer and its tiles as the dated imagery schema has them (lib/national-dated.ts).
    const l = (await loadNationalLayers(src)).find((l) => nationalLayerBasemapId(src.id, l.key) === id)
    const t = l && nationalLayerTiles(src, l)
    if (l && t) return {
      id, name: `${src.label}: ${l.label}`, url: t.tiles[0], type: l.type, role: "basemap", bounds: t.bounds, maxzoom: l.maxzoom, minzoom: l.minzoom, ...(l.tileSize ? { tileSize: l.tileSize } : {}), transient: true,
      description: `${src.label}, ${l.label}. ${src.licence}.`, infoUrl: src.infoUrl,
    } as CustomBasemapSource
  }
  return null
}

// Every tick registered this session, by its basemap id: a pick from the
// text search (or a view's item after the search moved on) is found here.
const ticksByRef = new Map<string, CatalogTick>()
export const catalogTick = (ref: string): CatalogTick | undefined => ticksByRef.get(ref)

/** `ref`: the item's id when it is not `<prefix><catalog>--<key>` (an
 *  Allmaps map has one id whichever catalog lists it, lib/catalog-item-ref.ts). */
function register(catalog: string, itemKey: string, dateMs: number, label: string, source: Omit<CustomBasemapSource, "id">, meta?: TickMeta, ref?: string): CatalogTick {
  const id = ref ?? `${CATALOG_BASEMAP_PREFIX}${catalog}--${itemKey.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90)}`
  noteCatalogItemUrl(id, source.url)
  basemaps.set(id, { ...source, id, transient: true, ...(SCANNED_MAP_CATALOGS.has(catalog) || source.type === "iiif" ? { oldMap: true } : {}) } as CustomBasemapSource)
  // No declared resolution: one pixel at the source's max zoom, at its extent's latitude.
  const lat = source.bounds ? (source.bounds[1] + source.bounds[3]) / 2 : 0
  const gsd = meta?.gsd ?? (source.maxzoom ? gsdFromZoom(source.maxzoom, lat, 256) : undefined)
  const tick: CatalogTick = { source: catalog, key: dateMs, dateMs, label, ref: id, meta: { date: formatUtcDate(dateMs), url: source.infoUrl, ...meta, gsd } }
  ticksByRef.set(id, tick)
  return tick
}

/** A dated item whose image is not published: a tick like the others, with
 *  its extent and facts, and no basemap behind its ref, so nothing can put
 *  it on a view (catalogBasemap(ref) is undefined). */
function noImageTick(catalog: string, itemKey: string, dateMs: number, label: string, meta: TickMeta): CatalogTick {
  const ref = `${CATALOG_BASEMAP_PREFIX}${catalog}--${itemKey.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90)}`
  const tick: CatalogTick = { source: catalog, key: dateMs, dateMs, label, ref, meta: { date: formatUtcDate(dateMs), ...meta, noImage: true } }
  ticksByRef.set(ref, tick)
  return tick
}

const cogSource = (name: string, href: string, bbox: Bbox | undefined, description: string, infoUrl?: string): Omit<CustomBasemapSource, "id"> =>
  // Catalog COGs are mostly in UTM: titiler reprojects them.
  ({ name, url: href, type: "cog", cogViaTitiler: true, role: "basemap", bounds: bbox, description, infoUrl, maxzoom: 21 } as Omit<CustomBasemapSource, "id">)

/** Every asset address of a tick's STAC items names that tick: a view set by
 *  any of them (the visual COG, the analytic one, as a link from a STAC
 *  browser gives it) finds its tick (lib/catalog-item-ref.ts). */
function noteAssetUrls(ref: string, items: { assets?: Record<string, { href?: string } | undefined> }[]): void {
  for (const it of items) for (const a of Object.values(it.assets ?? {})) if (a?.href && /\.tiff?(\?|$)/i.test(a.href)) noteCatalogItemUrl(ref, a.href)
}

/** An asset of a STAC item read as raw JSON (a static catalog's file). */
type RawAsset = { href?: string; type?: string }
function cogAssetHref(assets: Record<string, RawAsset | undefined> | undefined, prefer: string[]): string | null {
  if (!assets) return null
  for (const k of prefer) if (assets[k]?.href) return assets[k]!.href!
  const cog = Object.values(assets).find((a) => /cloud-optimized|image\/tiff/.test(String(a?.type ?? "")) && a?.href)
  return cog?.href ?? null
}

// ── STAC: HOT's API and the catalogs the visitor attached ─────────────────
/** The item properties read here (STAC core plus HOT's OAM fields). */
type StacProps = { datetime?: string; start_datetime?: string; end_datetime?: string; catalog_id?: string; title?: string; event?: string; [k: string]: unknown }
// HOT's collections are the dated STAC presets' (lib/stac-dated.ts): the same
// endpoint, collection and licence, read here one tick per acquisition.
const HOT_SPECS: Record<string, StacSpec> = Object.fromEntries(STAC_DATED_CATALOGS.filter((c) => c.timelineCatalog).map((c) =>
  [c.timelineCatalog!, { endpoint: c.endpoint, kind: c.kind, collection: c.collections?.[0], assetKeys: c.assetKeys, licence: c.licence }]))
const stacSpecOf = (catalog: string): StacSpec | undefined => HOT_SPECS[catalog] ?? TIMELINE_CATALOG_BY_ID[catalog]?.stac
/** Whether a catalog's ticks come from STAC items (HOT, the attached and
 *  shipped STAC catalogs): their gsd is the item's own, so the timeline's
 *  VHR / medium pills can judge each tick by it. The other catalogs' gsd is
 *  derived from a tile zoom (register), which says nothing about the scan. */
export const isStacBackedCatalog = (catalog: string): boolean => !!stacSpecOf(catalog)

/** The most STAC items one view takes, whatever its size: a world view of a
 *  public API matches millions (Earth Search, Planetary Computer), at 3 to
 *  15 kB of JSON each, and a static catalog is one request per item. The
 *  densest site of the UNESCO baseline has 4,484 images. Past the limit the
 *  timeline says so (StacCut, stacCutText). Until 2026-12-16 an API gave 200
 *  items and a static tree 600, unsaid. */
export const STAC_ITEMS_MAX: Record<StacSpec["kind"], number> = { api: 5000, static: 10_000 }
/** The partial lists handed over while a catalog loads are this far apart:
 *  a static crawl reads sixteen items at a time, some twenty times a second. */
const PARTIAL_EVERY_MS = 150

/** Ticks from a STAC catalog over the view: an API is asked for the bbox
 *  (and the timeline's window, when on); a static tree is crawled with its
 *  collections' extents as the filter (lib/stac-crawl.ts, cached for the
 *  session). One tick per acquisition: Maxar and Vantor cut a capture into
 *  many tiles, drawn together (lib/capture-mosaic.ts). */
async function stacTicks(catalog: string, spec: StacSpec, bbox: Bbox, signal?: AbortSignal, range?: [number, number], onPartial?: PartialTicks, onCut?: (cut: StacCut) => void): Promise<CatalogTick[]> {
  // The adapter's search (lib/stac-dated.ts): GET, POST where refused, next
  // pages to the last; a static tree crawled, its small item files read once
  // a session. The ticks of the items so far go to the timeline as they come,
  // only the new items turned into ticks each time.
  const ticksOf = stacTickBuilder(catalog, spec, bbox)
  let lastPartial = 0
  const features = await searchStacItems({ endpoint: spec.endpoint, kind: spec.kind, collections: spec.collection ? [spec.collection] : undefined }, bbox, {
    range, signal, maxItems: STAC_ITEMS_MAX[spec.kind], pageSize: 200, onCut,
    onPage: onPartial ? (items, progress) => {
      if (signal?.aborted || (spec.kind === "static" && Date.now() - lastPartial < PARTIAL_EVERY_MS)) return
      lastPartial = Date.now()
      onPartial(ticksOf(items), progress)
    } : undefined,
  })
  return ticksOf(features)
}
const unionBbox = (boxes: Bbox[]): Bbox | undefined => (boxes.length ? boxes.reduce<Bbox>((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [...boxes[0]]) : undefined)
const hasAssets = (it: StacItem): boolean => Object.values(it.assets ?? {}).some((a) => !!a?.href)
export const stacItemsToTicks = (catalog: string, spec: StacSpec, bbox: Bbox, features: StacItem[]): CatalogTick[] => stacTickBuilder(catalog, spec, bbox)(features)
/** The ticks of a list of items that grows as its pages land: called with the
 *  whole list each time, it reads the items added since the last call and
 *  makes again only the ticks they belong to. (Every page used to turn the
 *  whole list into ticks again: quadratic, seconds of it past a few thousand
 *  items.) */
export function stacTickBuilder(catalog: string, spec: StacSpec, bbox: Bbox): (features: readonly StacItem[]) => CatalogTick[] {
  const def = TIMELINE_CATALOG_BY_ID[catalog]
  const base = trimSlash(spec.endpoint)
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2
  const groups = new Map<string, StacItem[]>()
  const made = new Map<string, CatalogTick | null>()
  let read = 0
  const tickOf = (group: string, items: StacItem[]): CatalogTick | null => {
    const f = items.find((x) => { const b = itemBounds(x); return !!b && containsPt(b, cx, cy) }) ?? items[0]
    const p = (f.properties ?? {}) as StacProps
    const dt = String(p.datetime ?? p.start_datetime ?? p.end_datetime)
    const dateMs = parseUtcMs(dt)
    if (!Number.isFinite(dateMs)) return null
    const title = p.title ?? p.event ?? f.id
    const date = isoFromUtcMs(dateMs)
    const href = stacAssetHref(f.assets, spec.assetKeys)
    // No asset at all: the catalog says where and when an image exists
    // without publishing it. Files this app cannot draw are left out.
    const noImage = !items.some(hasAssets)
    if (!href && !noImage) return null
    const label = `${def.short} · ${title} · ${date}${items.length > 1 ? ` · ${items.length} tiles` : ""}`
    const json = spec.kind === "api" && f.collection ? `${base}/collections/${f.collection}/items/${encodeURIComponent(f.id)}` : f.links?.find((l) => l.rel === "self")?.href ?? spec.endpoint
    // A page to read it on, not the JSON.
    const info = stacViewerUrl(json)
    const thumb = f.assets?.thumbnail?.href ?? f.assets?.preview?.href
    const licence = spec.licence ?? (typeof p.license === "string" ? p.license : undefined)
    const description = `${def.label}, ${date}${p.gsd ? `, ${Number(p.gsd).toFixed(2)} m` : ""}`
    const name = `${def.label} · ${title} · ${date}`
    const cloud = typeof p["eo:cloud_cover"] === "number" ? p["eo:cloud_cover"] : undefined
    const via = f.links?.find((l) => l.rel === "via")
    const meta: TickMeta = { gsd: Number.isFinite(Number(p.gsd)) ? Number(p.gsd) : undefined, thumb, provider: def.label, licence, ...(cloud !== undefined ? { cloud } : {}), ...(via ? { via: { url: via.href, title: via.title } } : {}) }
    // The day, for the source a pick of this item can be kept as; none for
    // a year-long mosaic (lib/capture-date.ts).
    const captureDate = captureDateFromStac(f) ?? undefined
    // The sun of the pass, when the item says it (the shadow removal reads it).
    const captureSun = captureSunFromStac(f)
    if (!href) {
      const bounds = unionBbox(items.flatMap((it) => { const b = itemBounds(it); return b ? [b] : [] }))
      return noImageTick(catalog, f.id, dateMs, label, { ...meta, url: info, bounds, footprint: captureOutline(items) })
    }
    // Several COGs of one pass: drawn together, under one id whatever the view.
    const captureId = `${catalog}|${group}`
    if (items.length > 1 || hasCapture(captureId)) {
      const cogs = items.flatMap((it) => { const c = stacAssetHref(it.assets, spec.assetKeys), b = itemBounds(it); return c && b ? [{ href: c, bbox: b }] : [] })
      if (cogs.length) {
        const bounds = updateCapture(captureId, cogs, bbox)
        const t = register(catalog, group, dateMs, label, { name, url: captureTileUrl(captureId), type: "tms", role: "basemap", bounds, description, infoUrl: info, maxzoom: 21, captureDate, ...captureSun } as Omit<CustomBasemapSource, "id">, { ...meta, footprint: captureOutline(items) })
        noteAssetUrls(t.ref, items)
        return t
      }
    }
    const t = register(catalog, f.id, dateMs, label, { ...cogSource(name, href, itemBounds(f), description, info), captureDate, ...captureSun }, { ...meta, footprint: captureOutline([f]) })
    noteAssetUrls(t.ref, [f])
    return t
  }
  return (features) => {
    const grown = new Set<string>()
    for (; read < features.length; read++) {
      const f = features[read]
      const p = (f.properties ?? {}) as StacProps
      const dt = p.datetime ?? p.start_datetime ?? p.end_datetime
      if (!dt) continue
      const g = `${isoFromUtcMs(parseUtcMs(String(dt)))}|${p.catalog_id ?? p.title ?? p.event ?? f.id}`
      if (!groups.has(g)) groups.set(g, [])
      groups.get(g)!.push(f)
      grown.add(g)
    }
    for (const g of grown) made.set(g, tickOf(g, groups.get(g)!))
    return [...made.values()].filter((t): t is CatalogTick => !!t)
  }
}

// ── Planet disaster data (static) ─────────────────────────────────────────
const PLANET_ROOT = "https://data.source.coop/planet/disasterdata/catalog.json"
type PlanetCollection = { url: string; bbox: Bbox; dt: string; title: string; items: string[] }
let planetIndex: Promise<PlanetCollection[]> | null = null
async function json(url: string, signal?: AbortSignal) { const r = await fetch(url, { signal }); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json() }
const childHrefs = (d: { links?: { rel?: string; href: string }[] }, base: string, rel: string): string[] => (d.links ?? []).filter((l) => l.rel === rel).map((l) => new URL(l.href, base).href)
async function loadPlanetIndex(): Promise<PlanetCollection[]> {
  const root = await json(PLANET_ROOT)
  const out: PlanetCollection[] = []
  for (const ev of childHrefs(root, PLANET_ROOT, "child")) {
    const evCat = await json(ev).catch(() => null)
    if (!evCat) continue
    const phases = childHrefs(evCat, ev, "child")
    await Promise.all(phases.map(async (ph) => {
      const phCat = await json(ph).catch(() => null)
      if (!phCat) return
      await Promise.all(childHrefs(phCat, ph, "child").map(async (col) => {
        const c = await json(col).catch(() => null)
        const b = c?.extent?.spatial?.bbox?.[0] as Bbox | undefined
        const dt = c?.extent?.temporal?.interval?.[0]?.[0]
        if (!c || !b || !dt) return
        const event = ev.split("/").slice(-2, -1)[0]
        const phase = ph.split("/").slice(-2, -1)[0]
        out.push({ url: col, bbox: b, dt, title: `${event} · ${phase} · ${c.id ?? ""}`, items: childHrefs(c, col, "item") })
      }))
    }))
  }
  return out
}
async function planetTicks(bbox: Bbox, signal?: AbortSignal, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  if (!planetIndex) planetIndex = loadPlanetIndex().catch((e) => { planetIndex = null; throw e })
  const cols = (await planetIndex).filter((c) => intersects(c.bbox, bbox))
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2
  const ticks: CatalogTick[] = []
  // One collection after the other, all of them (79 on 2026-12-16, of 93
  // items at most): each tick goes to the timeline as its collection is read.
  let colsDone = 0
  for (const c of cols) {
    if (signal?.aborted) break
    if (colsDone++ && !signal?.aborted) onPartial?.(ticks.slice(), { done: colsDone - 1, total: cols.length })
    // The scene under the view centre, read ten at a time until it is found;
    // the first one when none holds the centre.
    let pick: { it: { bbox?: number[]; geometry?: unknown; assets?: Record<string, RawAsset>; properties?: Record<string, unknown>; id?: string; [k: string]: unknown }; href: string } | null = null
    const holdsCentre = containsPt(c.bbox, cx, cy)
    for (let at = 0; at < c.items.length && !signal?.aborted; at += 10) {
      const read = (await Promise.all(c.items.slice(at, at + 10).map(async (href) => ({ href, it: await json(href, signal).catch(() => null) })))).filter((r) => r.it)
      const under = read.find((r) => Array.isArray(r.it.bbox) && containsPt(r.it.bbox as Bbox, cx, cy))
      pick = under ?? pick ?? read[0] ?? null
      if (under || (pick && !holdsCentre)) break
    }
    if (!pick) continue
    const asset = cogAssetHref(pick.it.assets, ["ortho_visual", "visual", "analytic"])
    if (!asset) continue
    const hrefAbs = new URL(asset, pick.href).href
    const dateMs = parseUtcMs(c.dt)
    if (!Number.isFinite(dateMs)) continue
    const date = isoFromUtcMs(dateMs)
    const thumbRel = pick.it.assets?.thumbnail?.href
    ticks.push(register("cat-planet", pick.it.id ?? c.url, dateMs, `Planet DD · ${c.title} · ${date}`, { ...cogSource(`Planet · ${c.title} · ${date}`, hrefAbs, itemBounds(pick.it), `Planet disaster data, ${c.title}, ${date}`, "https://www.planet.com/disasterdata/"), captureDate: date },
      { thumb: thumbRel ? new URL(thumbRel, pick.href).href : undefined, provider: "Planet", licence: "CC BY-NC 4.0", gsd: Number(pick.it.properties?.gsd) || undefined, footprint: captureOutline([pick.it]) }))
  }
  return ticks
}

// ── Map Warper, Wikimaps Warper ───────────────────────────────────────────
/** A map of the Map Warper API (JSON:API record), the fields read here. */
export type WarperRecord = { id: string | number; attributes?: { title?: string; bbox?: string; status?: string; date_depicted?: string; thumb_url?: string; image_url?: string; width?: number | string; height?: number | string }; links?: { thumb?: string } }
const WARPERS: Record<string, { host: string; short: string }> = {
  "cat-mapwarper": { host: "https://mapwarper.net", short: "MapWarper" },
  "cat-wikimaps": { host: "https://warper.wmflabs.org", short: "Wikimaps" },
}
/**
 * The Map Warper API's query for the maps whose extent INTERSECTS the view
 * (`operation=intersect`, PostGIS ST_Intersects; `within` is the other one),
 * the maps closest to the view's own size first: a city's plans at street
 * zoom, regional maps zoomed out, the world maps last.
 *
 * That order is the API's own (|map area - bbox area|, ascending), but it
 * only breaks ties of `sort_key`, whose default is the last update: left
 * alone, the first pages over Venice are the world maps people uploaded
 * last (1,816 maps intersect a Venice street, checked 2026-12-04).
 * `sort_key=status` with `show_warped=1` makes every row tie (all are
 * "warped"), so the size order decides. The keys are title, status,
 * created_at and updated_at only: no date or area key.
 */
export function mapWarperViewQuery(host: string, bbox: [number, number, number, number], page = 1): string {
  return `${host}/api/v1/maps?bbox=${bbox.map((v) => v.toFixed(5)).join(",")}&operation=intersect&sort_key=status&sort_order=desc&show_warped=1&per_page=100&page=${page}`
}
async function mapWarperTicks(catalog: string, bbox: Bbox, signal?: AbortSignal, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  const { host, short } = WARPERS[catalog]
  // The view itself (it used to be `within` a box three views wide and at
  // least a city wide, which missed a plan larger than that box and listed
  // the plans of the next town). Up to three pages of 100: the 300 maps
  // closest to the view's size.
  const page = async (n: number) => {
    const res = await fetch(mapWarperViewQuery(host, bbox, n), { signal })
    if (!res.ok) throw new Error(`${short} ${res.status}`)
    return (await res.json()) as { data?: WarperRecord[]; meta?: { total_pages?: number } }
  }
  const first = await page(1)
  const pages = Math.min(3, Number(first.meta?.total_pages) || 1)
  // Each page's maps go to the timeline as the page lands (Wikimaps once
  // their Commons dates are read), the full list at the end.
  const got: WarperRecord[] = [...(first.data ?? [])]
  let pagesDone = 1
  const partial = async () => {
    if (!onPartial || pagesDone >= pages || signal?.aborted) return
    const dates = catalog === "cat-wikimaps" ? await commonsDates(got, signal).catch(() => undefined) : undefined
    if (!signal?.aborted) onPartial(mapWarperItems(catalog, got, bbox, undefined, dates, []), { done: pagesDone, total: pages })
  }
  await partial()
  const rest = pages > 1 ? await Promise.all(Array.from({ length: pages - 1 }, (_, i) => page(i + 2).catch(() => ({ data: [] as WarperRecord[] })).then(async (d) => { got.push(...(d.data ?? [])); pagesDone++; await partial(); return d }))) : []
  const data = [first, ...rest].flatMap((d) => d.data ?? [])
  const undated: UndatedCatalogItem[] = []
  const ticks = mapWarperItems(catalog, data, bbox, undefined, catalog === "cat-wikimaps" ? await commonsDates(data, signal) : undefined, undated)
  if (!signal?.aborted) undatedInView.set(catalog, undated)
  return ticks
}
// Wikimaps maps carry no depicted date (date_depicted is empty): each is a
// file on Wikimedia Commons, whose information template has one, read 50
// files per call from the Commons API's extmetadata (CORS-open with
// origin=*), cached for the session.
const commonsDateCache = new Map<string, ItemDate | null>()
/** The Commons API's imageinfo answer, the fields read here. */
type CommonsAnswer = { query?: { normalized?: { from: string; to: string }[]; pages?: Record<string, { title: string; imageinfo?: { extmetadata?: Record<string, { value?: unknown }> }[] }> } }
async function commonsDates(data: WarperRecord[], signal?: AbortSignal): Promise<Map<string, ItemDate | null>> {
  const titles = [...new Set(data.map((r) => String(r.attributes?.title ?? "")).filter((t) => t.startsWith("File:") && !commonsDateCache.has(t)))]
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50)
    const q = new URLSearchParams({ action: "query", prop: "imageinfo", iiprop: "extmetadata", iiextmetadatafilter: "DateTimeOriginal", format: "json", origin: "*", titles: batch.join("|") })
    const d = await fetch(`https://commons.wikimedia.org/w/api.php?${q}`, { signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    if (!d) continue
    // The API answers under its normalized titles (spaces for underscores).
    const q2 = (d as CommonsAnswer).query
    const back = new Map<string, string>((q2?.normalized ?? []).map((n) => [n.to, n.from]))
    for (const p of Object.values(q2?.pages ?? {})) commonsDateCache.set(back.get(p.title) ?? p.title, commonsDate(p.imageinfo?.[0]?.extmetadata))
    for (const t of batch) if (!commonsDateCache.has(t)) commonsDateCache.set(t, null)
  }
  return commonsDateCache
}
/** A Map Warper map's thumbnail from its API record: Wikimaps' Commons
 *  thumbnail (attributes.thumb_url), else the upload's own thumb
 *  (links.thumb, "/uploads/<id>/thumb/<file>"). Not /maps/thumb/<id>:
 *  mapwarper.net sends that to a "verify human" page (checked 2026-12-02). */
function mapWarperThumb(host: string, r: WarperRecord): string | undefined {
  const t = r.attributes?.thumb_url || r.links?.thumb
  if (typeof t !== "string" || !t) return undefined
  try { return new URL(t, host).href } catch { return undefined }
}
/** A larger picture of a Map Warper map than its thumb, for the preview
 *  window (the thumbs are 100 px wide; checked 2026-12-03):
 *  - Wikimaps: the Commons file, through Commons' thumbnailer at 1280 px
 *    (one of its standard widths: any other answers 400), or the original
 *    when it is narrower than that (a thumb wider than the file fails).
 *  - mapwarper.net: the uploaded image itself, unwarped, through its own
 *    WMS (STATUS=unwarped, a bbox in the image's pixels), 1600 px on its
 *    long side (or its own size when smaller). Not the warped render: some
 *    maps' warped file is gone server-side, and their warped WMS and tiles
 *    answer 500 (map 43748 "Venice 1500", checked 2026-12-03), which left
 *    the 100 px thumb in the window. The warped WMS over the extent only
 *    when the record has no size. The uploads have no other style than
 *    /thumb/ (original, medium: 404) and export.png goes to a "verify
 *    human" page. */
export function mapWarperPreview(host: string, r: WarperRecord): string | undefined {
  const a = r.attributes ?? {}
  if (typeof a.image_url === "string" && a.image_url) {
    const original = a.image_url.split("?")[0]
    const thumb = typeof a.thumb_url === "string" ? a.thumb_url.split("?")[0] : ""
    const width = Number(a.width)
    // A TIFF original is no picture a browser shows: its thumbnail always.
    const tiff = /\.tiff?$/i.test(original)
    if (!tiff && Number.isFinite(width) && width > 0 && width <= 1280) return original
    if (/\/thumb\/.+\d+px-[^/]+$/.test(thumb)) return thumb.replace(/(\/|-)\d+px-([^/]+)$/, (_m: string, sep: string, file: string) => `${sep}1280px-${file}`)
    return original
  }
  if (r.id == null) return undefined
  const long = 1600
  const fit = (w: number, h: number, max: number): [number, number] => {
    const s = Math.min(1, max / Math.max(w, h))
    return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]
  }
  const iw = Number(a.width), ih = Number(a.height)
  if (Number.isFinite(iw) && iw > 0 && Number.isFinite(ih) && ih > 0) {
    const [pw, ph] = fit(iw, ih, long)
    return `${host}/maps/wms/${r.id}?STATUS=unwarped&SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&SRS=EPSG:4326&BBOX=0,0,${iw},${ih}&WIDTH=${pw}&HEIGHT=${ph}&FORMAT=image/jpeg`
  }
  const b = String(a.bbox ?? "").split(",").map(Number)
  if (b.length !== 4 || b.some((v) => !Number.isFinite(v))) return undefined
  const R = 6378137, rad = Math.PI / 180
  const clampLat = (v: number) => Math.max(-85, Math.min(85, v)), clampLng = (v: number) => Math.max(-180, Math.min(180, v))
  const x0 = R * clampLng(b[0]) * rad, x1 = R * clampLng(b[2]) * rad
  const y = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (clampLat(lat) * rad) / 2))
  const y0 = y(b[1]), y1 = y(b[3])
  const w = x1 - x0, h = y1 - y0
  if (!(w > 0 && h > 0)) return undefined
  const [pw, ph] = w >= h ? [long, Math.max(1, Math.round((long * h) / w))] : [Math.max(1, Math.round((long * w) / h)), long]
  const q = `SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=image&STYLES=&SRS=EPSG:3857&BBOX=${[x0, y0, x1, y1].map((v) => v.toFixed(1)).join(",")}&WIDTH=${pw}&HEIGHT=${ph}&FORMAT=image/png&TRANSPARENT=true`
  return `${host}/maps/wms/${r.id}?${q}`
}
/** Map Warper records as ticks. A map without a date is no tick: a text
 *  search keeps it as a hit (`undated`), a view query as a footprint
 *  (`undatedInView`), on the view by "Use" either way. */
export function mapWarperItems(catalog: string, data: WarperRecord[], bbox: Bbox | null, undated?: CatalogSearchHit[], dates?: Map<string, ItemDate | null>, undatedInView?: UndatedCatalogItem[]): CatalogTick[] {
  const { host, short } = WARPERS[catalog]
  const ticks: CatalogTick[] = []
  for (const r of data) {
    const a = r.attributes ?? {}
    const thumb = mapWarperThumb(host, r)
    const preview = mapWarperPreview(host, r)
    if (a.status && a.status !== "warped") continue
    const b = String(a.bbox ?? "").split(",").map(Number) as Bbox
    if (b.length !== 4 || b.some((v) => !Number.isFinite(v)) || (bbox && !intersects(b, bbox))) continue
    // A view query intersects, so it also meets the maps warped to nowhere
    // (an extent in pixels, or far past the globe): not on a map of the Earth.
    if (bbox && (b[0] < -182 || b[2] > 182 || b[1] < -91 || b[3] > 91 || !(b[2] > b[0] && b[3] > b[1]))) continue
    // The depicted year the volunteer entered, else the Commons file's date
    // (Wikimaps), else a year in the title, marked approximate.
    const depicted = parseYearText(a.date_depicted)
    const date: ItemDate | null = (depicted ? { ...depicted, source: "date_depicted" } : null) ?? dates?.get(String(a.title ?? "")) ?? titleYear(a.title, new Date().getUTCFullYear() + 1)
    if (!date) {
      // The undated maps are kept: no tick, but on the view by "Use".
      if (undated || undatedInView) {
        const title = String(a.title ?? r.id).replace(/^File:/, "").replace(/\.(jpe?g|png|tiff?|gif)$/i, "")
        const ref = registerUndated(catalog, String(r.id), { name: title, url: `${host}/maps/tile/${r.id}/{z}/{x}/{y}.png`, type: "tms", role: "basemap", bounds: b, description: `${TIMELINE_CATALOG_BY_ID[catalog].label} map ${r.id}, undated`, infoUrl: `${host}/maps/${r.id}`, maxzoom: 20 } as Omit<CustomBasemapSource, "id">)
        undated?.push({ catalog, label: `${short} · ${title}`, detail: "undated · as a basemap, not on the timeline", url: `${host}/maps/${r.id}`, bounds: b, use: `catalog-basemap:${ref}`, thumb, preview })
        undatedInView?.push({ source: catalog, label: `${short} · ${title}`, ref, bounds: b, meta: { thumb, preview, url: `${host}/maps/${r.id}`, provider: TIMELINE_CATALOG_BY_ID[catalog].label } })
      }
      continue
    }
    const dateMs = Date.UTC(date.year, 0, 1)
    const when = formatItemDate(date)
    const title = String(a.title ?? r.id).replace(/^File:/, "").replace(/\.(jpe?g|png|tiff?|gif)$/i, "")
    ticks.push(register(catalog, String(r.id), dateMs, `${short} · ${title} · ${when}`, {
      name: `${title} (${when})`, url: `${host}/maps/tile/${r.id}/{z}/{x}/{y}.png`, type: "tms", role: "basemap", bounds: b,
      description: `${TIMELINE_CATALOG_BY_ID[catalog].label} map ${r.id}, depicting ${when}`, infoUrl: `${host}/maps/${r.id}`, maxzoom: 20,
    } as Omit<CustomBasemapSource, "id">, { thumb, preview, url: `${host}/maps/${r.id}`, date: when, approximate: date.approximate, dateSource: date.source, provider: TIMELINE_CATALOG_BY_ID[catalog].label }))
  }
  return ticks
}

// ── SLUB Virtuelles Kartenforum ───────────────────────────────────────────
async function slubTicks(bbox: Bbox, signal?: AbortSignal): Promise<CatalogTick[]> {
  const w = bbox[2] - bbox[0], h = bbox[3] - bbox[1]
  // Maps within an area three views wide, like Map Warper: sheets at street
  // zoom, regional maps zoomed out.
  const region = [Math.max(-180, bbox[0] - w), Math.max(-85, bbox[1] - h), Math.min(180, bbox[2] + w), Math.min(85, bbox[3] + h)]
  const res = await fetch("https://search.kartenforum.slub-dresden.de/vk20/_search", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ size: 150, query: { bool: { filter: [
      { term: { has_georeference: true } },
      { geo_shape: { geometry: { shape: { type: "envelope", coordinates: [[region[0], region[3]], [region[2], region[1]]] }, relation: "within" } } },
    ] } } }),
  })
  if (!res.ok) throw new Error(`Kartenforum ${res.status}`)
  const d = await res.json()
  const ticks: CatalogTick[] = []
  for (const hit of d.hits?.hits ?? []) {
    const p = hit._source ?? {}
    const tms = p.tms_urls?.[0]
    const when = p.time_published ?? p.time_period_start
    const dateMs = when ? Date.parse(when) : NaN
    if (!tms || !Number.isFinite(dateMs) || !p.geometry) continue
    const pts = (p.geometry.coordinates?.[0] ?? []) as [number, number][]
    const b: Bbox | undefined = pts.length ? [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))] : undefined
    if (b && !intersects(b, bbox)) continue
    const year = String(when).slice(0, 4)
    const title = String(p.title_long ?? p.title ?? p.map_id).replace(/\s+/g, " ").slice(0, 140)
    const id = String(p.map_id ?? p.file_name).split(":").pop()!
    ticks.push(register("cat-slub", id, dateMs, `Kartenforum · ${title} · ${year}`, {
      // TMS tiles: y counted from the south.
      name: `${title} (${year})`, url: `${tms}/{z}/{x}/{y}.png`, type: "tms", scheme: "tms", role: "basemap", bounds: b, maxzoom: 18,
      description: `SLUB Virtuelles Kartenforum, ${p.map_type ?? "map"}${p.map_scale ? ` 1:${Number(p.map_scale).toLocaleString("en-US")}` : ""}, ${year}`,
      infoUrl: p.permalink ?? `https://kartenforum.slub-dresden.de/`,
    } as Omit<CustomBasemapSource, "id">, { thumb: p.thumb_url || undefined, provider: "SLUB Kartenforum", url: p.permalink || undefined, footprint: outlineOf(p.geometry) ?? undefined }))
  }
  return ticks
}

// ── CORONA Atlas (CAST) ───────────────────────────────────────────────────
// The block index (dates, extents) is baked in: CAST's own list sends no CORS
// header; the WMS does.
import coronaBlocks from "./corona-atlas-blocks.json" with { type: "json" }
function coronaTicks(bbox: Bbox): CatalogTick[] {
  const ticks: CatalogTick[] = []
  for (const b of coronaBlocks as { id: string; date: string | null; bbox: Bbox }[]) {
    if (!b.date || !intersects(b.bbox, bbox)) continue
    ticks.push(register("cat-corona", b.id, Date.parse(b.date), `CORONA · ${b.id} · ${b.date}`, {
      name: `CORONA ${b.id} (${b.date})`, captureDate: b.date,
      url: `https://geoserve.cast.uark.edu/geoserver/wms?service=WMS&version=1.1.1&request=GetMap&layers=corona:${b.id}&styles=&srs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true`,
      type: "wms", role: "basemap", bounds: b.bbox, maxzoom: 16,
      description: `CORONA KH-4 mosaic ${b.id}, ${b.date}, CORONA Atlas of the Middle East (CAST, University of Arkansas)`, infoUrl: "https://corona.cast.uark.edu/",
    } as Omit<CustomBasemapSource, "id">, { provider: "CORONA Atlas (CAST)", gsd: 2, licence: "CAST terms (USGS public domain imagery)" }))
  }
  return ticks
}

// ── USGS historical topographic maps ──────────────────────────────────────
const USGS_TOPO = "https://historical1.arcgis.com/arcgis/rest/services/USA_Historical_Topographic_Maps/ImageServer"
async function usgsTopoTicks(bbox: Bbox | null, signal?: AbortSignal, text?: string): Promise<CatalogTick[]> {
  // Quads under the view centre (Category 1: primary rasters, not footprints);
  // a whole-view query over a state would list thousands. A text search:
  // the quads whose name holds the words, anywhere.
  const cx = bbox ? (bbox[0] + bbox[2]) / 2 : 0, cy = bbox ? (bbox[1] + bbox[3]) / 2 : 0
  const where = text ? `Category=1 AND UPPER(Map_Name) LIKE '%${text.toUpperCase().replace(/'/g, "''")}%'` : "Category=1"
  const q = new URLSearchParams({
    where, ...(text ? {} : { geometry: `${cx.toFixed(5)},${cy.toFixed(5)}`, geometryType: "esriGeometryPoint", inSR: "4326", spatialRel: "esriSpatialRelIntersects" }),
    outFields: "OBJECTID,Map_Name,Date_On_Map,Imprint_Year,Map_Scale,State",
    returnGeometry: "true", outSR: "4326", resultRecordCount: text ? "100" : "300", f: "json",
  })
  const res = await fetch(`${USGS_TOPO}/query?${q}`, { signal })
  if (!res.ok) throw new Error(`USGS topo ${res.status}`)
  const d = await res.json()
  if (d.error) throw new Error(`USGS topo: ${d.error.message ?? "query failed"}`)
  const ticks: CatalogTick[] = []
  for (const f of d.features ?? []) {
    const a = f.attributes ?? {}
    // The imprint year dates the edition (photorevisions reprint an old survey).
    const year = Number(a.Imprint_Year) || Number(a.Date_On_Map)
    if (!year || year < 1800) continue
    const pts = (f.geometry?.rings ?? []).flat() as [number, number][]
    const b: Bbox | undefined = pts.length ? [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))] : undefined
    const scale = a.Map_Scale ? `1:${Number(a.Map_Scale).toLocaleString("en-US")}` : ""
    const survey = a.Date_On_Map && Number(a.Date_On_Map) !== year ? `, map dated ${a.Date_On_Map}` : ""
    const mosaic = encodeURIComponent(JSON.stringify({ mosaicMethod: "esriMosaicLockRaster", lockRasterIds: [a.OBJECTID] }))
    ticks.push(register("cat-usgs-topo", String(a.OBJECTID), Date.UTC(year, 0, 1), `USGS topo · ${a.Map_Name} ${scale} · ${year}${survey}`, {
      name: `USGS ${a.Map_Name} ${scale} (${year})`,
      url: `${USGS_TOPO}/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png&transparent=true&mosaicRule=${mosaic}&f=image`,
      type: "wms", role: "basemap", bounds: b,
      description: `USGS historical topographic map, ${a.Map_Name}${a.State ? `, ${a.State}` : ""}, ${scale}, printed ${year}${survey}`,
      infoUrl: "https://livingatlas.arcgis.com/topomapexplorer/",
    } as Omit<CustomBasemapSource, "id">, { footprint: outlineOf(f.geometry?.rings ? { type: "MultiPolygon", coordinates: f.geometry.rings.map((r: unknown) => [r]) } : null) ?? undefined }))
  }
  return ticks
}

// ── National historical layers ────────────────────────────────────────────
// Fixed, dated layers from national mapping agencies rather than searchable
// catalogs: a tick per layer (or per time value) whose extent covers the view.

// IGN Géoplateforme (France): the WMTS capabilities list every dated layer
// (annual orthophotos since 2000, the 1950-1995 historical aerial mosaics,
// SPOT and Pléiades years, Cassini, État-major, the 1950 SCAN 50, regional
// archives); read once per session (250 KB gzipped), filtered by extent.
type IgnLayer = { id: string; title: string; year: number; span: string; bbox: Bbox; format: string; style: string; tms: string; minzoom: number; maxzoom: number }
let ignIndex: Promise<IgnLayer[]> | null = null
const IGN_WMTS = "https://data.geopf.fr/wmts"
const IGN_UNDATED: Record<string, [number, string]> = { CASSINI: [1756, "1756-1815"] }
async function loadIgnIndex(): Promise<IgnLayer[]> {
  const res = await fetch(`${IGN_WMTS}?SERVICE=WMTS&REQUEST=GetCapabilities`)
  if (!res.ok) throw new Error(`IGN ${res.status}`)
  const doc = new DOMParser().parseFromString(await res.text(), "application/xml")
  const out: IgnLayer[] = []
  const now = new Date().getUTCFullYear()
  for (const layer of Array.from(doc.getElementsByTagName("Layer"))) {
    const id = layer.getElementsByTagName("ows:Identifier")[0]?.textContent ?? ""
    // Imagery and historical maps only: no infrared, admin, cadastre, topo.
    if (!/^(ORTHOIMAGERY\.ORTHO|orthophoto_|POC_ORTHOS|GEOGRAPHICALGRIDSYSTEMS\.)|CASSINI/.test(id) || /IRC|PLANIGN|\.MAPS$|MAPS\.(BDUNI|OVERVIEW)|SCAN-EXPRESS|SCAN(25|100|OACI|REG)/i.test(id)) continue
    const title = layer.getElementsByTagName("ows:Title")[0]?.textContent ?? id
    const m = /\b(1[5-9]\d\d|20\d\d)(?:\s*[-–]\s*(1[5-9]\d\d|20\d\d))?/.exec(`${title} ${id}`)
    const undated = Object.entries(IGN_UNDATED).find(([k]) => id.includes(k))?.[1]
    const year = m ? Number(m[1]) : undated?.[0]
    if (!year || year > now) continue
    const span = m ? (m[2] ? `${m[1]}-${m[2]}` : m[1]) : undated![1]
    const lo = layer.getElementsByTagName("ows:LowerCorner")[0]?.textContent?.split(/\s+/).map(Number)
    const hi = layer.getElementsByTagName("ows:UpperCorner")[0]?.textContent?.split(/\s+/).map(Number)
    if (!lo || !hi) continue
    const tms = layer.getElementsByTagName("TileMatrixSet")[0]?.textContent ?? "PM"
    const z = /_(\d+)_(\d+)$/.exec(tms)
    const style = layer.getElementsByTagName("Style")[0]?.getElementsByTagName("ows:Identifier")[0]?.textContent ?? "normal"
    out.push({ id, title, year, span, bbox: [lo[0], lo[1], hi[0], hi[1]], format: layer.getElementsByTagName("Format")[0]?.textContent ?? "image/jpeg", style, tms, minzoom: z ? Number(z[1]) : 0, maxzoom: z ? Number(z[2]) : 19 })
  }
  return out
}
const ignTileUrl = (l: IgnLayer) =>
  `${IGN_WMTS}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${encodeURIComponent(l.id)}&STYLE=${encodeURIComponent(l.style)}&FORMAT=${encodeURIComponent(l.format)}&TILEMATRIXSET=${encodeURIComponent(l.tms)}&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`
const ignProbe = new Map<string, Promise<boolean>>()
async function ignTicks(bbox: Bbox, signal?: AbortSignal, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  if (!ignIndex) ignIndex = loadIgnIndex().catch((e) => { ignIndex = null; throw e })
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2
  // The layer must cover the view centre. Its extent says so for regional
  // archives; the yearly orthophotos span France but each year flies a third
  // of the departments, so one z14 tile at the centre is asked for (404 where
  // that year has no photo), a few at a time, remembered for the session.
  const candidates = (await ignIndex).filter((l) => containsPt(l.bbox, cx, cy))
  const z = 14, n = 2 ** z
  const tx = Math.floor(((cx + 180) / 360) * n)
  const lat = (cy * Math.PI) / 180
  const ty = Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n)
  const covered = new Map<string, boolean>()
  const queue = [...candidates]
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let l = queue.shift(); l; l = queue.shift()) {
      if (z < l.minzoom || z > l.maxzoom) { covered.set(l.id, true); continue }
      const key = `${l.id}/${tx}/${ty}`
      let p = ignProbe.get(key)
      if (!p) {
        p = fetch(ignTileUrl(l).replace("{z}", String(z)).replace("{x}", String(tx)).replace("{y}", String(ty)), { signal }).then((r) => r.ok, () => true)
        ignProbe.set(key, p)
      }
      covered.set(l.id, await p)
      // Each layer found at the centre goes to the timeline as its probe lands.
      if (onPartial && !signal?.aborted) onPartial(ignLayerTicks(candidates.filter((c) => covered.get(c.id))), { done: covered.size, total: candidates.length })
    }
  }))
  return ignLayerTicks(candidates.filter((l) => covered.get(l.id)))
}
function ignLayerTicks(layers: IgnLayer[]): CatalogTick[] {
  return layers.map((l) =>
    register("cat-ign", l.id, Date.UTC(l.year, 0, 1), `IGN · ${l.title} · ${l.span}`, {
      name: `IGN ${l.title}`,
      url: ignTileUrl(l),
      type: "tms", role: "basemap", bounds: l.bbox, minzoom: l.minzoom, maxzoom: l.maxzoom,
      description: `IGN Géoplateforme layer ${l.id}, ${l.span}`, infoUrl: "https://remonterletemps.ign.fr/",
    } as Omit<CustomBasemapSource, "id">))
}

// swisstopo (Switzerland): the time-travel WMTS layers take a time value per
// edition; the geo.admin.ch identify service lists the editions covering a
// point, so only years with imagery or a map there get a tick.
const CH_BBOX: Bbox = [5.9, 45.8, 10.5, 47.85]
/** The edition fields of the identify answer read here (metadata layers). */
type SwisstopoProps = { flightyear?: number | string; bgdi_flugjahr?: number | string; release_year?: number | string; years?: number | string; produkt?: string; colormode?: string; gsd?: string; kbbez?: string; kbnum?: string }
type SwisstopoResult = { properties?: SwisstopoProps; attributes?: SwisstopoProps }
async function swisstopoTicks(catalog: "cat-swissimage" | "cat-swiss-maps", bbox: Bbox, signal?: AbortSignal, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2
  if (!containsPt(CH_BBOX, cx, cy)) return []
  const layer = catalog === "cat-swissimage" ? "ch.swisstopo.swissimage-product.metadata" : "ch.swisstopo.zeitreihen"
  const identify = async (timeInstant?: number) => {
    const res = await fetch(`https://api3.geo.admin.ch/rest/services/all/MapServer/identify?layers=all:${layer}&geometry=${cx.toFixed(5)},${cy.toFixed(5)}&geometryType=esriGeometryPoint&sr=4326&returnGeometry=false&tolerance=0&limit=500${timeInstant ? `&timeInstant=${timeInstant}` : ""}`, { signal })
    if (!res.ok) throw new Error(`swisstopo ${res.status}`)
    return ((await res.json()).results ?? []) as SwisstopoResult[]
  }
  // Without a time the map series answers from 1954 on only: the Dufour and
  // Siegfried editions (1844-1953) are asked for every sixth year.
  const eras = catalog === "cat-swiss-maps" ? Array.from({ length: 19 }, (_, i) => 1845 + i * 6) : []
  // One after the other: a burst of parallel calls is queued server-side
  // (30 s), in sequence each answers in about 0.1 s.
  // The editions found so far go to the timeline after each call.
  const results = await identify()
  const total = eras.length + 1
  if (eras.length && !signal?.aborted) onPartial?.(build(results), { done: 1, total })
  for (const [i, y] of eras.entries()) {
    results.push(...(await identify(y).catch(() => [])))
    if (!signal?.aborted) onPartial?.(build(results), { done: i + 2, total })
  }
  return build(results)
  function build(results: SwisstopoResult[]): CatalogTick[] {
    const d = { results }
    // Several time values show the same edition (a sheet stays current for
    // years; a flight year feeds several yearly mosaics): one tick per edition,
    // drawn at the first time value that shows it.
    const editions = new Map<number, { time: number; props: SwisstopoProps; products: Set<string> }>()
    for (const r of d.results ?? []) {
      const p = r.properties ?? r.attributes ?? {}
      const edition = Number(catalog === "cat-swissimage" ? p.flightyear : p.release_year || p.years)
      const time = Number(catalog === "cat-swissimage" ? p.bgdi_flugjahr : p.years)
      if (!edition || !time) continue
      const e = editions.get(edition) ?? { time, props: p, products: new Set<string>() }
      if (time < e.time) { e.time = time; e.props = p }
      if (p.produkt) e.products.add(String(p.produkt).replace(/^lk/i, "LK ").replace(/^ta/i, "Siegfried 1:").replace(/^tk/i, "Dufour 1:").replace(/1:(\d+)$/, (_m, n) => `1:${n}'000`))
      editions.set(edition, e)
    }
    const ticks: CatalogTick[] = []
    for (const [year, { time, props: p, products }] of editions) {
      if (catalog === "cat-swissimage") {
        ticks.push(register(catalog, String(year), Date.UTC(year, 0, 1), `SWISSIMAGE · flown ${year}${p.colormode ? ` · ${p.colormode}` : ""}${p.gsd ? ` · ${p.gsd}` : ""}`, {
          name: `SWISSIMAGE Zeitreise ${year}`, url: `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage-product/default/${time}/3857/{z}/{x}/{y}.jpeg`,
          type: "tms", role: "basemap", bounds: CH_BBOX, maxzoom: 20,
          description: `swisstopo SWISSIMAGE Zeitreise, flown ${year} (mosaic ${time})`, infoUrl: "https://map.geo.admin.ch/?layers=ch.swisstopo.swissimage-product",
        } as Omit<CustomBasemapSource, "id">))
      } else {
        const series = [...products].sort().join(" / ")
        ticks.push(register(catalog, String(year), Date.UTC(year, 0, 1), `swisstopo maps · ${series} · ${p.kbbez ?? ""} · edition ${year}`, {
          name: `swisstopo Zeitreise ${year}`, url: `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.zeitreihen/default/${time}1231/3857/{z}/{x}/{y}.png`,
          type: "tms", role: "basemap", bounds: CH_BBOX, maxzoom: 18,
          description: `swisstopo Zeitreise map series (${series}), sheet ${p.kbbez ?? p.kbnum ?? ""}, edition ${year}; the scale follows the zoom`, infoUrl: "https://map.geo.admin.ch/?layers=ch.swisstopo.zeitreihen",
        } as Omit<CustomBasemapSource, "id">))
      }
    }
    return ticks
  }
}

// Regional series (lib/national-historical.ts): layers whose extent holds
// the view centre, then the agency's flight index or a tile probe.
const natProbe = new Map<string, Promise<string | null>>()
function natTileAt(l: NatLayer, lng: number, lat: number): string {
  const z = Math.min(l.maxzoom ?? 18, 15), n = 2 ** z
  const x = Math.floor(((lng + 180) / 360) * n)
  const r = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  if (l.type === "tms") return l.url.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  const size = 40075016.686 / n, minX = -20037508.34 + x * size, maxY = 20037508.34 - y * size
  // The tile as drawn: a smaller image would ask for a smaller scale, and
  // scale-limited WMS layers answer those blank.
  return l.url.replace("{bbox-epsg-3857}", `${minX},${maxY - size},${minX + size},${maxY}`)
}
/** True when the tile holds a picture: not an error, not one flat colour. */
/** The tile's picture, summarised: null when missing or one flat colour,
 *  else a fingerprint (two layers giving the same one show the same image). */
async function tilePicture(url: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(url, { signal })
    if (!res.ok) return null
    const blob = await res.blob()
    if (!blob.type.startsWith("image/") || blob.size < 200) return null
    const bmp = await createImageBitmap(blob)
    const c = new OffscreenCanvas(16, 16)
    const ctx = c.getContext("2d")!
    ctx.drawImage(bmp, 0, 0, 16, 16)
    const d = ctx.getImageData(0, 0, 16, 16).data
    // Sums of three channels, so 0..765.
    let lo = 765, hi = 0, opaque = 0
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 8) continue
      opaque++
      const v = d[i] + d[i + 1] + d[i + 2]
      lo = Math.min(lo, v); hi = Math.max(hi, v)
    }
    if (opaque <= 8 || hi - lo <= 6) return null
    let sum = 0
    for (let i = 0; i < d.length; i++) sum = (sum * 31 + d[i]) >>> 0
    return `${blob.size}:${sum}`
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e
    return null
  }
}
async function nationalTicks(src: NatSource, bbox: Bbox, signal?: AbortSignal, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2
  if (!containsPt(src.bbox, cx, cy)) return []
  const candidates = (await loadNationalLayers(src)).filter((l) => !l.bbox || containsPt(l.bbox, cx, cy))
  // Exact flight dates per layer, when the agency publishes a flight index.
  let dates: Record<string, string[]> | null = null
  if (src.dates) dates = await src.dates(cx, cy, signal).catch(() => null)
  let kept: NatLayer[]
  if (dates) kept = candidates.filter((l) => dates![l.key]?.length)
  else if (src.complete) kept = candidates
  else {
    // Probed in year order, six at a time. The same picture under several
    // layers is one capture: a map sheet that did not change between editions
    // (NGI), or a time-enabled WMS showing the latest flight up to the year
    // asked (Baden-Württemberg, Hamburg). Only the earliest layer showing it
    // is kept, so a layer's tick is final once every earlier layer is probed:
    // the ticks of that prefix go to the timeline as the probes land.
    const byYear = [...candidates].sort((x, y) => x.year - y.year)
    const picture = new Map<string, string | null>()
    const keptOf = (layers: NatLayer[]) => {
      const firstOf = new Set<string>()
      return layers.filter((l) => {
        const f = picture.get(l.key)
        if (!f || firstOf.has(f)) return false
        firstOf.add(f)
        return true
      })
    }
    let prefix = 0
    const queue = [...byYear]
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let l = queue.shift(); l; l = queue.shift()) {
        const url = natTileAt(l, cx, cy)
        let p = natProbe.get(url)
        if (!p) { p = tilePicture(url, signal); natProbe.set(url, p); p.catch(() => natProbe.delete(url)) }
        picture.set(l.key, await p)
        while (prefix < byYear.length && picture.has(byYear[prefix].key)) prefix++
        if (onPartial && !signal?.aborted) {
          onPartial(keptOf(byYear.slice(0, prefix)).map(natTick), { done: picture.size, total: byYear.length })
        }
      }
    }))
    kept = keptOf(byYear)
  }
  return kept.map(natTick)
  function natTick(l: NatLayer): CatalogTick {
    const flown = dates?.[l.key]?.[0]
    const dateMs = flown ? Date.parse(flown) : l.dateMs ?? Date.UTC(l.year, 0, 1)
    const when = flown && !flown.endsWith("-01-01") ? flown : l.endYear ? `${l.year}-${l.endYear}` : String(l.year)
    const gsdM = /(\d+(?:[.,]\d+)?)\s*cm/i.exec(l.label) ? Number(/(\d+(?:[.,]\d+)?)\s*cm/i.exec(l.label)![1].replace(",", ".")) / 100 : /(\d+(?:[.,]\d+)?)\s*m\b/i.exec(l.label) ? Number(/(\d+(?:[.,]\d+)?)\s*m\b/i.exec(l.label)![1].replace(",", ".")) : undefined
    const t = nationalLayerTiles(src, l)
    return register(src.id, l.key, dateMs, `${src.short} · ${l.label} · ${when}`, {
      name: `${src.label}: ${l.label}`, url: t.tiles[0], type: l.type, role: "basemap", bounds: t.bounds, maxzoom: l.maxzoom, minzoom: l.minzoom, ...(l.tileSize ? { tileSize: l.tileSize } : {}),
      // The flight index's day; a 1 January stands for a year there.
      ...(flown && /^\d{4}-\d{2}-\d{2}$/.test(flown) && !flown.endsWith("-01-01") ? { captureDate: flown } : {}),
      description: `${src.label}, ${l.label}${flown ? `, flown ${flown}` : ""}. ${src.licence}.`, infoUrl: src.infoUrl,
    } as Omit<CustomBasemapSource, "id">, { licence: src.licence, provider: src.label, gsd: gsdM, date: flown })
  }
}

// Kartverket (Norway): the county maps (amtskart, 1826-1916), the one dated
// layer its historical-maps WMS serves without a map id.
const NO_BBOX: Bbox = [4.0, 57.9, 31.2, 71.3]
function kartverketTicks(bbox: Bbox): CatalogTick[] {
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2
  if (!containsPt(NO_BBOX, cx, cy)) return []
  return [register("cat-kartverket", "amt1", Date.UTC(1826, 0, 1), "Kartverket · Amtskart (county maps) · 1826-1916", {
    name: "Kartverket Amtskart 1826-1916",
    url: "https://wms.geonorge.no/skwms1/wms.historiskekart?service=WMS&version=1.3.0&request=GetMap&layers=amt1&styles=&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true",
    type: "wms", role: "basemap", bounds: NO_BBOX,
    description: "Kartverket historical county maps (amtskart), the first regular map series of Norway, 1826-1916", infoUrl: "https://data.norge.no/en/datasets/41e7c19b-d3c0-37b1-b773-ebb1c852e19a/historiske-kart",
  } as Omit<CustomBasemapSource, "id">)]
}

// ── ArcGIS Online search ──────────────────────────────────────────────────
async function agolTicks(bbox: Bbox | null, signal?: AbortSignal, text?: string, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  // A text search looks for the words anywhere in the world; the view query
  // for imagery keywords over the view.
  const q = text
    ? `(type:"Image Service" OR type:"Map Service") AND (${text})`
    : '(type:"Image Service" OR type:"Map Service") AND (orthophoto OR orthophotos OR orthoimagery OR orthofoto OR orthophotographie OR luchtfoto OR "aerial photography" OR "aerial imagery" OR "historical imagery")'
  const viewKm2 = bbox ? areaKm2(bbox) : 0
  // National services stay listed over a city (the Netherlands is ~80,000 km2);
  // continental and world layers do not.
  const minKm2 = viewKm2 / 2000, maxKm2 = Math.max(viewKm2 * 2000, 1_000_000)
  const ticks: CatalogTick[] = []
  const candidates: { r: AgolItem; b: Bbox; year: number; base: string }[] = []
  let start = 1
  for (let page = 0; page < 3 && start > 0; page++) {
    const res = await fetch(`https://www.arcgis.com/sharing/rest/search?q=${encodeURIComponent(q)}${bbox ? `&bbox=${bbox.map((v) => v.toFixed(5)).join(",")}` : ""}&num=100&start=${start}&f=json`, { signal })
    if (!res.ok) throw new Error(`ArcGIS Online ${res.status}`)
    const d = (await res.json()) as { results?: AgolItem[]; nextStart?: number }
    for (const r of d.results ?? []) {
      const ext = r.extent as [[number, number], [number, number]] | undefined
      if (!r.url || !ext?.length) continue
      const b: Bbox = [ext[0][0], ext[0][1], ext[1][0], ext[1][1]]
      const a = areaKm2(b)
      if (bbox && (a < minKm2 || a > maxKm2 || !intersects(b, bbox))) continue
      const year = yearOf(r.title)
      if (!year) continue
      const base = String(r.url).replace(/\/+$/, "")
      candidates.push({ r, b, year, base })
    }
    start = d.nextStart ?? -1
  }
  // How each service can be drawn, from its own description: tiles when it
  // is tiled in Web Mercator, /export or /exportImage when the server can
  // render (it reprojects), nothing for tiles-only services in another grid
  // (the Dutch Luchtfoto layers are EPSG:28992: MapLibre cannot draw them).
  const total = candidates.length
  let done = 0
  if (total) onPartial?.([], { done, total })
  const one = async ({ r, b, year, base }: (typeof candidates)[number]) => {
    const info = await serviceInfo(base, signal)
    if (!info) return
    const isImage = r.type === "Image Service"
    const caps = String(info.capabilities ?? "")
    const tileWkid = info.tileInfo?.spatialReference?.latestWkid ?? info.tileInfo?.spatialReference?.wkid
    const mercatorTiles = !isImage && !!info.tileInfo && [3857, 102100, 102113].includes(Number(tileWkid))
    const tilesOnly = /TilesOnly/i.test(caps)
    let url: string, type: "tms" | "wms"
    if (mercatorTiles) { url = `${base}/tile/{z}/{y}/{x}`; type = "tms" }
    else if (tilesOnly) return
    else if (isImage) { url = `${base}/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=jpgpng&f=image`; type = "wms" }
    else { url = `${base}/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&f=image`; type = "wms" }
    // Resolution: the finest cache level's, or the image service's pixel size.
    const lods = info.tileInfo?.lods ?? []
    const finest = lods.length ? Math.min(...lods.map((l) => Number(l.resolution)).filter(Number.isFinite)) : undefined
    const px = Number(info.pixelSizeX)
    const gsd = finest ?? (Number.isFinite(px) && px > 0 ? px : undefined)
    ticks.push(register("cat-agol", r.id, Date.UTC(year, 0, 1), `ArcGIS · ${r.title} · ${year} · ${r.owner}`, {
      name: `${r.title}`, url, type, role: "basemap", bounds: b,
      description: `ArcGIS Online ${r.type}, ${r.owner}, title year ${year}`, infoUrl: `https://www.arcgis.com/home/item.html?id=${r.id}`,
    } as Omit<CustomBasemapSource, "id">, { gsd, provider: `ArcGIS Online (${r.owner})`, licence: r.licenseInfo ? String(r.licenseInfo).replace(/<[^>]+>/g, "").slice(0, 120) : undefined, thumb: r.thumbnail ? `https://www.arcgis.com/sharing/rest/content/items/${r.id}/info/${r.thumbnail}` : undefined, url: `https://www.arcgis.com/home/item.html?id=${r.id}`, approximate: true, dateSource: "title" }))
  }
  await Promise.all(candidates.map(async (c) => {
    await one(c)
    done++
    onPartial?.(ticks.slice(), { done, total })
  }))
  return ticks
}

/** An ArcGIS Online search result, the fields read here. */
type AgolItem = { id: string; title: string; owner: string; type: string; url?: string; extent?: number[][]; licenseInfo?: string; thumbnail?: string }
/** An ArcGIS REST service description (?f=json), the fields read here. */
type ArcgisServiceInfo = {
  capabilities?: string; pixelSizeX?: number | string
  tileInfo?: { spatialReference?: { wkid?: number; latestWkid?: number }; lods?: { resolution?: number | string }[] }
}
const serviceInfoCache = new Map<string, Promise<ArcgisServiceInfo | null>>()
function serviceInfo(base: string, signal?: AbortSignal): Promise<ArcgisServiceInfo | null> {
  let p = serviceInfoCache.get(base)
  if (!p) {
    const timeout = AbortSignal.timeout(5000)
    const sig = signal && "any" in AbortSignal ? AbortSignal.any([signal, timeout]) : timeout
    p = fetch(`${base}?f=json`, { signal: sig }).then((res) => (res.ok ? res.json() : null)).then((d) => (d && !d.error ? d : null)).catch(() => null)
    serviceInfoCache.set(base, p)
  }
  return p
}

// ── Allmaps: dated maps ──────────────────────────────────────────────────
// The annotations API has no dates; the IIIF manifest the image comes from
// (resource.partOf, or derived from the image address for David Rumsey,
// Gallica and CONTENTdm) usually carries one: lib/iiif-date.ts reads it
// (BnF's "Date", Rumsey's canvas "Date" and "Pub Date", Leiden's
// "Published", a navDate) and skips the digital copy's dates. One read per
// map through lib/record-reader.ts: answers cached for the session, failed
// reads (David Rumsey's 429s above all) retried and never cached, one read
// at a time on hosts that refuse bursts; every map in view is read (the
// annotations API gives 50 a call, up to 250 with the view's quarters), the
// ticks handed over as each read lands (onPartial), so the timeline fills in
// progressively instead of after the slowest archive. David Rumsey's maps
// are dated in bulk first, 50 per LUNA call (lib/rumsey-batch.ts, the
// catalog's own Date field, what the manifest says too); only the ones that
// call misses go through their manifests.
interface ManifestInfo { date: ItemDate | null; title?: string }
const manifestReader = createRecordReader<ManifestInfo>((m) => ({ date: iiifManifestDate(m as IiifManifestLike), title: iiifManifestTitle(m as IiifManifestLike) }))
// A canvas label that says nothing ("NP", "image 9", "f. 12", "Recto"):
// the manifest's own title instead.
const VAGUE_LABEL = /^(np|n\.?p\.?|recto|verso|front|back|image|img|page|p\.?|f\.?|folio|sheet|blad|vue|view|carte|map|plan)?\s*[\divxlc.-]*$/i
const betterTitle = (canvas: string | undefined, manifest: string | undefined): string | undefined =>
  canvas && !VAGUE_LABEL.test(canvas.trim()) ? canvas : manifest ?? canvas
type AllmapsMeta = NonNullable<ReturnType<typeof allmapsMeta>> & { footprint?: Outline }
/** The dated ticks of a set of Allmaps maps (exported for the offline test:
 *  `reader` and the features are injected there). */
export async function allmapsTicksOf(catalog: "cat-allmaps" | "cat-rumsey", features: { properties?: unknown; geometry?: unknown }[], signal?: AbortSignal, onPartial?: PartialTicks, reader: RecordReader<ManifestInfo> = manifestReader, batch: RumseyBatch = rumseyBatch): Promise<CatalogTick[]> {
  const ticks: CatalogTick[] = []
  const push = (id: string, meta: AllmapsMeta, date: ItemDate, title: string) => {
    const when = formatItemDate(date)
    ticks.push(register(catalog, id, Date.UTC(date.year, 0, 1), `${catalog === "cat-rumsey" ? "Rumsey" : "Allmaps"} · ${title} · ${when}`, {
      name: title, url: meta.annotationUrl, type: "iiif", role: "overlay", stack: "top", resolutionM: meta.gsd,
      description: `Georeferenced IIIF map, Allmaps annotation ${id} · ${meta.detail}`, infoUrl: meta.pageUrl, provider: "allmaps", bounds: meta.bounds,
    } as Omit<CustomBasemapSource, "id">, { provider: meta.providerLabel ?? "Allmaps", url: meta.pageUrl, gsd: meta.gsd, thumb: meta.thumb, date: when, approximate: date.approximate, dateSource: date.source, footprint: meta.footprint }, allmapsItemId(id)))
  }
  const queue: { id: string; meta: AllmapsMeta }[] = []
  const seen = new Set<string>()
  for (const f of features) {
    const id = String((f.properties as { overlay?: string } | null)?.overlay ?? "").replace(/^allmaps:/, "")
    const known = allmapsMeta(id)
    if (!known || seen.has(id)) continue
    const meta: AllmapsMeta = { ...known, footprint: outlineOf(f.geometry) ?? undefined }
    seen.add(id)
    if (meta.manifest) queue.push({ id, meta })
    else {
      // No manifest to read: a year in the title, before 1950, as the last
      // resort (a later year in a title is as often the scan's or the
      // edition's), marked approximate.
      const d = titleYear(meta.title)
      if (d) push(id, meta, d, meta.title ?? meta.label)
    }
  }
  const total = queue.length
  let done = 0
  const report = () => onPartial?.(ticks.slice(), { done, total })
  if (ticks.length || total) report()
  // David Rumsey's maps: their catalog records, 50 per call. A record
  // with a date makes its tick; a record without one takes the title's
  // year; a map the call misses (a failed chunk, an id LUNA does not
  // return) is read from its manifest below.
  let manifestQueue = queue
  const luna = new Map<string, { id: string; meta: AllmapsMeta }>()
  for (const q of queue) { const l = rumseyIdOf(q.meta.manifest); if (l && !reader.settled(q.meta.manifest!)) luna.set(l, q) }
  if (luna.size) {
    const resolved = new Set<string>()
    try {
      await batch.read([...luna.keys()], signal, (found) => {
        for (const r of found) {
          const q = luna.get(r.id)
          if (!q || resolved.has(q.id)) continue
          resolved.add(q.id)
          const date = r.date ?? titleYear(q.meta.title ?? r.title)
          if (date) push(q.id, q.meta, date, betterTitle(q.meta.title, r.title) ?? q.meta.label)
        }
        done = resolved.size
        report()
      })
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e
    }
    manifestQueue = queue.filter((q) => !resolved.has(q.id))
  }
  // Cached reads first: they land at once. The reader paces the rest per host.
  manifestQueue.sort((a, b) => Number(reader.settled(b.meta.manifest!)) - Number(reader.settled(a.meta.manifest!)))
  await Promise.all(manifestQueue.map(async ({ id, meta }) => {
    let info: ManifestInfo | null
    try { info = await reader.read(meta.manifest!, signal) } catch { return }
    done++
    // A read that failed this time (asked again by the next load): the title's
    // year meanwhile, if it has one.
    const date = info?.date ?? titleYear(meta.title ?? info?.title)
    if (date) push(id, meta, date, betterTitle(meta.title, info?.title) ?? meta.label)
    report()
  }))
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError")
  return ticks
}
async function allmapsTicks(catalog: "cat-allmaps" | "cat-rumsey", bbox: Bbox, signal?: AbortSignal, onPartial?: PartialTicks): Promise<CatalogTick[]> {
  const bounds = { getWest: () => bbox[0], getSouth: () => bbox[1], getEast: () => bbox[2], getNorth: () => bbox[3] }
  const fc = await loadAllmapsCoverage(catalog === "cat-rumsey" ? "allmapsRumsey" : "allmapsAll", bounds, signal)
  return allmapsTicksOf(catalog, fc.features, signal, onPartial)
}

// ── Text search across the checked catalogs, anywhere ─────────────────────
/** One hit of the text search. `ref` when it is a catalog item (picking puts
 *  it on the view like a tick); `use` when it goes through the coverage
 *  "Use" path (a QMS service); neither when it can only be looked at. */
export interface CatalogSearchHit { catalog: string; label: string; detail: string; url?: string; bounds?: Bbox; ref?: string; use?: string; dateMs?: number; /** A thumbnail when the hit is not a tick (an undated Rumsey map). */ thumb?: string; /** A larger picture for the preview window. */ preview?: string }
export interface CatalogSearchResult { hits: CatalogSearchHit[]; searched: string[]; unsupported: string[]; errors: Record<string, string>; notes: string[] }

const tickHit = (t: CatalogTick, detail?: string): CatalogSearchHit => {
  const src = basemaps.get(t.ref)
  const gsd = t.meta?.gsd ? (t.meta.gsd < 1 ? `${Math.round(t.meta.gsd * 100)} cm` : `${+t.meta.gsd.toFixed(1)} m`) : null
  return { catalog: t.source, label: t.label, detail: detail ?? [t.meta?.date, gsd].filter(Boolean).join(" · "), url: t.meta?.url, bounds: src?.bounds, ref: t.ref, dateMs: t.dateMs }
}
const sha1IdImpl = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16)

/** David Rumsey's own catalog search, kept to the maps Allmaps has
 *  georeferenced (an Allmaps image id is the first 16 hex of the SHA-1 of
 *  the IIIF image address): those drape as overlays, dated by Rumsey. */
/** A David Rumsey LUNA search result, the fields read here. */
type RumseyResult = { id: string; displayName?: string; fieldValues?: Record<string, string[]>[] }
async function rumseyAllmapsSearch(text: string, signal?: AbortSignal): Promise<{ hits: CatalogSearchHit[]; notGeoreferenced: number; total: number }> {
  const res = await fetch(`https://www.davidrumsey.com/luna/servlet/as/search?q=${encodeURIComponent(text)}&os=0&bs=60`, { signal })
  if (!res.ok) throw new Error(`David Rumsey ${res.status}`)
  const d = await res.json()
  const results: RumseyResult[] = d.results ?? []
  const field = (r: RumseyResult, name: string): string | undefined => { for (const f of r.fieldValues ?? []) if (f[name]) return String(f[name][0]); return undefined }
  let notGeoreferenced = 0
  const hits: CatalogSearchHit[] = []
  const queue = [...results]
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const image = `https://www.davidrumsey.com/luna/servlet/iiif/${r.id}`
      const annotationUrl = `${ALLMAPS_ANNOTATIONS}/images/${await sha1Id(image)}`
      const a = await fetch(annotationUrl, { signal }).then((x) => (x.ok ? x.json() : null)).catch(() => null)
      if (!a) { notGeoreferenced++; continue }
      const pts: [number, number][] = []
      for (const item of a.items ?? []) for (const f of item.body?.features ?? []) { const c = f.geometry?.coordinates; if (Array.isArray(c)) pts.push([c[0], c[1]]) }
      const bounds: Bbox | undefined = pts.length > 1 ? [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))] : undefined
      const title = field(r, "Short Title") ?? r.displayName ?? r.id
      // Rumsey's catalog Date; a year in the title only as an approximate last resort.
      const dated = parseYearText(field(r, "Date"))
      const date: ItemDate | null = (dated ? { ...dated, source: "metadata: Date" } : null) ?? titleYear(field(r, "Full Title") ?? title, new Date().getUTCFullYear() + 1)
      const info = `https://www.davidrumsey.com/luna/servlet/detail/${r.id}`
      const thumb = iiifThumbUrl(image)
      if (!date) { hits.push({ catalog: "cat-allmaps", label: `Rumsey · ${title}`, detail: "undated · georeferenced in Allmaps", url: info, bounds, thumb }); continue }
      const when = formatItemDate(date)
      const t = register("cat-allmaps", `rumsey-${r.id}`, Date.UTC(date.year, 0, 1), `Allmaps · Rumsey: ${title} · ${when}`, {
        name: `${title} (${when}, David Rumsey)`, url: annotationUrl, type: "iiif", role: "overlay", stack: "top", provider: "allmaps", bounds,
        description: `David Rumsey Map Collection ${r.id}, ${field(r, "Full Title") ?? title}, georeferenced in Allmaps`, infoUrl: info,
      } as Omit<CustomBasemapSource, "id">, { provider: "David Rumsey Map Collection", url: info, thumb, date: when, approximate: date.approximate, dateSource: date.source })
      hits.push(tickHit(t, [when, field(r, "Attributed Author") ?? field(r, "Author"), "David Rumsey via Allmaps"].filter(Boolean).join(" · ")))
    }
  }))
  return { hits, notGeoreferenced, total: Number(d.totalResults) || results.length }
}

/** The checked catalogs searched for `text`, wherever their items are:
 *  Map Warper and Wikimaps (title search), David Rumsey through Allmaps,
 *  ArcGIS Online, NextGIS QMS, the USGS quads (name), IGN Remonter le temps
 *  and the national catalogs (their layer names). The rest cannot search by
 *  text and are listed as such. */
export async function searchCatalogs(ids: string[], text: string, signal?: AbortSignal): Promise<CatalogSearchResult> {
  const q = text.trim()
  const out: CatalogSearchResult = { hits: [], searched: [], unsupported: [], errors: {}, notes: [] }
  if (q.length < 2) return out
  const lower = q.toLowerCase()
  const jobs: Promise<void>[] = []
  const run = (id: string, label: string, job: () => Promise<CatalogSearchHit[]>) => {
    out.searched.push(label)
    jobs.push(job().then((h) => { out.hits.push(...h) }, (e) => { if (!signal?.aborted) out.errors[label] = String(e?.message ?? e) }))
  }
  const set = new Set(ids)
  for (const id of ids) {
    if (id in WARPERS) {
      run(id, TIMELINE_CATALOG_BY_ID[id].short, async () => {
        const res = await fetch(`${WARPERS[id].host}/api/v1/maps?field=title&query=${encodeURIComponent(q)}&per_page=60`, { signal })
        if (!res.ok) throw new Error(`${WARPERS[id].short} ${res.status}`)
        const undated: CatalogSearchHit[] = []
        const data = (await res.json()).data ?? []
        const dated = mapWarperItems(id, data, null, undated, id === "cat-wikimaps" ? await commonsDates(data, signal) : undefined).map((t) => tickHit(t))
        return [...dated, ...undated]
      })
    } else if (id === "cat-agol") {
      run(id, "ArcGIS Online", async () => (await agolTicks(null, signal, q)).map((t) => tickHit(t)))
    } else if (id === "cat-usgs-topo") {
      run(id, "USGS topo", async () => (await usgsTopoTicks(null, signal, q)).map((t) => tickHit(t)))
    } else if (id === "cat-ign") {
      run(id, "IGN", async () => {
        if (!ignIndex) ignIndex = loadIgnIndex().catch((e) => { ignIndex = null; throw e })
        return (await ignIndex).filter((l) => `${l.title} ${l.id}`.toLowerCase().includes(lower)).slice(0, 60).map((l) => tickHit(register("cat-ign", l.id, Date.UTC(l.year, 0, 1), `IGN · ${l.title} · ${l.span}`, {
          name: `IGN ${l.title}`, url: ignTileUrl(l), type: "tms", role: "basemap", bounds: l.bbox, minzoom: l.minzoom, maxzoom: l.maxzoom,
          description: `IGN Géoplateforme layer ${l.id}, ${l.span}`, infoUrl: "https://remonterletemps.ign.fr/",
        } as Omit<CustomBasemapSource, "id">)))
      })
    } else if (id in NATIONAL_SOURCE_BY_ID) {
      const src = NATIONAL_SOURCE_BY_ID[id]
      run(id, src.short, async () => (await loadNationalLayers(src)).filter((l) => `${src.label} ${l.label}`.toLowerCase().includes(lower)).slice(0, 40).map((l) => tickHit(register(src.id, l.key, Date.UTC(l.year, 0, 1), `${src.short} · ${l.label} · ${l.endYear ? `${l.year}-${l.endYear}` : l.year}`, {
        name: `${src.label}: ${l.label}`, url: l.url, type: l.type, role: "basemap", bounds: l.bbox ?? src.bbox, maxzoom: l.maxzoom, minzoom: l.minzoom, ...(l.tileSize ? { tileSize: l.tileSize } : {}),
        description: `${src.label}, ${l.label}. ${src.licence}.`, infoUrl: src.infoUrl,
      } as Omit<CustomBasemapSource, "id">, { licence: src.licence, provider: src.label }))))
    } else if (id === "qmsAll") {
      run(id, "QMS", async () => {
        const res = await fetch(`https://qms.nextgis.com/api/v1/geoservices/?search=${encodeURIComponent(q)}&cumulative_status=works&limit=40`, { signal })
        if (!res.ok) throw new Error(`QMS ${res.status}`)
        const d = await res.json()
        const services: { id: number; name: string; type: string }[] = d.results ?? d ?? []
        return services.filter((s) => s.type === "tms" || s.type === "wms").map((s) => ({
          catalog: "qmsAll", label: `QMS · ${s.name}`, detail: `${String(s.type).toUpperCase()} · undated`, url: `https://qms.nextgis.com/geoservices/${s.id}/`, use: `qms:${s.id}`,
        }))
      })
    } else if (id !== "allmapsAll" && id !== "allmapsRumsey" && id !== "cat-allmaps") {
      out.unsupported.push(TIMELINE_CATALOG_BY_ID[id]?.short ?? COVERAGE_ONLY_ENTRIES.find((e) => e.id === id)?.short ?? id)
    }
  }
  // Allmaps has no text search; David Rumsey's catalog does, and its maps
  // georeferenced in Allmaps drape.
  if (set.has("cat-allmaps") || set.has("allmapsAll") || set.has("allmapsRumsey")) {
    out.searched.push("David Rumsey (Allmaps)")
    jobs.push(rumseyAllmapsSearch(q, signal).then((r) => {
      out.hits.push(...r.hits)
      if (r.notGeoreferenced) out.notes.push(`${r.notGeoreferenced} of the first ${Math.min(60, r.total)} David Rumsey matches (${r.total} in all) are not georeferenced in Allmaps yet, so they cannot drape; Allmaps itself has no text search.`)
    }, (e) => { if (!signal?.aborted) out.errors["David Rumsey"] = String(e?.message ?? e) }))
  }
  await Promise.all(jobs)
  out.hits.sort((a, b) => (a.dateMs ?? Infinity) - (b.dateMs ?? Infinity))
  return out
}

/** Ticks for one catalog over the view; keys made unique per catalog
 *  (several items can share a date, and the key is the list's React key).
 *  `onPartial` receives the ticks found so far while a catalog that reads
 *  one record per item (Allmaps and David Rumsey manifests, ArcGIS Online
 *  service descriptions) is still at it; the promise holds the full list. */
/** The catalogs' answers for a view, kept 10 minutes (lib/query-cache.ts):
 *  panning back, or the panel coming back, asks no server again; a query
 *  running for the same view is shared. Kept with a catalog's undated maps
 *  of that view (Map Warper), put back on a hit. */
const catalogQueryCache = createQueryCache<{ ticks: CatalogTick[]; undated?: UndatedCatalogItem[]; cut?: StacCut }>({ ttlMs: 10 * 60_000, weightOf: (v) => v.ticks.length, maxWeight: 50_000 })
export async function loadCatalogTicks(catalog: string, bbox: Bbox, signal?: AbortSignal, range?: [number, number], onPartial?: PartialTicks): Promise<CatalogTick[]> {
  const key = `${catalog}|${bboxKey(bbox)}|${range ? range.join("-") : ""}`
  const partial: PartialTicks | undefined = onPartial ? (list, progress) => { if (!signal?.aborted) onPartial(list, progress) } : undefined
  // The whole view's list is here already: the window's items are a part of it.
  const whole = range ? catalogQueryCache.peek(`${catalog}|${bboxKey(bbox)}|`) : undefined
  const hit = whole && range && !whole.cut ? { ...whole, ticks: whole.ticks.filter((t) => t.dateMs >= range[0] && t.dateMs <= range[1]) } : await catalogQueryCache.get(key, async (sig) => {
    let cut: StacCut | undefined
    const ticks = await loadCatalogTicksUncached(catalog, bbox, sig, range, partial, (c) => { cut = c })
    return { ticks, undated: undatedInView.get(catalog), cut }
  }, signal)
  if (hit.cut) cutInView.set(catalog, hit.cut)
  else cutInView.delete(catalog)
  if (hit.undated) undatedInView.set(catalog, hit.undated)
  else undatedInView.delete(catalog)
  for (const t of hit.ticks) if (t.ref) ticksByRef.set(t.ref, t)
  return hit.ticks.slice()
}
async function loadCatalogTicksUncached(catalog: string, bbox: Bbox, signal?: AbortSignal, range?: [number, number], onPartial?: PartialTicks, onCut?: (cut: StacCut) => void): Promise<CatalogTick[]> {
  const finish = (list: CatalogTick[]): CatalogTick[] => {
    // The timeline's window, when the picker asks for it (STAC searches
    // already asked the server; the rest is filtered here).
    const out = range ? list.filter((t) => t.dateMs >= range[0] && t.dateMs <= range[1]) : list.slice()
    let last = -Infinity
    for (const t of out.sort((a, b) => a.dateMs - b.dateMs)) {
      // Sorted, so the last key is the highest taken: a thousand items of one
      // date cost a thousand steps, not a million.
      t.key = Math.max(t.dateMs, last + 1)
      last = t.key
    }
    return out
  }
  const partial: PartialTicks | undefined = onPartial ? (list, progress) => { if (!signal?.aborted) onPartial(finish(list), progress) } : undefined
  let ticks: CatalogTick[] = []
  if (catalog === "eli") ticks = eliLayersToTicks(await datedEliLayersInView(bbox))
  else if (stacSpecOf(catalog)) ticks = await stacTicks(catalog, stacSpecOf(catalog)!, bbox, signal, range, partial, onCut)
  else if (catalog === "cat-ign") ticks = await ignTicks(bbox, signal, partial)
  else if (catalog === "cat-swissimage" || catalog === "cat-swiss-maps") ticks = await swisstopoTicks(catalog, bbox, signal, partial)
  else if (catalog === "cat-kartverket") ticks = kartverketTicks(bbox)
  else if (catalog in NATIONAL_SOURCE_BY_ID) ticks = await nationalTicks(NATIONAL_SOURCE_BY_ID[catalog], bbox, signal, partial)
  else if (catalog === "cat-planet") ticks = await planetTicks(bbox, signal, partial)
  else if (catalog in WARPERS) ticks = await mapWarperTicks(catalog, bbox, signal, partial)
  else if (catalog === "cat-usgs-topo") ticks = await usgsTopoTicks(bbox, signal)
  else if (catalog === "cat-slub") ticks = await slubTicks(bbox, signal)
  else if (catalog === "cat-corona") ticks = coronaTicks(bbox)
  else if (catalog === "cat-agol") ticks = await agolTicks(bbox, signal, undefined, partial)
  else if (catalog === "cat-allmaps" || catalog === "cat-rumsey") ticks = await allmapsTicks(catalog, bbox, signal, partial)
  return finish(ticks)
}
