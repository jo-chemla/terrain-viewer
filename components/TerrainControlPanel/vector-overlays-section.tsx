// The "Vector overlays" list of the Bring Your Own Data section: the
// Library's vector sources listed by the Library dialog's Vector tab
// (vector-library-panel.tsx) and your own (Add vector: a PMTiles archive, a
// TileJSON, a tile template, a MapLibre style, a GeoJSON, KML or GPX file,
// read by lib/vector-source-detect.ts), each with its switch (one per view
// in a split), its opacity, a Zoom to button and a settings popover (color
// with transparency, point size, line width, outlines, legend with counts
// in color by roof shape, credit, and Remove for your own). In edit mode
// (the pencil of the basemap list, sourcesEditModeAtom) each row gets a drag
// handle, the list's order being the drawing order (vectorOverlayOrderAtom,
// the first on top), and a delete button.
import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { useEffect, useState } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import type { MapRef } from "react-map-gl/maplibre"
import { ChevronDown, ExternalLink, GripVertical, Library, Maximize2, Plus, Settings2, Shapes, Trash2 } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { OpacityPill } from "@/components/ui/opacity-pill"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { VIEW_IDS, type ViewId } from "@/lib/grid-layouts"
import { byodVectorOverlaysOpenAtom, customVectorSourcesAtom, sourcesEditModeAtom, vectorLibraryIdsAtom, vectorLibraryOpenAtom, vectorOverlayOrderAtom, vectorOverlaySharedAtom, vectorOverlayStylesAtom } from "@/lib/settings-atoms"
import type { VectorSourceEntry } from "@/lib/source-schema"
import { SourceCite, hasCitation } from "./source-cite"
import { TileUrlRows } from "./source-metadata"
import { matchesLibraryQuery } from "@/lib/library-search"
import { allVectorSources, vectorSearchText, moveInOrder, orderVectorSources, drawsLines, drawsPoints, hasCategories, LINE_WIDTH_MAX, LINE_WIDTH_MIN, POINT_RADIUS_MAX, POINT_RADIUS_MIN, ROOF_CLASSES, roofClass, vectorLayerSpecs, type RoofClass, splitAlpha, VECTOR_FOOTPRINT_MINZOOM, vectorLegend, vectorStyleOf, withAlpha, type VectorOverlayStyle, type VectorSharedStyle } from "@/lib/vector-sources"
import { detectVectorSource, heightFieldsOf, type DetectedVectorSource } from "@/lib/vector-source-detect"
import { GroupHeading, RemoveAllButton, SourceGridToggle, TooltipButton } from "./controls-components"
import { ColorAlphaSwatch } from "./color-picker"
import { BuildingDefaultHeightSlider } from "./building-default-height"
import { TooltipProvider, TruncTip } from "@/components/ui/tooltip"
import { Slider } from "@/components/ui/slider"
import { vectorOverlayField as fieldOf, zoomToVectorSource, VECTOR_ZOOM_TIP } from "./vector-library-panel"
import { overlayDrawsRoofs } from "@/lib/vector-roofs-3d"
import { Tip } from "@/components/ui/tooltip"

/** Whether a vector overlay row matches the Bring Your Own Data filter: its
 *  name, short name, id, keywords, licence, Library group and credit. */
export const matchesVectorQuery = (s: VectorSourceEntry, q: string) =>
  matchesLibraryQuery(`${s.shortName ?? ""} ${vectorSearchText(s)} ${s.attribution ?? ""}`, q)

/** The vector overlays the sidebar lists, in its order: the Library entries
 *  ticked in the Vector library, your own, and whatever a view shows (a link
 *  can switch on one that is not ticked). */
export function useListedVectorSources(state: AppState): VectorSourceEntry[] {
  const customs = useAtomValue(customVectorSourcesAtom)
  const libraryIds = useAtomValue(vectorLibraryIdsAtom)
  const order = useAtomValue(vectorOverlayOrderAtom)
  const onAnyView = (id: string) => VIEW_IDS.some((side) => (stateField<string[]>(state, fieldOf(side)) || []).includes(id))
  return orderVectorSources(allVectorSources(customs).filter((s) => s.section === "custom" || libraryIds.includes(s.id) || onAnyView(s.id)), order)
}

export const VectorOverlaysSection: React.FC<{ state: AppState; setState: SetAppState; mapRef?: React.RefObject<MapRef | null>; query?: string }> = ({ state, setState, mapRef, query = "" }) => {
  const [open, setOpen] = useAtom(byodVectorOverlaysOpenAtom)
  const [styles, setStyles] = useAtom(vectorOverlayStylesAtom)
  const [customs, setCustoms] = useAtom(customVectorSourcesAtom)
  const [adding, setAdding] = useState(false)
  const openLibrary = useSetAtom(vectorLibraryOpenAtom)
  const [shared, setShared] = useAtom(vectorOverlaySharedAtom)
  const setLibraryIds = useSetAtom(vectorLibraryIdsAtom)
  const [order, setOrder] = useAtom(vectorOverlayOrderAtom)
  // Edit mode, shared with the basemap and terrain lists: drag handles to
  // order the overlays and a delete button on each row.
  const editMode = useAtomValue(sourcesEditModeAtom)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [dragOverAfter, setDragOverAfter] = useState(false)
  const everySource = allVectorSources(customs)
  const perView = !!state.basemapPerView && state.splitStyle !== "off"
  const idsOf = (side: ViewId): string[] => stateField<string[]>(state, fieldOf(side)) || []
  const toggle = (side: ViewId, id: string) => {
    const current = idsOf(side)
    setState({ [fieldOf(side)]: current.includes(id) ? current.filter((x) => x !== id) : [...current, id] })
  }
  const patch = (id: string, change: Partial<VectorOverlayStyle>) => setStyles((prev) => ({ ...prev, [id]: { ...prev[id], ...change } }))
  const onAnyView = (id: string) => VIEW_IDS.some((side) => idsOf(side).includes(id))
  // In the list's order (lib/vector-sources.ts's orderVectorSources), which
  // is also the drawing order: the first draws on top.
  const listed = useListedVectorSources(state)
  // The rows the Bring Your Own Data filter keeps.
  const sources = query ? listed.filter((s) => matchesVectorQuery(s, query)) : listed
  // A drop: the order of every listed row (filtered out or not), then the
  // ids saved before that are not listed now (kept, for when they come back).
  const move = (fromId: string, targetId: string, after: boolean) => {
    const listedIds = moveInOrder(listed.map((s) => s.id), fromId, targetId, after)
    setOrder([...listedIds, ...order.filter((id) => !listedIds.includes(id))])
  }
  const active = listed.filter((s) => idsOf("A").includes(s.id)).length
  const shown = listed.filter((s) => onAnyView(s.id) && s.type !== "style")
  const anyHeight = listed.some((s) => !!s.heightField)
  const anyRoof = listed.some((s) => !!s.roofShapeField)
  const add = (entry: VectorSourceEntry) => {
    setCustoms((prev) => [...prev.filter((s) => s.id !== entry.id), entry])
    if (!idsOf("A").includes(entry.id)) toggle("A", entry.id)
  }
  // Removed from the list and from every view that showed it.
  const remove = (id: string) => {
    setCustoms((prev) => prev.filter((s) => s.id !== id))
    const updates: Record<string, string[]> = {}
    for (const side of VIEW_IDS) if (idsOf(side).includes(id)) updates[fieldOf(side)] = idsOf(side).filter((x) => x !== id)
    if (Object.keys(updates).length) setState(updates)
  }
  // Edit mode's delete: your own leave for good; a Library entry leaves the
  // list (and every view), still in the Library to tick again. Remove all
  // does the same for every row shown (the filter applies), in one update.
  const removeAllFromList = (rows: readonly VectorSourceEntry[]) => {
    const gone = new Set(rows.map((s) => s.id))
    const mine = new Set(rows.filter((s) => s.section === "custom").map((s) => s.id))
    if (mine.size) setCustoms((prev) => prev.filter((s) => !mine.has(s.id)))
    if (mine.size < gone.size) setLibraryIds((prev) => prev.filter((x) => !gone.has(x)))
    const updates: Record<string, string[]> = {}
    for (const side of VIEW_IDS) if (idsOf(side).some((x) => gone.has(x))) updates[fieldOf(side)] = idsOf(side).filter((x) => !gone.has(x))
    if (Object.keys(updates).length) setState(updates)
  }
  const removeFromList = (source: VectorSourceEntry) => removeAllFromList([source])

  return (
    <div className="space-y-2 pt-2 mt-2 border-t">
      <div className="flex items-center gap-1 min-w-0">
        <button type="button" className="flex items-center gap-1 flex-1 min-w-0 cursor-pointer text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", !open && "-rotate-90")} />
          <Shapes className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <GroupHeading>Vector overlays</GroupHeading>
          {!open && <span className="text-[10px] text-muted-foreground tabular-nums ml-1">{active}/{listed.length}</span>}
        </button>
        {editMode && (
          <RemoveAllButton count={sources.length} what={sources.length === 1 ? "vector overlay" : "vector overlays"}
            note="Your own sources are deleted; the Library's leave the list (and every view), still in the Vector library to add again."
            onConfirm={() => removeAllFromList(sources)} />
        )}
      </div>
      {open && (
        <>
          {/* Shared by every vector overlay: footprints or 3D, and what
              colors them. A source that has no height or no category
              falls back to what it has. */}
          <div className="flex items-center gap-2 min-w-0">
            {anyHeight && (
              <Select value={shared.mode} items={{ flat: "Footprints", "3d": "3D, by height" }} onValueChange={(v) => v && setShared({ ...shared, mode: v as VectorSharedStyle["mode"] })}>
                <Tip content="Draw every vector overlay flat or extruded by its height"><SelectTrigger className="h-7 flex-1 min-w-0 text-xs"><SelectValue /></SelectTrigger></Tip>
                <SelectContent>
                  <SelectItem value="flat">Footprints</SelectItem>
                  <SelectItem value="3d">3D, by height</SelectItem>
                </SelectContent>
              </Select>
            )}
            <Select value={shared.colorBy} items={{ auto: "Color by category", single: "One color each", height: "Color by height", roof: "Color by roof shape" }} onValueChange={(v) => v && setShared({ ...shared, colorBy: v as VectorSharedStyle["colorBy"] })}>
              <Tip content="What colors every vector overlay"><SelectTrigger className="h-7 flex-1 min-w-0 text-xs"><SelectValue /></SelectTrigger></Tip>
              <SelectContent>
                <SelectItem value="auto"><span className="block">Color by category</span><span className="block text-[10px] text-muted-foreground">Origin, kind or condition, where a source has one</span></SelectItem>
                <SelectItem value="single"><span className="block">One color each</span><span className="block text-[10px] text-muted-foreground">Each source in its own color</span></SelectItem>
                <SelectItem value="height"><span className="block">Color by height</span><span className="block text-[10px] text-muted-foreground">Where a source has heights</span></SelectItem>
                {(anyRoof || shared.colorBy === "roof") && (
                  <SelectItem value="roof"><span className="block">Color by roof shape</span><span className="block text-[10px] text-muted-foreground">Roof shape, height only, or neither (Overture buildings)</span></SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
          {anyHeight && shared.mode === "3d" && <BuildingDefaultHeightSlider sliderId="vector-overlay-default-height" />}
          {(state.zoom ?? 0) < VECTOR_FOOTPRINT_MINZOOM && shown.some((s) => s.section !== "custom" && s.libraryGroup === "buildings") && (
            <p className="text-[11px] text-muted-foreground">Building footprints draw from zoom {VECTOR_FOOTPRINT_MINZOOM}: zoom in to see them.</p>
          )}
          {query && listed.length > 0 && sources.length === 0 && <p className="text-[11px] text-muted-foreground">No vector overlay matches the filter.</p>}
          {editMode && sources.length > 1 && <p className="text-[11px] text-muted-foreground">Drag the handles to order the overlays: the first draws on top.</p>}
          {sources.map((source) => {
            const style = vectorStyleOf(source, styles[source.id], shared)
            const label = source.shortName ?? source.name
            return (
              <div key={source.id} className="relative flex items-center gap-2 min-w-0"
                onDragOver={editMode ? (e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2; if (dragOverId !== source.id) setDragOverId(source.id); if (after !== dragOverAfter) setDragOverAfter(after) } : undefined}
                onDragLeave={editMode ? (e) => { if (e.currentTarget.contains(e.relatedTarget as Node | null)) return; setDragOverId((d) => (d === source.id ? null : d)) } : undefined}
                onDrop={editMode ? (e) => { e.preventDefault(); const from = e.dataTransfer.getData("text/vector-overlay-id") || dragId; const after = dragOverAfter; setDragOverId(null); setDragId(null); if (from && from !== source.id) move(from, source.id, after) } : undefined}>
                {/* Where the dragged overlay lands: before or after this one,
                    by which half of the row the pointer is in. */}
                {editMode && dragOverId === source.id && dragId !== source.id && (
                  <div className={cn("pointer-events-none absolute left-0 right-0 h-0.5 rounded bg-primary", dragOverAfter ? "-bottom-1" : "-top-1")} />
                )}
                {editMode && (
                  <Tip content="Drag to reorder: the first overlay draws on top"><span draggable className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground shrink-0"
                    onDragStart={(e) => { e.dataTransfer.setData("text/vector-overlay-id", source.id); e.dataTransfer.effectAllowed = "move"; setDragId(source.id) }}
                    onDragEnd={() => { setDragId(null); setDragOverId(null) }}>
                    <GripVertical className="h-4 w-4" />
                  </span></Tip>
                )}
                {perView ? (
                  <SourceGridToggle
                    gridLayout={state.splitStyle === "overlay" ? "2x1" : state.gridLayout}
                    isActive={(side: ViewId) => idsOf(side).includes(source.id)}
                    onSelect={(side: ViewId) => toggle(side, source.id)}
                    allowUnpress
                  />
                ) : (
                  <Checkbox checked={idsOf("A").includes(source.id)} onCheckedChange={() => toggle("A", source.id)} className="cursor-pointer shrink-0" />
                )}
                <OpacityPill value={style.opacity} onChange={(v) => patch(source.id, { opacity: v })} title="This overlay's opacity" />
                <TruncTip content={source.name}><span className="flex-1 min-w-0 truncate text-sm cursor-pointer" onClick={() => (perView ? undefined : toggle("A", source.id))}>
                  {label}
                </span></TruncTip>
                {mapRef && (
                  <Tip content={VECTOR_ZOOM_TIP}><Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label={`Zoom to ${source.shortName ?? source.name}`}
                    onClick={() => { void zoomToVectorSource(mapRef.current, source) }}>
                    <Maximize2 className="h-3.5 w-3.5" />
                  </Button></Tip>
                )}
                <VectorOverlaySettings source={source} style={style} mapRef={mapRef} onChange={(change) => patch(source.id, change)} onRemove={source.section === "custom" ? () => remove(source.id) : undefined} />
                {editMode && (
                  <Tip content={source.section === "custom" ? "Delete" : "Remove from the list (still in the Vector library)"}>
                    <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 cursor-pointer" aria-label={source.section === "custom" ? `Delete ${label}` : `Remove ${label} from the list`} onClick={() => removeFromList(source)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </Tip>
                )}
              </div>
            )
          })}
          <TooltipProvider>
            <div className="flex gap-2 min-w-0">
              <TooltipButton icon={Library} label="Vector library" className="flex-1 min-w-0"
                tooltip="Buildings, heritage sites and monuments, land use and land cover, reference layers: the Vector tab of the Library"
                onClick={() => openLibrary(true)} />
              <TooltipButton icon={Plus} label="Add vector" className="flex-1 min-w-0"
                tooltip="A PMTiles archive, a TileJSON, a {z}/{x}/{y} vector tile template, a MapLibre style, or a GeoJSON, KML or GPX file"
                onClick={() => setAdding(true)} />
            </div>
          </TooltipProvider>
        </>
      )}
      <AddVectorSourceDialog open={adding} onOpenChange={setAdding} onAdd={add} taken={(id) => everySource.some((s) => s.id === id && s.section !== "custom")} />
    </div>
  )
}

/** Add a vector source of your own: paste its address, Read finds what it
 *  is and which layers it declares, Add saves it and switches it on. */
const AddVectorSourceDialog: React.FC<{ open: boolean; onOpenChange: (open: boolean) => void; onAdd: (entry: VectorSourceEntry) => void; taken: (id: string) => boolean }> = ({ open, onOpenChange, onAdd, taken }) => {
  const [url, setUrl] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<DetectedVectorSource | null>(null)
  const [name, setName] = useState("")
  const [picked, setPicked] = useState<string[]>([])
  const [typed, setTyped] = useState("")
  const reset = () => { setUrl(""); setBusy(false); setError(null); setFound(null); setName(""); setPicked([]); setTyped("") }
  const read = async () => {
    setBusy(true); setError(null); setFound(null)
    try {
      const d = await detectVectorSource(url)
      setFound(d); setName(d.entry.name); setPicked(d.layers.map((l) => l.id)); setTyped("")
    } catch (e) {
      setError(e instanceof Error ? e.message : "The address could not be read.")
    } finally { setBusy(false) }
  }
  const isStyle = found?.entry.type === "style" || found?.entry.type === "geojson" || found?.entry.type === "cityjson"
  const layerNames = found ? (found.layers.length ? picked : typed.split(",").map((t) => t.trim()).filter(Boolean)) : []
  const canAdd = !!found && (isStyle || layerNames.length > 0) && !taken(found.entry.id)
  const save = () => {
    if (!found || !canAdd) return
    const chosen = found.layers.filter((l) => layerNames.includes(l.id))
    // A CityJSON source's height is its own (the roof parts'), not a field found in layers.
    const { heightField: _h, minHeightField: _m, floorsField: _f, ...stripped } = found.entry
    const rest = found.entry.type === "cityjson" ? found.entry : stripped
    onAdd({ ...rest, name: name.trim() || found.entry.name, ...(isStyle ? {} : { sourceLayers: layerNames, ...heightFieldsOf(chosen) }) })
    reset(); onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a vector source</DialogTitle>
          <DialogDescription>
            The address of a PMTiles archive of vector tiles, a TileJSON, a {"{z}/{x}/{y}"} vector tile template, a MapLibre style (drawn with its own layers; its sources may be PMTiles), a GeoJSON, KML or GPX file of 10 MB at most, or CityJSON buildings (a .city.json or .city.jsonl file, or a {"{z}/{x}/{y}"}.cityjson tile template). The host must allow requests from other sites (CORS).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 min-w-0">
          <div className="flex gap-2 min-w-0">
            <Input value={url} onChange={(e) => { setUrl(e.target.value); setFound(null); setError(null) }} onKeyDown={(e) => { if (e.key === "Enter" && url.trim() && !busy) read() }} placeholder="https://example.com/buildings.pmtiles" className="flex-1 min-w-0" aria-label="Address" />
            <Button variant="outline" className="shrink-0 cursor-pointer" disabled={!url.trim() || busy} onClick={read}>{busy ? "Reading…" : "Read"}</Button>
          </div>
          {error && <p className="text-xs text-destructive break-words">{error}</p>}
          {found && (
            <>
              <p className="text-xs text-muted-foreground break-words">
                {found.label}{found.entry.maxzoom !== undefined ? `, zoom ${found.entry.minzoom ?? 0} to ${found.entry.maxzoom}` : ""}{found.entry.heightField ? `, heights in "${found.entry.heightField}"` : ""}.{found.note ? ` ${found.note}` : ""}
              </p>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="min-w-0" aria-label="Name" />
              {!isStyle && found.layers.length > 0 && (
                <div className="max-h-44 overflow-y-auto space-y-1 rounded-md border p-2">
                  {found.layers.map((l) => (
                    <label key={l.id} className="flex items-center gap-2 text-xs cursor-pointer min-w-0">
                      <Checkbox checked={picked.includes(l.id)} onCheckedChange={(c) => setPicked((p) => (c === true ? [...p, l.id] : p.filter((x) => x !== l.id)))} className="cursor-pointer shrink-0" />
                      <TruncTip content={l.fields.length ? `${l.id}: ${l.fields.join(", ")}` : l.id}><span className="truncate">{l.id}</span></TruncTip>
                    </label>
                  ))}
                </div>
              )}
              {!isStyle && found.layers.length === 0 && (
                <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Layer names, comma-separated (building, road)" className="min-w-0" aria-label="Layer names" />
              )}
              {taken(found.entry.id) && <p className="text-xs text-destructive">This address is already in the Library's list.</p>}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" className="cursor-pointer" onClick={() => { reset(); onOpenChange(false) }}>Cancel</Button>
          <Button className="cursor-pointer" disabled={!canAdd} onClick={save}>Add</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The features of view A's map in color by roof shape, per class, while
 *  the popover is open: the ones drawn in the view (a building cut by a
 *  tile edge counted once), recounted when the map settles. Null when the
 *  overlay is not in color by roof shape or not on view A. */
function useRoofCounts(mapRef: React.RefObject<MapRef | null> | undefined, source: VectorSourceEntry, style: VectorOverlayStyle, open: boolean): Record<RoofClass, number> | null {
  const [counts, setCounts] = useState<Record<RoofClass, number> | null>(null)
  const active = open && style.colorBy === "roof" && !!source.roofShapeField
  useEffect(() => {
    const map = mapRef?.current?.getMap()
    if (!active || !map) { setCounts(null); return }
    const layerIds = vectorLayerSpecs(source, style, `vector-overlay-${source.id}`).filter((l) => l.type !== "circle").map((l) => l.id)
    const ownLayers = new Set(source.sourceLayers ?? [])
    const count = () => {
      const present = layerIds.filter((id) => map.getLayer(id))
      if (!present.length) { setCounts(null); return }
      const seen = new Set<string>()
      const out: Record<RoofClass, number> = { roof: 0, height: 0, none: 0 }
      for (const f of map.queryRenderedFeatures({ layers: present })) {
        // The buildings, not their parts (Overture's building_part, in 3D).
        if (f.sourceLayer && ownLayers.size && !ownLayers.has(f.sourceLayer)) continue
        const key = String(f.properties?.id ?? f.id ?? "")
        if (key && seen.has(key)) continue
        if (key) seen.add(key)
        out[roofClass(source, f.properties ?? {})]++
      }
      setCounts(out)
    }
    count()
    map.on("idle", count)
    return () => { map.off("idle", count) }
  }, [active, mapRef, source, style])
  return counts
}

const VectorOverlaySettings: React.FC<{ source: VectorSourceEntry; style: VectorOverlayStyle; mapRef?: React.RefObject<MapRef | null>; onChange: (change: Partial<VectorOverlayStyle>) => void; onRemove?: () => void }> = ({ source, style, mapRef, onChange, onRemove }) => {
  const styled = source.type !== "style"
  const legend = vectorLegend(source, style)
  const [open, setOpen] = useState(false)
  const roofCounts = useRoofCounts(mapRef, source, style, open)
  const countOf = (label: string): number | undefined => {
    const c = roofCounts && ROOF_CLASSES.find((r) => r.label === label)
    return c ? roofCounts[c.key] : undefined
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Tip content="Style, legend and credit"><Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 cursor-pointer" aria-label={`${source.shortName ?? source.name}: style and credit`}>
            <Settings2 className="h-4 w-4" />
          </Button></Tip>
        }
      />
      <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] p-3 space-y-2.5 text-xs">
        <p className="font-medium text-sm break-words">{source.name}</p>
        {styled && style.colorBy === "single" && (
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-muted-foreground shrink-0 w-16">Color</span>
            {/* One opacity per overlay: the picker's transparency and the
                row's pill are the same number. */}
            <ColorAlphaSwatch title="This overlay's color and opacity" size="h-7 w-7" className="rounded border-0"
              color={withAlpha(style.color, style.opacity)}
              onChange={(hex) => onChange(splitAlpha(hex))} />
            <span className="text-muted-foreground tabular-nums">{Math.round(style.opacity * 100)} %</span>
          </div>
        )}
        {styled && style.colorBy === "roof" && (
          <p className="text-muted-foreground">Colored by roof shape: a stated shape, else a height or floors, else neither.{overlayDrawsRoofs(source, style) ? " In 3D the stated shapes are built as roofs (gabled, hipped, dome …)." : ""}{roofCounts ? " Counts: the buildings drawn in the view." : ""}</p>
        )}
        {styled && style.colorBy === "source" && hasCategories(source) && (
          <p className="text-muted-foreground">Colored by {(source.categoryLabel ?? "origin").toLowerCase()}.</p>
        )}
        {styled && drawsPoints(source) && (
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-muted-foreground shrink-0 w-16">Point size</span>
            <Slider className="flex-1 min-w-0" aria-label="Point size" min={POINT_RADIUS_MIN} max={POINT_RADIUS_MAX} step={0.5}
              value={style.pointRadius} onValueChange={(v) => onChange({ pointRadius: v as number })} />
            <Tip content="Radius of a point at zoom 16 and beyond; smaller when zoomed out"><span className="text-muted-foreground tabular-nums shrink-0 w-10 text-right">{style.pointRadius} px</span></Tip>
          </div>
        )}
        {styled && drawsLines(source) && (
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-muted-foreground shrink-0 w-16">Line width</span>
            <Slider className="flex-1 min-w-0" aria-label="Line width" min={LINE_WIDTH_MIN} max={LINE_WIDTH_MAX} step={0.1}
              value={style.lineWidth} onValueChange={(v) => onChange({ lineWidth: Math.round((v as number) * 10) / 10 })} />
            <Tip content="Width of lines and polygon outlines at zoom 16 and beyond; thinner when zoomed out"><span className="text-muted-foreground tabular-nums shrink-0 w-10 text-right">{style.lineWidth} px</span></Tip>
          </div>
        )}
        {styled && (
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox checked={style.outline} onCheckedChange={(c) => onChange({ outline: c === true })} className="cursor-pointer" />
            <span>Outlines</span>
          </label>
        )}
        {legend.length > 0 && (
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {legend.map(([label, color]) => (
              <span key={label} className="inline-flex items-center gap-1 min-w-0">
                <span className="h-2.5 w-2.5 rounded-sm shrink-0 border border-black/20" style={{ background: color }} />
                <span className="truncate">{label}</span>
                {countOf(label) !== undefined && <span className="text-muted-foreground tabular-nums">{countOf(label)!.toLocaleString()}</span>}
              </span>
            ))}
          </div>
        )}
        {source.description && <p className="text-muted-foreground break-words">{source.description}</p>}
        <p className="text-muted-foreground break-words">
          {source.licenseName && (source.licenseUrl
            ? <a href={source.licenseUrl} target="_blank" rel="noreferrer" className="underline">{source.licenseName}</a>
            : source.licenseName)}
          {source.licenseName && source.attribution ? ". " : ""}{source.attribution}
        </p>
        {hasCitation(source) && <p className="text-muted-foreground"><SourceCite citation={source.citation} doi={source.doi} /></p>}
        {/* Its tile address, or why it has none (a file of this computer). */}
        <dl className="space-y-1.5 min-w-0"><TileUrlRows tileRef={{ kind: "vector", source }} grid={false} /></dl>
        {onRemove && (
          <Button variant="outline" size="sm" className="cursor-pointer bg-transparent text-destructive" onClick={onRemove}>
            <Trash2 className="h-3.5 w-3.5" /> Remove from my list
          </Button>
        )}
        {source.infoUrl && (
          <a href={source.infoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
            About this dataset <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </PopoverContent>
    </Popover>
  )
}
