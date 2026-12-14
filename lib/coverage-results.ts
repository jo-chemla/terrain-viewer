// The "Coverage under the cursor" list (CoverageOverlayLayer's click modal):
// the hits' source groups, dates, and the filters and orders the modal's
// toolbar offers, and the session atom of its switches and overlap minimums. Pure
// otherwise, so lib/coverage-results.test.ts runs it offline.
import { byOverlap, type OverlapStats } from "./coverage-in-view"
import { atom } from "jotai"

export interface CoverageHit {
  gsdM: number
  label: string
  detail: string
  url?: string
  /** What "Use as" puts on the map (coverageUseRequestAtom). */
  overlay?: string
  useAs?: "terrain" | "basemap" | "overlay"
  needsKey?: boolean
  stats?: OverlapStats | null
  bounds?: [number, number, number, number]
  /** A small picture for the list and the grid. */
  thumb?: string
  /** A larger picture for the preview window, when the catalog has one. */
  preview?: string
  /** The date the item depicts or was captured, UTC ms; absent when undated. */
  dateMs?: number
  /** The date is a guess (a year in the title). */
  dateApprox?: boolean
  /** The catalog or index the hit comes from, for the source filter. */
  group: { key: string; label: string }
}

export type CoverageSort = "match" | "cover" | "inView" | "date-asc" | "date-desc" | "gsd" | "name"

export const COVERAGE_SORTS: Record<CoverageSort, string> = {
  match: "Best match for the view",
  cover: "Covers most of the view",
  inView: "Most of it in the view",
  "date-asc": "Oldest first",
  "date-desc": "Newest first",
  gsd: "Finest resolution",
  name: "Name (A-Z)",
}

/** The catalogs and indexes of scanned old maps: a list made mostly of
 *  them opens oldest first. */
export const OLD_MAP_GROUPS = new Set(["allmaps", ...["cat-allmaps", "cat-rumsey", "cat-mapwarper", "cat-slub", "cat-wikimaps", "cat-usgs-topo", "cat-corona"].map((c) => `catalog:${c}`)])
const TERRAIN_GROUPS = new Set(["mapterhorn", "library", "yourTerrain", "opentopo", "tiled3d", "sources3d"])
export const isOldMapHit = (h: CoverageHit): boolean => OLD_MAP_GROUPS.has(h.group.key)
export const isTerrainHit = (h: CoverageHit): boolean => h.useAs === "terrain" || TERRAIN_GROUPS.has(h.group.key) || h.group.key.startsWith("3d:")

export type CoverageResultsKind = "oldMaps" | "terrain" | "other"
/** What a list mostly holds (more than half of it). */
export function coverageResultsKind(hits: CoverageHit[]): CoverageResultsKind {
  if (!hits.length) return "other"
  const half = hits.length / 2
  if (hits.filter(isOldMapHit).length > half) return "oldMaps"
  if (hits.filter(isTerrainHit).length > half) return "terrain"
  return "other"
}

/** Thumbnail addresses that failed to load this session (ThumbPreview adds
 *  them): such a hit counts as having no picture from then on. */
export const brokenThumbs = new Set<string>()
/** Whether a hit has a picture to show: a thumbnail that has not failed. */
export const hasPicture = (h: CoverageHit): boolean => !!h.thumb && !brokenThumbs.has(h.thumb)
/** Whether a list is mostly pictures (more than half of its hits have one):
 *  what a grid of thumbnail cards needs to be worth opening. `pending`
 *  names the hits whose picture is still on its way (the ELI layers' tiles,
 *  found after the click): counted as pictured until it lands or fails. */
export function coverageMostlyPictured(hits: CoverageHit[], pending?: (h: CoverageHit) => boolean): boolean {
  return hits.length > 0 && hits.filter((h) => hasPicture(h) || (!h.thumb && !!pending?.(h))).length > hits.length / 2
}

/** A hand pick of the modal's size and layout, kept for one kind of list:
 *  the mostly-pictured lists or the others. */
export interface CoverageLayoutPick { view?: "grid" | "list"; large?: boolean }
/** The picks this session: the size and layout per majority (`pictured`,
 *  `plain`), so a switch made on a gallery of old maps never turns the next
 *  list of terrain sources into large cards, and back; the order for all. */
export interface CoverageResultsSession { sort?: CoverageSort; pictured?: CoverageLayoutPick; plain?: CoverageLayoutPick }

/** The modal's layout and order for a list. Layout: the user's pick this
 *  session for this kind of list (the list / grid switch, Enlarge), else by
 *  the pictures alone, whatever the list holds: most hits have one
 *  (`pictured`), the large window AND the grid of cards, together;
 *  otherwise the compact dialog AND rows, together. Order: the pick this
 *  session, else old maps oldest first (undated last), terrain sources
 *  finest first, else the stored order. */
export function coverageResultsDefaults(kind: CoverageResultsKind, session: CoverageResultsSession, stored: { sort: CoverageSort }, pictured = true): { view: "grid" | "list"; sort: CoverageSort; large: boolean } {
  const pick = (pictured ? session.pictured : session.plain) ?? {}
  return {
    view: pick.view ?? (pictured ? "grid" : "list"),
    large: pick.large ?? pictured,
    sort: session.sort ?? (kind === "oldMaps" ? "date-asc" : kind === "terrain" ? "gsd" : stored.sort),
  }
}

export interface CoverageFilter {
  text: string
  /** The source groups shown (keys); empty: every source. */
  groups: string[]
  /** The single source of the former select: a group key or "all". Still
   *  read when `groups` is empty, so a filter written the old way loads. */
  group?: string
  dated: boolean
  withPicture: boolean
  usable: boolean
  /** Least share of the view the footprint must cover, 0-1; 0 is off. */
  minCover: number
  /** Least share of the footprint that must be in view, 0-1; 0 is off. Drops
   *  the country-sized maps when zoomed on a city: a map of all France is a
   *  speck of itself over Strasbourg. */
  minInView: number
}

export const NO_COVERAGE_FILTER: CoverageFilter = { text: "", groups: [], dated: false, withPicture: false, usable: false, minCover: 0, minInView: 0 }

/** The fields of the filter that stick for the session
 *  (coverageSessionFilterAtom): the three switches and the two overlap
 *  minimums. The words and the source start over on each click. */
export type CoverageSessionFilter = Pick<CoverageFilter, "dated" | "withPicture" | "usable" | "minCover" | "minInView">
/** The two overlap minimums. */
export type CoverageOverlapFilter = Pick<CoverageFilter, "minCover" | "minInView">
/** "In view ≥ 5 %" by default: a click zoomed on a city leaves out the
 *  country- and continent-wide maps, a speck of themselves in the view. */
export const COVERAGE_OVERLAP_DEFAULT: CoverageOverlapFilter = { minCover: 0, minInView: 0.05 }
export const NO_COVERAGE_OVERLAP: CoverageOverlapFilter = { minCover: 0, minInView: 0 }
/** The switches off, the overlap minimums at their defaults. */
export const COVERAGE_SESSION_DEFAULT: CoverageSessionFilter = { dated: false, withPicture: false, usable: false, ...COVERAGE_OVERLAP_DEFAULT }
/** Every session field off ("Clear filters"). */
export const NO_COVERAGE_SESSION: CoverageSessionFilter = { dated: false, withPicture: false, usable: false, ...NO_COVERAGE_OVERLAP }
/** The switches and overlap minimums picked in the coverage list, for the
 *  session: a plain atom (no URL, no storage), so they outlive closing the
 *  list and new clicks and reset on reload. */
export const coverageSessionFilterAtom = atom<CoverageSessionFilter>(COVERAGE_SESSION_DEFAULT)
/** The filter a list applies: its own words and source with the session's
 *  switches and overlap minimums, these off when the list has no overlap
 *  stats to judge by (the selects are hidden then, and every hit would go). */
export const effectiveCoverageFilter = (local: CoverageFilter, session: CoverageSessionFilter, hasStats: boolean): CoverageFilter =>
  ({ ...local, ...session, ...(!hasStats && NO_COVERAGE_OVERLAP) })

/** The steps the two overlap filters offer, as shares (0 is off): the same
 *  as the timeline's (TIMELINE_OVERLAP_STEPS, lib/timeline-pills.ts), so
 *  "In view ≥ 5 %" reads the same in the list, the Catalogs picker and
 *  Sources Coverage's controls. 1 % and 10 % were dropped on 2026-12-14. */
export const OVERLAP_STEPS = [0, 0.05, 0.25, 0.5, 0.9] as const

/** The source groups a filter keeps: its `groups`, else the former single
 *  `group` unless "all"; empty means every source. */
export function selectedCoverageGroups(f: Pick<CoverageFilter, "groups" | "group">): string[] {
  if (f.groups?.length) return f.groups
  return f.group && f.group !== "all" ? [f.group] : []
}

/** Whether a filter narrows the list at all. */
export const isCoverageFiltered = (f: CoverageFilter): boolean =>
  !!f.text || selectedCoverageGroups(f).length > 0 || f.dated || f.withPicture || f.usable || f.minCover > 0 || f.minInView > 0

/** A year written in a label ("Plan de Paris 1739", "[1820?]"), not after
 *  this year: a hit's date when its source gives none. */
export function yearInText(text: string, now = new Date().getUTCFullYear()): number | undefined {
  for (const m of text.matchAll(/(?<![\d.])(1[0-9]{3}|20[0-9]{2})(?![\d.])/g)) {
    const y = Number(m[1])
    if (y >= 1000 && y <= now) return y
  }
  return undefined
}

/** A hit's date from its feature's properties: `dateMs` (the historical
 *  catalogs' items), else a `year` (Allmaps, FLAI), else a year in the label,
 *  marked approximate. */
export function hitDate(p: Record<string, any>, label: string): { dateMs?: number; dateApprox?: boolean } {
  const ms = Number(p.dateMs)
  if (p.dateMs != null && p.dateMs !== "" && Number.isFinite(ms)) return { dateMs: ms, dateApprox: p.approximate === true || p.approximate === "true" }
  const y = Number(String(p.year ?? "").slice(0, 4))
  if (Number.isFinite(y) && y >= 1000 && y <= 2100) return { dateMs: Date.UTC(y, 0, 1) }
  const t = yearInText(label)
  return t ? { dateMs: Date.UTC(t, 0, 1), dateApprox: true } : {}
}

/** The groups present, in first-seen order (the list's own order), with counts. */
export function coverageGroups(hits: CoverageHit[]): { key: string; label: string; count: number }[] {
  const out = new Map<string, { key: string; label: string; count: number }>()
  for (const h of hits) {
    const g = out.get(h.group.key)
    if (g) g.count++
    else out.set(h.group.key, { ...h.group, count: 1 })
  }
  return [...out.values()]
}

export function filterCoverage(hits: CoverageHit[], f: CoverageFilter): CoverageHit[] {
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean)
  const groups = selectedCoverageGroups(f)
  const inGroups = groups.length ? new Set(groups) : null
  return hits.filter((h) => {
    if (inGroups && !inGroups.has(h.group.key)) return false
    if (f.dated && h.dateMs == null) return false
    if (f.withPicture && !hasPicture(h)) return false
    if (f.usable && !(h.useAs && h.overlay && !h.needsKey)) return false
    // A hit without overlap stats (no footprint polygon) cannot be judged by
    // a minimum, so it stays: with In view on by default, hiding it would
    // drop it out of the box.
    if (h.stats && f.minCover > 0 && !(h.stats.cover >= f.minCover)) return false
    if (h.stats && f.minInView > 0 && !(h.stats.inView >= f.minInView)) return false
    if (!words.length) return true
    const text = `${h.label} ${h.detail} ${h.group.label}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** Undated items go last in both date orders; ties keep the best match first. */
export function sortCoverage(hits: CoverageHit[], sort: CoverageSort): CoverageHit[] {
  const out = [...hits]
  const num = (v: number | undefined, dir: 1 | -1) => (v == null || !Number.isFinite(v) ? Infinity : dir * v)
  switch (sort) {
    case "match": return out.sort(byOverlap)
    case "cover": return out.sort((a, b) => (b.stats?.cover ?? -1) - (a.stats?.cover ?? -1) || byOverlap(a, b))
    case "inView": return out.sort((a, b) => (b.stats?.inView ?? -1) - (a.stats?.inView ?? -1) || byOverlap(a, b))
    case "date-asc": return out.sort((a, b) => num(a.dateMs, 1) - num(b.dateMs, 1) || byOverlap(a, b))
    case "date-desc": return out.sort((a, b) => num(a.dateMs, -1) - num(b.dateMs, -1) || byOverlap(a, b))
    case "gsd": return out.sort((a, b) => num(a.gsdM, 1) - num(b.gsdM, 1) || byOverlap(a, b))
    case "name": return out.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }))
  }
}
