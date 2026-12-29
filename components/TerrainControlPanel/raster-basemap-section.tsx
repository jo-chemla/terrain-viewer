import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { BUILTIN_BASEMAP_SOURCES } from "@/lib/basemap-sources"
import { hasEntryKey, type SourceApiKey } from "@/lib/source-schema"
import { useMemo, useCallback, useState } from "react"
import { useAtom, useAtomValue } from "jotai"
import { osmBuildings3dAtom, osmBuildingsStyleAtom, OSM_BUILDINGS_STYLE_DEFAULT, type OsmBuildingsStyle } from "@/lib/settings-atoms"
import { ChevronDown, CircleHelp, Loader2, Settings2 } from "lucide-react"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Separator } from "@/components/ui/separator"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { customBasemapSourcesAtom, defaultBasemapsOpenAtom, hereKeyAtom, mapboxKeyAtom, maptilerKeyAtom, historicalTimelineSyncAtom } from "@/lib/settings-atoms"
import { timelineSourceOn } from "@/lib/historical-sources"
import type { MapRef } from "react-map-gl/maplibre"
import { Section, CycleButtonGroup, SliderControl, SourceGridToggle, GroupHeading } from "./controls-components"
import { BasemapByodSection } from "./basemap-byod-section"
import { DeshadowControls } from "./deshadow-controls"
import { BuiltinSourceInfoButton } from "./builtin-source-info"
import { useBingCaptureDate } from "@/lib/bing"
import { resolveEsriLiveCaptureDate, useEsriLiveCaptureDate } from "@/lib/wayback"
import { Button } from "@/components/ui/button"
import { activeViews, basemapFieldFor, viewFieldName, VIEW_IDS, type ViewId, type GridLayoutId } from "@/lib/grid-layouts"
import { Tip } from "@/components/ui/tooltip"

// Kept as the full static list (including key-gated providers) so callers like
// TerrainViewer's isKnownId check still recognize a persisted "here" selection
// as built-in rather than an unknown/custom id — the API-key gate only affects
// which options RasterBasemapSection actually offers below.
// "historical" is the single combined entry covering all 4 nested sources
// (ESRI Wayback, HLS, Google Earth Historical, Planet Monthly Mosaic) — which
// one actually renders is picked via the bottom timeline panel's pills/ticks,
// not the sidebar (see lib/historical-sources.ts's resolveActiveHistoricalSource).
export const BUILTIN_BASEMAP_OPTIONS: { value: string; label: string; shortLabel: string; apiKey?: SourceApiKey }[] = [
  { value: "historical", label: "Historical Imagery", shortLabel: "Historical" },
  // The fixed-address basemaps: entries of the shared schema (lib/basemap-sources.ts).
  ...BUILTIN_BASEMAP_SOURCES.map((s) => ({ value: s.id, label: s.name, shortLabel: s.shortName ?? s.name, ...(s.apiKey ? { apiKey: s.apiKey } : {}) })),
  { value: "osm", label: "OpenStreetMap (OpenFreeMap Liberty)", shortLabel: "OSM" },
  // Always offered: no basemap imagery at all, just the terrain viz modes
  // and whatever overlays are stacked on top.
  { value: "none", label: "None", shortLabel: "None" },
]

// Lookup by id for the capture-date pill's compact source label — falls back
// to the raw basemap id (e.g. a custom BYOD source) when not one of the
// builtins above.
export const BASEMAP_SHORT_LABELS: Record<string, string> = Object.fromEntries(
  BUILTIN_BASEMAP_OPTIONS.map((o) => [o.value, o.shortLabel]),
)

// A basemap whose tiles need an API key (its entry's `apiKey`) is hidden from
// the picker until the key is set (Settings > API Keys, or a local
// VITE_*_API_KEY / VITE_MAPBOX_ACCESS_TOKEN in .env) so users don't select a
// basemap that just fails to render. Both mapboxKeyAtom and hereKeyAtom
// default to "" unless that local .env var is present — see settings-atoms.ts.

// The 3D buildings are an overlay of their own, not a property of the OSM row:
// OpenFreeMap Liberty's extrusion layer over whatever basemap is selected (a
// checkbox after a separator, like the overlays, ahead of further 3D overlays
// such as COPC or 3D Tiles). The cog opens their style.
const BUILDING_COLOR_LABELS: Record<OsmBuildingsStyle["color"], string> = { grey: "Grey (Liberty)", white: "White", black: "Black", custom: "Custom" }
const OsmBuildingsRow: React.FC = () => {
  const [on, setOn] = useAtom(osmBuildings3dAtom)
  const [style, setStyle] = useAtom(osmBuildingsStyleAtom)
  const patch = (p: Partial<OsmBuildingsStyle>) => setStyle((s) => ({ ...OSM_BUILDINGS_STYLE_DEFAULT, ...s, ...p }))
  const color = style.color ?? "grey"
  return (
    <>
      <Separator className="my-1" />
      <div className="flex items-center gap-2 min-w-0 py-1">
        <Checkbox id="osm-buildings-3d" checked={on} onCheckedChange={(c) => setOn(c === true)} className="cursor-pointer shrink-0" />
        <Tooltip>
          <TooltipTrigger render={<Label htmlFor="osm-buildings-3d" className="flex-1 text-sm cursor-pointer truncate min-w-0">OSM 3D buildings</Label>} />
          <TooltipContent><p>Extruded OSM buildings (OpenFreeMap Liberty, from z14), drawn over any basemap</p></TooltipContent>
        </Tooltip>
        <Popover>
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button type="button" aria-label="3D buildings style" className="cursor-pointer p-1 rounded shrink-0 text-muted-foreground hover:text-foreground">
                      <Settings2 className="h-3.5 w-3.5" />
                    </button>
                  }
                />
              }
            />
            <TooltipContent><p>Colour, opacity and outlines of the 3D buildings</p></TooltipContent>
          </Tooltip>
          <PopoverContent className="w-64 space-y-3" align="end">
            <div className="flex items-center gap-2 min-w-0">
              <Label className="text-sm shrink-0">Colour</Label>
              <Select value={color} items={BUILDING_COLOR_LABELS} onValueChange={(v) => v && patch({ color: v as OsmBuildingsStyle["color"] })}>
                <SelectTrigger className="h-8 flex-1 min-w-0 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(BUILDING_COLOR_LABELS) as OsmBuildingsStyle["color"][]).map((k) => <SelectItem key={k} value={k}>{BUILDING_COLOR_LABELS[k]}</SelectItem>)}
                </SelectContent>
              </Select>
              {color === "custom" && (
                <Tip content="Fill colour"><Input type="color" value={style.custom ?? OSM_BUILDINGS_STYLE_DEFAULT.custom} onChange={(e) => patch({ custom: e.target.value })} className="h-8 w-9 p-1 cursor-pointer shrink-0" /></Tip>
              )}
            </div>
            <SliderControl label="Opacity" value={Math.round((style.opacity ?? 0.8) * 100)} onChange={(v) => patch({ opacity: v / 100 })} min={0} max={100} step={5} suffix="%" sliderId="osmBuildingsOpacity" />
            <div className="flex items-center gap-2">
              <Checkbox id="osm-buildings-outlines" checked={!!style.outlines} onCheckedChange={(c) => patch({ outlines: c === true })} className="cursor-pointer shrink-0" />
              <Label htmlFor="osm-buildings-outlines" className="text-sm cursor-pointer">Footprint outlines</Label>
            </div>
            <p className="text-xs text-muted-foreground">A line under each building's base. MapLibre's extrusions have no edges of their own, so walls and roofs stay plain; white at a low opacity with outlines reads as a wireframe of footprints.</p>
          </PopoverContent>
        </Popover>
      </div>
    </>
  )
}

export const RasterBasemapSection: React.FC<{
  state: AppState; setState: SetAppState; mapRef: React.RefObject<MapRef | null>;
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  withSeparator?: boolean
  historicalMode?: boolean
}> = ({ state, setState, mapRef, isOpen, onOpenChange, withSeparator, historicalMode = false }) => {
  const [customBasemapSources] = useAtom(customBasemapSourcesAtom)
  const [hereKey] = useAtom(hereKeyAtom)
  const [mapboxKey] = useAtom(mapboxKeyAtom)
  const [maptilerKey] = useAtom(maptilerKeyAtom)
  const [isWorldwideOpen, setIsWorldwideOpen] = useAtom(defaultBasemapsOpenAtom)
  // Real "as-of" capture date for Bing's single live mosaic (see lib/bing.ts)
  // — read from the current view center's tile, not per-row/per-selection.
  const { label: bingCaptureLabel } = useBingCaptureDate(state.lat, state.lng, state.zoom, isOpen)
  // Same idea for plain "ESRI World Imagery" — it's always showing whichever
  // Wayback release is currently newest at this location (see
  // useEsriLiveCaptureDate's own doc comment), so it has a real capture date
  // too, not just a static "always current" implication.
  // Only while a view actually shows it: the lookup is a Wayback walk (the
  // release list, then dozens of tilemap requests per place), and with the
  // section open it ran on every move whatever basemap was picked.
  const esriShown = (["", "A", "B", "C", "D", "E", "F", "G", "H"] as const).some(
    (side) => stateField(state, side ? viewFieldName(side as ViewId, "basemapSource", true) : "basemapSource") === "esri",
  )
  // Nor with the timeline's Wayback pill off (any view's, when unsynced).
  const timelineSyncEnabled = useAtomValue(historicalTimelineSyncAtom)
  const waybackTimelineOn = timelineSourceOn(state as Record<string, unknown>, "wayback", VIEW_IDS, !!state.basemapPerView && state.splitStyle !== "off" && !timelineSyncEnabled)
  const esriAuto = esriShown && waybackTimelineOn
  const { label: esriAutoLabel } = useEsriLiveCaptureDate(state.lat, state.lng, state.zoom, isOpen && esriAuto)
  // When the date is not resolved on its own, a "?" button resolves it once,
  // for the view's centre and zoom at the click; map moves don't refetch it.
  const [esriManual, setEsriManual] = useState<{ label: string | null; loading: boolean }>({ label: null, loading: false })
  const resolveEsriDate = useCallback(() => {
    setEsriManual((m) => ({ ...m, loading: true }))
    resolveEsriLiveCaptureDate(state.lat, state.lng, state.zoom)
      .then((meta) => setEsriManual({ label: meta?.label ?? "unknown", loading: false }))
      .catch(() => setEsriManual({ label: "unknown", loading: false }))
  }, [state.lat, state.lng, state.zoom])
  const esriCaptureLabel = esriAuto ? esriAutoLabel : esriManual.label
  const esriDateButton = esriAuto ? null : (
    <Tip content="Find the capture date of Esri imagery at the map centre">
      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 cursor-pointer text-muted-foreground" aria-label="Find the capture date of Esri imagery at the map centre"
        disabled={esriManual.loading} onClick={resolveEsriDate}>
        {esriManual.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CircleHelp className="h-4 w-4" />}
      </Button>
    </Tip>
  )

  const visibleBuiltinOptions = useMemo(
    () => BUILTIN_BASEMAP_OPTIONS.filter((o) => hasEntryKey(o, { hereKey, mapboxKey, maptilerKey })),
    [hereKey, mapboxKey, maptilerKey],
  )

  const basemapSourceOptions = useMemo(() => [
    ...visibleBuiltinOptions,
    ...customBasemapSources.map(s => ({ value: s.id, label: s.name }))
  ], [visibleBuiltinOptions, customBasemapSources])

  const sourceKeys = useMemo(() => basemapSourceOptions.map(b => b.value), [basemapSourceOptions])

  const cycleBasemapSource = useCallback((direction: number) => {
    const currentIndex = sourceKeys.indexOf(state.basemapSource)
    const newIndex = (currentIndex + direction + sourceKeys.length) % sourceKeys.length
    setState({ basemapSource: sourceKeys[newIndex] })
  }, [state.basemapSource, sourceKeys, setState])

  // Split screen always wants a per-side basemap — no reason to ever be in
  // "Simple" (one shared cycling control) while actually looking at two+
  // panes, so this reads as per-view regardless of the persisted
  // basemapPerView flag whenever split is on (see the hidden-toggle
  // comment below), without needing to overwrite that flag itself.
  const isSplit = state.splitStyle !== "off"
  const perViewEffective = state.basemapPerView || isSplit

  return (
    <Section id="tour-basemap-section" title="Basemaps and Overlays" isOpen={isOpen} onOpenChange={onOpenChange} withSeparator={withSeparator} pulseKey="showRasterBasemap">
      <Collapsible open={isWorldwideOpen} onOpenChange={setIsWorldwideOpen}>
        <div className="flex items-center justify-between gap-2">
          <CollapsibleTrigger className="flex-1 min-w-0 text-left cursor-pointer">
            <GroupHeading>Default Basemaps</GroupHeading>
          </CollapsibleTrigger>
          <div className="flex items-center gap-3 shrink-0">
            {/* Meaningless once the viewport itself is already split — split
                screen obviously wants a per-side basemap, so this toggle
                just disappears and perViewEffective below (being split
                already implies "Split") takes over instead of asking the
                user to also flip a second, redundant switch. */}
            {!isSplit && (
              <div className="flex items-center gap-2 cursor-pointer">
                <Label htmlFor="basemap-per-view" className="text-xs text-muted-foreground cursor-pointer">Simple</Label>
                <Switch
                  id="basemap-per-view"
                  checked={state.basemapPerView || false}
                  onCheckedChange={(checked) => setState({ basemapPerView: checked })}
                  className="h-5 w-9 bg-muted data-checked:bg-primary rounded-full p-1 cursor-pointer border-transparent"
                />
                <Label htmlFor="basemap-per-view" className="text-xs text-muted-foreground cursor-pointer">Split</Label>
              </div>
            )}
            <CollapsibleTrigger className="cursor-pointer">
              <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isWorldwideOpen ? "rotate-180" : ""}`} />
            </CollapsibleTrigger>
          </div>
        </div>

        <CollapsibleContent className="space-y-2 pt-1 pl-2.5">
          {/* Historical mode has exactly one visualization mode (this
              basemap) at full opacity by construction — nothing else to
              blend it against, so the slider has no effect to show for. */}
          {!historicalMode && (
            <SliderControl
              label="Basemap Opacity"
              value={state.basemapSourceOpacity * 100}
              onChange={(v) => setState({ basemapSourceOpacity: v / 100 })}
              min={0} max={100} step={5}
              suffix="%"
              sliderId="raster-basemap-opacity"
            />
          )}

          {perViewEffective ? (
            isSplit ? (
              <div className="space-y-1.5">
                {visibleBuiltinOptions.map(({ value, label }) => {
                  // Terrain mode's own split (Overlay or Side) is always
                  // forced to 2x1 (see TerrainViewer's effectiveGridLayout),
                  // but state.gridLayout itself isn't reset on a mode
                  // switch — without the !historicalMode check here, this
                  // picker kept showing whichever grid (e.g. 3x2, A-F) was
                  // last picked in Historical mode even after the map
                  // itself had already collapsed back to just A/B.
                  const gridLayout: GridLayoutId = state.splitStyle === "overlay" ? "2x1" : (state.gridLayout ?? "2x1")
                  const setAllViewsToThisSource = () => {
                    const patch: Record<string, string> = {}
                    for (const side of activeViews(gridLayout)) patch[basemapFieldFor(state, side)] = value
                    setState(patch)
                  }
                  return (
                    <div key={value} className="flex items-center gap-2 min-w-0 min-h-8">
                      <SourceGridToggle
                        gridLayout={gridLayout}
                        // The field each view reads: view A's is the plain
                        // basemapSource while basemapPerView is off, even in a
                        // split (it used to write basemapSourceA, which A
                        // does not read then: picking A's basemap did nothing).
                        isActive={(side: ViewId) => stateField(state, basemapFieldFor(state, side)) === value}
                        onSelect={(side: ViewId) => setState({ [basemapFieldFor(state, side)]: value })}
                      />
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Label
                              className="flex-1 text-sm truncate min-w-0 cursor-pointer"
                              onClick={setAllViewsToThisSource}
                            >
                              {label}
                              {value === "bing" && bingCaptureLabel && (
                                <span className="ml-1.5 text-[10px] text-muted-foreground font-normal tabular-nums">({bingCaptureLabel})</span>
                              )}
                              {value === "esri" && esriCaptureLabel && (
                                <span className="ml-1.5 text-[10px] text-muted-foreground font-normal tabular-nums">({esriCaptureLabel})</span>
                              )}
                            </Label>
                          }
                        />
                        <TooltipContent><p>Set all views to {label}</p></TooltipContent>
                      </Tooltip>
                      {value === "esri" && esriDateButton}
                      <BuiltinSourceInfoButton id={value} name={label} />
                    </div>
                  )
                })}
                <OsmBuildingsRow />
              </div>
            ) : (
              <div className="space-y-1">
                {/* min-h-8: every row is as tall as the ones carrying the
                    info button (h-8, the built-ins with a record: not
                    Historical, OSM or None), and as the user's own source
                    rows below. */}
                <RadioGroup value={stateField<string>(state, basemapFieldFor(state, "A"))} onValueChange={(value) => setState({ [basemapFieldFor(state, "A")]: value })} className="gap-2">
                  {visibleBuiltinOptions.map(({ value, label }) => (
                    <div key={value} className="flex items-center gap-2 min-w-0 min-h-8">
                      <RadioGroupItem value={value} id={`basemap-source-${value}`} className="cursor-pointer shrink-0" />
                      <Label htmlFor={`basemap-source-${value}`} className="flex-1 text-sm cursor-pointer truncate min-w-0">
                        {label}
                        {value === "bing" && bingCaptureLabel && (
                          <span className="ml-1.5 text-[10px] text-muted-foreground font-normal tabular-nums">({bingCaptureLabel})</span>
                        )}
                        {value === "esri" && esriCaptureLabel && (
                          <span className="ml-1.5 text-[10px] text-muted-foreground font-normal tabular-nums">({esriCaptureLabel})</span>
                        )}
                      </Label>
                      {value === "esri" && esriDateButton}
                      <BuiltinSourceInfoButton id={value} name={label} />
                    </div>
                  ))}
                </RadioGroup>
              <OsmBuildingsRow />
              </div>
            )
          ) : (
            // Simple: one cycling select, and the (i) of the basemap it
            // is on (nothing for Historical, OSM, None or a user's source,
            // whose own row below carries it).
            <div className="flex items-center gap-1 min-w-0">
              <div className="flex-1 min-w-0">
                <CycleButtonGroup
                  value={state.basemapSource}
                  options={basemapSourceOptions}
                  onChange={(v) => setState({ basemapSource: v })}
                  onCycle={cycleBasemapSource}
                />
              </div>
              <BuiltinSourceInfoButton id={state.basemapSource} name={basemapSourceOptions.find((o) => o.value === state.basemapSource)?.label ?? state.basemapSource} />
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
      <DeshadowControls state={state} setState={setState} mapRef={mapRef} />
      <BasemapByodSection state={state} setState={setState} mapRef={mapRef} />
    </Section>
  )
}
