// The historical catalogs tree, shared by the timeline's Catalogs select and
// the Sources Coverage section: imagery and old-map catalogs whose items
// covering the view become timeline ticks (lib/timeline-catalogs.ts), plus
// the coverage-only entries (Allmaps, QMS) whose maps carry no capture date
// and so draw footprints only. Root groups (open data for post-crisis
// response, community indexes, mapping agencies, old maps); the national
// archives sit under a continent, then a country (ISO alpha-3), everything
// sorted by name; the old maps and the open data rows sit right under their
// root. A group's box takes its whole group. Each row shows its tick count
// and a spinner while loading; a catalog a browser cannot query is listed,
// greyed, with why. In the timeline's picker the four root groups start
// open and everything under them folded; in the coverage section every
// group starts folded. What the user opens is kept (coverageFoldsAtom, the
// same state in both places); a source whose extent misses the view is
// dimmed. The last root, My catalogs, holds the STAC catalogs the visitor
// attached (customTimelineCatalogsAtom) and the shipped ones: an "Add a catalog" row opens
// add-timeline-catalog-dialog.tsx, and each row has a remove button. A
// search box above the tree filters it by name, description, provider
// (the STAC endpoint's host), group and country, with the Library's matcher
// (lib/library-search.ts: separators ignored, typos tolerated); while it
// holds text every group with a match is open and the others are hidden.
// In the coverage section the box is not here: that section's own search
// (one box over terrain, static basemaps and these catalogs) passes the
// matching ids down as `filter` while it holds text (`compact` hides the box
// when it is empty).
import type React from "react"
import { useMemo, useState } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, Loader2, Plus, X, BookmarkPlus, Search } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { searchLibrary } from "@/lib/library-search"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { TIMELINE_CATALOGS, CATALOG_ROOTS, CATALOG_ROOT_ORDER, COVERAGE_ONLY_ENTRIES, OLD_MAP_DATED_COUNTERPART, ISO3_NAMES, MY_CATALOGS_ROOT, catalogStatusAtom, timelineCatalogsAtom, isStacCatalogId, stacCatalogDef, stacSpecOfId, type TimelineCatalog } from "@/lib/timeline-catalogs"
import { coverageCountsAtom, coverageLoadingAtom, coverageOverlaysAtom, tickCoverageOverlaysAtom } from "@/lib/coverage-overlays"
import { TimelineOverlapFilters } from "./timeline-overlap-filters"
import { coverageFootprintsDrawnAtom, timelineWindowFilterAtom, timelineFollowViewportAtom, coverageFoldsAtom, customTimelineCatalogsAtom, timelineItemOutlinesOnAtom, timelineShowUndatedAtom } from "@/lib/settings-atoms"
import { AddTimelineCatalogDialog } from "./add-timeline-catalog-dialog"
import { aggregateItems, footprintLeafItems, formatItemCount, type LeafProgress } from "@/lib/catalog-progress"
import { Tip } from "@/components/ui/tooltip"

const SwitchRow: React.FC<{ checked: boolean; onChange: (v: boolean) => void; label: string; tip: string }> = ({ checked, onChange, label, tip }) => (
  <Tooltip>
    <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={checked} onCheckedChange={onChange} className="cursor-pointer scale-75 origin-left" />{label}</label>} />
    <TooltipContent><p>{tip}</p></TooltipContent>
  </Tooltip>
)

const covers = (c: { bbox?: [number, number, number, number] }, center?: [number, number]) =>
  !c.bbox || !center || (center[0] >= c.bbox[0] && center[0] <= c.bbox[2] && center[1] >= c.bbox[1] && center[1] <= c.bbox[3])

export type CatalogEntry = Entry
type Entry = TimelineCatalog & { coverageOnly?: boolean; /** Selected by a link, not in this browser's My catalogs: a Keep button stores it. */ unlisted?: boolean }
// Footprint-only rows first within their group (Allmaps, Rumsey, QMS).
const entriesOf = (catalogs: TimelineCatalog[]): Entry[] => [...COVERAGE_ONLY_ENTRIES.map((e) => ({ ...e, coverageOnly: true as const })), ...catalogs]
const BUILTIN_ENTRIES = entriesOf(TIMELINE_CATALOGS)
const rootOf = (c: Entry) => CATALOG_ROOTS[c.group] ?? CATALOG_ROOT_ORDER[2]
const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label)

/** A node of the tree: a root, a continent, a country; rows under it. */
interface Node { key: string; label: string; depth: number; rows: Entry[]; children: Node[] }
function buildNodes(roots: string[], bare = false, entries: Entry[] = BUILTIN_ENTRIES): Node[] {
  return roots.map((root) => {
    const cats = entries.filter((c) => rootOf(c) === root)
    const node: Node = { key: root, label: root, depth: 0, rows: [], children: [] }
    if (root === CATALOG_ROOT_ORDER[2]) {
      // continent → country (ISO alpha-3) → sources, every level sorted.
      const continents = Array.from(new Set(cats.map((c) => c.continent ?? "Europe"))).sort()
      for (const continent of continents) {
        const inContinent = cats.filter((c) => (c.continent ?? "Europe") === continent)
        const cn: Node = { key: `${root}/${continent}`, label: continent, depth: 1, rows: [], children: [] }
        const countries = Array.from(new Set(inContinent.map((c) => c.iso3 || c.region || ""))).sort((a, b) => (ISO3_NAMES[a] ?? a).localeCompare(ISO3_NAMES[b] ?? b))
        for (const iso of countries) {
          const rows = inContinent.filter((c) => (c.iso3 || c.region || "") === iso).sort(byLabel)
          if (!iso || iso === "WLD") { cn.rows.push(...rows); continue }
          cn.children.push({ key: `${cn.key}/${iso}`, label: ISO3_NAMES[iso] ? `${iso} · ${ISO3_NAMES[iso]}` : iso, depth: 2, rows, children: [] })
        }
        node.children.push(cn)
      }
    } else {
      // Rows right under the root: the footprint-only ones first, then by
      // name; the community indexes in a fixed order (the Editor Layer
      // Index, ArcGIS Online, QMS).
      const fixed = root === CATALOG_ROOT_ORDER[1] ? ["eli", "cat-agol", "qmsAll"] : null
      node.rows = cats.filter((c) => !(bare && c.coverageOnly)).sort((a, b) => fixed ? fixed.indexOf(a.id) - fixed.indexOf(b.id) : Number(!!b.coverageOnly) - Number(!!a.coverageOnly) || byLabel(a, b))
    }
    return node
  })
}
/** What the search box matches a row on. */
const hostOf = (url?: string) => { try { return url ? new URL(url).host : "" } catch { return "" } }
export const catalogSearchText = (c: Entry) => [c.label, c.short, c.note, c.group, rootOf(c), c.continent, c.region, c.iso3, c.iso3 ? ISO3_NAMES[c.iso3] : "", hostOf(c.stac?.endpoint)].filter(Boolean).join(" ")
const nodeCats = (n: Node): Entry[] => [...n.rows, ...n.children.flatMap(nodeCats)]
const nodeKeys = (n: Node): string[] => [n.key, ...n.children.flatMap(nodeKeys)]
/** Every foldable key of the tree, for the picker's expand/fold all; down
 *  to `maxDepth` (0 the roots, 1 the continents) when given. */
export const catalogTreeKeys = (roots: string[] = CATALOG_ROOT_ORDER, maxDepth = Infinity): string[] => {
  const walk = (n: Node): string[] => (n.depth > maxDepth ? [] : [n.key, ...n.children.flatMap(walk)])
  return buildNodes(roots).flatMap(walk).map((k) => `cat:${k}`)
}

/** Every row the tree lists under `roots`: the built-in and saved catalogs,
 *  the footprint-only entries, and a STAC catalog a link selected that this
 *  browser never saved (listed from its id, with a Keep button). Shared with
 *  the coverage section, whose search runs over these rows and its own. */
export function useCatalogEntries(selected: string[], roots: string[] = CATALOG_ROOT_ORDER): Entry[] {
  const catalogs = useAtomValue(timelineCatalogsAtom)
  const unlisted = selected.filter((id) => isStacCatalogId(id) && !catalogs.some((c) => c.id === id)).map((id) => stacCatalogDef(id)).filter((c): c is TimelineCatalog => !!c)
  const unlistedKey = unlisted.map((c) => c.id).join(",")
  return useMemo(() => [...entriesOf(catalogs), ...unlisted.map((c) => ({ ...c, unlisted: true }))].filter((c) => roots.includes(rootOf(c))), [catalogs, unlistedKey, roots.join("|")]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** A switched-on row's items, for the item count of the headers above it
 *  (lib/catalog-progress.ts): a catalog loading reports the records read
 *  over the records expected, or its ticks so far when it has no total; a
 *  catalog done its tick count; a footprint-only row (Allmaps, Rumsey, QMS)
 *  its footprints once fetched. Off, disabled or in error: nothing. */
export function catalogLeafProgress(c: Entry, on: boolean, status: { loading: Record<string, boolean>; counts: Record<string, number>; errors: Record<string, string>; progress?: Record<string, { done: number; total?: number }> }, coverageLoading: Record<string, boolean>, coverageCounts: Record<string, number> = {}): LeafProgress | null {
  if (!on || c.disabled) return null
  if (c.coverageOnly) return footprintLeafItems(true, !!coverageLoading[c.id], coverageCounts[c.id])
  if (status.loading[c.id]) {
    const p = status.progress?.[c.id]
    return p?.total ? { loading: true, done: p.done, total: p.total } : { loading: true, done: status.counts[c.id] ?? 0 }
  }
  return status.errors[c.id] ? null : { loading: false, done: status.counts[c.id] ?? 0 }
}
/** The item count on the right of a group or section header: "87" items
 *  under it, "17/87" read over expected while some row still loads, with its
 *  tooltip; nothing when no row under it is on. */
export const ItemCountBadge: React.FC<{ leaves: (LeafProgress | null)[] }> = ({ leaves }) => {
  const c = aggregateItems(leaves)
  if (!c) return null
  return (
    <Tip content={c.loading
      ? `Items read so far over items expected, summed over the sources on below: ${c.done} of ${c.total}${c.open ? " at least (some do not know their total yet)" : ""}`
      : `${c.total} item${c.total === 1 ? "" : "s"} (records, footprints, maps) in the sources on below`}>
      <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">{formatItemCount(c)}</span>
    </Tip>
  )
}

export const HistoricalCatalogTree: React.FC<{
  /** The timeline catalogs on (state.timelineCatalogs). */
  selected: string[]
  onChange: (ids: string[]) => void
  /** The view centre [lng, lat], to tell which regional sources cover it. */
  center?: [number, number]
  /** In the coverage section: no explanation, no switches and no search box
   *  (they sit above the whole section there). */
  compact?: boolean
  /** Which root groups to show (all by default). */
  roots?: string[]
  /** Rows without the root header: the Community indexes rows inside the
   *  static basemaps' group of the same name. */
  bare?: boolean
  /** A search run outside (the coverage section's): its text, and the ids
   *  of the rows it kept. Replaces the tree's own search box. */
  filter?: { query: string; ids: ReadonlySet<string> }
  className?: string
}> = ({ selected, onChange, center, compact = false, roots = CATALOG_ROOT_ORDER, bare = false, filter, className }) => {
  const catalogStatus = useAtomValue(catalogStatusAtom)
  const { loading, counts, errors, progress = {} } = catalogStatus
  // The footprint-only rows (Allmaps, Rumsey, QMS) load through the coverage layer.
  const coverageLoading = useAtomValue(coverageLoadingAtom)
  const coverageCounts = useAtomValue(coverageCountsAtom)
  const entries = useCatalogEntries(selected)
  const setCustomCatalogs = useSetAtom(customTimelineCatalogsAtom)
  const [addOpen, setAddOpen] = useState(false)
  const removeCustom = (id: string) => {
    setCustomCatalogs((prev) => prev.filter((c) => c.id !== id))
    if (selected.includes(id)) onChange(selected.filter((s) => s !== id))
  }
  const keepCustom = (c: TimelineCatalog) => {
    const spec = stacSpecOfId(c.id)
    if (!spec) return
    setCustomCatalogs((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, { id: c.id, label: c.label, short: c.short, endpoint: spec.endpoint, kind: spec.kind, collection: spec.collection, color: c.color }]))
  }
  const coverage = useAtomValue(coverageOverlaysAtom)
  // A footprint-only catalog ticked on also turns the coverage master on.
  const setCoverage = useSetAtom(tickCoverageOverlaysAtom)
  const [footprints, setFootprints] = useAtom(coverageFootprintsDrawnAtom)
  const [itemOutlines, setItemOutlines] = useAtom(timelineItemOutlinesOnAtom)
  const [windowFilter, setWindowFilter] = useAtom(timelineWindowFilterAtom)
  const [showUndated, setShowUndated] = useAtom(timelineShowUndatedAtom)
  const [follow, setFollow] = useAtom(timelineFollowViewportAtom)
  const [folds, setFolds] = useAtom(coverageFoldsAtom)
  const isOn = (c: Entry) => (c.coverageOnly ? coverage.includes(c.id) : selected.includes(c.id))
  const setMany = (cats: Entry[], on: boolean) => {
    // An old-maps footprint row switched on (alone, or by its group or a
    // section) brings its dated catalog along: the maps get their dates on
    // the timeline, which any of these rows keeps shown (historicalTimelineGroupOn).
    // Switching the footprints off leaves the dates as they are.
    const counterparts = on ? cats.filter((c) => c.coverageOnly && OLD_MAP_DATED_COUNTERPART[c.id]).map((c) => OLD_MAP_DATED_COUNTERPART[c.id]) : []
    const ticks = [...cats.filter((c) => !c.coverageOnly).map((c) => c.id), ...counterparts]
    const covs = cats.filter((c) => c.coverageOnly).map((c) => c.id)
    if (ticks.length) { const next = new Set(selected); for (const id of ticks) on ? next.add(id) : next.delete(id); onChange([...next]) }
    if (covs.length) setCoverage((prev) => { const next = new Set(prev); for (const id of covs) on ? next.add(id) : next.delete(id); return [...next] })
  }
  const [query, setQuery] = useState("")
  const q = filter ? filter.query.trim() : query.trim()
  const shown = useMemo(() => (filter ? entries.filter((c) => filter.ids.has(c.id)) : q ? searchLibrary(entries, catalogSearchText, q) : entries), [entries, q, filter])
  // While searching: only the groups holding a match, all of them open.
  const prune = (ns: Node[]): Node[] => ns.flatMap((n) => {
    const children = prune(n.children)
    return n.rows.length || children.length ? [{ ...n, children }] : []
  })
  const nodes = q ? prune(buildNodes(roots, bare, shown)) : buildNodes(roots, bare, entries)
  const allNodes = (ns: Node[]): Node[] => ns.flatMap((n) => [n, ...allNodes(n.children)])
  const isOpen = (n: Node) => (q ? true : folds[`cat:${n.key}`] ?? (n.depth === 0 && !compact))
  const keys = nodes.flatMap(nodeKeys)
  const allOpen = allNodes(nodes).every(isOpen)
  const foldAll = (fold: boolean) => setFolds((prev) => ({ ...prev, ...Object.fromEntries(keys.map((k) => [`cat:${k}`, !fold])) }))
  const toggleFold = (key: string, openNow: boolean) => setFolds((prev) => ({ ...prev, [`cat:${key}`]: !openNow }))

  // A row is loading while its catalog reads (or its footprints are fetched);
  // a group shows the spinner while any row under it, at any depth, does.
  const rowLoading = (c: Entry) => isOn(c) && (c.coverageOnly ? !!coverageLoading[c.id] : !!loading[c.id])
  const loadingHere = (cats: Entry[]) => cats.some(rowLoading)
  const groupHeader = (key: string, label: string, cats: Entry[], openNow: boolean, depth: number) => {
    const usable = cats.filter((c) => !c.disabled)
    const on = usable.filter(isOn).length
    const regional = cats.every((c) => c.bbox)
    const here = regional ? cats.filter((c) => covers(c, center)).length : 0
    return (
      <div className="flex items-center gap-1.5 py-0.5 min-w-0">
        <button type="button" className="cursor-pointer text-muted-foreground hover:text-foreground p-0.5 shrink-0" aria-label={openNow ? "Collapse" : "Expand"} onClick={() => toggleFold(key, openNow)}>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${openNow ? "" : "-rotate-90"}`} />
        </button>
        <Checkbox id={`tlcat-g-${key}`} checked={on === usable.length && usable.length > 0} indeterminate={on > 0 && on < usable.length} disabled={!usable.length}
          onCheckedChange={(v) => setMany(usable, v === true)} className="cursor-pointer" />
        {loadingHere(cats) && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground shrink-0" />}
        <Label htmlFor={`tlcat-g-${key}`} title={label} className={cn("cursor-pointer block truncate flex-1 min-w-0 tracking-wide text-muted-foreground", depth === 0 ? "uppercase text-[11px] font-semibold text-foreground/80" : depth === 1 ? "uppercase text-[10px]" : "text-[10px]")}>{label}</Label>
        <ItemCountBadge leaves={cats.map((c) => catalogLeafProgress(c, isOn(c), catalogStatus, coverageLoading, coverageCounts))} />
        {regional && here > 0 && <Tip content="Sources covering the view centre"><span className="text-[10px] text-muted-foreground tabular-nums shrink-0">{here} here</span></Tip>}
      </div>
    )
  }
  const row = (c: Entry) => {
    const away = !covers(c, center)
    const on = isOn(c)
    return (
      // A regional catalog away from the view centre (CORONA over Europe, or
      // seen from a world zoom) is not disabled: it can be switched on
      // anywhere, at any zoom, and lists its items once the view reaches
      // them. Only its name is dimmed, with a "not here" hint; the box keeps
      // full contrast so it does not read as greyed out. A catalog a browser
      // cannot query (c.disabled) is the only one that cannot be ticked.
      <div key={c.id} className={cn("flex items-center gap-1.5 min-w-0", c.disabled && "opacity-50")}>
        <Checkbox id={`tlcat-${c.id}`} checked={on} disabled={!!c.disabled} onCheckedChange={(v) => setMany([c], v === true)} className="cursor-pointer" />
        <span className={cn("h-2.5 w-2.5 rounded-full shrink-0", away && !c.disabled && "opacity-50")} style={{ background: c.color }} />
        <Tooltip>
          <TooltipTrigger render={<Label htmlFor={`tlcat-${c.id}`} className={cn("text-xs cursor-pointer block truncate flex-1 min-w-0", away && !c.disabled && "text-muted-foreground")}>{c.label}</Label>} />
          <TooltipContent className="max-w-80"><p>{c.disabled ?? c.note}{away && !c.disabled ? " Nothing at the view centre: it can be switched on anyway, and lists its items once the view reaches its area." : ""}</p></TooltipContent>
        </Tooltip>
        {away && !c.disabled && !on && <span className="text-[10px] text-muted-foreground shrink-0">not here</span>}
        {c.coverageOnly && <span className="text-[10px] text-muted-foreground shrink-0">footprints</span>}
        {c.coverageOnly && rowLoading(c) && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground shrink-0" />}
        {on && !c.coverageOnly && (loading[c.id]
          ? <span className="inline-flex items-center gap-1 shrink-0">
              {/* How far a catalog reading one record per item is (maps dated, services read). */}
              {progress[c.id]?.total ? <Tip content={`${counts[c.id] ?? 0} ticks so far; ${progress[c.id].done} of ${progress[c.id].total} records read`}><span className="text-[10px] text-muted-foreground tabular-nums">{progress[c.id].done}/{progress[c.id].total}</span></Tip> : counts[c.id] ? <span className="text-[10px] text-muted-foreground tabular-nums">{counts[c.id]}</span> : null}
              <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
            </span>
          : errors[c.id]
          ? <Tip content={errors[c.id]}><span className="text-[10px] text-destructive shrink-0">error</span></Tip>
          : <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">{counts[c.id] ?? 0}</span>)}
        {c.unlisted && (
          <Tip content="From the link you opened: keep it in My STAC catalogs"><button type="button" className="cursor-pointer shrink-0 text-muted-foreground hover:text-foreground p-0.5" aria-label={`Keep ${c.label} in My STAC catalogs`} onClick={() => keepCustom(c)}>
            <BookmarkPlus className="h-3 w-3" />
          </button></Tip>
        )}
        {c.custom && (
          <Tip content={c.unlisted ? "Drop it from the timeline" : "Remove from My STAC catalogs"}><button type="button" className="cursor-pointer shrink-0 text-muted-foreground hover:text-destructive p-0.5" aria-label={`Remove ${c.label} from My STAC catalogs`} onClick={() => removeCustom(c.id)}>
            <X className="h-3 w-3" />
          </button></Tip>
        )}
      </div>
    )
  }
  // The My catalogs root ends with the row that adds one.
  const addRow = (
    <button type="button" className="cursor-pointer flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground py-0.5" onClick={() => setAddOpen(true)}>
      <Plus className="h-3.5 w-3.5" /> Add a catalog…
    </button>
  )
  const renderNode = (n: Node, withHeader: boolean): React.ReactNode => {
    const open = !withHeader || isOpen(n)
    return (
      <div key={n.key} className={n.depth ? "pl-[21px] min-w-0" : "min-w-0"}>
        {withHeader && groupHeader(n.key, n.label, nodeCats(n), open, n.depth)}
        {open && (n.rows.length > 0 || n.key === MY_CATALOGS_ROOT) && (
          <div className={withHeader ? "pl-[42px] space-y-0.5 min-w-0" : "space-y-0.5 min-w-0"}>
            {n.rows.map(row)}
            {n.key === MY_CATALOGS_ROOT && !q && (n.rows.length ? addRow : <div className="space-y-0.5"><p className="text-[11px] text-muted-foreground">Your own STAC catalogs (an API or a static catalog.json), one tick per item in view.</p>{addRow}</div>)}
          </div>
        )}
        {open && n.children.map((c) => renderNode(c, true))}
      </div>
    )
  }
  return (
    <div className={cn("space-y-1 min-w-0", className)}>
      {!compact && (
        // The description on its own full-width line with the fold button,
        // the switches and filters wrapping below it: side by side, the
        // description was squeezed into a column one word wide (2026-12-14).
        <div className="space-y-1.5 px-0.5 pb-1 min-w-0">
          <div className="flex items-start gap-2 min-w-0">
            <p className="text-[11px] text-muted-foreground flex-1 min-w-0 break-words">Items covering the view become ticks; picking one makes it the view's basemap. Refreshed as you move. Dimmed sources have nothing here.</p>
            <Tooltip>
              <TooltipTrigger render={
                <button type="button" className="cursor-pointer shrink-0 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-accent-foreground inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-default" disabled={!!q} onClick={() => foldAll(allOpen)}>
                  {allOpen ? <ChevronsDownUp className="h-3 w-3" /> : <ChevronsUpDown className="h-3 w-3" />}{allOpen ? "Fold all" : "Expand all"}
                </button>
              } />
              <TooltipContent><p>{allOpen ? "Fold every group" : "Expand every group"}</p></TooltipContent>
            </Tooltip>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] min-w-0">
            <SwitchRow checked={follow} onChange={setFollow} label="Follow the view" tip="Off: the catalogs are not asked again as the map moves, so the ticks stay as they are; on again asks them for the current view" />
            <SwitchRow checked={windowFilter} onChange={setWindowFilter} label="Within the timeline window" tip="Only items dated within the timeline's current window (STAC searches pass it to the server); the catalogs are asked again when this changes" />
            {windowFilter && <SwitchRow checked={showUndated} onChange={setShowUndated} label="Unknown dates too" tip="With the window filter on, also the items with no known date (a map with no year): their footprints and list rows. Off: only items dated within the window" />}
            <TimelineOverlapFilters className="w-full" />
            <SwitchRow checked={footprints} onChange={setFootprints} label="Footprints on the map" tip="Every footprint drawn on the map: each item the catalogs found, in its catalog's colour, and the coverage sources'. Off: nothing drawn or clickable on the map, the lists and ticks kept" />
            <SwitchRow checked={itemOutlines} onChange={setItemOutlines} label="Outline the timeline's items" tip="The items in the timeline's window outlined on the map; the one under the pointer on the timeline is drawn bolder" />
          </div>
        </div>
      )}
      {!bare && !compact && !filter && (
        // The size of the dialog's own text (text-xs, 28px high), not the
        // Input's default 14px/36px; md:text-xs too, or the Input's
        // md:text-sm wins on a wide screen.
        <div className="relative min-w-0 px-0.5 pb-1">
          <Search className="absolute left-2.5 top-[calc(50%-2px)] -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
          <Input type="search" placeholder="Filter catalogs…" aria-label="Filter catalogs" value={query} onChange={(e) => setQuery(e.target.value)}
            className="h-7 pl-7 text-xs md:text-xs cursor-text" />
        </div>
      )}
      {q && !filter && nodes.length === 0 && <p className="px-0.5 text-xs text-muted-foreground break-words">No catalog matches “{q}”.</p>}
      {nodes.map((n, i) => (
        <div key={n.key} className={i && !bare ? (compact ? "pt-1 border-t border-dashed mt-1" : "pt-1.5 border-t mt-1") : undefined}>{renderNode(n, !bare)}</div>
      ))}
      {addOpen && (
        <AddTimelineCatalogDialog open={addOpen} onOpenChange={setAddOpen} onAdd={(entry) => {
          setCustomCatalogs((prev) => (prev.some((c) => c.id === entry.id) ? prev : [...prev, entry]))
          if (!selected.includes(entry.id)) onChange([...selected, entry.id])
        }} />
      )}
    </div>
  )
}
