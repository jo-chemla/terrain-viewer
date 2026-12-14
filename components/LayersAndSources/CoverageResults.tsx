import type React from "react"
import { useEffect, useMemo, useRef, useState } from "react"
import { CalendarDays, Check, ChevronRight, Minus, Image as ImageIcon, ImageOff, LayoutGrid, List, Maximize2, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger } from "@/components/ui/combobox"
import { Tip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { useAtom } from "jotai"
import { COVERAGE_SORTS, NO_COVERAGE_FILTER, NO_COVERAGE_SESSION, OVERLAP_STEPS, coverageSessionFilterAtom, effectiveCoverageFilter, coverageGroups, filterCoverage, selectedCoverageGroups, hasPicture, isCoverageFiltered, sortCoverage, type CoverageFilter, type CoverageHit, type CoverageSort } from "@/lib/coverage-results"
import type { useCoverageResultsLayout } from "./use-coverage-results-layout"
import { ImagePreviewDialog, ThumbPreview } from "./ThumbPreview"
import { coverageSourceTree, toggleTreeGroup, treeCheckState, visibleTreeRows, type CoverageTreeNode } from "@/lib/coverage-source-tree"

/** Rows drawn at first; "Show more" adds as many (a city point can sit under
 *  hundreds of Allmaps maps and dozens of QMS services). */
const PAGE = 150

/**
 * The body of the map's "Coverage under the cursor" modal
 * (CoverageOverlayLayer): a toolbar (words, source, dated / with a picture /
 * usable switches, order, list or grid) over the hits, as rows or thumbnail
 * cards. A thumbnail opens the large preview, whose arrows walk the list as
 * filtered and ordered here, skipping the hits without a picture.
 */
export function CoverageResults({ hits, listKey, layout, onZoom, onUse, onCountChange }: {
  hits: CoverageHit[]
  /** Changes with each click: filters, paging and the preview start over.
   *  The hits alone may change under the same click (thumbnails fetched
   *  late, the ELI layers'), which keeps them. */
  listKey?: unknown
  /** Size, view and order (useCoverageResultsLayout): large is the modal's
   *  large size, more grid columns and a taller list. */
  layout: ReturnType<typeof useCoverageResultsLayout>
  onZoom: (h: CoverageHit) => void
  onUse: (h: CoverageHit) => void
  onCountChange?: (shown: number) => void
}) {
  const { view, setView, sort, setSort, large } = layout
  // The words and source: this click's. The switches and overlap minimums:
  // the session's (coverageSessionFilterAtom, "In view ≥ 5 %" at first).
  const [localFilter, setLocalFilter] = useState<CoverageFilter>(NO_COVERAGE_FILTER)
  const [session, setSession] = useAtom(coverageSessionFilterAtom)
  const hasStats = useMemo(() => hits.some((h) => h.stats), [hits])
  const filter = useMemo(() => effectiveCoverageFilter(localFilter, session, hasStats), [localFilter, session, hasStats])
  const [limit, setLimit] = useState(PAGE)
  // The words typed in the sources combobox (it filters its own tree).
  const [sourceQuery, setSourceQuery] = useState("")
  // The hit shown, not its index: the list may gain pictures under it.
  const [previewHit, setPreviewHit] = useState<CoverageHit | null>(null)
  // A new click is a new list: the words, source and paging start over, the
  // switches, overlap minimums, order and view kept.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setLocalFilter(NO_COVERAGE_FILTER); setLimit(PAGE); setPreviewHit(null); setSourceQuery("") }, [listKey ?? hits])
  const groups = useMemo(() => coverageGroups(hits), [hits])
  const counts = useMemo(() => ({
    dated: hits.filter((h) => h.dateMs != null).length,
    picture: hits.filter(hasPicture).length,
    usable: hits.filter((h) => h.useAs && h.overlay && !h.needsKey).length,
  }), [hits])
  const shown = useMemo(() => sortCoverage(filterCoverage(hits, filter), sort), [hits, filter, sort])
  useEffect(() => { onCountChange?.(shown.length) }, [shown.length, onCountChange])
  // The preview walks the shown hits that have a picture, in their order.
  const pictures = useMemo(() => shown.filter((h) => h.thumb), [shown])
  const previewAt = previewHit ? pictures.indexOf(previewHit) : null
  const openerRef = useRef<HTMLElement | null>(null)
  const openPreview = (h: CoverageHit, opener: HTMLElement) => { if (pictures.includes(h)) { openerRef.current = opener; setPreviewHit(h) } }
  const set = (patch: Partial<CoverageFilter>) => {
    // The words and source to this list, the switches and minimums to the session.
    const { text, group, groups, ...sessionPatch } = patch
    if (Object.keys(sessionPatch).length) setSession((s) => ({ ...s, ...sessionPatch }))
    // A single source written the old way becomes the list of one.
    const nextGroups = groups ?? (group !== undefined ? selectedCoverageGroups({ groups: [], group }) : undefined)
    if (text !== undefined || nextGroups !== undefined) setLocalFilter((f) => ({ ...f, ...(text !== undefined && { text }), ...(nextGroups !== undefined && { groups: nextGroups, group: undefined }) }))
    setLimit(PAGE)
  }
  const filtered = isCoverageFiltered(filter)
  const sortItems = useMemo(() => {
    // Orders the list cannot tell apart are left out (no dates, no stats).
    return Object.fromEntries(Object.entries(COVERAGE_SORTS).filter(([k]) =>
      (k.startsWith("date") ? counts.dated > 0 : k === "match" || k === "cover" || k === "inView" ? hasStats : true) || k === sort)) as Record<string, string>
  }, [hasStats, counts.dated, sort])
  // The sources the list is narrowed to (several at once; none: all), as a
  // tree mirroring Sources Coverage (lib/coverage-source-tree.ts): Terrain,
  // Basemaps · Static, Basemaps · Historical and its sub-groups. Every row is
  // a combobox item; the value holds the leaves only. A group row's box is
  // tri-state and a press on it takes all its leaves on or off; its chevron
  // folds it. The search shows the matching leaves under their group rows.
  // A source picked earlier that this list no longer holds is dropped from
  // the value shown, not from the filter.
  type TreeItem = { value: string; label: string; depth: number; node: CoverageTreeNode }
  const tree = useMemo(() => coverageSourceTree(groups), [groups])
  const treeItems = useMemo(() => {
    const out = new Map<string, TreeItem>()
    const walk = (n: CoverageTreeNode, depth: number) => {
      const value = n.kind === "leaf" ? n.key : `group:${n.id}`
      out.set(value, { value, label: `${n.label} (${n.count})`, depth, node: n })
      if (n.kind === "group") n.children.forEach((c) => walk(c, depth + 1))
    }
    tree.forEach((g) => walk(g, 0))
    return out
  }, [tree])
  const allTreeItems = useMemo(() => [...treeItems.values()], [treeItems])
  const leafItems = useMemo(() => allTreeItems.filter((i) => i.node.kind === "leaf"), [allTreeItems])
  // Folds: the three sections open, every group under them folded.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const isOpen = (id: string) => (id.includes("/") ? unfolded.has(id) : !folded.has(id))
  const toggleFold = (id: string) => {
    const open = isOpen(id)
    if (id.includes("/")) setUnfolded((s) => { const n = new Set(s); if (open) n.delete(id); else n.add(id); return n })
    else setFolded((s) => { const n = new Set(s); if (open) n.add(id); else n.delete(id); return n })
  }
  const shownTreeItems = visibleTreeRows(tree, isOpen, sourceQuery).map((r) => treeItems.get(r.node.kind === "leaf" ? r.node.key : `group:${r.node.id}`)!)
  const highlightedRef = useRef<TreeItem | undefined>(undefined)
  const pickedGroups = selectedCoverageGroups(filter)
  const pickedSet = new Set(pickedGroups)
  const pickedItems = leafItems.filter((g) => pickedSet.has(g.value))
  const onTreeValueChange = (next: TreeItem[]) => {
    // A group row pressed (mouse or Enter) arrives as an added item.
    const group = next.find((i) => i.node.kind === "group")
    if (group) set({ groups: toggleTreeGroup(group.node, pickedGroups) })
    else set({ groups: next.map((i) => i.value) })
  }
  const groupsLabel = pickedItems.length === 0 ? `All sources (${hits.length})` : pickedItems.length === 1 ? pickedItems[0].label : `${pickedItems.length} sources`
  const groupsTitle = pickedItems.length > 1 ? pickedItems.map((g) => g.label).join(", ") : groupsLabel
  const toggle = (key: "dated" | "withPicture" | "usable", Icon: React.ElementType, label: string, tip: string, n: number) => (
    <Tip content={`${tip} (${n} of ${hits.length})`}>
      <button type="button" aria-pressed={filter[key]} disabled={!n && !filter[key]} onClick={() => set({ [key]: !filter[key] })}
        className={cn("inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs transition-colors disabled:cursor-default disabled:opacity-40",
          filter[key] ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground")}>
        <Icon className="h-3 w-3" />{label}
      </button>
    </Tip>
  )
  // The two overlap minimums: a small select each, "any" then 5 to 90 %.
  const overlapSelect = (key: "minCover" | "minInView", short: string, tip: string) => {
    const items = Object.fromEntries(OVERLAP_STEPS.map((v) => [String(v), v ? `${short} ≥ ${Math.round(v * 100)}%` : `${short}: any`]))
    return (
      <Tip content={tip}>
        <div className="flex min-w-0 flex-[0_1_8.5rem]">
          <Select value={String(filter[key])} onValueChange={(v) => set({ [key]: Number(v) })} items={items}>
            <SelectTrigger size="sm" aria-label={tip} className={cn("h-7 w-full cursor-pointer text-xs", filter[key] > 0 && "border-foreground")}><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(items).map(([k, label]) => <SelectItem key={k} value={k} className="text-xs">{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </Tip>
    )
  }
  const page = shown.slice(0, limit)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {/* Toolbar: wraps on narrow widths; every select sits in a min-w-0 cell. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <div className="relative min-w-[10rem] flex-[2_1_12rem]">
          <Input value={filter.text} onChange={(e) => set({ text: e.target.value })} placeholder="Filter by name, collection, type, year…" aria-label="Filter the list by words" className="h-7 pr-7 text-xs" />
          {filter.text && (
            <button type="button" aria-label="Clear the words" onClick={() => set({ text: "" })} className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground">
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        {groups.length > 1 && (
          <div className="flex min-w-0 flex-[1_1_9rem]">
            {/* Several sources at once, with a search: a pick keeps the
                popup open and the typed words (Base UI cancels the clear). */}
            <Combobox multiple items={allTreeItems} filteredItems={shownTreeItems} value={pickedItems}
              onValueChange={(v) => onTreeValueChange(v as TreeItem[])}
              inputValue={sourceQuery}
              onInputValueChange={(v, details) => { if (details.isItemPress) details.cancel(); else setSourceQuery(v) }}
              onItemHighlighted={(v) => { highlightedRef.current = v as TreeItem | undefined }}
              itemToStringLabel={(g) => (g as TreeItem).label} isItemEqualToValue={(a, b) => (a as TreeItem).value === (b as TreeItem).value}>
              <ComboboxTrigger size="sm" aria-label="Sources" title={groupsTitle} className={cn("h-7 w-full px-2 text-xs", pickedItems.length > 0 && "border-foreground")}>{groupsLabel}</ComboboxTrigger>
              <ComboboxContent aria-label="Sources">
                {/* Right and Left open and fold the highlighted group row. */}
                <ComboboxInput placeholder="Search the sources…" aria-label="Search the sources" className="h-7 text-xs"
                  onKeyDown={(e) => {
                    const h = highlightedRef.current
                    if (sourceQuery || !h || h.node.kind !== "group" || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return
                    if ((e.key === "ArrowRight") !== isOpen(h.node.id)) toggleFold(h.node.id)
                    e.preventDefault()
                  }} />
                {/* Always there, so a tick never shifts the rows under the
                    pointer: with nothing picked it is the current state
                    (checked, inert), else the way back to every source. */}
                <button type="button" disabled={pickedItems.length === 0} aria-pressed={pickedItems.length === 0}
                  className="mx-1 mt-1 flex cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                  onClick={() => set({ groups: [] })}>
                  <span className="min-w-0 flex-1 truncate">All sources ({hits.length})</span>
                  <Check aria-hidden className={cn("size-3.5 shrink-0", pickedItems.length > 0 && "invisible")} />
                </button>
                <ComboboxEmpty className="text-xs">No source matches.</ComboboxEmpty>
                <ComboboxList>
                  {(g: TreeItem) => {
                    const n = g.node
                    const check = n.kind === "group" ? treeCheckState(n, pickedSet) : pickedSet.has(n.key) ? "on" : "off"
                    const open = n.kind === "group" && (!!sourceQuery || isOpen(n.id))
                    return (
                      <ComboboxItem key={g.value} value={g} indicator={false} title={g.label}
                        aria-label={n.kind === "group" ? `${g.label}: ${check === "on" ? "all picked" : check === "some" ? "some picked" : "none picked"}` : undefined}
                        className={cn("gap-1.5 py-1 text-xs", n.kind === "group" && "font-medium")} style={{ paddingLeft: `${0.25 + g.depth * 0.75}rem` }}>
                        {n.kind === "group" ? (
                          <button type="button" tabIndex={-1} aria-label={open ? `Fold ${n.label}` : `Open ${n.label}`} disabled={!!sourceQuery}
                            className="-my-1 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm bg-transparent text-muted-foreground hover:bg-transparent hover:text-foreground disabled:cursor-default disabled:opacity-40"
                            onClick={(e) => { e.stopPropagation(); e.preventDefault(); if (!sourceQuery) toggleFold(n.id) }}>
                            <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
                          </button>
                        ) : <span className="size-5 shrink-0" aria-hidden />}
                        <span aria-hidden className={cn("flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border", check === "off" ? "border-input" : "border-primary bg-primary text-primary-foreground")}>
                          {check === "on" && <Check className="size-3" />}
                          {check === "some" && <Minus className="size-3" />}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{g.label}</span>
                      </ComboboxItem>
                    )
                  }}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
        )}
        <div className="flex min-w-0 flex-[1_1_9rem]">
          <Select value={sort} onValueChange={(v) => setSort(v as CoverageSort)} items={sortItems}>
            <SelectTrigger size="sm" aria-label="Order" className="h-7 w-full cursor-pointer text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(sortItems).map(([k, label]) => <SelectItem key={k} value={k} className="text-xs">{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {toggle("dated", CalendarDays, "Dated", "Only the items with a date", counts.dated)}
        {toggle("withPicture", ImageIcon, "With picture", "Only the items with a preview picture", counts.picture)}
        {toggle("usable", Plus, "Usable", "Only what can be put on the map from here", counts.usable)}
        {hasStats && overlapSelect("minCover", "Covers view", "Only the items covering at least this share of the view")}
        {hasStats && overlapSelect("minInView", "In view", "Only the items with at least this share of their footprint in the view: drops country-wide maps when zoomed on a city")}
        {filtered && (
          <button type="button" onClick={() => { setLocalFilter(NO_COVERAGE_FILTER); setSession(NO_COVERAGE_SESSION); setLimit(PAGE) }} className="cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Clear filters</button>
        )}
        <div className="ml-auto inline-flex h-7 shrink-0 overflow-hidden rounded-md border" role="radiogroup" aria-label="Layout">
          {([["list", List, "List: rows, a small thumbnail beside each name"], ["grid", LayoutGrid, "Grid: thumbnail cards"]] as const).map(([v, Icon, tip]) => (
            <Tip key={v} content={tip} delay={0}>
              <button type="button" role="radio" aria-checked={view === v} aria-label={tip} onClick={() => setView(v)}
                className={cn("cursor-pointer px-2 transition-colors", view === v ? "bg-foreground text-background" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground")}>
                <Icon className="h-3.5 w-3.5" />
              </button>
            </Tip>
          ))}
        </div>
      </div>
      <div className={cn("min-h-0 overflow-y-auto pr-1", large ? "flex-1" : "max-h-[min(24rem,55vh)]")}>
        {shown.length === 0 && <p className="py-2 text-xs text-muted-foreground">Nothing matches.</p>}
        {view === "list" ? (
          <ul className="space-y-2 text-sm">
            {page.map((h, i) => <ResultRow key={`${h.label}|${h.detail}|${i}`} h={h} onPreview={openPreview} onZoom={onZoom} onUse={onUse} />)}
          </ul>
        ) : (
          <ul className={cn("grid gap-2", large ? "grid-cols-2 sm:grid-cols-4 lg:grid-cols-5" : "grid-cols-2 sm:grid-cols-3")}>
            {page.map((h, i) => <ResultCard key={`${h.label}|${h.detail}|${i}`} h={h} onPreview={openPreview} onZoom={onZoom} onUse={onUse} />)}
          </ul>
        )}
        {shown.length > limit && (
          <Button variant="ghost" size="sm" className="mt-2 w-full cursor-pointer text-xs" onClick={() => setLimit((l) => l + PAGE)}>
            Show {Math.min(PAGE, shown.length - limit)} more ({shown.length - limit} left)
          </Button>
        )}
      </div>
      <ImagePreviewDialog
        items={pictures.map((h) => ({ thumb: h.thumb!, preview: h.preview, title: h.label, detail: h.detail, url: h.url,
          // The row's own Use: puts the item on the map and closes the
          // preview and the list (onUse closes the list, the preview in it).
          action: h.overlay && h.useAs ? { label: `Load as ${h.useAs}`, disabled: h.needsKey, tip: tipForUse(h), onClick: () => { setPreviewHit(null); onUse(h) } } : undefined }))}
        index={previewAt}
        onIndexChange={(i) => setPreviewHit(pictures[i] ?? null)}
        onClose={() => setPreviewHit(null)}
        returnFocus={openerRef.current}
      />
    </div>
  )
}

type ItemProps = { h: CoverageHit; onPreview: (h: CoverageHit, opener: HTMLElement) => void; onZoom: (h: CoverageHit) => void; onUse: (h: CoverageHit) => void }

function Title({ h, className }: { h: CoverageHit; className?: string }) {
  return (
    <div className={cn("font-medium", className)} title={h.label}>
      {h.url ? <a href={h.url} target="_blank" rel="noopener noreferrer" className="underline">{h.label}</a> : h.label}
    </div>
  )
}

const tipForUse = (h: CoverageHit) => h.needsKey ? "This layer needs an API key; add it from the Editor Layer Index search instead" : h.useAs === "overlay" ? "Add this overlay on top of the basemap" : `Select this ${h.useAs} for view A`

function Actions({ h, onZoom, onUse, compact }: Omit<ItemProps, "onPreview"> & { compact?: boolean }) {
  return (
    <>
      {h.bounds && (
        <Tip content="Zoom to its extent">
          <Button size="icon" variant="ghost" aria-label="Zoom to its extent" className="h-7 w-7 shrink-0 cursor-pointer" onClick={() => onZoom(h)}>
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
        </Tip>
      )}
      {h.overlay && h.useAs && (
        <Tip content={tipForUse(h)}>
          {/* A span: a disabled button shows no tip. */}
          <span className={cn("shrink-0", compact && "min-w-0")}>
            <Button size="sm" variant="outline" className={cn("h-7 cursor-pointer text-xs", compact && "max-w-full truncate px-2")} disabled={h.needsKey} onClick={() => onUse(h)}>
              {compact ? "Use" : `Use as ${h.useAs}`}
            </Button>
          </span>
        </Tip>
      )}
    </>
  )
}

function ResultRow({ h, onPreview, onZoom, onUse }: ItemProps) {
  return (
    <li className="flex min-w-0 items-center gap-3">
      {h.thumb && <ThumbPreview thumb={h.thumb} preview={h.preview} title={h.label} detail={h.detail} url={h.url} className="h-10 w-10" onOpen={(el) => onPreview(h, el)} />}
      <div className="min-w-0 flex-1">
        <Title h={h} className="truncate" />
        <div className="break-words text-xs text-muted-foreground">{h.detail}</div>
      </div>
      <Actions h={h} onZoom={onZoom} onUse={onUse} />
    </li>
  )
}

function ResultCard({ h, onPreview, onZoom, onUse }: ItemProps) {
  const placeholder = (
    <div className="flex aspect-[4/3] w-full items-center justify-center rounded-t-md bg-muted text-muted-foreground"><ImageOff className="h-5 w-5" /></div>
  )
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-md border text-sm transition-colors hover:border-foreground/40">
      {h.thumb
        ? <ThumbPreview thumb={h.thumb} preview={h.preview} title={h.label} detail={h.detail} url={h.url} className="aspect-[4/3] w-full rounded-none border-0 border-b" onOpen={(el) => onPreview(h, el)} fallback={placeholder} />
        : placeholder}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 p-1.5">
        <Title h={h} className="line-clamp-2 break-words text-xs leading-snug" />
        <div className="line-clamp-2 break-words text-[10px] leading-snug text-muted-foreground" title={h.detail}>{h.detail}</div>
        <div className="mt-auto flex min-w-0 items-center justify-end gap-1 pt-1">
          <Actions h={h} onZoom={onZoom} onUse={onUse} compact />
        </div>
      </div>
    </li>
  )
}
