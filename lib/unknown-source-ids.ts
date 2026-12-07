// Ids a link names that nothing knows: a Library entry removed or renamed
// since the link was written, a typo, another browser's own source, a project
// or a catalog that does not exist. The app drops them on arrival (the view
// falls back to its default, the parameter leaves the address) and says so
// once per id in a warning toast (TerrainViewer.tsx's first-load effect).
// The same check runs when a bookmark or a saved view is applied later in the
// session (lib/bookmarks.ts's parseBookmarkSearch), with "bookmark" in the
// message. There is no alias list: an old id is simply unknown.
//
// Not unknown, whatever the lists say: an id that describes itself. An
// address used as an id (a COG or a tile template, lib/portable-share-url.ts),
// a catalog item (`custom-basemap-cat-…`, `custom-basemap-allmaps-…`,
// `custom-basemap-eli-…`, `cat-stac-…`: rebuilt from the id or found again by
// its catalog), and the embed slots (`__embed_terrain__`).
//
// The end of the file words the other pointer a link can carry, ?view=<ref>
// (a saved view), when it cannot be opened (src/main.tsx).
import customSources from "./custom-sources.json"
import { VIEW_IDS } from "./grid-layouts"
import { findTerrainSource } from "./terrain-catalog"
import { findVectorSource } from "./vector-sources"
import { builtinBasemap } from "./basemap-sources"
import { findDatedImagery } from "./dated-imagery"
import { TIMELINE_SOURCE_IDS } from "./historical-sources"
import { TIMELINE_CATALOG_BY_ID } from "./timeline-catalogs"
import { isEliBasemapId } from "./eli-timeline"
import { COVERAGE_ID_ALIASES, coverageGroups } from "./coverage-overlays"
import { MATCAP_TEXTURES } from "./matcap-textures"
import { getProjectConfig } from "./project-config"
import { urlKeyOf } from "./url-keys"
import type { TerrainSourceEntry, VectorSourceEntry } from "./source-schema"

/** What a parameter's value is looked up in:
 *  - terrain, raster, vector: the source lists (built-ins, Library, this browser's);
 *  - historical: a view's active historical source (a dated source, a catalog item);
 *  - timeline: a source of the timeline's pill row;
 *  - catalog: a timeline catalog;
 *  - coverage: a coverage overlay, by leaf id or group key;
 *  - library: a Library entry, terrain or basemap (?addSources=);
 *  - matcap: a matcap texture;
 *  - project: a preset of lib/projects.json. */
export type SourceIdKind = "terrain" | "raster" | "vector" | "historical" | "timeline" | "catalog" | "coverage" | "library" | "matcap" | "project"

/** The lists of this browser (Bring Your Own Data, a project's own sources),
 *  beside the built-ins and the Library the module reads itself. */
export interface KnownSourceLists {
  terrain?: readonly { id: string }[]
  raster?: readonly { id: string }[]
  vector?: readonly { id: string }[]
}

export interface UnknownSourceId {
  /** The parameter as the address spells it (`terrainSourceB`). */
  param: string
  /** The app's state field (`sourceB`). */
  stateKey: string
  id: string
  kind: SourceIdKind
}

export interface UnknownIdsResult {
  unknown: UnknownSourceId[]
  /** By state field: null for "the default" (the parameter leaves the
   *  address), a shorter list where only some of its ids are unknown. */
  overrides: Record<string, string[] | null>
}

const LIBRARY_TERRAIN_IDS = new Set((customSources.SAMPLE_TERRAIN_SOURCES as { id: string }[]).map((s) => s.id))
const LIBRARY_RASTER_IDS = new Set((customSources.SAMPLE_BASEMAPS_SOURCES as { id: string }[]).map((s) => s.id))
/** Basemap choices that are not entries of a list: the timeline, the vector
 *  basemap, no basemap. */
const BASEMAP_KEYWORDS = new Set(["historical", "osm", "none"])
/** Timeline pills that are not dated sources: the legacy ELI pill, and the
 *  marker of an emptied row. */
const TIMELINE_KEYWORDS = new Set(["eli", "none"])
const MATCAP_IDS = new Set(MATCAP_TEXTURES.map((t) => t.id))
/** The coverage picker's fixed tokens: every group key and every leaf whose
 *  id is not built from a source id (mapterhorn, bing3d, qmsAll, library …). */
const COVERAGE_TOKENS = (() => {
  const groups = coverageGroups({ terrains: [], basemaps: [], eliInView: [] })
  return new Set([...groups.map((g) => g.key), ...groups.flatMap((g) => g.leaves.map((l) => l.id)).filter((id) => !id.includes(":")), ...Object.keys(COVERAGE_ID_ALIASES)])
})()

/** An id that says by itself what it is, so no list has to hold it. */
export function isSelfDescribingSourceId(id: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(id) // an address: https://, cog://, pmtiles://, blob:, data:
    || id.startsWith("/") // a file of the app
    || id.startsWith("custom-basemap-cat-") || id.startsWith("custom-basemap-allmaps-") // a catalog item
    || isEliBasemapId(id) // a layer of the OSM Editor Layer Index, rebuilt from the index
    || id.startsWith("cat-") // a catalog or one of its scenes (cat-stac-…, cat-nat-…)
    || /^__embed_\w+__$/.test(id) // terrainUrl= / basemapUrl=
}

/** A coverage overlay token: a group key or a fixed leaf, a Library entry
 *  (`lib:<id>`, `blib:<id>`), one of this browser's sources (`terrain:<id>`,
 *  `basemap:<id>`), or a footprint that names its own origin (`eli:<id>`,
 *  `gliht:…`, `qms:…`, `allmaps:…`), which no list holds. */
function isKnownCoverageToken(token: string, lists: KnownSourceLists): boolean {
  if (COVERAGE_TOKENS.has(token)) return true
  const at = token.indexOf(":")
  if (at <= 0) return false
  const prefix = token.slice(0, at), rest = token.slice(at + 1)
  if (prefix === "lib") return LIBRARY_TERRAIN_IDS.has(rest)
  if (prefix === "blib") return LIBRARY_RASTER_IDS.has(rest)
  if (prefix === "terrain") return isKnownSourceId("terrain", rest, lists)
  if (prefix === "basemap") return isKnownSourceId("raster", rest, lists)
  return rest !== ""
}

/** Whether something can draw (or open) this id. */
export function isKnownSourceId(kind: SourceIdKind, id: string, lists: KnownSourceLists = {}): boolean {
  // Closed lists first: an address is no project, catalog or texture.
  if (kind === "project") return !!getProjectConfig(id)
  if (kind === "matcap") return MATCAP_IDS.has(id)
  if (kind === "coverage") return isKnownCoverageToken(id, lists)
  // A catalog is a built-in one or an attached STAC catalog, whose id holds
  // its address (cat-stac-<base64>): the lookup decodes it.
  if (kind === "catalog") return id in TIMELINE_CATALOG_BY_ID
  if (kind === "timeline") return TIMELINE_SOURCE_IDS.has(id) || TIMELINE_KEYWORDS.has(id) || !!findDatedImagery(id) || id in TIMELINE_CATALOG_BY_ID
  if (isSelfDescribingSourceId(id)) return true
  if (kind === "terrain") return LIBRARY_TERRAIN_IDS.has(id) || !!findTerrainSource(id, (lists.terrain ?? []) as readonly TerrainSourceEntry[])
  if (kind === "vector") return !!findVectorSource(id, (lists.vector ?? []) as readonly VectorSourceEntry[])
  if (kind === "library") return isKnownSourceId("terrain", id, lists) || isKnownSourceId("raster", id, lists)
  // raster, and historical: a view's active historical source is a dated
  // source, Bing, or any basemap a timeline tick stands for.
  return BASEMAP_KEYWORDS.has(id) || !!builtinBasemap(id) || TIMELINE_SOURCE_IDS.has(id) || !!findDatedImagery(id)
    || LIBRARY_RASTER_IDS.has(id) || !!lists.raster?.some((s) => s.id === id)
}

type Field = { stateKey: string; kind: SourceIdKind }
const perView = (base: string, kind: SourceIdKind, plainIsA = false): Field[] =>
  VIEW_IDS.map((v) => ({ stateKey: plainIsA && v === "A" ? base : `${base}${v}`, kind }))

/** The parameters that name ids: one id, or a list of them. State fields of
 *  QUERY_STATE_PARSERS (TerrainViewer.tsx), and `addSources`, which the
 *  first-load effect reads by hand. */
const SINGLE_FIELDS: readonly Field[] = [
  { stateKey: "project", kind: "project" },
  ...perView("source", "terrain"),
  { stateKey: "basemapSource", kind: "raster" },
  ...perView("basemapSource", "raster"),
  { stateKey: "historicalActiveSource", kind: "historical" },
  ...perView("historicalActiveSource", "historical"),
  { stateKey: "buildingShadowSource", kind: "vector" },
  { stateKey: "ndsmSubtrahend", kind: "terrain" },
  { stateKey: "matcapTextureId", kind: "matcap" },
]
const LIST_FIELDS: readonly Field[] = [
  ...perView("overlayBasemapIds", "raster", true),
  ...perView("vectorOverlayIds", "vector", true),
  { stateKey: "timelineSources", kind: "timeline" },
  ...perView("timelineSources", "timeline"),
  { stateKey: "timelineCatalogs", kind: "catalog" },
  { stateKey: "coverageOverlays", kind: "coverage" },
  { stateKey: "addSources", kind: "library" },
]

const decoded = (item: string): string => { try { return decodeURIComponent(item) } catch { return item } }
/** A list parameter's items as nuqs reads them: comma-separated, a comma
 *  inside an item percent-encoded. */
const listItems = (value: string): string[] => value.split(",").map(decoded)

/** The parameter a state field is written under in this address: the
 *  current spelling, or the legacy one (`sourceA`) when only it is there. */
const paramOf = (params: URLSearchParams, stateKey: string): string | null => {
  const current = urlKeyOf(stateKey)
  return params.has(current) ? current : params.has(stateKey) ? stateKey : null
}

/** What a query string's unknown ids are and what to set in their place:
 *  `overrides` by state field, null for "the default" (the parameter leaves
 *  the address), a shorter list where only some of its ids are unknown. */
export function findUnknownSourceIds(params: URLSearchParams, lists: KnownSourceLists = {}): UnknownIdsResult {
  const unknown: UnknownSourceId[] = []
  const overrides: Record<string, string[] | null> = {}
  for (const { stateKey, kind } of SINGLE_FIELDS) {
    const param = paramOf(params, stateKey)
    const id = param ? (params.get(param) ?? "").trim() : ""
    if (!param || !id || isKnownSourceId(kind, id, lists)) continue
    unknown.push({ param, stateKey, id, kind })
    overrides[stateKey] = null
  }
  for (const { stateKey, kind } of LIST_FIELDS) {
    const param = paramOf(params, stateKey)
    if (!param) continue
    const ids = listItems(params.get(param) ?? "").filter((id) => id.trim() !== "")
    const kept = ids.filter((id) => isKnownSourceId(kind, id.trim(), lists))
    if (kept.length === ids.length) continue
    for (const id of ids) if (!kept.includes(id)) unknown.push({ param, stateKey, id: id.trim(), kind })
    overrides[stateKey] = kept.length ? kept.map((id) => id.trim()) : null
  }
  return { unknown, overrides }
}

/** The query string without its unknown ids (in place): a parameter whose id
 *  is unknown is removed, a list keeps its known ids. What a bookmark is
 *  parsed from, so the rest of it applies. */
export function stripUnknownIds(params: URLSearchParams, { unknown, overrides }: UnknownIdsResult): URLSearchParams {
  for (const stateKey of Object.keys(overrides)) {
    const mine = unknown.filter((u) => u.stateKey === stateKey)
    const param = mine[0]?.param
    if (!param) continue
    if (overrides[stateKey] === null) { params.delete(param); continue }
    const bad = new Set(mine.map((u) => u.id))
    // The items as written: an encoded comma inside an address stays encoded.
    params.set(param, (params.get(param) ?? "").split(",").filter((item) => item.trim() !== "" && !bad.has(decoded(item).trim())).join(","))
  }
  return params
}

const NOUNS: Record<SourceIdKind, string> = {
  terrain: "source", raster: "source", vector: "source", historical: "source", timeline: "source", library: "source",
  catalog: "catalog", coverage: "coverage overlay", matcap: "matcap texture", project: "project",
}
/** The kinds a view draws something of: without the id, its default shows. */
const FALLS_BACK = new Set<SourceIdKind>(["terrain", "raster", "vector", "historical", "matcap"])
const short = (id: string): string => (id.length > 80 ? `${id.slice(0, 80)}…` : id)

export interface UnknownIdMessage { id: string; /** One per id and noun, for the toast's key. */ key: string; message: string; body: string }

/** One line per unknown id (an id named by several parameters names them
 *  all): `Unknown source "xyz" in the link (terrainSourceB): ignored`.
 *  `origin` is where the id was read: a link, or a bookmark applied later. */
export function unknownSourceMessages(unknown: readonly UnknownSourceId[], origin = "link"): UnknownIdMessage[] {
  const groups = new Map<string, { id: string; noun: string; params: string[]; fallsBack: boolean }>()
  for (const u of unknown) {
    const noun = NOUNS[u.kind]
    const key = `unknown-${noun.replace(/ /g, "-")}-${u.id}`
    const group = groups.get(key) ?? { id: u.id, noun, params: [], fallsBack: false }
    if (!group.params.includes(u.param)) group.params.push(u.param)
    if (FALLS_BACK.has(u.kind)) group.fallsBack = true
    groups.set(key, group)
  }
  return [...groups].map(([key, { id, noun, params, fallsBack }]) => ({
    id, key,
    // A project is named by one parameter only: nothing to tell apart.
    message: `Unknown ${noun} "${short(id)}" in the ${origin}${noun === "project" ? "" : ` (${params.join(", ")})`}: ignored`,
    body: noun === "project" ? `The ${origin} opens without a preset.` : fallsBack ? "The view uses its default instead." : "The rest applies.",
  }))
}

// ── ?view=<ref>: a saved view that cannot be opened ─────────────────────────

/** Why a saved view named in a link was not opened:
 *  - malformed: not a reference of a provider the app reads;
 *  - not-found: no such account, record or file (deleted, mistyped);
 *  - unreadable: found, but not a view (bad JSON, another record);
 *  - network: a server did not answer, or answered with an error;
 *  - newer: saved by a newer version of the app;
 *  - refused: the provider wants a sign-in or a share the link does not give;
 *  - unavailable: this copy of the app cannot read that provider. */
export type SavedViewProblem = "malformed" | "not-found" | "unreadable" | "network" | "newer" | "refused" | "unavailable"

/** A loader's error as a problem: lib/atproto-view.ts's ViewLoadError and
 *  lib/cloud-storage/view-file.ts's ViewFileError both carry a `kind`;
 *  anything else (a thrown TypeError) is an unreadable view. */
export function savedViewProblemOf(error: unknown): SavedViewProblem {
  const { kind, message } = (error ?? {}) as { kind?: unknown; message?: unknown }
  switch (kind) {
    case "bad-ref": return "malformed"
    case "not-found": return "not-found"
    case "pds-unreachable": case "network": return "network"
    // The identity step fails for an account that does not exist, and for a
    // directory that did not answer: only the second is worth a retry.
    case "identity": return /did not answer|answered with an error/.test(String(message ?? "")) ? "network" : "not-found"
    case "newer-schema": case "newer": return "newer"
    case "refused": return "refused"
    case "unavailable": return "unavailable"
    default: return "unreadable"
  }
}

const SAVED_VIEW_WORDS: Record<SavedViewProblem, string> = {
  malformed: "is not a reference the app knows",
  "not-found": "could not be found",
  unreadable: "could not be read",
  network: "could not be reached (its server did not answer)",
  newer: "was saved by a newer version of the app",
  refused: "is not open to read (access refused)",
  unavailable: "cannot be opened by this copy of the app",
}

/** `Saved view "at/did:plc:…/…" in the link could not be found: ignored`. */
export function savedViewMessage(ref: string, problem: SavedViewProblem): string {
  return `Saved view "${short(ref)}" in the link ${SAVED_VIEW_WORDS[problem]}: ignored`
}
