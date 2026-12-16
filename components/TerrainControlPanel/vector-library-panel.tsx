// The Vector tab of the Library dialog (LibraryDialogHost in
// sample-sources-modal.tsx): the Library's vector sources
// (SAMPLE_VECTOR_SOURCES, lib/vector-sources.ts) by group, with the same
// header, tabs, search and rows as the Terrain and Basemap tabs. A row's plus
// lists the source under Vector overlays in the sidebar, where it is switched
// on per view. Adding one row also switches it on in the current view (the
// selected view of a split with per-view basemaps, else view A, which every
// view follows); removing switches it off everywhere.
// Zoom to on every row fits the dataset's whole extent.
//
// Unlike the two tile libraries, this list belongs to no sidebar section: it
// reads and writes atoms only, so the host renders it directly.
import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { useMemo, useState } from "react"
import { useAtom, useAtomValue } from "jotai"
import type { MapRef } from "react-map-gl/maplibre"
import { ChevronDown, ExternalLink, Maximize2, Minus, Plus, Search, Shapes } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { activeViewAtom, libraryOpenOnlyAtom, libraryQueryAtom, vectorLibraryIdsAtom } from "@/lib/settings-atoms"
import { VIEW_IDS, type ViewId } from "@/lib/grid-layouts"
import { searchLibrary } from "@/lib/library-search"
import type { VectorSourceEntry } from "@/lib/source-schema"
import { VECTOR_LIBRARY, appFileUrl, resolveVectorUrl, vectorLibraryGroups, vectorSearchText } from "@/lib/vector-sources"
import { CopyModalLinkButton, ZOOM_TO_EXTENT_TIP } from "./controls-components"
import { CrossLibraryHint, LibraryTabBar, OpenLicenceSwitch, libraryMatchCount, openRows } from "./sample-sources-modal"
import { Tip, TruncTip } from "@/components/ui/tooltip"
import { withRasterBasemapOn } from "@/lib/raster-auto-on"
import { vectorZoomTarget } from "@/lib/dataset-extent"
import { unionBounds, type LngLatBoundsTuple } from "@/lib/max-bounds"
import { applyBoundedViewAll } from "@/lib/underzoom"

/** What a row says its tiles are. */
const TRANSPORT: Record<VectorSourceEntry["type"], string> = { pmtiles: "pmtiles", mvt: "mvt", tilejson: "tilejson", style: "style", geojson: "geojson", cityjson: "cityjson" }

/** Zoom to: fits the dataset's whole extent (its bounds, the GeoJSON's
 *  box, the TileJSON's or PMTiles header's bounds, the style's sources';
 *  the world for a worldwide one), lib/dataset-extent.ts. */
export async function zoomToVectorSource(map: MapRef | null | undefined, entry: VectorSourceEntry): Promise<void> {
  const resolved = await resolveVectorUrl(entry)
  const target = await vectorZoomTarget(entry, { url: resolved ? appFileUrl(resolved, import.meta.env.BASE_URL) : null })
  const m = map?.getMap()
  if (!m) return
  // A map bounds fence that leaves the dataset out (a terrain fenced on
  // another continent, or the fence not yet widened to an overlay just
  // switched on) would clamp the flight: widen it first, on every view.
  const fence = m.getMaxBounds()
  if (fence) {
    const box: LngLatBoundsTuple = "bounds" in target ? target.bounds : [target.center[0], target.center[1], target.center[0], target.center[1]]
    applyBoundedViewAll(m, unionBounds([fence.getWest(), fence.getSouth(), fence.getEast(), fence.getNorth()], box))
  }
  if ("bounds" in target) m.fitBounds([[target.bounds[0], target.bounds[1]], [target.bounds[2], target.bounds[3]]], { padding: 40, duration: 800 })
  else m.flyTo({ center: target.center, zoom: target.zoom, duration: 1200 })
}

/** One tooltip for every Zoom to of a vector overlay. */
export const VECTOR_ZOOM_TIP = ZOOM_TO_EXTENT_TIP

/** The URL field of a view's vector overlays. */
export const vectorOverlayField = (side: ViewId) => (side === "A" ? "vectorOverlayIds" : `vectorOverlayIds${side}`)

export const VectorLibraryPanel: React.FC<{ mapRef: React.RefObject<MapRef | null>; terrainTab?: boolean; state?: AppState; setState?: SetAppState }> = ({ mapRef, terrainTab = true, state, setState }) => {
  const [listed, setListed] = useAtom(vectorLibraryIdsAtom)
  const activeView = useAtomValue(activeViewAtom)
  const [query, setQuery] = useAtom(libraryQueryAtom)
  const q = query.trim().toLowerCase()
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({})
  const isOpen = (k: string) => (q ? true : openSections[k] ?? true)
  const present = useMemo(() => new Set(listed), [listed])
  const openOnly = useAtomValue(libraryOpenOnlyAtom)
  const shown = useMemo(() => openRows(VECTOR_LIBRARY, openOnly), [openOnly])
  const matches = useMemo(() => searchLibrary(shown, vectorSearchText, q), [shown, q])
  const groups = useMemo(() => vectorLibraryGroups(matches), [matches])
  const idsOf = (side: ViewId): string[] => (state && stateField<string[]>(state, vectorOverlayField(side))) || []
  // One row added: listed and switched on in the current view. A whole group
  // (the header's plus) is only listed: land cover over buildings over
  // heritage at once is nobody's intent.
  const add = (rows: readonly VectorSourceEntry[], show = false) => {
    setListed((prev) => [...prev, ...rows.map((s) => s.id).filter((id) => !prev.includes(id))])
    if (!show || !state || !setState) return
    const side: ViewId = state.basemapPerView && state.splitStyle !== "off" ? activeView ?? "A" : "A"
    const missing = rows.map((s) => s.id).filter((id) => !idsOf(side).includes(id))
    if (missing.length) setState(withRasterBasemapOn(state, { [vectorOverlayField(side)]: [...idsOf(side), ...missing] }))
  }
  // Off the list and off every view: a source a view still shows stays
  // listed, so the minus would otherwise seem to do nothing.
  const remove = (rows: readonly VectorSourceEntry[]) => {
    setListed((prev) => prev.filter((id) => !rows.some((s) => s.id === id)))
    if (!state || !setState) return
    const gone = new Set(rows.map((s) => s.id))
    const updates: Record<string, string[]> = {}
    for (const side of VIEW_IDS) if (idsOf(side).some((id) => gone.has(id))) updates[vectorOverlayField(side)] = idsOf(side).filter((id) => !gone.has(id))
    if (Object.keys(updates).length) setState(updates)
  }
  const loadedCount = VECTOR_LIBRARY.filter((s) => present.has(s.id)).length

  return (
    <>
      <div data-slot="dialog-header" className="flex min-w-0 flex-col gap-2 break-words text-center sm:text-left">
        <h2 id="library-dialog-title" data-slot="dialog-title" className="min-w-0 text-lg leading-none font-semibold break-words flex items-center gap-2">
          Vector library <CopyModalLinkButton param="openLibrary" value="vector" label="the Vector library" />
        </h2>
        <p id="library-dialog-description" data-slot="dialog-description" className="text-muted-foreground min-w-0 text-sm break-words">
          {loadedCount} of {VECTOR_LIBRARY.length} in your list. Add one to list it under Vector overlays and switch it on in the current view.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 min-w-0">
        <LibraryTabBar active="vector" terrainTab={terrainTab}
          count={(k) => (!q ? null : k === "vector" ? matches.length : libraryMatchCount(k, q, openOnly))} />
        <div className="relative min-w-0 w-full sm:w-64 sm:ml-auto">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input autoFocus placeholder="Filter datasets…" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8 cursor-text h-9" />
        </div>
      </div>
      <OpenLicenceSwitch hidden={VECTOR_LIBRARY.length - shown.length} />
      <div className="overflow-y-auto pr-1 -mr-1 space-y-4 min-w-0">
        <CrossLibraryHint active="vector" query={query} matchCount={matches.length} terrainTab={terrainTab} emptyNote />
        {groups.map((g) => {
          const id = `vector:${g.key}`
          const loaded = g.rows.filter((s) => present.has(s.id)).length
          return (
            <div key={id} className="space-y-1 min-w-0">
              <Collapsible open={isOpen(id)} onOpenChange={(o) => setOpenSections((p) => ({ ...p, [id]: o }))}>
                <div className="flex items-center gap-1 border-b-2">
                  <CollapsibleTrigger className="flex items-center gap-1.5 flex-1 min-w-0 py-1 cursor-pointer text-left">
                    <Shapes className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="text-sm font-bold min-w-0 break-words">
                      {g.title} <span className="font-normal text-muted-foreground">· {loaded}/{g.rows.length}</span>
                    </span>
                  </CollapsibleTrigger>
                  <span className="flex items-center gap-1 shrink-0">
                    <Tip content="Add every source in this group to your list (not switched on)"><Button aria-label="Add every source in this group to your list (not switched on)" variant="ghost" size="icon-sm" className="cursor-pointer h-7 w-7" disabled={loaded === g.rows.length} onClick={() => add(g.rows)}>
                      <Plus className="h-3.5 w-3.5" />
                    </Button></Tip>
                    <Tip content="Remove every source in this group"><Button aria-label="Remove every source in this group" variant="ghost" size="icon-sm" className="cursor-pointer h-7 w-7" disabled={loaded === 0} onClick={() => remove(g.rows)}>
                      <Minus className="h-3.5 w-3.5" />
                    </Button></Tip>
                  </span>
                  <CollapsibleTrigger className="cursor-pointer p-1">
                    <ChevronDown className={`h-4 w-4 transition-transform ${isOpen(id) ? "rotate-180" : ""}`} />
                  </CollapsibleTrigger>
                </div>
                <CollapsibleContent>
                  {g.blurb && <p className="text-xs text-muted-foreground pt-1 break-words">{g.blurb}</p>}
                </CollapsibleContent>
              </Collapsible>
              {isOpen(id) && (
                <div className="pl-2 divide-y divide-border/50 min-w-0">
                  {g.rows.map((s) => {
                    const on = present.has(s.id)
                    return (
                      <div key={s.id} className="py-1 min-w-0" data-vector-library-row={s.id}>
                        <div className="flex items-center gap-2 min-w-0">
                          <TruncTip content={s.name}><span className="flex-1 min-w-0 text-sm truncate">{s.name}</span></TruncTip>
                          {s.licenseName && <TruncTip content={s.licenseName}><span className="hidden sm:inline text-[10px] text-muted-foreground shrink-0 max-w-40 truncate">{s.licenseName}</span></TruncTip>}
                          <span className="text-[10px] uppercase tracking-wide text-muted-foreground shrink-0 w-16 text-right">{TRANSPORT[s.type]}</span>
                          {s.infoUrl && (
                            <Tip content="Dataset page (licence, viewer)"><a aria-label="Dataset page (licence, viewer)" href={s.infoUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-muted-foreground hover:text-foreground">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a></Tip>
                          )}
                          <Tip content={VECTOR_ZOOM_TIP}><Button variant="outline" size="icon-sm" className="cursor-pointer shrink-0" aria-label={`Zoom to ${s.name}`}
                            onClick={() => { void zoomToVectorSource(mapRef.current, s) }}>
                            <Maximize2 className="h-4 w-4" />
                          </Button></Tip>
                          <Tip content={on ? "Remove from your Vector overlays list, and from the views showing it" : "Add to your Vector overlays list and switch it on"}><Button variant={on ? "outline" : "secondary"} size="icon-sm" className="cursor-pointer shrink-0"
                            aria-label={on ? `Remove ${s.name}` : `Add ${s.name}`}
                            onClick={() => (on ? remove([s]) : add([s], true))}>
                            {on ? <Minus className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                          </Button></Tip>
                        </div>
                        {s.description && <TruncTip content={s.description}><p className="text-xs text-muted-foreground break-words line-clamp-2">{s.description}</p></TruncTip>}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
