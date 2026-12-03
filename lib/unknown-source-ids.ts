// Source ids a link names that nothing knows: a Library entry removed or
// renamed since the link was written, a typo, another browser's own source.
// The app drops them on arrival (the view falls back to its default, the
// parameter leaves the address) and says so once per id in a warning toast
// (TerrainViewer.tsx's first-load effect). There is no alias list: an old id
// is simply unknown.
//
// Not unknown, whatever the lists say: an id that describes itself. An
// address used as an id (a COG or a tile template, lib/portable-share-url.ts),
// a catalog item (`custom-basemap-cat-…`, `custom-basemap-allmaps-…`,
// `cat-stac-…`: rebuilt from the id or found again by its catalog), and the
// embed slots (`__embed_terrain__`).
import customSources from "./custom-sources.json"
import { VIEW_IDS } from "./grid-layouts"
import { findTerrainSource } from "./terrain-catalog"
import { findVectorSource } from "./vector-sources"
import { builtinBasemap } from "./basemap-sources"
import { findDatedImagery } from "./dated-imagery"
import { TIMELINE_SOURCE_IDS } from "./historical-sources"
import { urlKeyOf } from "./url-keys"
import type { TerrainSourceEntry, VectorSourceEntry } from "./source-schema"

export type SourceIdKind = "terrain" | "raster" | "vector"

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

const LIBRARY_TERRAIN_IDS = new Set((customSources.SAMPLE_TERRAIN_SOURCES as { id: string }[]).map((s) => s.id))
const LIBRARY_RASTER_IDS = new Set((customSources.SAMPLE_BASEMAPS_SOURCES as { id: string }[]).map((s) => s.id))
/** Basemap choices that are not entries of a list: the timeline, the vector
 *  basemap, no basemap. */
const BASEMAP_KEYWORDS = new Set(["historical", "osm", "none"])

/** An id that says by itself what it is, so no list has to hold it. */
export function isSelfDescribingSourceId(id: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(id) // an address: https://, cog://, pmtiles://, blob:, data:
    || id.startsWith("/") // a file of the app
    || id.startsWith("custom-basemap-cat-") || id.startsWith("custom-basemap-allmaps-") // a catalog item
    || id.startsWith("cat-") // a catalog or one of its scenes (cat-stac-…, cat-nat-…)
    || /^__embed_\w+__$/.test(id) // terrainUrl= / basemapUrl=
}

/** Whether something can draw this id. */
export function isKnownSourceId(kind: SourceIdKind, id: string, lists: KnownSourceLists = {}): boolean {
  if (isSelfDescribingSourceId(id)) return true
  if (kind === "terrain") return LIBRARY_TERRAIN_IDS.has(id) || !!findTerrainSource(id, (lists.terrain ?? []) as readonly TerrainSourceEntry[])
  if (kind === "vector") return !!findVectorSource(id, (lists.vector ?? []) as readonly VectorSourceEntry[])
  return BASEMAP_KEYWORDS.has(id) || !!builtinBasemap(id) || TIMELINE_SOURCE_IDS.has(id) || !!findDatedImagery(id)
    || LIBRARY_RASTER_IDS.has(id) || !!lists.raster?.some((s) => s.id === id)
}

/** The state fields that name source ids: one id, or a list of them. */
const SINGLE_FIELDS: readonly { stateKey: string; kind: SourceIdKind }[] = [
  ...VIEW_IDS.map((v) => ({ stateKey: `source${v}`, kind: "terrain" as const })),
  { stateKey: "basemapSource", kind: "raster" as const },
  ...VIEW_IDS.map((v) => ({ stateKey: `basemapSource${v}`, kind: "raster" as const })),
]
const LIST_FIELDS: readonly { stateKey: string; kind: SourceIdKind }[] = [
  ...VIEW_IDS.map((v) => ({ stateKey: v === "A" ? "overlayBasemapIds" : `overlayBasemapIds${v}`, kind: "raster" as const })),
  ...VIEW_IDS.map((v) => ({ stateKey: v === "A" ? "vectorOverlayIds" : `vectorOverlayIds${v}`, kind: "vector" as const })),
]

/** A list parameter's items as nuqs reads them: comma-separated, a comma
 *  inside an item percent-encoded. */
const listItems = (value: string): string[] => value.split(",").map((item) => { try { return decodeURIComponent(item) } catch { return item } })

/** The parameter a state field is written under in this address: the
 *  current spelling, or the legacy one (`sourceA`) when only it is there. */
const paramOf = (params: URLSearchParams, stateKey: string): string | null => {
  const current = urlKeyOf(stateKey)
  return params.has(current) ? current : params.has(stateKey) ? stateKey : null
}

/** What a link's unknown source ids are and what to set in their place:
 *  `overrides` by state field, null for "the default" (the parameter leaves
 *  the address), a shorter list where only some of its ids are unknown. */
export function findUnknownSourceIds(params: URLSearchParams, lists: KnownSourceLists = {}): { unknown: UnknownSourceId[]; overrides: Record<string, string[] | null> } {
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
    const ids = listItems(params.get(param) ?? "").filter((id) => id !== "")
    const kept = ids.filter((id) => isKnownSourceId(kind, id.trim(), lists))
    if (kept.length === ids.length) continue
    for (const id of ids) if (!kept.includes(id)) unknown.push({ param, stateKey, id: id.trim(), kind })
    overrides[stateKey] = kept.length ? kept : null
  }
  return { unknown, overrides }
}

/** One line per unknown id (an id named by several parameters names them
 *  all): `Unknown source "xyz" in the link (terrainSourceB): ignored`. */
export function unknownSourceMessages(unknown: readonly UnknownSourceId[]): { id: string; message: string }[] {
  const params: Record<string, string[]> = {}
  for (const u of unknown) {
    const list = (params[u.id] ??= [])
    if (!list.includes(u.param)) list.push(u.param)
  }
  return Object.entries(params).map(([id, list]) => ({ id, message: `Unknown source "${id.length > 80 ? `${id.slice(0, 80)}…` : id}" in the link (${list.join(", ")}): ignored` }))
}
