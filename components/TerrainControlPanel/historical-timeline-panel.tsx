import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import { customBasemapSourcesAtom } from "@/lib/settings-atoms"
import { TIMELINE_CATALOGS, TIMELINE_CATALOG_BY_ID, isStacCatalogId, isStacBackedCatalog, isCatalogBasemapId, isPickableTick, countNoImage, catalogOfBasemapId, catalogBasemap, loadCatalogTicks, catalogCut, catalogUndatedItems, catalogFootprintsAtom, catalogStatusAtom, catalogItemsAtom, catalogUndatedAtom, catalogPickRequestAtom, catalogTick, historicalTimelineGroupOn, type CatalogItem, type CatalogProgress, type TickMeta } from "@/lib/timeline-catalogs"
import { pushToast } from "@/components/ui/toast"
import { timelineWindowFilterAtom, timelineFollowViewportAtom, tickPicksKeepAtom, timelineItemOutlinesOnAtom, timelineShowUndatedAtom, coverageVisibleAtom, coverageFootprintsDrawnAtom, timelineMinCoverAtom, timelineMinInViewAtom } from "@/lib/settings-atoms"
import { itemRefOf, noteSourceUrls, tickItemRef } from "@/lib/catalog-item-ref"
import { itemOverlapStats } from "@/lib/coverage-in-view"
import { bboxOutline } from "@/lib/item-footprint"
import { keptAsOverlay, ownTicksOf } from "@/lib/own-ticks"
import { stacCutText, type StacCut } from "@/lib/stac-crawl"
import { StacPartialError } from "@/lib/stac-dated"
import { partialFlushMs, thinTicks } from "@/lib/timeline-thin"
import { overlayPillsByTick, sameOverlayItem, stackPills, OVERLAY_PILL_PX, undatedItemsShown, passesOverlap, firstLandingTick, type OverlayPill, type PillPos } from "@/lib/timeline-pills"
import { timelineItemOutlines, timelineItemOutlinesAtom, timelineHoveredItemAtom, outlinesKey } from "@/lib/timeline-item-outlines"
import { TickCard } from "./tick-card"
import { sourceLabelParts, viewSourceLabels, type SourceLabelParts } from "@/lib/view-source-label"
import { VideoTimelineBracket } from "./video-timeline-bracket"
import { PlanetTileCounter } from "./planet-tile-counter"
import { NATIONAL_SOURCE_BY_ID } from "@/lib/national-historical"
import { TimelineCatalogPicker } from "./timeline-catalog-picker"
import { ELI_BASEMAP_PREFIX, isEliBasemapId, eliLayerIdOf, eliLayerAsBasemap } from "@/lib/eli-timeline"
import type React from "react"
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useAtom, useSetAtom, useAtomValue } from "jotai"
import { ChevronDown, ChevronLeft, ChevronRight, Link2, Settings2, Loader2, TriangleAlert, ArrowDownNarrowWide, History, Columns2, Layers2, X, Info } from "lucide-react"
import type { MapRef } from "react-map-gl/maplibre"
import { cn } from "@/lib/utils"
import { formatUtcDate, hasUtcTime } from "@/lib/date-input"
import { track } from "@/lib/analytics"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { OpenInLinksButton } from "./open-in-links"
import { useWaybackItemsWithLocalChanges, useWaybackRealCaptureDates, sortByDateAscending, pinWaybackRelease } from "@/lib/wayback"
import { useGeHistoricalDates } from "@/lib/ge-historical"
import { useBingCaptureDate } from "@/lib/bing"
// The dates known without a request (HLS's monthly cadence, Planet's months,
// EOX's years) come from the dated imagery schema; Wayback, Google Earth and
// Bing are walked live per place by their hooks above and below.
import { fixedDatedTicks, findDatedImagery } from "@/lib/dated-imagery"
import { discreteTracksAtom, type DiscreteTrack } from "@/lib/keyframe-steps"
import { TIMELINE_SOURCE_IDS, resolveActiveHistoricalSource, timelineSourceListFor, timelineSourceOnIn } from "@/lib/historical-sources"
import { planetKeyAtom, timelineWindowRequestAtom, timelineViewWindowAtom, activeViewAtom, historicalTimelineSyncAtom } from "@/lib/settings-atoms"
import { historicalTimelinePanelHeightAtom, sideColorOverridesAtom, colorizeMapBordersAtom, timelineActiveSideAtom, timelineActiveOverlayAtom, profileDockHeightAtom, profileDockLiftPx, bottomSheetBarHeightAtom, BOTTOM_SHEET_STACK_GAP_PX } from "@/lib/layout-constants"
import { GRID_LAYOUTS, timelineViews, viewFieldName, VIEW_IDS, effectiveSideColor, tintedCompositeOn, type GridLayoutId, type ViewId, permuteViewsUpdates } from "@/lib/grid-layouts"
import { isSidebarOpenAtom } from "@/components/TerrainControlPanel/TerrainControlPanel"
import { useIsMobile } from "@/hooks/use-mobile"
import { Tip } from "@/components/ui/tooltip"
import { BuiltinSourceInfoDialog, hasBuiltinSourceInfo, type BuiltinSourceRef } from "./builtin-source-info"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Checkbox } from "@/components/ui/checkbox"
import { withRasterBasemapOn } from "@/lib/raster-auto-on"

// historicalTimelineSyncAtom lives in lib/settings-atoms.ts: TerrainViewer
// reads it too (which pill list gates the live Esri date's Wayback walk).

// Minimum pixel gap between two adjacent year labels before the later one is
// dropped — same idea as a chart axis thinning its tick labels, so a dense
// multi-decade range never renders overlapping text.
const MIN_YEAR_LABEL_GAP_PX = 32

// Registry of aggregatable timeline sources — the pill row below toggles
// membership in state.timelineSources (or its per-side A-F variants), and
// each tick is colored by its source so a merged wayback+HLS timeline still
// reads as two distinct series. resClass is a coarse, per-SOURCE (not
// per-tile) resolution bucket used by the VHR/Medium chips below —
// Wayback/GE Historical/Bing are all sub-meter-ish "very high resolution"
// mosaics, while HLS (Landsat/Sentinel-2, 10-30m) and Planet (~4.7m
// PlanetScope) read as coarser "medium" imagery next to them. Object order
// here is also the pill row's display order.
//
// Colors are each source's own brand color where one applies, pastelized
// (Esri green, Google blue) — Bing's own teal read too close to both of
// those side by side, so it takes the purple originally picked for HLS
// instead; HLS/Planet/EOX (none with one clean owning brand, or whose real
// brand color would've clashed) get distinct neutral pastels — orange,
// pink, red — chosen so all 6 remain clearly distinguishable next to each
// other. Pill "active" text uses a dark slate instead of white (see the
// pill button below) since white-on-pastel has poor contrast.
// label is the short pill/caption text; fullLabel is what shows in the
// pill's own hover tooltip — a few of these (Google Earth, EOX, HLS) got
// shortened to keep the pill row from wrapping, so the full descriptive
// name needs to live somewhere still discoverable.
/** The timeline source of the user's own dated sources (their ticks' `ref` is the source's id). */
const OWN_SOURCE = "own"
type SourceConfig = { label: string; fullLabel: string; shortLabel: string; color: string; resClass: "vhr" | "medium" }
const BUILTIN_SOURCE_CONFIG: Record<string, SourceConfig> = {
  // shortLabel is just the provider name, no product qualifier — used by
  // TerrainViewer.tsx's "Show Capture Date" pill in its "source + date" mode,
  // where space is tight and the provider alone is enough context.
  wayback: { label: "ESRI Wayback", fullLabel: "ESRI World Imagery Wayback", shortLabel: "ESRI", color: "#cbe4bd", resClass: "vhr" }, // Esri green (#7ebc59), pastelized
  "ge-historical": { label: "Google Earth", fullLabel: "Google Earth Historical", shortLabel: "Google", color: "#aecbfa", resClass: "vhr" }, // Google's own Material "blue-100"
  bing: { label: "Bing Single", fullLabel: "Bing Maps (single current mosaic)", shortLabel: "Bing", color: "#c4b5fd", resClass: "vhr" }, // pastel purple (too close to Esri/Google's own teal otherwise)
  planet: { label: "Planet Monthly", fullLabel: "Planet Global Monthly Basemap", shortLabel: "Planet", color: "#fdba74", resClass: "medium" }, // pastel orange
  "eox-s2": { label: "EOX Sentinel 2", fullLabel: "EOX Sentinel-2 Cloudless (Yearly)", shortLabel: "EOX", color: "#fca5a5", resClass: "medium" }, // pastel red
  hls: { label: "NASA HLS", fullLabel: "NASA Harmonized Landsat Sentinel-2", shortLabel: "NASA", color: "#f9a8d4", resClass: "medium" }, // pastel pink
  // The user's own sources with a capture date (RasterSourceEntry.captureDate,
  // read from a COG's header or set in its dialog): one tick each, always
  // shown (no pill in the Sources select), slate grey.
  [OWN_SOURCE]: { label: "My sources", fullLabel: "Your own sources with a capture date", shortLabel: "Mine", color: "#cbd5e1", resClass: "vhr" },
  // Dated layers of the OSM Editor Layer Index covering the view (orthophotos
  // and historical maps): off by default, since it loads the index.
  // Catalog sources (lib/timeline-catalogs.ts): picked from the Catalogs
  // tree, not the pill row (see visibleSourceIds).
  ...Object.fromEntries(TIMELINE_CATALOGS.map((c) => [c.id, { label: c.label, fullLabel: c.note, shortLabel: c.short, color: c.color, resClass: c.resClass ?? ("vhr" as const) }])),
}
// The STAC catalogs the visitor attached (My catalogs, lib/timeline-catalogs.ts)
// are not a fixed list: their config is made from the catalog's definition
// when first asked for (the definition comes from the stored entry, or from
// the id alone for a link from another browser).
const stacSourceConfigs = new WeakMap<object, SourceConfig>()
export const SOURCE_CONFIG: Record<string, SourceConfig> = new Proxy(BUILTIN_SOURCE_CONFIG, {
  get: (t, k) => {
    if (typeof k !== "string") return undefined
    if (t[k]) return t[k]
    const def = isStacCatalogId(k) ? TIMELINE_CATALOG_BY_ID[k] : undefined
    if (!def) return undefined
    let cfg = stacSourceConfigs.get(def)
    if (!cfg) { cfg = { label: def.label, fullLabel: def.note, shortLabel: def.short, color: def.color, resClass: def.resClass ?? "vhr" }; stacSourceConfigs.set(def, cfg) }
    return cfg
  },
})
const SOURCE_IDS = Object.keys(BUILTIN_SOURCE_CONFIG).filter((id) => id !== OWN_SOURCE)
/** The axis's marks, drawn again only when one of `deps` changes: a hover
 *  opens the tick card, which renders the panel, and up to a thousand marks
 *  stood in that render. Everything `draw` reads that can change is in `deps`. */
const DrawnOnChange = memo(function DrawnOnChange({ draw }: { deps: readonly unknown[]; draw: () => React.ReactNode }) { return <>{draw()}</> },
  (a, b) => a.deps.length === b.deps.length && a.deps.every((d, i) => Object.is(d, b.deps[i])))
/** The resolution class the VHR / Medium res pills filter on: a STAC tick
 *  is judged by its item's gsd (1 m/px and finer is VHR: a 50 cm SkySat
 *  scene, a drone upload; a 3 m PlanetScope scene is medium), everything
 *  else by its source. Only STAC catalogs: the other catalogs' gsd is
 *  derived from a tile zoom (an ELI layer at maxzoom 16 read as 2.4 m), and
 *  judging by it hid IGN's layers under the VHR pill. */
const tickResClass = (t: { source: string; meta?: { gsd?: number } }): "vhr" | "medium" | undefined =>
  isStacBackedCatalog(t.source) && typeof t.meta?.gsd === "number" && t.meta.gsd > 0 ? (t.meta.gsd > 1 ? "medium" : "vhr") : SOURCE_CONFIG[t.source]?.resClass

// Under this header width (a narrow docs embed, a phone, a squeezed panel)
// the "Historical Timeline" title is hidden so the Sources select and the
// Catalogs button keep the room. Both are the same at every width; only how
// much of them shows changes. A phone (below `sm:`) is always narrow.
const COMPACT_SOURCES_BELOW_PX = 560

/** Whether an element is narrower than `px`, followed with a
 *  ResizeObserver (a container query, readable by the render). `el` is the
 *  element from a callback ref, so it follows a remount. */
function useNarrowerThan(el: HTMLElement | null, px: number): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (!el) return
    const check = () => setNarrow(el.getBoundingClientRect().width < px)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, px])
  return narrow
}

/** Whether `content` (laid out at its natural width, e.g. an invisible nowrap
 *  copy) fits in `box`'s width. Both are followed with one ResizeObserver, so
 *  a font load, a label change or a resize re-checks it without polling. The
 *  box's width must not depend on what is rendered in it (a flex-basis-0
 *  item), or the answer would feed back into the measure. */
function useFitsIn(box: HTMLElement | null, content: HTMLElement | null): boolean {
  const [fits, setFits] = useState(true)
  useEffect(() => {
    if (!box || !content) return
    const check = () => setFits(content.offsetWidth <= box.clientWidth)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(box)
    ro.observe(content)
    return () => ro.disconnect()
  }, [box, content])
  return fits
}

const RESOLUTION_CLASSES: { id: "vhr" | "medium"; label: string }[] = [
  { id: "vhr", label: "VHR" },
  { id: "medium", label: "Medium res" },
]

// `ref`: for ELI ticks, the layer the tick stands for (several can share a date).
type TimelineTick = { source: string; key: number; dateMs: number; label: string; ref?: string; meta?: import("@/lib/timeline-catalogs").TickMeta
  /** Wayback: placed at the layer's release date until its imagery date arrives. */
  provisional?: boolean
  /** Not a tick: where a view's handle waits, at its own date, while ESRI's ticks load. */
  placeholder?: boolean
  releaseNum?: number }

/** A tick's extent: its registered basemap's, else the one it carries (an ELI
 *  layer, an item without a published image, a source of the user's). */
const tickBounds = (t: TimelineTick): [number, number, number, number] | undefined => (t.ref ? catalogBasemap(t.ref)?.bounds : undefined) ?? t.meta?.bounds

// A catalog or ELI tick stands for one named item: its name, without the
// "OAM · " prefix the loaders put first. Null for the date-only sources.
function tickItemName(t: TimelineTick): string | null {
  if (!(t.source in TIMELINE_CATALOG_BY_ID)) return null
  const short = SOURCE_CONFIG[t.source]?.shortLabel
  return short && t.label.startsWith(`${short} · `) ? t.label.slice(short.length + 3) : t.label
}
/** The tick card's item line: the item's name without its date, which the
 *  card's headline already gives ("PEH 2023-12-19" over
 *  "20231219_071604_ssc12_u0002", not "… · 2023-12-19" again). */
function tickCardItemName(t: TimelineTick): string | null {
  // A source of the user's: the name they gave it, whole.
  if (t.source === OWN_SOURCE) return t.label
  const name = tickItemName(t)
  if (!name) return null
  return sourceLabelParts(`_ · ${name}`).items.join(" · ") || null
}
/** "ELI 2020-12", "OAM 2023-04-18": the source and its date, the tick's headline. */
function tickHeadline(t: TimelineTick): string {
  const iso = new Date(t.dateMs).toISOString()
  // Daily captures (drone, disaster) keep the day; yearly series the year.
  const jan1 = iso.slice(5, 10) === "01-01" && !hasUtcTime(t.dateMs)
  const date = t.source === OWN_SOURCE ? iso.slice(0, 10) : t.source in TIMELINE_CATALOG_BY_ID ? (jan1 ? iso.slice(0, 4) : iso.slice(0, 10)) : iso.slice(0, 7)
  return `${SOURCE_CONFIG[t.source]?.shortLabel ?? t.source} ${date}`
}

// Zoom-window bounds for the mousewheel handler below — a floor so the
// visible span never collapses to near-nothing (even Wayback rarely has
// multiple releases closer than ~2 weeks apart at one spot), a factor
// controlling how much each wheel tick zooms by.
const MIN_VISIBLE_SPAN_MS = 1000 * 60 * 60 * 24 * 14
const ZOOM_FACTOR = 0.85
// How far the zoom-out limit (and the pan-gutter's own 100%-width extent)
// reaches PAST the true oldest/newest tick on each side — without this, the
// two extreme ticks sit exactly at frac 0/1, pinned right against the
// track's edge with no breathing room, and half a handle can render clipped
// off the visible track. 10% of the true span per side, but capped at 6
// months — a flat 10% is fine for a typical multi-year span, but for a very
// long one (e.g. a 1945-2025 GE Historical outlier) it let the zoomed-out
// view pan years past both real ends (8 years each side for an 80-year
// span). Whichever of the two is smaller applies, so a short span still
// gets its full proportional padding instead of being swallowed by a fixed
// cap sized for decades-long spans.
const ZOOM_OUT_PADDING_FRACTION = 0.1
const ZOOM_OUT_PADDING_MAX_MS = 1000 * 60 * 60 * 24 * 182.5 // ~6 months
// How long a gap between wheel events ends the current pan/zoom gesture and
// lets the next event's own deltaX/deltaY ratio re-decide the mode — see
// wheelGestureRef above.
const WHEEL_GESTURE_TIMEOUT_MS = 200
// How much an off-screen handle's chevron click grows the view window by,
// on the side the handle is actually off-screen toward — see
// expandViewWindowToward below.
const CHEVRON_EXPAND_FRACTION = 0.2

const PAGE_LOADED_MS = Date.now()
// The year axis's mark steps (see yearMarks in the panel).
const YEAR_STEPS = [1, 2, 5, 10, 20, 25, 50, 100]
const MONTH_STEPS = [1, 2, 3, 6] // ascending: the first that fits is the finest
// Below a month: 14-, 7-, 2- and 1-day marks (the wheel zoom floors the
// window at 14 days, so day marks are what a fully zoomed-in axis shows).
const DAY_STEPS = [1, 2, 7, 14]
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
// The pill's own pastel green is too faint for a thin tick, dashed above all.
const WAYBACK_TICK_COLOR = "#b0d5aa"
// The dashes run end to end, the middle two shorter: 8-3-7-3-7-3-8 of a 40 px tick.
const tickDashes = (color: string) => `linear-gradient(to bottom, ${[[0, 8], [11, 18], [21, 28], [31, 39]].map(([a, b], i) => `${i ? `transparent ${a}px, ` : ""}${color} ${a}px, ${color} ${b}px, transparent ${b}px`).join(", ")})`
const WAYBACK_DASHES = tickDashes(WAYBACK_TICK_COLOR)

// A Wayback tick's own release/mosaic label (t.label, from releaseDateLabel)
// is a catalog-wide publish date — the REAL per-tile imagery date can differ
// (see lib/wayback.ts) and is what the tick is POSITIONED at once known (see
// useWaybackRealCaptureDates in the parent). Until then the tick stands at the
// release date, dashed, and says so; Esri has no date for a few, and those stay.
const WaybackTickMark: React.FC<{ tick: TimelineTick; leftPct: number; activeSides: ViewId[]; dateLoading: boolean; onSelect: () => void }> = ({ tick, leftPct, activeSides, dateLoading, onSelect }) => {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={
          <div
            // stopPropagation so this exact tick is what gets picked, even
            // when it happens to sit at (or very near) the same pixel as a
            // tick from another source — the track's own onPointerDown below
            // otherwise resolves by nearest-pixel across EVERY source, and a
            // strict "<" tie-break there always keeps whichever tick sorted
            // earliest (Wayback/HLS/GE before Bing), silently making a
            // source unclickable whenever its one tick coincides with an
            // earlier-sorted one (Bing's single "current" date landing on
            // the same day as Wayback's/GE's own latest, in particular).
            onPointerDown={(e) => { e.stopPropagation(); onSelect() }}
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-11 cursor-pointer"
            data-wayback-release={tick.releaseNum}
            style={{ left: `${leftPct}%` }}
          >
            <div
              className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-10 mx-auto w-1"
              style={tick.provisional
                ? { background: WAYBACK_DASHES }
                : { backgroundColor: WAYBACK_TICK_COLOR }}
            />
          </div>
        }
      />
      {/* Date first, then source, then which view(s) (if any) it's active
          on — same order as the generic tick tooltip below. */}
      <TooltipContent>
        <div>{tick.provisional ? `Layer released ${tick.label}` : formatUtcDate(tick.dateMs)}</div>
        <div>{SOURCE_CONFIG.wayback.label}</div>
        <div className="text-[10px] text-gray-400 mt-0.5">{tick.provisional ? (dateLoading ? "Imagery date loading: this is the layer's release date, not the capture." : "Esri gives no imagery date here: this is the layer's release date, not the capture.") : `Mosaic: ${tick.label}`}</div>
        {activeSides.length > 0 && <div className="text-[10px] text-gray-400">Map {activeSides.join(", ")}</div>}
      </TooltipContent>
    </Tooltip>
  )
}

export const HistoricalTimelinePanel: React.FC<{ state: AppState; setState: SetAppState; mapRef: React.RefObject<MapRef | null>; viewMapRefs?: Partial<Record<ViewId, React.RefObject<MapRef | null>>> }> = ({ state, setState, mapRef, viewMapRefs }) => {
  const collapsed = !!state.historicalTimelineCollapsed
  const setCollapsed = useCallback((v: boolean) => setState({ historicalTimelineCollapsed: v }), [setState])
  const [activeSide, setActiveSide] = useAtom(timelineActiveSideAtom)
  // The selected overlay pill (a catalog item id), or null when the
  // selection is the view's handle: the arrow keys move whichever is
  // selected, the handle through every tick, the pill through the catalog
  // items. Pressing a handle, the map pane's pill or a tick selects the
  // handle again.
  const [activeOverlay, setActiveOverlay] = useAtom(timelineActiveOverlayAtom)
  // The view selected on the map (its pane's pill): a handle press selects
  // it too, an overlay pill press clears it, so one thing is selected.
  const setActiveView = useSetAtom(activeViewAtom)
  const [syncEnabled, setSyncEnabled] = useAtom(historicalTimelineSyncAtom)
  const [sideColorOverrides] = useAtom(sideColorOverridesAtom)
  // A plain user setting in every app mode (URL field colorizeMapBorders,
  // mirrored by the atom in TerrainViewer.tsx): the handles and captions
  // take the same per-view colors as the map borders, or none when off.
  const [colorizeMapBorders] = useAtom(colorizeMapBordersAtom)
  // Per-side identity colors are meaningless once the map borders they're
  // meant to match are off — undefined here signals every caller (handle
  // chips, side-picker buttons, A/B captions) to fall back to a plain
  // primary-colored/neutral look instead of a per-view hue nothing on the
  // map actually shows anymore.
  // B shows the opposite of A's color under a tinted change composite.
  const tintedComposite = tintedCompositeOn(state)
  const colorFor = useCallback((side: ViewId): string | undefined =>
    colorizeMapBorders ? effectiveSideColor(side, sideColorOverrides, tintedComposite) : undefined,
  [colorizeMapBorders, sideColorOverrides, tintedComposite])
  // Expanded by default: title + source/resolution pills + sync/side-picker
  // shown. Toggled off via the cog button for a minimal header (just a small
  // floating cog+collapse cluster hovering over the track's top-right
  // corner, no separate title/pills row at all). Lifted to shared state
  // (not local) — TerrainViewer needs to know it too, since the panel is
  // visibly shorter in minimal mode and the minimap/scale/attribution
  // clearance above it differs between the two.
  const controlsExpanded = state.historicalControlsExpanded !== false
  const setControlsExpanded = useCallback((updater: boolean | ((v: boolean) => boolean)) => {
    const next = typeof updater === "function" ? updater(controlsExpanded) : updater
    setState({ historicalControlsExpanded: next })
  }, [controlsExpanded, setState])
  const [trackWidth, setTrackWidth] = useState(0)
  const setPanelHeight = useSetAtom(historicalTimelinePanelHeightAtom)
  // null = full extent (no zoom applied) — see the wheel-zoom handler below.
  const [viewWindow, setViewWindow] = useState<{ min: number; max: number } | null>(null)
  // See the DEFAULT_VIEW_FLOOR_MS/defaultMin/effectiveMin comments further
  // down — a plain ref (not state) since it only ever needs to be read
  // during the SAME render pass whose triggering action (a wheel event, a
  // gutter drag) already calls setViewWindow and forces that re-render.
  const hasZoomedRef = useRef(false)
  // A continuous trackpad two-finger swipe rarely has PURE deltaX — tiny
  // deltaY noise on individual events means a per-event `abs(deltaX) >
  // abs(deltaY)` check can flip between the pan and zoom branches below
  // several times within what's really one gesture, each flip changing the
  // view a different (wrong) way — reads as a stutter/jitter rather than a
  // smooth pan. Locking the whole gesture to whichever mode its FIRST event
  // looked like, and only re-deciding after a real pause (no wheel events
  // for WHEEL_GESTURE_TIMEOUT_MS), keeps one swipe consistently doing one
  // thing.
  const wheelGestureRef = useRef<{ mode: "pan" | "zoom"; lastEventTime: number } | null>(null)
  // The track's own bounding rect, measured once per gesture (on its first
  // event) and reused for every subsequent event in that same gesture rather
  // than re-measured on every single wheel tick — a fast trackpad's momentum-
  // decay tail can fire dozens of events a second, and layout stays put for
  // the gesture's whole duration (nothing else resizes the panel while the
  // user is actively scrolling it), so the repeated getBoundingClientRect()
  // calls were pure unnecessary layout-read cost landing right in the
  // highest-frequency part of the gesture — exactly where any extra per-event
  // work is most likely to show up as a dropped frame / light stutter.
  const gestureRectRef = useRef<DOMRect | null>(null)
  // `| null` in the generic (not just the initial value) so this stays a
  // MutableRefObject — setTrackRef below needs to assign trackRef.current
  // itself (not just let JSX's `ref={trackRef}` do it), which TS otherwise
  // rejects as read-only on the plain useRef<HTMLDivElement>(null) overload.
  const trackRef = useRef<HTMLDivElement | null>(null)
  // Ctrl+drag on a handle: sweep every OTHER handle on one side of it along
  // by the same number of tick-marks. `snapshot` is frozen at pointerdown —
  // which handles count as "left"/"right" of the dragged one is decided
  // once, from positions at drag START, not recomputed as things move (a
  // handle that gets swept past the dragged one mid-gesture stays swept).
  // `direction` starts at 0 (undecided) and locks to -1/1 on the first
  // pointermove that clears a small dead-zone — this is "the start of the
  // drag indicates which side moves": a left-starting drag only ever
  // affects handles that started left of the dragged one, even if the user
  // later drags back past their starting point.
  const ctrlGroupDragRef = useRef<{
    dragSide: ViewId
    dragOriginalIndex: number
    startClientX: number
    direction: -1 | 0 | 1
    snapshot: { side: ViewId; originalIndex: number }[]
  } | null>(null)
  // Which DOM node the panel itself lives in, plus whether the user's most
  // recent pointerdown anywhere on the page landed inside it — see the
  // ArrowLeft/ArrowRight handler below for why this exists.
  const panelElRef = useRef<HTMLDivElement | null>(null)
  const lastPointerInPanelRef = useRef(false)
  // Drag state for the horizontal pan gutter below the track — a plain ref
  // (not state) since it only needs to survive across pointermove events
  // within one drag gesture, not trigger renders itself.
  // dx accumulates movementX while the pointer is locked (see the track's
  // onPointerDown): the drag has no screen edge, like Blender's wrapped cursor.
  const midPanRef = useRef<{ startClientX: number; startMin: number; widthPx: number; dx: number } | null>(null)
  const gutterDragRef = useRef<{ startClientX: number; startMin: number; gutterWidthPx: number } | null>(null)
  const [planetKey] = useAtom(planetKeyAtom)
  const hasPlanetKey = !!planetKey
  const [isSidebarOpen] = useAtom(isSidebarOpenAtom)
  const isMobile = useIsMobile()
  // The phone-portrait bottom sheet's collapsed bar is the lowest strip, and
  // it already pads the safe area. Over it this panel floats like the sheet:
  // a small gap above the bar, the minimap's side margins (8 px there,
  // BOTTOM_SHEET_EDGE_MARGIN_PX), rounded corners.
  const bottomSheetBarPx = useAtomValue(bottomSheetBarHeightAtom)
  const onBottomSheet = bottomSheetBarPx > 0
  const profileDockLift = profileDockLiftPx(useAtomValue(profileDockHeightAtom), isMobile, bottomSheetBarPx)

  // Grid/dual-mode shape — generalizes the old fixed A/B pair to every
  // active view (A-F) in the current gridLayout. "overlay" always compares
  // exactly 2 views (A/B), and terrain mode is always forced to 2x1 too
  // (it has no grid-layout picker of its own) — same policy as
  // TerrainViewer.tsx's own effectiveGridLayout. Missing the terrain-mode
  // half of that used to leave this reading state.gridLayout's raw stored
  // value directly — switching FROM a historical 3x2 grid TO terrain mode
  // left every one of that grid's 6 views' pills on the timeline, even
  // though TerrainViewer.tsx itself had already collapsed back to 2x1.
  // Since Compare and Blend came to terrain mode, both modes honour the
  // picked grid; only overlay is a fixed pair.
  const gridLayoutForTimeline: GridLayoutId = state.splitStyle === "overlay" ? "2x1" : (state.gridLayout ?? "2x1")
  // Every side beyond A only ever shows as independently-draggable when
  // views are genuinely independent (per-view basemap AND split both on) —
  // in every other mode every side's basemap is identical by construction
  // (see TerrainViewer.tsx), so extra handles would just shadow the first.
  const dualMode = !!state.basemapPerView && state.splitStyle !== "off"
  // Exactly the views the layout shows (lib/grid-layouts.ts timelineViews,
  // the same rule as TerrainViewer's activeViewIds): a view the layout hides
  // never gets a handle or a pill, basemap or overlay.
  const activeViews: ViewId[] = useMemo(() => timelineViews(state), [state.basemapPerView, state.splitStyle, state.gridLayout])
  // Handle letters show whenever views are independent (dual mode) — even
  // with a single showing handle: with A on plain Google and B on Google
  // Historical, the lone handle MUST say "B" or there's no telling which
  // pane it scrubs. Split off = one anonymous view: no letter; its colour
  // follows the same rule as in a split (handleBackground).
  const showHandleLetters = activeViews.length > 1

  // Every catalog's ticks as loaded (declared here: the source lookup below
  // depends on them).
  const [catalogTicks, setCatalogTicks] = useState<Record<string, TimelineTick[]>>({})
  // A view's source, as the timeline names it: a basemap set by the raw
  // address of a catalog item (basemapSourceA=https://…/scene.tif, a link
  // from a STAC browser or the Library) is that item's tick ref once its
  // catalog has loaded (lib/catalog-item-ref.ts), so the view gets its pill
  // on the tick. Until 2026-12-14 only a catalog id matched, so a Planet
  // Eyes on Heritage scene set by its COG address had no pill.
  // A source of the user's (a BYOD COG, a Library entry) reading a catalog
  // item's file is that item too (itemRefOf): its addresses noted here,
  // before anything below matches ids to ticks.
  const userBasemaps = useAtomValue(customBasemapSourcesAtom)
  useMemo(() => noteSourceUrls(userBasemaps), [userBasemaps])
  // ELI was a pill before it joined the catalogs: an old link's pill still
  // selects it.
  const selectedCatalogs: string[] = useMemo(() => {
    const ids: string[] = [...(state.timelineCatalogs ?? [])]
    const legacyEli = (state.timelineSources ?? []).includes("eli") || activeViews.some((side) => (stateField<string[]>(state, viewFieldName(side, "timelineSources", true)) ?? []).includes("eli"))
    if (legacyEli && !ids.includes("eli")) ids.push("eli")
    return ids
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(state.timelineCatalogs ?? []).join(","), state, activeViews.join(",")])
  // The user's own sources with a capture date: a tick each (OWN_SOURCE),
  // whatever the place (the overlap filters judge them by their extent). One
  // whose item a catalog that is on lists has that catalog's tick instead
  // (lib/own-ticks.ts).
  const ownTicks = useMemo<TimelineTick[]>(
    () => ownTicksOf<TickMeta>(userBasemaps, selectedCatalogs.flatMap((id) => catalogTicks[id] ?? []), OWN_SOURCE, (item) => ({ meta: catalogTick(item)?.meta, bounds: catalogBasemap(item)?.bounds })),
    [userBasemaps, catalogTicks, selectedCatalogs],
  )
  // By the item each stands for, as activeBasemapSourceFor names a view's.
  const ownTickByItem = useMemo(() => new Map(ownTicks.map((t) => [tickItemRef(t)!, t])), [ownTicks])
  const activeBasemapSourceFor = useCallback((side: ViewId) => itemRefOf(resolveActiveHistoricalSource(
    stateField<string>(state, viewFieldName(side, "basemapSource", state.basemapPerView)) ?? "",
    stateField<string>(state, viewFieldName(side, "historicalActiveSource", state.basemapPerView)) ?? "",
  // eslint-disable-next-line react-hooks/exhaustive-deps
  )), [state, catalogTicks, userBasemaps])
  const isHistoricalFor = useCallback((side: ViewId) => { const a = activeBasemapSourceFor(side); return TIMELINE_SOURCE_IDS.has(a) || isEliBasemapId(a) || isCatalogBasemapId(a) || ownTickByItem.has(a) }, [activeBasemapSourceFor, ownTickByItem])
  // A view only ever gets a handle/pill once it's ACTUALLY on a historical
  // source — a dual-mode view sitting on a plain basemap (e.g. B on Google
  // Hybrid while A is historical) has no real date to show, so it's dropped
  // entirely rather than showing a placeholder/preview pill for a source
  // it isn't even on yet.
  const showFor = isHistoricalFor
  // The source browsed/displayed for each view. Bing bypasses the
  // "historical" indirection entirely (buildTickUpdates writes
  // basemapSource(side) = "bing" directly, never touching
  // historicalActiveSource(side) at all — see its own comment) — so a plain
  // read of historicalActiveSource(side) here (the previous version of this)
  // stayed on whatever nested source was last browsed (e.g. "wayback") even
  // once the view was actually showing Bing, silently pointing every tick
  // lookup at the wrong source: the handle would render at that stale
  // source's position, and clicking/dragging Bing's own tick never visibly
  // "stuck" since the very next render immediately looked it up under the
  // wrong source again. activeBasemapSourceFor(side) already resolves this
  // correctly (including the "historical" indirection's own nested-source
  // lookup) whenever the view is genuinely on a real timeline source; only
  // fall back to the plain historicalActiveSource(side) read for a view
  // that's on neither (e.g. Google Hybrid) — used by the "first landing on
  // historical" effect below to still have a sensible source to jump to.
  const displaySourceFor = useCallback((side: ViewId) => {
    const active = activeBasemapSourceFor(side)
    if (ownTickByItem.has(active)) return OWN_SOURCE
    if (isEliBasemapId(active)) return "eli"
    if (isCatalogBasemapId(active)) return catalogOfBasemapId(active)
    return TIMELINE_SOURCE_IDS.has(active) ? active : stateField<string>(state, viewFieldName(side, "historicalActiveSource", state.basemapPerView)) ?? ""
  }, [activeBasemapSourceFor, ownTickByItem, state])
  // Sync only ever governs which SOURCE/RESOLUTION PILLS are toggled on
  // (shared vs. per-side, see pillsField below) — it has never applied to
  // the actual scrubber selection (which tick/date is active). Every active
  // view always gets its own independent handle and its own independent
  // date, full stop, even if they happen to coincide (e.g. two views both
  // set to Planet Monthly 2023-12) — that's just two handles landing on the
  // same spot, not a "linked" state.
  const dualUnsynced = dualMode && !syncEnabled

  // Both refs below use a CALLBACK ref (not a plain useRef + useEffect
  // keyed on an empty/stable dep array) for a real reason, not style: this
  // whole component returns null outright whenever `panelVisible` is false
  // (see "if (!panelVisible) return null" below) — collapsing the timeline
  // (the clock-icon toggle) and re-expanding it later unmounts and remounts
  // BOTH the track div and the outer panel div together. A plain effect
  // with `[]`/`[setPanelHeight]` deps only runs once, on this component
  // instance's very first mount — its ResizeObserver keeps watching that
  // ORIGINAL (now-detached, dead) DOM node forever, and the ref variable
  // itself gets silently repointed at the new node on every remount with no
  // new observer ever created for it. Concretely: the reported width/height
  // atoms froze at whatever they were the very first time the panel ever
  // appeared, and every consumer keyed off them (minimap/scale offset here,
  // TerrainViewer.tsx's colored map borders) drifted out of sync with the
  // ACTUAL panel after the first collapse/expand cycle — confirmed live: the
  // border sat correctly on first load but landed behind the panel after
  // toggling it off and back on. A callback ref fires on every mount AND
  // unmount of the node it's attached to (not just the owning component's
  // own mount), so the observer always gets torn down and recreated against
  // whichever DOM node is actually live right now.
  const trackObserverRef = useRef<ResizeObserver | null>(null)
  const setTrackRef = useCallback((el: HTMLDivElement | null) => {
    trackRef.current = el
    trackObserverRef.current?.disconnect()
    trackObserverRef.current = null
    if (!el) return
    setTrackWidth(el.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => setTrackWidth(entries[0].contentRect.width))
    observer.observe(el)
    trackObserverRef.current = observer
  }, [])

  // Reports the panel's own actual rendered height (border box, so
  // TerrainViewer's clearance above it is exact) — expanded vs. minimal mode
  // and the pill row wrapping onto a second line all change this, so a
  // static guessed constant elsewhere was never right for every case. A
  // callback ref fires synchronously during commit, before the browser
  // paints — same "no stale-fallback flash" guarantee the old
  // useLayoutEffect version had, without that version's stale-observer bug
  // (see the comment above setTrackRef).
  const panelObserverRef = useRef<ResizeObserver | null>(null)
  const setPanelRef = useCallback((el: HTMLDivElement | null) => {
    panelElRef.current = el
    panelObserverRef.current?.disconnect()
    panelObserverRef.current = null
    if (!el) return
    setPanelHeight(el.getBoundingClientRect().height)
    const observer = new ResizeObserver(() => setPanelHeight(el.getBoundingClientRect().height))
    observer.observe(el)
    panelObserverRef.current = observer
  }, [setPanelHeight])

  // Resolving Wayback's releases here walks EVERY release's tilemap at this
  // location - the single most expensive thing this panel does, repeated on
  // every settled camera. Two conditions have to hold before it is worth
  // paying, and BOTH modes can satisfy them: app mode is irrelevant, what
  // matters is that some view A...H is actually showing a historical basemap
  // AND that view's timeline has the ESRI Wayback pill on, i.e. its ticks are
  // wanted. A view sitting on Google Hybrid needs no ticks however its pills
  // are set, and a view on Google Earth Historical with the ESRI pill off
  // needs no ESRI ticks.
  //
  // Deliberately NOT reusing timelineSourcesForPills below: that resolves to
  // whichever side the pill row is currently editing, while every showing
  // view draws its own ticks. An unset list means the defaults, which include
  // wayback.
  const timelineWants = useCallback((id: string) => {
    // The panel shows nothing in terrain mode with the basemap off
    // (panelVisible below), so nothing there needs dates either.
    if (state.appMode !== "historical" && !state.showRasterBasemap) return false
    for (const side of VIEW_IDS) {
      if (!activeViews.includes(side) || !isHistoricalFor(side)) continue
      // A view showing this source needs its ticks whatever the pills say:
      // its handle sits on one, and a view with no date yet takes the newest
      // (the first-landing effect below). A view put on Historical Imagery
      // starts on ESRI Wayback (historicalActiveSource's default); with the
      // Wayback pill off nothing walked Wayback, so that view never got a
      // date, drew nothing (a Wayback view with no date renders no tiles)
      // and had no handle: several views set to historical showed no pills.
      // The walk costs nothing more here: MapSources walks the same place
      // for that view's tiles once it has a date (shared caches).
      if (activeBasemapSourceFor(side) === id) return true
      // The list the pills edit for this view (lib/historical-sources.ts):
      // its own only while unsynced. A per-view list left from an unsynced
      // session used to keep Wayback walking after the shared pill went off.
      if (timelineSourceOnIn(timelineSourceListFor(state, side, dualUnsynced), id)) return true
    }
    return false
  }, [state, activeViews, isHistoricalFor, activeBasemapSourceFor, dualUnsynced])
  const waybackWanted = useMemo(() => timelineWants("wayback"), [timelineWants])
  // Same for Google Earth's dates and Bing's capture date: each costs
  // requests on every move, and they ran with the panel hidden.
  const geWanted = useMemo(() => timelineWants("ge-historical"), [timelineWants])
  const bingWanted = useMemo(() => timelineWants("bing"), [timelineWants])
  const waybackWalk = useWaybackItemsWithLocalChanges(state.lat, state.lng, state.zoom, waybackWanted)
  const rawWaybackItems = waybackWalk.items
  // REAL per-tile imagery capture dates for every release at this location —
  // ticks are positioned by these (the actual date the imagery was taken),
  // not each release's own releaseDatetime (a catalog-wide publish date that
  // can differ significantly from the real capture date). A release shows up
  // as soon as the walk finds it, dashed at its release date, and moves to its
  // real date when that arrives. The "wayback" pill's own spinner (elsewhere
  // in this file) still reflects waybackDatesLoading, so there's still a
  // visible sign more are on the way.
  // rawWaybackItems is already empty when waybackWanted is false, so this
  // resolves nothing - no extra gate needed, it is one fetch per release.
  const { resolved: waybackRealDates, loading: waybackDatesLoading } = useWaybackRealCaptureDates(waybackWalk, state.lat, state.lng, state.zoom)
  // While these load, a handle on ESRI holds still (see resolveDisplayTick), and
  // the axis does until the timeline is clicked (see fullMin): each answer used to
  // rescale the axis and move the handle, thirty times in eight seconds on a new place.
  const waybackSettling = waybackWanted && (waybackWalk.loading || waybackDatesLoading)
  // key is the tick's real dateMs (same convention as every other source
  // now — see the state.date/dateA-F consolidation) rather than the release
  // number; lib/wayback.ts's useResolvedWaybackRelease is what turns a date
  // back into the actual release to fetch, entirely inside MapSources.tsx,
  // so this panel's own tick model never needs to think in release numbers
  // at all.
  const waybackTicks = useMemo<TimelineTick[]>(() => {
    // Distinct releases commonly resolve to the SAME real capture date at a
    // given spot (Esri's own dedup, onlyUseSizeToFilterDuplicates, is a
    // same-tile-size heuristic, not an exact-image check) — without this
    // dedup, two+ ticks sharing one dateMs also shared one `${source}-${key}`
    // string, which is this list's own React key, so React's reconciler
    // ended up reusing/misplacing DOM nodes across renders (worse the more
    // re-renders — e.g. repeated zooming — happened in between). Seen live
    // as many tick elements pinned to one identical pixel. Keeping one tick
    // per real date (first/oldest release to report it) fixes this at the
    // source instead of trying to visually separate marks that represent
    // the exact same real-world photo date.
    const seenDates = new Set<number>()
    const ticks: TimelineTick[] = []
    for (const item of sortByDateAscending(rawWaybackItems)) {
      const real = waybackRealDates[item.releaseNum]
      const dateMs = real?.dateMs ?? item.releaseDatetime
      if (seenDates.has(dateMs)) continue
      seenDates.add(dateMs)
      ticks.push({ source: "wayback", key: dateMs, dateMs, label: item.releaseDateLabel, provisional: !real, releaseNum: item.releaseNum })
    }
    return ticks
  }, [rawWaybackItems, waybackRealDates])
  // No per-location catalog exists for HLS — these are evenly-spaced
  // placeholder monthly points (see lib/hls.ts), not verified real capture
  // dates the way Wayback's are.
  const hlsTicks = useMemo<TimelineTick[]>(
    () => fixedDatedTicks("hls", {}).map((t) => ({ source: "hls", key: t.dateMs, dateMs: t.dateMs, label: t.label })),
    [],
  )
  const { items: rawGeItems, coarserDates: geCoarserDates, loading: geDatesLoading } = useGeHistoricalDates(state.lat, state.lng, state.zoom, geWanted)
  const geTicks = useMemo<TimelineTick[]>(
    () => rawGeItems.map((t) => ({ source: "ge-historical", key: t.dateMs, dateMs: t.dateMs, label: t.label })),
    [rawGeItems],
  )
  // Google Earth's date lists are per tile and per level: the coarse nodes
  // list the yearly Landsat / Copernicus mosaics, the fine ones the sharp
  // captures. The protocol draws the exact date, climbing to a coarser node
  // when this level does not list it (lib/ge-timemachine/ge-historical.js,
  // _pickTileForPath), so a mosaic picked at a low zoom stayed blurry on
  // zooming in, with sharp captures of the same year a tick away. Once the
  // dates for the settled camera are in, each Google Earth view's date is
  // moved, Google Earth's own "as of" rule, so the handle always says what
  // is drawn:
  //  - listed at this level: kept (a capture that covers the view centre);
  //  - listed only by an ancestor (zoomed in past the mosaic's levels): the
  //    newest capture on or before it here, or with nothing that old the
  //    oldest one, the same choice _pickDate makes for the tiles;
  //  - listed nowhere up the chain (a sharp capture seen from a coarse zoom,
  //    or a typed date): kept, so zooming out and back in returns to the
  //    capture, while the tiles meanwhile show the newest mosaic on or
  //    before it. Only a date past the newest capture here (a link saying
  //    "today") comes down to that newest capture.
  useEffect(() => {
    if (geDatesLoading || !rawGeItems.length) return
    const newest = rawGeItems[rawGeItems.length - 1].dateMs
    const listed = new Set(rawGeItems.map((t) => t.dateMs))
    const asOf = (dateMs: number) => {
      let best = -Infinity
      for (const t of rawGeItems) if (t.dateMs <= dateMs && t.dateMs > best) best = t.dateMs
      return best === -Infinity ? rawGeItems[0].dateMs : best
    }
    const patch: Record<string, number> = {}
    for (const side of activeViews) {
      if (activeBasemapSourceFor(side) !== "ge-historical") continue
      const field = viewFieldName(side, "date", state.basemapPerView)
      const date = stateField<number>(state, field)
      if (!date || listed.has(date)) continue
      if (date > newest + 86400000) patch[field] = newest
      else if (geCoarserDates.has(date)) patch[field] = asOf(date)
    }
    if (Object.keys(patch).length) setState(patch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geDatesLoading, rawGeItems, geCoarserDates, activeViews.join(",")])
  // Real monthly mosaics (see lib/planet.ts) — only generated once a Planet
  // API key is set; otherwise this source simply contributes no ticks and
  // its pill is hidden below.
  const planetTicks = useMemo<TimelineTick[]>(
    () => fixedDatedTicks("planet", { planetKey: hasPlanetKey ? "set" : "" }).map((t) => ({ source: "planet", key: t.dateMs, dateMs: t.dateMs, label: t.label })),
    [hasPlanetKey],
  )
  // Bing has no browsable historical archive — just its single "current"
  // mosaic — so this is always at most a one-item pool: the real capture
  // date for the current view center (see lib/bing.ts), keyed by that same
  // date so dateForSide/findNearestTick below work identically to every other
  // source even though there's nothing to actually scrub through.
  const { label: bingCaptureLabel, dateMs: bingCaptureDateMs, loading: bingLoading } = useBingCaptureDate(state.lat, state.lng, state.zoom, bingWanted)
  const bingTicks = useMemo<TimelineTick[]>(
    () => (bingCaptureDateMs ? [{ source: "bing", key: bingCaptureDateMs, dateMs: bingCaptureDateMs, label: bingCaptureLabel ?? "" }] : []),
    [bingCaptureDateMs, bingCaptureLabel],
  )
  // Real yearly mosaics (see lib/eox-s2-cloudless.ts) — a fixed, known list of
  // published years, free/no-key like Wayback/GE Historical/Bing.
  const eoxS2Ticks = useMemo<TimelineTick[]>(
    () => fixedDatedTicks("eox-s2", {}).map((t) => ({ source: "eox-s2", key: t.dateMs, dateMs: t.dateMs, label: t.label })),
    [],
  )
  // A view pointed at a dated ELI layer (a tick pick, a shared link) needs the
  // layer as a basemap source in this browser's list: hydrated here.
  const [customBasemaps, setCustomBasemaps] = useAtom(customBasemapSourcesAtom)
  useEffect(() => {
    for (const side of activeViews) {
      const id = activeBasemapSourceFor(side)
      if (!isEliBasemapId(id) || customBasemaps.some((b) => b.id === id)) continue
      eliLayerAsBasemap(eliLayerIdOf(id))
        .then((src) => setCustomBasemaps((prev) => (prev.some((b) => b.id === src.id) ? prev : [...prev, src])))
        .catch((e) => console.error("[timeline] ELI layer as basemap failed:", e))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViews.join(","), activeBasemapSourceFor, customBasemaps.length])
  // Catalogs (lib/timeline-catalogs.ts): every selected one queried for the
  // view, debounced, refreshed as the camera settles; a view already on a
  // catalog item keeps its catalog loaded so its handle has a tick.
  const catalogsToLoad = useMemo(() => {
    const ids = new Set(selectedCatalogs.filter((id) => TIMELINE_CATALOG_BY_ID[id] && !TIMELINE_CATALOG_BY_ID[id].disabled))
    for (const side of activeViews) {
      const a = activeBasemapSourceFor(side)
      if (isCatalogBasemapId(a)) ids.add(catalogOfBasemapId(a))
      else if (isEliBasemapId(a)) ids.add("eli")
    }
    return [...ids].sort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCatalogs.join(","), activeViews.join(","), activeBasemapSourceFor])
  const [catalogLoading, setCatalogLoading] = useState<Record<string, boolean>>({})
  const [catalogErrors, setCatalogErrors] = useState<Record<string, string>>({})
  const [catalogProgress, setCatalogProgress] = useState<Record<string, CatalogProgress>>({})
  // The items of the view a catalog left out (past the most one view takes,
  // or an API that stopped answering), said over the axis and on its row.
  const [catalogCuts, setCatalogCuts] = useState<Record<string, StacCut>>({})
  const setCut = useCallback((id: string, cut: StacCut | undefined) => setCatalogCuts((prev) => {
    if (prev[id] === cut) return prev
    const n = { ...prev }
    if (cut) n[id] = cut
    else delete n[id]
    return n
  }), [])
  const catalogKey = catalogsToLoad.join(",")
  // "Footprints on the map" (the one footprints switch, merged 2026-12-14).
  const footprintsOn = useAtomValue(coverageFootprintsDrawnAtom)
  const windowFilterOn = useAtomValue(timelineWindowFilterAtom)
  // Undated items cannot be in any window: with the window filter on they
  // are left out unless the "Unknown dates too" switch asks for them.
  const undatedShown = undatedItemsShown(windowFilterOn, useAtomValue(timelineShowUndatedAtom))
  const followViewport = useAtomValue(timelineFollowViewportAtom)
  // The trees (here and in Sources Coverage) read the loading state.
  const setCatalogStatus = useSetAtom(catalogStatusAtom)
  useEffect(() => { setCatalogStatus({ loading: catalogLoading, counts: Object.fromEntries(Object.entries(catalogTicks).map(([k, v]) => [k, v.length])), errors: catalogErrors, progress: catalogProgress, noImage: Object.fromEntries(Object.entries(catalogTicks).map(([k, v]) => [k, countNoImage(v)])), cuts: catalogCuts }) }, [catalogLoading, catalogTicks, catalogErrors, catalogProgress, catalogCuts, setCatalogStatus])
  const windowRange: [number, number] | undefined = windowFilterOn && viewWindow ? [viewWindow.min, viewWindow.max] : undefined
  const windowKey = windowRange ? `${Math.round(windowRange[0] / 864e5)}-${Math.round(windowRange[1] / 864e5)}` : ""
  useEffect(() => {
    if (!catalogsToLoad.length) { setCatalogTicks({}); return }
    let cancelled = false
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const pending: Record<string, TimelineTick[]> = {}
    const pendingProgress: Record<string, CatalogProgress> = {}
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      flushTimer = undefined
      if (cancelled) return
      const batch = { ...pending }
      for (const k of Object.keys(pending)) delete pending[k]
      if (Object.keys(batch).length) setCatalogTicks((prev) => ({ ...prev, ...batch }))
      const prog = { ...pendingProgress }
      for (const k of Object.keys(pendingProgress)) delete pendingProgress[k]
      if (Object.keys(prog).length) setCatalogProgress((prev) => ({ ...prev, ...prog }))
    }
    const run = () => {
      const map = mapRef.current?.getMap()
      if (!map) { timer = setTimeout(run, 500); return }
      // What any view on screen shows: the views share a camera, but their
      // panes can differ in size (overlay wipe, uneven grids).
      let [w, s, e, n] = [180, 90, -180, -90]
      for (const m of [map, ...Object.values(viewMapRefs ?? {}).map((r) => r?.current?.getMap()).filter((m) => m && m !== map)]) {
        const b = m!.getBounds()
        w = Math.min(w, b.getWest()); s = Math.min(s, b.getSouth()); e = Math.max(e, b.getEast()); n = Math.max(n, b.getNorth())
      }
      const bbox: [number, number, number, number] = [Math.max(-180, w), Math.max(-85, s), Math.min(180, e), Math.min(85, n)]
      for (const id of catalogsToLoad) {
        setCatalogLoading((prev) => ({ ...prev, [id]: true }))
        setCatalogProgress((prev) => { if (!(id in prev)) return prev; const n = { ...prev }; delete n[id]; return n })
        // A catalog reading one record per item (Allmaps and Rumsey
        // manifests, ArcGIS Online services) hands its ticks over as they
        // come: the latest list per catalog, flushed at most every 100 ms (a
        // second for thousands of ticks, partialFlushMs) so the axis and the
        // map do not redraw per manifest. A move aborts the loads
        // (cleanup) and `cancelled` drops whatever the old view still sends.
        // The load's progress (12/40 maps dated) goes with them, for the trees.
        const onPartial = (ticks: TimelineTick[], progress?: CatalogProgress) => {
          if (cancelled) return
          pending[id] = ticks
          if (progress) pendingProgress[id] = progress
          flushTimer ??= setTimeout(flush, partialFlushMs(ticks.length))
        }
        loadCatalogTicks(id, bbox, ctrl.signal, windowRange, onPartial)
          .then((ticks) => { if (!cancelled) { delete pending[id]; setCatalogTicks((prev) => ({ ...prev, [id]: ticks })); setCut(id, catalogCut(id)); setCatalogErrors((prev) => { const n = { ...prev }; delete n[id]; return n }) } })
          .catch((e) => { if (!cancelled && !ctrl.signal.aborted) { setCut(id, e instanceof StacPartialError ? e.cut : undefined); setCatalogErrors((prev) => ({ ...prev, [id]: String(e?.message ?? e) })) } })
          .finally(() => { if (!cancelled) { delete pendingProgress[id]; setCatalogLoading((prev) => ({ ...prev, [id]: false })); setCatalogProgress((prev) => { if (!(id in prev)) return prev; const n = { ...prev }; delete n[id]; return n }) } })
      }
    }
    timer = setTimeout(run, 500)
    return () => { cancelled = true; ctrl.abort(); clearTimeout(timer); clearTimeout(flushTimer) }
    // Follow the view off: the ticks stay as they are while the map moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogKey, followViewport, followViewport ? state.lat : 0, followViewport ? state.lng : 0, followViewport ? state.zoom : 0, mapRef, windowKey])
  // The items' footprints for the map (CatalogFootprintsLayer), when asked.
  const setFootprints = useSetAtom(catalogFootprintsAtom)
  const setCatalogItems = useSetAtom(catalogItemsAtom)
  // Only the catalogs the user has selected: a catalog loaded because a view
  // sits on one of its items (catalogsToLoad keeps it for that view's
  // handle) draws no footprints and lists no rows once deselected. Until
  // 2026-12-14 its footprints stayed (a Map Warper map with no group checked).
  const footprintCatalogs = useMemo(() => catalogsToLoad.filter((id) => selectedCatalogs.includes(id)), [catalogsToLoad, selectedCatalogs])
  const catalogItems = useMemo<CatalogItem[]>(() => footprintCatalogs.flatMap((id) => (catalogTicks[id] ?? []).flatMap((t) => {
    const b = tickBounds(t)
    return b && t.ref ? [{ source: t.source, label: t.label, ref: t.ref, dateMs: t.dateMs, bounds: b, meta: t.meta }] : []
  })), [footprintCatalogs, catalogTicks])
  // The Sources Coverage search results list the items with their extents.
  useEffect(() => { setCatalogItems(catalogItems) }, [catalogItems, setCatalogItems])
  // A catalog's undated maps (Map Warper, Wikimaps) have no tick but are
  // kept by its load (catalogUndatedItems, read again when its ticks land):
  // listed after the dated items, there and by a click on the map.
  const setCatalogUndated = useSetAtom(catalogUndatedAtom)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const catalogUndated = useMemo(() => (undatedShown ? footprintCatalogs.flatMap((id) => catalogUndatedItems(id)) : []), [footprintCatalogs, catalogTicks, undatedShown])
  useEffect(() => { setCatalogUndated(catalogUndated) }, [catalogUndated, setCatalogUndated])
  useEffect(() => {
    if (!footprintsOn) { setFootprints(null); return }
    // The properties the map's hover box and click list read (CoverageOverlayLayer).
    // The undated maps keep their footprint: listed by a click, where the
    // Dated filter decides.
    const undated: (Omit<CatalogItem, "dateMs"> & { dateMs?: undefined })[] = catalogUndated
    const features = [...catalogItems, ...undated].map((it) => {
      const b = it.bounds
      const detail = [SOURCE_CONFIG[it.source]?.label ?? it.source, it.dateMs == null ? "undated" : it.meta?.date, it.meta?.gsd ? `${it.meta.gsd < 1 ? `${Math.round(it.meta.gsd * 100)} cm` : `${+it.meta.gsd.toFixed(1)} m`}/px` : null, it.meta?.cloud != null ? `${Math.round(it.meta.cloud)} % cloud` : null, it.meta?.noImage ? "no image published" : null].filter(Boolean).join(" · ")
      return { type: "Feature" as const, properties: { color: SOURCE_CONFIG[it.source]?.color ?? "#888", label: it.label, detail, url: it.meta?.url ?? "", ref: it.ref, source: it.source, gsd: it.meta?.gsd ?? 0, thumb: it.meta?.thumb ?? "", preview: it.meta?.preview ?? "", ...(it.dateMs == null ? { undated: true } : { dateMs: it.dateMs }), approximate: !!it.meta?.approximate, ...(it.meta?.noImage ? { noImage: true } : {}), catalogLabel: SOURCE_CONFIG[it.source]?.label ?? it.source, b0: b[0], b1: b[1], b2: b[2], b3: b[3] }, geometry: it.meta?.footprint ?? bboxOutline(b) }
    })
    setFootprints({ type: "FeatureCollection", features })
  }, [footprintsOn, catalogItems, catalogUndated, setFootprints])
  useEffect(() => () => { setFootprints(null); setCatalogItems([]); setCatalogUndated([]) }, [setFootprints, setCatalogItems, setCatalogUndated])
  // Every catalog tick ever loaded this session, by its basemap id: a view
  // keeps its item (its tick stays on the axis, the arrows still find it)
  // after the catalogs' answer for a new view no longer lists it.
  const tickByRef = useRef(new Map<string, TimelineTick>())
  useMemo(() => { for (const list of Object.values(catalogTicks)) for (const t of list) if (t.ref) tickByRef.current.set(t.ref, t) }, [catalogTicks])
  // A view on a catalog item needs that item as a basemap in this
  // browser's list: registered when its ticks loaded.
  useEffect(() => {
    for (const side of activeViews) {
      const id = activeBasemapSourceFor(side)
      if (!isCatalogBasemapId(id) || customBasemaps.some((b) => b.id === id)) continue
      const src = catalogBasemap(id)
      if (src) setCustomBasemaps((prev) => (prev.some((b) => b.id === src.id) ? prev : [...prev, src]))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViews.join(","), activeBasemapSourceFor, customBasemaps.length, catalogTicks])
  const catalogTickList = useMemo(() => catalogsToLoad.flatMap((id) => catalogTicks[id] ?? []), [catalogsToLoad, catalogTicks])
  const allTicks = useMemo(
    () => [...waybackTicks, ...hlsTicks, ...geTicks, ...planetTicks, ...bingTicks, ...eoxS2Ticks, ...catalogTickList, ...ownTicks].sort((a, b) => a.dateMs - b.dateMs),
    [waybackTicks, hlsTicks, geTicks, planetTicks, bingTicks, eoxS2Ticks, catalogTickList, ownTicks],
  )
  // NEAREST match, not exact equality — a stored date (state.dateA-F) and a
  // wayback tick's own real.dateMs both ultimately come from Esri's
  // getMetadata() at slightly different times/locations (the map can pan a
  // hair between the original pick and a later re-render, re-triggering
  // useWaybackRealCaptureDates with marginally different coordinates), so
  // requiring bit-for-bit equality could genuinely miss the intended tick
  // and silently fall back elsewhere — reading as "the handle jumped to a
  // different mark". Nearest-match is also just the semantically correct
  // behavior for a date-based lookup: the source closest to that timestamp,
  // exactly as historicalActiveSource(A-F) already documents.
  const findNearestTick = useCallback((source: string, targetDateMs: number): TimelineTick | null => {
    if (!targetDateMs) return null
    let best: TimelineTick | null = null
    let bestDist = Infinity
    for (const t of allTicks) {
      if (t.source !== source || !isPickableTick(t)) continue
      const dist = Math.abs(t.dateMs - targetDateMs)
      if (dist < bestDist) { bestDist = dist; best = t }
    }
    return best
  }, [allTicks])

  const visibleSourceIds = useMemo(() => SOURCE_IDS.filter((id) => !(id in TIMELINE_CATALOG_BY_ID) && (id !== "planet" || hasPlanetKey)), [hasPlanetKey])

  // Which pill-toggle array the source/resolution chips edit: the shared
  // state.timelineSources when synced (or single-view), or whichever side is
  // currently active (via the side picker below) when in dual mode with sync
  // off — letting each side aggregate a different subset of sources (e.g.
  // Wayback+GE for view A, HLS+Bing for view B).
  const pillsField = dualUnsynced ? viewFieldName(activeSide, "timelineSources", true) : "timelineSources"
  // Unset means every source but ELI (which loads the whole index on demand).
  // Unset means every source; "none" means no pill (the catalogs alone).
  // The same array while the choice is the same: the ticks, the axis and the
  // outlines are made again from it, and a hover renders the panel.
  const pillsChosen = stateField<string[]>(state, pillsField)
  const timelineSourcesForPills: string[] = useMemo(() => (pillsChosen?.length ? pillsChosen.filter((id) => id !== "none") : visibleSourceIds.filter((id) => id !== "eli")), [pillsChosen, visibleSourceIds])
  const toggleSource = useCallback((id: string) => {
    const set = new Set(timelineSourcesForPills)
    if (set.has(id)) set.delete(id)
    else set.add(id)
    track("historical-sources", { source: id, enabled: set.has(id) })
    setState({ [pillsField]: set.size ? Array.from(set) : ["none"] })
  }, [timelineSourcesForPills, pillsField, setState])

  // Re-enabling sync switches the pill row's source back to the shared
  // state.timelineSources field — but that field sits untouched the whole
  // time sync is off (edits go to timelineSources<Side> instead), so it can
  // hold a stale value from before the user ever unsynced. Without this,
  // toggling sync back on could silently swap the visible pills to that old
  // set instead of whatever the user was just looking at — adopt the
  // currently-active side's live selection as the new shared value instead.
  const toggleSync = useCallback(() => {
    if (!syncEnabled) setState({ timelineSources: timelineSourcesForPills })
    setSyncEnabled(!syncEnabled)
  }, [syncEnabled, timelineSourcesForPills, setState, setSyncEnabled])

  // Unset means VHR only: the medium-resolution series (HLS, Sentinel-2,
  // Planet monthly, Landsat) need the Medium res pill.
  const [timelineHeaderEl, setTimelineHeaderEl] = useState<HTMLDivElement | null>(null)
  const headerNarrow = useNarrowerThan(timelineHeaderEl, COMPACT_SOURCES_BELOW_PX)
  const compactSources = headerNarrow || isMobile
  // The Sources trigger shows the sources on as labelled pills while they all
  // fit; once they do not, every one becomes a dot in its color (its name in a
  // tooltip), so no pill is ever cut through its label. Measured on an
  // invisible copy of the labelled row against the room the trigger gives it.
  const [sourcePillsBoxEl, setSourcePillsBoxEl] = useState<HTMLSpanElement | null>(null)
  const [sourcePillsMeasureEl, setSourcePillsMeasureEl] = useState<HTMLSpanElement | null>(null)
  const sourcePillsFit = useFitsIn(sourcePillsBoxEl, sourcePillsMeasureEl)
  const shownSourcePills = timelineSourcesForPills.filter((id) => SOURCE_CONFIG[id])
  // The source whose info dialog is open (the (i) of a pill in the Sources
  // popover). Held here, and the dialog mounted beside the popover rather
  // than inside it: the popover closes on a press outside it, and the
  // dialog is outside it.
  const [sourceInfo, setSourceInfo] = useState<BuiltinSourceRef | null>(null)
  // Wayback's spinner only while its pill is on: with it off nothing loads
  // (the walk is disabled), but the date hook still flickered "loading" on
  // each move and the off pill in the popover spun.
  const sourceLoading = (id: string) => (id === "wayback" && waybackWanted && waybackDatesLoading) || (id === "ge-historical" && geDatesLoading) || (id === "bing" && bingLoading)
  const resolutionClasses: string[] = useMemo(() => (state.resolutionClasses?.length ? state.resolutionClasses : ["vhr"]), [state.resolutionClasses])
  const toggleResolutionClass = useCallback((id: string) => {
    const set = new Set(resolutionClasses)
    if (set.has(id)) set.delete(id)
    else set.add(id)
    track("historical-resolution", { class: id, enabled: set.has(id) })
    // Same "never allow zero" rule as toggleSource above.
    setState({ resolutionClasses: set.size ? Array.from(set) : [id] })
  }, [resolutionClasses, setState])

  // The one scrubbed date for a side, regardless of which concrete source is
  // active — every source (including Wayback, whose real tile lookup keys
  // off a release NUMBER internally, see lib/wayback.ts's
  // useResolvedWaybackRelease) shares the same state.date/dateA-F field now.
  // Named for what it returns (a plain epoch-ms date, or 0 for "not yet
  // picked"), not "release", since it's no longer wayback-specific.
  const dateForSide = useCallback((side: ViewId): number => stateField<number>(state, viewFieldName(side, "date", state.basemapPerView)) as number, [state])

  // Falls back to the newest tick for a source when no date has ever been
  // recorded for it yet — lets a side that isn't historical yet (showFor
  // above) still preview a sensible tick instead of showing nothing.
  const newestTickFor = useCallback((source: string): TimelineTick | null => {
    for (let i = allTicks.length - 1; i >= 0; i--) if (allTicks[i].source === source && isPickableTick(allTicks[i])) return allTicks[i]
    return null
  }, [allTicks])

  // The single source of truth for "what tick is this side showing right
  // now" — used both to compute the axis envelope (items, below) and the
  // actual handle position/caption. Falls back to a proposed (not-yet-
  // committed) tick via newestTickFor so a side that's merely PREVIEWING a
  // source (not historical yet) still has something sensible to render and
  // click.
  const resolveDisplayTick = useCallback((side: ViewId): TimelineTick | null => {
    const source = displaySourceFor(side)
    if (source === "wayback" && waybackSettling && dateForSide(side)) {
      const dateMs = dateForSide(side)
      return allTicks.find((t) => t.source === source && t.dateMs === dateMs) ?? { source, key: dateMs, dateMs, label: "", placeholder: true }
    }
    // An ELI view shows ITS layer's tick, not whichever layer shares the date.
    if (source === "eli") {
      const ref = eliLayerIdOf(activeBasemapSourceFor(side))
      const own = allTicks.find((t) => t.source === "eli" && t.ref === ref)
      if (own) return own
    }
    if (source in TIMELINE_CATALOG_BY_ID) {
      const ref = activeBasemapSourceFor(side)
      const own = allTicks.find((t) => t.ref === ref) ?? tickByRef.current.get(ref) ?? catalogTick(ref)
      if (own && isPickableTick(own)) return own
    }
    if (source === OWN_SOURCE) {
      const own = ownTickByItem.get(activeBasemapSourceFor(side))
      if (own) return own
    }
    // A Google Earth view keeps a sharp capture's date at zooms whose node
    // lists only the yearly mosaics (the snap above); its tiles then show
    // the newest mosaic on or before that date, so the handle sits on that
    // tick rather than on the nearest one, which could be the year after.
    if (source === "ge-historical") {
      const date = dateForSide(side)
      let asOf: TimelineTick | null = null
      for (const t of allTicks) if (t.source === source && t.dateMs <= date && (!asOf || t.dateMs > asOf.dateMs)) asOf = t
      if (asOf) return asOf
    }
    return findNearestTick(source, dateForSide(side)) ?? newestTickFor(source)
  }, [displaySourceFor, findNearestTick, dateForSide, newestTickFor, activeBasemapSourceFor, allTicks, waybackSettling, ownTickByItem])

  // Ticks/gridlines show sources currently toggled on via the pill row (both
  // the source pills and the VHR/Medium res chips). When unsynced in dual
  // mode, this is scoped to whichever side is currently active (activeSide)
  // — clicking a side letter shows only that side's chosen sources' ticks,
  // per the user's request (not a union of every side).
  //
  // BUT a side's own actively-displayed tick is always unioned in even if
  // its source isn't part of that filter — otherwise, since fullMin/fullMax
  // below are derived from this same list, a handle whose source falls
  // outside the currently-toggled pills still got positioned against an
  // axis that never accounted for its own date, landing it away from any
  // visible mark — reading as "the pill doesn't attach to a mark" even
  // though the caption below was reading the correct tick all along
  // (captions don't depend on this filtered/scaled list).
  // The overlap minimums (Covers view, In view; timeline-overlap-filters.tsx):
  // a catalog item with an extent shows when it covers enough of the view
  // and enough of it is in view; ticks without an extent always pass. The
  // view's extent is read as the camera settles (state's lat, lng, zoom).
  const minCover = useAtomValue(timelineMinCoverAtom)
  const minInView = useAtomValue(timelineMinInViewAtom)
  const overlapView = useMemo((): { bbox: [number, number, number, number]; centre: [number, number] } | null => {
    if (minCover <= 0 && minInView <= 0) return null
    const b = mapRef.current?.getMap()?.getBounds()
    return b ? { bbox: [Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())], centre: [state.lng, state.lat] } : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minCover, minInView, state.lat, state.lng, state.zoom, mapRef])
  const items = useMemo(() => {
    const overlapOk = (t: TimelineTick): boolean => {
      if (!overlapView || !t.ref) return true
      const bounds = tickBounds(t)
      return passesOverlap(bounds ? itemOverlapStats(bounds, t.meta?.footprint, overlapView.bbox, overlapView.centre) : undefined, minCover, minInView)
    }
    const filtered = allTicks.filter((t) => (t.source === OWN_SOURCE || (t.source in TIMELINE_CATALOG_BY_ID ? selectedCatalogs.includes(t.source) : timelineSourcesForPills.includes(t.source))) && resolutionClasses.includes(tickResClass(t) as "vhr" | "medium") && overlapOk(t))
    const activeTicks = activeViews.filter(showFor).map(resolveDisplayTick).filter((t): t is TimelineTick => !!t)
    const seen = new Set(filtered.map((t) => `${t.source}-${t.key}`))
    const extra = activeTicks.filter((t) => !t.placeholder && !seen.has(`${t.source}-${t.key}`))
    return extra.length ? [...filtered, ...extra].sort((a, b) => a.dateMs - b.dateMs) : filtered
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allTicks, timelineSourcesForPills, selectedCatalogs.join(","), resolutionClasses, activeViews.join(","), showFor, resolveDisplayTick, overlapView, minCover, minInView])
  // The ticks a view can show: all but the items whose catalog publishes no
  // image. Scrubbing, the arrows, Ctrl+drag, the animation's track and the
  // drop of an overlay pill only ever land on these.
  const pickItems = useMemo(() => (items.every(isPickableTick) ? items : items.filter(isPickableTick)), [items])

  // A side's basemapSource field is either a normal basemap id or the single
  // combined "historical" entry. Picking a non-Bing tick sets that field to
  // "historical" plus records WHICH concrete source is now active for that
  // side (historicalActiveSource<Side>) — Bing bypasses the indirection
  // entirely and is written directly, same as any other plain basemap id.
  // The date field itself is just its own date<Side> (or date, single-view)
  // now, the same one regardless of source — no more per-source field name
  // to resolve.
  const buildTickUpdates = useCallback((side: ViewId, tick: TimelineTick): Record<string, string | number> => {
    const sourceField = viewFieldName(side, "basemapSource", state.basemapPerView)
    const dateField = viewFieldName(side, "date", state.basemapPerView)
    // Whatever the tick (a provider's date, Bing, a dated ELI layer, a
    // catalog item), the view stays on Historical Imagery and the tick
    // becomes its active source: the sidebar keeps saying Historical
    // Imagery, and moving the handle only changes which source is shown.
    const active = tick.source === "bing" ? "bing"
      : tick.source === "eli" && tick.ref ? `${ELI_BASEMAP_PREFIX}${tick.ref}`
      : (tick.source in TIMELINE_CATALOG_BY_ID || tick.source === OWN_SOURCE) && tick.ref ? tick.ref
      : tick.source
    return {
      [dateField]: tick.dateMs,
      [sourceField]: "historical",
      [viewFieldName(side, "historicalActiveSource", state.basemapPerView)]: active,
    }
  }, [state.basemapPerView])

  // A view moved onto historical imagery gets the Raster Basemap mode
  // (lib/raster-auto-on.ts), as when a basemap is picked in the sidebar.
  // The state through a ref: the callback stays stable (effects depend on it).
  const tickStateRef = useRef(state)
  tickStateRef.current = state
  const setTickForSide = useCallback((side: ViewId, tick: TimelineTick) => {
    setState(withRasterBasemapOn(tickStateRef.current as Record<string, unknown>, buildTickUpdates(side, tick)))
  }, [buildTickUpdates, setState])

  // A dashed tick picked before its imagery date is known: the view shows that
  // release at once (pinWaybackRelease), and its date follows the tick when the
  // real one arrives. A new place or a later pick on that view drops the wait.
  // A release can leave the list when the walk ends, its imagery kept by an older
  // same-size one: the pick goes to that one.
  const pendingWaybackPicks = useRef(new Map<ViewId, { releaseNum: number; releaseDate: number }>())
  useEffect(() => { pendingWaybackPicks.current.clear() }, [waybackWalk.key])
  useEffect(() => {
    for (const [side, pick] of pendingWaybackPicks.current) {
      const item = rawWaybackItems.find((it) => it.releaseNum === pick.releaseNum)
        ?? (waybackWalk.loading ? undefined : rawWaybackItems.find((it) => it.releaseDatetime <= pick.releaseDate))
      const real = item && waybackRealDates[item.releaseNum]
      if (!real) continue
      pendingWaybackPicks.current.delete(side)
      pinWaybackRelease(real.dateMs, item.releaseNum)
      setTickForSide(side, { source: "wayback", key: real.dateMs, dateMs: real.dateMs, label: real.label, releaseNum: item.releaseNum })
    }
  }, [waybackRealDates, rawWaybackItems, waybackWalk.loading, setTickForSide])

  // Absent an explicit pointer target (e.g. a keyboard step), which side an
  // action applies to: the only historical side when just one is showing,
  // otherwise whichever side the user last touched (activeSide).
  // Moves each view's whole content (source, date, pills - see
  // permuteViewsUpdates), so the imagery keeps its own date; only which pane
  // it sits in changes. Stable: undated views keep their relative order.
  // Every view (A-H, not just the ones the current grid shows, so a larger
  // grid picked later is already historical) onto the historical basemap.
  // Per-view fields and the single-view field both, whichever mode reads
  // them; in terrain mode the raster basemap has to be on to see it.
  const allViewsToHistorical = () => {
    const patch: Record<string, unknown> = { basemapSource: "historical", basemapPerView: true }
    // A view not on historical imagery yet takes the source of the first view
    // that is (view A's Google Earth, say), not the stored default (ESRI
    // Wayback), so the new views land where the others already browse; its
    // date stays its own (none: the newest tick of that source).
    const lead = activeViews.find(isHistoricalFor)
    const leadSource = lead ? stateField<string>(state, viewFieldName(lead, "historicalActiveSource", state.basemapPerView)) : undefined
    const leadIsProvider = !!leadSource && TIMELINE_SOURCE_IDS.has(leadSource) && leadSource !== "bing"
    for (const side of VIEW_IDS) {
      patch[viewFieldName(side, "basemapSource", true)] = "historical"
      if (leadIsProvider && !isHistoricalFor(side)) patch[viewFieldName(side, "historicalActiveSource", true)] = leadSource
    }
    if (state.appMode !== "historical") patch.showRasterBasemap = true
    setState(patch)
  }
  const sortViewsByDate = () => {
    const key = (side: ViewId) => (showFor(side) ? resolveDisplayTick(side)?.dateMs ?? null : null)
    const order = activeViews.map((side, i) => ({ side, i, k: key(side) }))
      .sort((a, b) => (a.k === null ? (b.k === null ? a.i - b.i : 1) : b.k === null ? -1 : a.k - b.k || a.i - b.i))
      .map((o) => o.side)
    const updates = permuteViewsUpdates(state, order, activeViews)
    if (Object.keys(updates).length === 0) return
    // The selected pill follows its imagery to the pane it lands in.
    const landed = activeViews[order.indexOf(activeSide)]
    if (landed) setActiveSide(landed)
    setState(updates)
  }

  const resolveSide = useCallback((): ViewId => {
    if (!dualMode) return "A"
    const showing = activeViews.filter(showFor)
    if (showing.length === 1) return showing[0]
    return showing.includes(activeSide) ? activeSide : (showing[0] ?? "A")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dualMode, activeViews.join(","), showFor, activeSide])

  // First time a view actually lands on a historical source with no date
  // picked yet (dateForSide still 0), jump straight to the newest available
  // tick for that view's active source rather than rendering nothing until
  // the user manually picks one. Never for a view on a catalog item (by ref
  // or raw address) or on a dated source of the user's: that is its tick
  // (firstLandingTick; until 2026-12-15 a click on such a source in the
  // Basemaps list jumped to the newest one).
  useEffect(() => {
    for (const side of activeViews) {
      if (isHistoricalFor(side) && !dateForSide(side)) {
        const pool = allTicks.filter((t) => t.source === displaySourceFor(side) && isPickableTick(t))
        const tick = firstLandingTick(activeBasemapSourceFor(side), (id) => isCatalogBasemapId(id) || isEliBasemapId(id) || ownTickByItem.has(id), pool)
        if (tick) setTickForSide(side, tick)
      }
    }
  }, [
    activeViews, isHistoricalFor, displaySourceFor, allTicks, dateForSide, setTickForSide, activeBasemapSourceFor,
    state.basemapPerView,
    state.basemapSourceA, state.basemapSourceB, state.basemapSourceC, state.basemapSourceD, state.basemapSourceE, state.basemapSourceF, state.basemapSourceG, state.basemapSourceH, state.basemapSource,
    state.historicalActiveSourceA, state.historicalActiveSourceB, state.historicalActiveSourceC, state.historicalActiveSourceD, state.historicalActiveSourceE, state.historicalActiveSourceF, state.historicalActiveSourceG, state.historicalActiveSourceH, state.historicalActiveSource,
    state.dateA, state.dateB, state.dateC, state.dateD, state.dateE, state.dateF, state.dateG, state.dateH, state.date,
  ])

  // fullMin/fullMax are the TRUE domain (every real tick, unfloored) — they
  // gate how far zoom/pan can ever reach, so an old outlier (Google Earth
  // Historical often has one isolated ~1945 tick for well-covered cities
  // like Paris, decades before its next real one) must stay reachable by
  // manually zooming/panning out, not permanently hidden. defaultMin is a
  // SEPARATE floor that only affects the very first render (no viewWindow
  // yet) — without it, that single outlier would squish the default view
  // into an unusable sliver where every recent decade is a few pixels wide.
  // Once the user has actually zoomed/panned (viewWindow set), this floor
  // no longer applies at all — see effectiveMin below.
  const DEFAULT_VIEW_FLOOR_MS = Date.UTC(2010, 0, 1)
  // With ESRI's ticks on, the axis only changes when the user acts on the timeline
  // (a click, the wheel, a pill), taking in what has loaded by then or, mid-load,
  // when the load ends. Ticks outside it stay hidden until then. It starts from
  // the floor below up to today.
  const heldDomain = useRef({ min: DEFAULT_VIEW_FLOOR_MS, max: PAGE_LOADED_MS })
  const adaptAxisWanted = useRef(false)
  const [, bumpAxis] = useState(0)
  const adaptAxis = useCallback(() => { adaptAxisWanted.current = true; bumpAxis((n) => n + 1) }, [])
  // ESRI switched on again starts over from there too: the axis of what was left
  // (a single date, often) hid every tick that came back until the last one was dated.
  const waybackWasWanted = useRef(waybackWanted)
  if (waybackWanted && !waybackWasWanted.current) heldDomain.current = { min: DEFAULT_VIEW_FLOOR_MS, max: PAGE_LOADED_MS }
  waybackWasWanted.current = waybackWanted
  if (items.length && adaptAxisWanted.current && !waybackSettling) {
    adaptAxisWanted.current = false
    heldDomain.current = { min: items[0].dateMs, max: items[items.length - 1].dateMs }
  }
  // While the user is zoomed in, the axis keeps every date it had: the ticks at hand
  // can be a part only (a catalog asked again for the zoomed dates, a list still
  // loading, another place), and an axis cut to them took the user's zoom with it.
  // Zooming all the way out reads it from the ticks again; so does another pill.
  const zoomedDomain = useRef<{ min: number; max: number } | null>(null)
  const pillsKey = `${timelineSourcesForPills.join()}|${selectedCatalogs.join()}|${resolutionClasses.join()}`
  const lastPillsKey = useRef(pillsKey)
  useEffect(() => {
    if (lastPillsKey.current === pillsKey) return
    lastPillsKey.current = pillsKey
    // With the window filter on, the ticks are the window's only: no axis to read from them.
    if (!windowFilterOn) zoomedDomain.current = null
    adaptAxis()
  }, [pillsKey, adaptAxis, windowFilterOn])
  const ticksDomain = waybackWanted ? heldDomain.current : items.length ? { min: items[0].dateMs, max: items[items.length - 1].dateMs } : viewWindow ?? { min: 0, max: 1 }
  if (!viewWindow) zoomedDomain.current = items.length ? ticksDomain : null
  else {
    const kept = zoomedDomain.current ?? ticksDomain
    zoomedDomain.current = { min: Math.min(kept.min, ticksDomain.min), max: Math.max(kept.max, ticksDomain.max) }
  }
  const { min: fullMin, max: fullMax } = zoomedDomain.current ?? ticksDomain
  const fullSpan = Math.max(1, fullMax - fullMin)
  const defaultMin = fullMax > DEFAULT_VIEW_FLOOR_MS ? Math.max(fullMin, DEFAULT_VIEW_FLOOR_MS) : fullMin
  // The actual reachable zoom-out/pan boundary — every fullMin/fullMax used
  // below as a hard zoom/pan limit (as opposed to the raw tick data itself)
  // is now this, not the true unpadded domain — see ZOOM_OUT_PADDING_FRACTION.
  const zoomOutPaddingMs = Math.min(fullSpan * ZOOM_OUT_PADDING_FRACTION, ZOOM_OUT_PADDING_MAX_MS)
  // Export Multi may ask to show a range that lies partly or wholly outside
  // the ticks' own domain (its default is "the last year up to today", while
  // the newest capture here can be months or years older). Honour the ASKED
  // dates exactly by widening the reachable domain to include them, rather
  // than sliding or clipping the window - a shifted window read as "wrong
  // dates". The extension stays for the session so zooming back out still
  // reaches it.
  const [domainExtension, setDomainExtension] = useState<{ min: number; max: number } | null>(null)
  const paddedMin = Math.min(fullMin - zoomOutPaddingMs, domainExtension?.min ?? Infinity)
  const paddedMax = Math.max(fullMax + zoomOutPaddingMs, domainExtension?.max ?? -Infinity)
  const paddedSpan = paddedMax - paddedMin
  // Sticky once true — the wheel-zoom handler and the pan-gutter below both
  // set this on the FIRST real interaction. Needed because zooming/panning
  // all the way back out to the padded full extent resets viewWindow to null
  // (same "no zoom active" state as the pristine initial render, see the
  // wheel handler's own `newSpan >= paddedSpan ? null : ...`) — without this,
  // effectiveMin would then snap back to the floored defaultMin instead of
  // staying at paddedMin, undoing the very zoom-out the user just did.

  // Export Multi asks for its own date range to be shown (see
  // timelineWindowRequestAtom) — same path as a manual zoom, so the sticky
  // hasZoomed flag flips and the re-clamp effect below keeps it in bounds.
  const [windowRequest] = useAtom(timelineWindowRequestAtom)
  useEffect(() => {
    if (!windowRequest) return
    const { min, max } = windowRequest
    if (!(max > min)) return
    hasZoomedRef.current = true
    // Widen the domain first (see domainExtension) so the window below is
    // never clipped by the re-clamp effect that follows a domain change.
    setDomainExtension((prev) => ({ min: Math.min(prev?.min ?? Infinity, min), max: Math.max(prev?.max ?? -Infinity, max) }))
    setViewWindow({ min, max })
  }, [windowRequest])

  // Re-clamp a zoomed window whenever the full extent itself shifts (e.g. a
  // pill toggle shrinks the dataset) so a stale window can't reference dates
  // outside the new full range.
  useEffect(() => {
    if (!viewWindow) return
    const min = Math.max(paddedMin, viewWindow.min)
    const max = Math.min(paddedMax, viewWindow.max)
    if (max <= min) { setViewWindow(null); return }
    if (min !== viewWindow.min || max !== viewWindow.max) setViewWindow({ min, max })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paddedMin, paddedMax])

  const effectiveMin = viewWindow ? Math.max(paddedMin, viewWindow.min) : (hasZoomedRef.current ? paddedMin : defaultMin)
  const effectiveMax = viewWindow ? Math.min(paddedMax, viewWindow.max) : paddedMax
  const effectiveSpan = Math.max(1, effectiveMax - effectiveMin)
  // Publish the visible window (see timelineViewWindowAtom).
  const setPublishedWindow = useSetAtom(timelineViewWindowAtom)
  useEffect(() => {
    if (!items.length) return
    setPublishedWindow({ min: effectiveMin, max: effectiveMax })
  }, [effectiveMin, effectiveMax, items.length, setPublishedWindow])
  // Is there real content outside the current view (pan gutter's own
  // visibility gate) — independent of whether the user has ever actually
  // zoomed (viewWindow can be null while this is still true, e.g. the very
  // first render with an outlier tick clipped by the 2010 default-view floor).
  const hasHiddenRange = effectiveSpan < paddedSpan - 1
  const fracForTick = useCallback((tick: TimelineTick) => Math.min(1, Math.max(0, (tick.dateMs - effectiveMin) / effectiveSpan)), [effectiveMin, effectiveSpan])

  // Only ticks inside the current zoom window actually render — clamping
  // their frac to [0,1] instead (piling up out-of-window ticks at the edges)
  // would misleadingly suggest they're at the boundary.
  const visibleItems = useMemo(() => items.filter((t) => t.dateMs >= effectiveMin && t.dateMs <= effectiveMax), [items, effectiveMin, effectiveMax])

  // Ticks previously got nudged a few pixels apart from a close neighbor to
  // stay visually distinct (two different sources landing on the same or
  // near-same date, e.g. Planet/HLS both on the 1st) — dropped in favor of
  // always drawing at the tick's own true chronological position. Nudging
  // interacted badly with the per-side handles (which must sit exactly ON
  // the active tick's own position, see handleLeftPctFor below): whenever a
  // handle's tick had a close neighbor, the nudge could shift either one
  // just enough that the round handle no longer visually lined up with its
  // own mark, even though the underlying date/source selection was always
  // correct. Genuinely coincident ticks now simply overlap — the same
  // trade-off already accepted for the handles themselves further down.
  const tickLeftPct = useCallback((t: TimelineTick) => fracForTick(t) * 100, [fracForTick])

  // The marks actually drawn: thousands of ticks share a few hundred pixels.
  const thinnedItems = useMemo(() => thinTicks(visibleItems, tickLeftPct, trackWidth, (t) => `${t.source}|${isPickableTick(t)}|${!!t.provisional}`), [visibleItems, tickLeftPct, trackWidth])

  // Full-year gridlines/labels, independent of where actual ticks fall —
  // reads as a normal calendar axis rather than one tick per release. Rather
  // than generating one mark per year and then greedily dropping whichever
  // ones end up too close together (which still leaves a cluttered "every
  // year, several missing" axis on a multi-decade span), this picks a nice
  // round step (1/2/5/10/20/25/50/100 years) up front — the smallest step
  // whose marks are guaranteed at least MIN_YEAR_LABEL_GAP_PX apart — so a
  // long span reads as a clean "every 5 years" or "every 10 years" axis
  // instead of a sparse, irregular subset of individual years.
  //
  // Zoomed in far enough that whole years are wider than the gap, the axis
  // subdivides the same way: half-years, quarters, then months (the smallest
  // of 6/3/2/1 months whose marks still keep MIN_YEAR_LABEL_GAP_PX apart).
  // Month marks are labelled by month name, with the year at every January
  // (bold gridline) so the axis never loses track of which year it is in.
  // (YEAR_STEPS, MONTH_STEPS, DAY_STEPS: module constants, near the top.)
  type AxisMark = { frac: number; label: string; t: number; major: boolean }
  const yearMarks = useMemo(() => {
    if (!items.length || !trackWidth) return [] as AxisMark[]
    // UTC throughout (getUTCFullYear/Date.UTC), not local time — effectiveMin's
    // own floor (DEFAULT_VIEW_FLOOR_MS) is a Date.UTC value, so mixing in a
    // local-time year boundary here could put it on the wrong side of that
    // floor in any non-UTC timezone: in a UTC+ zone, local Jan-1-2010
    // midnight is BEFORE the UTC floor, so the "2010" mark computed itself
    // then got silently dropped by the `t < effectiveMin` check below,
    // leaving 2011 as the first visible label instead of 2010.
    const startYear = new Date(effectiveMin).getUTCFullYear()
    const endYear = new Date(effectiveMax).getUTCFullYear()
    const msPerYear = 365.25 * 86_400_000
    const pxPerYear = trackWidth / (effectiveSpan / msPerYear)
    const marks: AxisMark[] = []

    // Sub-year axis: the finest month step that still keeps the labels apart.
    // Only considered once single years are comfortably wider than the gap,
    // otherwise a "6-month" axis would just crowd the plain yearly one.
    const pxPerMonth = pxPerYear / 12
    const pxPerDay = pxPerYear / 365.25
    const dayStep = pxPerMonth >= MIN_YEAR_LABEL_GAP_PX * 2
      ? DAY_STEPS.find((d) => pxPerDay * d >= MIN_YEAR_LABEL_GAP_PX)
      : undefined
    if (dayStep) {
      // Day marks aligned to the calendar (1st, 15th for 14-day; 1st, 8th,
      // 15th, 22nd for 7-day; every other/every day otherwise). The 1st of
      // a month is labelled with the month name and drawn as a major mark,
      // with the year at January; other days show the day number only.
      const start = new Date(effectiveMin)
      let y = start.getUTCFullYear(), m = start.getUTCMonth(), d = 1
      for (;;) {
        const t = Date.UTC(y, m, d)
        if (t > effectiveMax) break
        const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
        if (t >= effectiveMin && (d - 1) % dayStep === 0 && (dayStep === 1 || d + dayStep <= daysInMonth + 1)) {
          marks.push({
            frac: (t - effectiveMin) / effectiveSpan, t, major: d === 1,
            label: d === 1 ? (m === 0 ? String(y) : MONTH_SHORT[m]) : String(d),
          })
        }
        d += 1
        if (d > daysInMonth) { d = 1; m += 1; if (m === 12) { m = 0; y += 1 } }
      }
      if (!marks.some((mk) => mk.major)) {
        // One mark per date: the date is its key.
        if (marks[0]?.t === effectiveMin) marks.shift()
        marks.unshift({ frac: 0, t: effectiveMin, major: true, label: `${MONTH_SHORT[start.getUTCMonth()]} ${start.getUTCFullYear()}` })
      }
      return marks
    }

    const monthStep = pxPerYear >= MIN_YEAR_LABEL_GAP_PX * 2
      ? MONTH_STEPS.find((m) => pxPerMonth * m >= MIN_YEAR_LABEL_GAP_PX)
      : undefined
    if (monthStep) {
      const start = new Date(effectiveMin)
      let y = start.getUTCFullYear()
      let m = Math.floor(start.getUTCMonth() / monthStep) * monthStep
      for (;;) {
        const t = Date.UTC(y, m, 1)
        if (t > effectiveMax) break
        if (t >= effectiveMin) {
          marks.push({ frac: (t - effectiveMin) / effectiveSpan, t, major: m === 0, label: m === 0 ? String(y) : MONTH_SHORT[m] })
        }
        m += monthStep
        if (m >= 12) { m -= 12; y += 1 }
      }
      // The window's own start month/year at the left edge when no January
      // is in view, so a Mar–Sep window still says which year it is.
      if (!marks.some((mk) => mk.major)) {
        // One mark per date: the date is its key.
        if (marks[0]?.t === effectiveMin) marks.shift()
        marks.unshift({ frac: 0, t: effectiveMin, major: true, label: `${MONTH_SHORT[start.getUTCMonth()]} ${start.getUTCFullYear()}` })
      }
      return marks
    }

    let step = YEAR_STEPS[YEAR_STEPS.length - 1]
    for (const s of YEAR_STEPS) {
      if (pxPerYear * s >= MIN_YEAR_LABEL_GAP_PX) { step = s; break }
    }
    const firstMarkYear = Math.ceil(startYear / step) * step
    for (let y = firstMarkYear; y <= endYear; y += step) {
      const t = Date.UTC(y, 0, 1)
      if (t < effectiveMin || t > effectiveMax) continue
      marks.push({ frac: (t - effectiveMin) / effectiveSpan, t, major: true, label: String(y) })
    }
    // A zoomed-in window can span a single year without ever containing that
    // year's Jan 1 boundary (e.g. zoomed to Mar-Sep 2020) — the step logic
    // above only places marks AT those boundaries, so it can come up
    // completely empty and read as "the year label just disappeared". Always
    // show at least the window's own start year, anchored to the left edge.
    if (!marks.length) marks.push({ frac: 0, t: effectiveMin, major: true, label: String(startYear) })
    return marks
  }, [items.length, effectiveMin, effectiveMax, effectiveSpan, trackWidth])

  // Nearest-tick search still considers the FULL (pill-filtered but not
  // zoom-windowed) items list — a background click near the zoomed-in
  // track's edge can still jump to a tick just outside the current view.
  //
  // Distance is measured against each tick's NUDGED draw position
  // (tickLeftPct), not its raw chronological position (fracForTick) — a tick
  // that got nudged a few px away from its true date to stay visually
  // distinct from a same-day neighbor was still being hit-tested at its
  // true (unnudged) position, so clicking/dragging exactly onto the visible
  // dot could resolve to the WRONG tick (whichever was truly closest by
  // date), reading as "can't select the tick that's right there". Ticks
  // outside the current zoom window have no nudged position (tickLeftPct
  // falls back to fracForTick for those), which is fine since they aren't
  // rendered anyway — only an approximate "jump near the edge" target.
  const nearestIndexForClientX = useCallback((clientX: number): number | null => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || !pickItems.length) return null
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    let bestIdx = 0
    let bestDist = Math.abs(tickLeftPct(pickItems[0]) / 100 - frac)
    for (let i = 1; i < pickItems.length; i++) {
      const d = Math.abs(tickLeftPct(pickItems[i]) / 100 - frac)
      if (d < bestDist) { bestIdx = i; bestDist = d }
    }
    return bestIdx
  }, [pickItems, tickLeftPct])
  const nearestTickForClientX = useCallback((clientX: number): TimelineTick | null => {
    const idx = nearestIndexForClientX(clientX)
    return idx === null ? null : pickItems[idx]
  }, [pickItems, nearestIndexForClientX])

  // Ctrl+drag "move this pill and sweep everything on one side along with
  // it" — see ctrlGroupDragRef below for the full gesture. Index space here
  // is the FLATTENED, all-sources-combined `items` list (same list/order
  // nearestTickForClientX above already searches) — NOT each handle's own
  // source filtered down on its own. Two sides on different sources still
  // move by "the same number of marks" this way, just counted along the one
  // timeline everything is actually drawn on, matching what dragging N
  // marks visually looks like on screen — scoping the index to each
  // handle's own source individually (an earlier version of this) meant two
  // sources with very different tick density disagreed on what "N marks"
  // even meant, which read as the sweep being driven by raw time distance
  // instead of a clean mark count.
  const indexInFlatList = useCallback((source: string, key: number): number => {
    return pickItems.findIndex((t) => t.source === source && t.key === key)
  }, [pickItems])
  const tickAtFlatOffset = useCallback((originalIndex: number, deltaN: number): TimelineTick | null => {
    if (!pickItems.length) return null
    return pickItems[Math.max(0, Math.min(pickItems.length - 1, originalIndex + deltaN))]
  }, [pickItems])

  // If a zoomed window is active and the tick just applied falls outside it,
  // recenter (keeping the same span) so the newly-active selection never
  // strands itself off-screen.
  const maybeRecenterWindow = useCallback((dateMs: number) => {
    if (!viewWindow) return
    if (dateMs >= effectiveMin && dateMs <= effectiveMax) return
    const span = effectiveMax - effectiveMin
    let newMin = dateMs - span / 2
    newMin = Math.max(paddedMin, Math.min(paddedMax - span, newMin))
    setViewWindow({ min: newMin, max: newMin + span })
  }, [viewWindow, effectiveMin, effectiveMax, paddedMin, paddedMax])

  // An off-screen handle's chevron click used to recenter the view exactly
  // on that handle's own date — jumping straight to it rather than letting
  // the user see what's actually between here and there. Instead, this
  // moves just the relevant edge (min for a left chevron, max for a right
  // one) all the way PAST the clicked handle's own real date, by a further
  // 20% of that same delta — e.g. left: delta = effectiveMin - targetDateMs
  // (always positive, since dirFor only calls this when the tick is
  // genuinely off-screen that way), newMin = targetDateMs - delta * 0.2,
  // landing 20% of the original gap beyond the handle rather than exactly
  // on top of it. This guarantees the handle is inside the new window after
  // exactly ONE click — a flat "20% of the current span" step (an earlier
  // version of this) could take an arbitrarily long string of barely-
  // perceptible clicks to ever reach a handle far off-screen, since each
  // step was scaled to the current (possibly tiny, zoomed-in) span rather
  // than to how far away the target actually was.
  const expandViewWindowToward = useCallback((dir: "left" | "right", targetDateMs: number) => {
    hasZoomedRef.current = true
    let newMin = effectiveMin
    let newMax = effectiveMax
    if (dir === "left") {
      const delta = effectiveMin - targetDateMs
      newMin = Math.max(paddedMin, targetDateMs - delta * CHEVRON_EXPAND_FRACTION)
    } else {
      const delta = targetDateMs - effectiveMax
      newMax = Math.min(paddedMax, targetDateMs + delta * CHEVRON_EXPAND_FRACTION)
    }
    setViewWindow(newMax - newMin >= paddedSpan ? null : { min: newMin, max: newMax })
  }, [effectiveMin, effectiveMax, paddedMin, paddedMax, paddedSpan])

  // The single entry point for "a tick was picked", whether by click, drag,
  // or arrow-key step — always applies to exactly ONE side (explicit, from a
  // pointer event targeting a specific handle, or resolved from context for
  // a keyboard step/background click). Sync never affects this — see the
  // dualUnsynced comment above.
  const picksKeep = useAtomValue(tickPicksKeepAtom)
  // A click on a catalog tick: with "Picks join my sources" (on by default)
  // the item joins the user's overlays and goes on the view as one, over the
  // basemap; off, it becomes the view's transient basemap. Scrubbing and
  // arrow keys (browse) always swap the basemap, never pile up overlays.
  // An item whose image is not published cannot go on a view: picking it
  // frames its footprint and says why, and nothing else changes.
  const showNoImageItem = useCallback((tick: TimelineTick) => {
    const b = tick.meta?.bounds
    if (b) mapRef.current?.getMap()?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 600 })
    pushToast({ key: "timeline-no-image", title: "No image published", body: `${SOURCE_CONFIG[tick.source]?.label ?? "This catalog"} lists this acquisition (${tick.meta?.date ?? "dated"}) without publishing its image, so there is nothing to put on the view.`, duration: 7000 })
  }, [mapRef])
  const applyTick = useCallback((tick: TimelineTick, explicitSide?: ViewId, browse = false) => {
    if (!isPickableTick(tick)) { showNoImageItem(tick); return }
    const which = explicitSide ?? resolveSide()
    setActiveSide(which)
    setActiveOverlay(null)
    pendingWaybackPicks.current.delete(which)
    if (tick.provisional && tick.releaseNum) {
      pinWaybackRelease(tick.dateMs, tick.releaseNum)
      pendingWaybackPicks.current.set(which, { releaseNum: tick.releaseNum, releaseDate: tick.dateMs })
    }
    const asOverlay = tick.source !== OWN_SOURCE && picksKeep && !browse && !!tick.ref && !!catalogBasemap(tick.ref)
    // An own source added as an overlay goes on the view's overlays (on
    // top), as it does from its row; an own basemap becomes the view's basemap.
    const ownOverlay = tick.source === OWN_SOURCE && !browse && !!tick.ref && userBasemaps.find((b) => b.id === tick.ref)?.role === "overlay"
    if (ownOverlay && tick.ref) {
      const field = which === "A" ? "overlayBasemapIds" : `overlayBasemapIds${which}`
      const current: string[] = stateField(state, field) || []
      setState(withRasterBasemapOn(state, { [field]: [...current.filter((id) => id !== tick.ref), tick.ref] }))
    } else if (!asOverlay) setTickForSide(which, tick)
    maybeRecenterWindow(tick.dateMs)
    if (asOverlay && tick.ref) {
      const src = catalogBasemap(tick.ref)
      if (src) {
        setCustomBasemaps((prev) => keptAsOverlay(prev, src.id, src))
        const field = which === "A" ? "overlayBasemapIds" : `overlayBasemapIds${which}`
        const current: string[] = stateField(state, field) || []
        // The pick goes on top, also when it is already in the stack (it may
        // sit under a later pick). A catalog whose every layer covers the
        // whole view (a global mosaic a year: Timelapse) keeps one layer per
        // view: an earlier year would be hidden under the pick and still load.
        const cat = catalogOfBasemapId(tick.ref)
        const replaces = !!NATIONAL_SOURCE_BY_ID[cat]?.complete
        const next = [...current.filter((id) => !sameOverlayItem(id, tick.ref) && !(replaces && isCatalogBasemapId(id) && catalogOfBasemapId(id) === cat)), tick.ref]
        if (next.length !== current.length || next.some((id, i) => id !== current[i])) setState(withRasterBasemapOn(state, { [field]: next }))
      }
    }
    // No camera move: a pick, a handle drag or an arrow step framed small
    // catalog items until 2026-12-14, which only ever zoomed in as a pill
    // walked the items. The tick card's Fit button frames an item.
  }, [resolveSide, setTickForSide, maybeRecenterWindow, picksKeep, setCustomBasemaps, state, setState, setActiveOverlay, setActiveSide, userBasemaps, showNoImageItem])

  // Each historical view's ticks as a discrete keyframe track for the
  // Animation panel (lib/keyframe-steps.ts): a pose records the view's tick,
  // and a Complete-mode animation steps from pose 1's tick to pose 2's, one
  // tick per step (a timelapse). The ticks are the axis as shown (the pills
  // and catalogs that are on). Applying a step is a browse pick: the view's
  // basemap swaps, nothing joins the overlays and the camera never moves.
  const setDiscreteTracks = useSetAtom(discreteTracksAtom)
  useEffect(() => {
    const tracks: Record<string, DiscreteTrack> = {}
    for (const side of activeViews) {
      if (!showFor(side)) continue
      const cur = resolveDisplayTick(side)
      const values = pickItems.map((t) => ({ id: `${t.source}|${t.ref ?? t.key}`, label: t.label, order: t.dateMs, group: t.source }))
      const currentIndex = cur ? pickItems.findIndex((t) => t === cur || (t.source === cur.source && t.key === cur.key && t.ref === cur.ref)) : -1
      const ticks = pickItems
      tracks[`timeline:${side}`] = {
        id: `timeline:${side}`,
        label: dualMode ? `Timeline ${side}` : "Timeline",
        values,
        currentIndex,
        ownedFields: (["date", "historicalActiveSource", "basemapSource"] as const).map((f) => viewFieldName(side, f, state.basemapPerView)),
        apply: (index: number) => {
          const tick = ticks[index]
          if (!tick) return
          pendingWaybackPicks.current.delete(side)
          if (tick.provisional && tick.releaseNum) {
            pinWaybackRelease(tick.dateMs, tick.releaseNum)
            pendingWaybackPicks.current.set(side, { releaseNum: tick.releaseNum, releaseDate: tick.dateMs })
          }
          setTickForSide(side, tick)
        },
      }
    }
    setDiscreteTracks((prev) => {
      const rest = Object.fromEntries(Object.entries(prev).filter(([id]) => !id.startsWith("timeline:")))
      return { ...rest, ...tracks }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickItems, activeViews.join(","), showFor, resolveDisplayTick, setTickForSide, dualMode, state.basemapPerView])
  useEffect(() => () => setDiscreteTracks((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !id.startsWith("timeline:")))), [setDiscreteTracks])

  // The tick card: hovering a tick shows what it is and the buttons to put
  // it on a view (as basemap or overlay) or keep it among the user's sources.
  const [tickCard, setTickCard] = useState<{ tick: TimelineTick; left: number; top: number; view?: [number, number, number, number] } | null>(null)
  const tickCardTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showTickCard = useCallback((tick: TimelineTick, el: HTMLElement) => {
    if (tickCardTimer.current) { clearTimeout(tickCardTimer.current); tickCardTimer.current = null }
    const r = el.getBoundingClientRect()
    // The view's extent as the card opens, for the item's overlap with it.
    const b = mapRef.current?.getMap()?.getBounds()
    const view: [number, number, number, number] | undefined = b ? [Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())] : undefined
    setTickCard({ tick, left: r.left + r.width / 2, top: r.top, view })
  }, [mapRef])
  const hideTickCardSoon = useCallback(() => {
    if (tickCardTimer.current) clearTimeout(tickCardTimer.current)
    tickCardTimer.current = setTimeout(() => setTickCard(null), 250)
  }, [])
  const keepTickCard = useCallback(() => { if (tickCardTimer.current) { clearTimeout(tickCardTimer.current); tickCardTimer.current = null } }, [])
  // The item onto a view: as its basemap (the tick's own behaviour), or as
  // an overlay added to that view's stack. Catalog items are registered as
  // transient basemaps; "keep" makes one a plain source of the user's.
  const sendTickTo = useCallback((tick: TimelineTick, side: ViewId, as: "basemap" | "overlay") => {
    if (!isPickableTick(tick)) { showNoImageItem(tick); return }
    if (as === "basemap") { setTickForSide(side, tick); return }
    if (!tick.ref) return
    // An overlay is the user's: kept in the list, not transient.
    const src = catalogBasemap(tick.ref)
    if (src) setCustomBasemaps((prev) => keptAsOverlay(prev, src.id, src))
    const field = side === "A" ? "overlayBasemapIds" : `overlayBasemapIds${side}`
    const current: string[] = stateField(state, field) || []
    // A second press on the same view takes the overlay off it, whatever
    // the form of its id (an Allmaps map put on from Sources Coverage).
    const on = current.some((x) => sameOverlayItem(x, tick.ref))
    setState(withRasterBasemapOn(state, { [field]: on ? current.filter((x) => !sameOverlayItem(x, tick.ref)) : [...current, tick.ref] }))
  }, [setTickForSide, setCustomBasemaps, state, setState, showNoImageItem])
  // What the tick card's buttons do: a source of the user's goes on a view as
  // it would from its row, a catalog item as an overlay when picks join the
  // sources, a layer of the ELI (no item registered) as the basemap.
  const goesAsOverlay = (tick: TimelineTick): boolean => {
    if (tick.source === OWN_SOURCE) return userBasemaps.find((b) => b.id === tick.ref)?.role === "overlay"
    const src = tick.ref ? catalogBasemap(tick.ref) : undefined
    return !!src && (picksKeep || src.role === "overlay")
  }
  // Kept as an overlay: it stacks on the basemap of whichever view wants it.
  const keepTick = useCallback((tick: TimelineTick) => {
    if (!tick.ref || !isPickableTick(tick)) return
    const { ref } = tick
    // An ELI layer is made a source from the index, under its own prefix.
    if (tick.source === "eli") {
      eliLayerAsBasemap(ref).then((src) => setCustomBasemaps((prev) => (prev.some((b) => b.id === src.id) ? prev : [...prev, src])))
        .catch((e) => console.error("[timeline] ELI layer as basemap failed:", e))
      return
    }
    setCustomBasemaps((prev) => keptAsOverlay(prev, ref, catalogBasemap(ref)))
  }, [setCustomBasemaps])

  const scrubTo = useCallback((which: ViewId, clientX: number) => {
    const tick = nearestTickForClientX(clientX)
    if (tick) applyTick(tick, which, true)
  }, [nearestTickForClientX, applyTick])

  // An overlay pill being dragged along the axis (its item, its view, the
  // pointer), drawn as a floating pill until it is dropped on a tick.
  const [overlayDrag, setOverlayDrag] = useState<{ ref: string; side: ViewId; x: number; y: number } | null>(null)
  // Dropped on another catalog tick: that view's overlay becomes the new
  // item (same place in its stack) and the new item joins your overlays;
  // the old one leaves them when no other view uses it.
  const swapOverlayTick = useCallback((fromRef: string, side: ViewId, target: TimelineTick) => {
    if (!target.ref || sameOverlayItem(target.ref, fromRef)) return
    const src = catalogBasemap(target.ref)
    if (!src) return
    const fieldOf = (s: ViewId) => (s === "A" ? "overlayBasemapIds" : `overlayBasemapIds${s}`)
    const field = fieldOf(side)
    const current: string[] = stateField(state, field) || []
    const next = current.some((x) => sameOverlayItem(x, target.ref)) ? current.filter((x) => x !== fromRef) : current.map((x) => (x === fromRef ? target.ref! : x))
    // The old item: when this was the last view showing it as an overlay,
    // the new one replaces it in your sources; otherwise both stay. A view
    // showing it as its basemap does not count: that is the handle's
    // business, not the pills'. Only catalog items, and never a locked one:
    // a source you added yourself in the side panel has no catalog id, and
    // the lock button (edit mode) protects any source from automatic removal.
    const usedElsewhere = VIEW_IDS.some((s) => s !== side && ((stateField(state, fieldOf(s)) as string[] | undefined) ?? []).includes(fromRef))
    setCustomBasemaps((prev) => {
      const withNew = keptAsOverlay(prev, src.id, src)
      const old = withNew.find((b) => b.id === fromRef)
      return !usedElsewhere && isCatalogBasemapId(fromRef) && !old?.locked ? withNew.filter((b) => b.id !== fromRef) : withNew
    })
    setState({ [field]: next })
  }, [state, setState, setCustomBasemaps])
  const step = useCallback((direction: number) => {
    // An overlay pill selected: it walks the catalog items (the ticks with
    // an item), swapping the view's overlay as a drag would. Its view is the
    // one whose pill was pressed (activeSide), which may sit on a static
    // basemap and so be left out by resolveSide.
    const overlaysOf = (side: ViewId): string[] => (stateField(state, side === "A" ? "overlayBasemapIds" : `overlayBasemapIds${side}`) as string[] | undefined) ?? []
    const which = activeOverlay && overlaysOf(activeSide).includes(activeOverlay) ? activeSide : resolveSide()
    const overlaysOfSide = overlaysOf(which)
    if (activeOverlay && overlaysOfSide.includes(activeOverlay)) {
      // The items an overlay can be swapped for, and the pill's own tick.
      const onPill = (t: TimelineTick) => tickItemRef(t) === itemRefOf(activeOverlay)
      const catalogTicks = pickItems.filter((t) => t.ref && (onPill(t) || catalogBasemap(t.ref)))
      const i = catalogTicks.findIndex(onPill)
      const target = catalogTicks[i === -1 ? (direction > 0 ? 0 : catalogTicks.length - 1) : i + direction]
      if (!target || !target.ref) return
      swapOverlayTick(activeOverlay, which, target)
      setActiveOverlay(target.ref)
      maybeRecenterWindow(target.dateMs)
      return
    }
    // The tick the view shows (a catalog item by its id, a date otherwise),
    // then the next one on the axis whatever its source: the arrows walk
    // every tick of the pills and catalogs that are on, in date order.
    const cur = resolveDisplayTick(which)
    const source = displaySourceFor(which)
    const key = dateForSide(which)
    let idx = cur ? pickItems.findIndex((t) => t === cur || (t.source === cur.source && t.key === cur.key)) : -1
    if (idx === -1) idx = pickItems.findIndex((t) => t.source === source && t.key === key)
    if (idx === -1) {
      // Not on the axis: the nearest tick in that direction.
      const date = cur?.dateMs ?? key
      idx = direction > 0 ? pickItems.findIndex((t) => t.dateMs > date) : (() => { let i = -1; pickItems.forEach((t, j) => { if (t.dateMs < date) i = j }); return i })()
      if (idx === -1) return
      applyTick(pickItems[idx], undefined, true)
      return
    }
    const newIdx = idx + direction
    if (newIdx < 0 || newIdx >= pickItems.length) return
    applyTick(pickItems[newIdx], undefined, true)
  }, [resolveSide, resolveDisplayTick, displaySourceFor, dateForSide, pickItems, applyTick, activeOverlay, activeSide, state, swapOverlayTick, setActiveOverlay, maybeRecenterWindow])
  // A pick from the map (a footprint click) or the search results.
  const [pickRequest, setPickRequest] = useAtom(catalogPickRequestAtom)
  useEffect(() => {
    if (!pickRequest) return
    setPickRequest(null)
    const tick = tickByRef.current.get(pickRequest.ref) ?? catalogTick(pickRequest.ref)
    if (!tick) return
    tickByRef.current.set(pickRequest.ref, tick)
    const side = pickRequest.side ?? resolveSide()
    if (catalogBasemap(pickRequest.ref)?.role === "overlay") sendTickTo(tick, side, "overlay")
    else applyTick(tick, side)
  }, [pickRequest, setPickRequest, resolveSide, applyTick, sendTickTo])

  // In terrain mode the whole panel additionally requires the Raster
  // Basemap viz mode to be ON (mirrors TerrainViewer.tsx's
  // historicalTimelineActive) — scrubbing dates on a layer that isn't
  // rendered at all is pure noise. Historical mode always shows imagery,
  // so it keeps the panel (plus the rasterBasemapOff warning below for the
  // edge cases).
  // Historical mode keeps the panel whatever the views sit on, so it can
  // always be reached (mirrors TerrainViewer.tsx's historicalTimelineActive).
  // Any item of Basemaps · Historical on (a dated catalog of any group, or a
  // footprint row) shows it as well, in terrain mode with no view on
  // historical imagery and the Raster Basemap mode off (same as
  // TerrainViewer.tsx's historicalTimelineActive).
  const oldMapsOn = historicalTimelineGroupOn(state.timelineCatalogs, state.coverageOverlays)
  const panelVisible = (activeViews.some(showFor) || state.appMode === "historical" || oldMapsOn) && !collapsed
    && (state.appMode === "historical" || state.showRasterBasemap || oldMapsOn)
  // The outlines of the catalog items in the window, for the map
  // (TimelineItemOutlinesLayer): rebuilt only when the items in the window
  // change, cleared while the timeline is hidden or the switch is off, and
  // with every other coverage layer when the Sources Coverage master switch
  // (coverageVisibleAtom) hides them.
  const outlinesSwitch = useAtomValue(timelineItemOutlinesOnAtom)
  const coverageVisible = useAtomValue(coverageVisibleAtom)
  const footprintsDrawn = useAtomValue(coverageFootprintsDrawnAtom)
  const outlinesOn = outlinesSwitch && coverageVisible && footprintsDrawn
  const setItemOutlines = useSetAtom(timelineItemOutlinesAtom)
  const setHoveredItem = useSetAtom(timelineHoveredItemAtom)
  // Many items: once the axis has stood still a moment, not on every step of
  // a zoom or a pan (each one a set of thousands to build and to tile).
  const itemOutlinesKey = useRef("")
  useEffect(() => {
    const publish = () => {
      const fc = panelVisible && outlinesOn ? timelineItemOutlines(visibleItems, tickBounds, (source) => SOURCE_CONFIG[source]?.color ?? "#888", (t) => t.meta?.footprint) : null
      const key = fc?.features.length ? outlinesKey(fc) : ""
      if (key === itemOutlinesKey.current) return
      itemOutlinesKey.current = key
      setItemOutlines(fc?.features.length ? fc : null)
    }
    if (!panelVisible || !outlinesOn || visibleItems.length < 500) { publish(); return }
    const timer = setTimeout(publish, 200)
    return () => clearTimeout(timer)
  }, [panelVisible, outlinesOn, visibleItems, setItemOutlines])
  useEffect(() => () => { itemOutlinesKey.current = ""; setItemOutlines(null); setHoveredItem(null) }, [setItemOutlines, setHoveredItem])
  useEffect(() => { if (!panelVisible) setHoveredItem(null) }, [panelVisible, setHoveredItem])
  // The primary basemap SOURCE is always mounted regardless of this toggle
  // (RasterBasemapSource in MapSources.tsx) — but its LAYER's visibility is
  // separately gated by state.showRasterBasemap (MapLayers.tsx), and that
  // defaults to OFF. So it's entirely possible to be actively scrubbing
  // through historical dates here while nothing is actually visible on the
  // map — worth flagging rather than leaving the user to wonder why nothing
  // changed.
  const rasterBasemapOff = !state.showRasterBasemap

  // Tracks whether the user's most recent pointerdown anywhere on the page
  // landed inside this panel — capture phase so it still fires even when the
  // mousedown target is inside a Portal-rendered popover (a Select's open
  // listbox, a Dialog, etc.) that would otherwise stop propagation before a
  // bubble-phase listener saw it.
  useEffect(() => {
    const handler = (e: PointerEvent) => {
      // A map pane's date pill (TerrainViewer, data-timeline-side-select)
      // picks the side the arrows act on, so it counts as a click "in" here.
      lastPointerInPanelRef.current = !!(panelElRef.current && e.target instanceof Node && panelElRef.current.contains(e.target))
        || (e.target instanceof Element && !!e.target.closest("[data-timeline-side-select]"))
    }
    window.addEventListener("pointerdown", handler, { capture: true })
    return () => window.removeEventListener("pointerdown", handler, { capture: true })
  }, [])

  // Arrow-key stepping — replaces the old play/pause/prev/next buttons.
  // Listens globally (not just while the track has focus) so it still works
  // while a pill/handle has focus rather than the track itself, but that
  // same "not just while the track has focus" breadth was exactly the bug:
  // arrowing through an OPEN dropdown's own options (e.g. cycling Blend Mode
  // in the sidebar) also fired this handler on every keypress, since a
  // Select's trigger button isn't an INPUT/TEXTAREA/SELECT/contentEditable
  // and so slipped right past the exclusion check below, silently stepping
  // the historical date/source underneath the sidebar at the same time.
  // Gating on lastPointerInPanelRef instead — arrow keys only step the
  // timeline when the panel itself was the last thing actually clicked —
  // fixes that without having to special-case every possible non-native
  // dropdown/listbox implementation elsewhere in the app.
  useEffect(() => {
    if (!panelVisible) return
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
      if (!lastPointerInPanelRef.current) return
      const el = document.activeElement
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable)) return
      e.preventDefault()
      // Capture phase, and stopped: MapLibre's own keyboard handler (on the
      // focused map canvas) would otherwise pan the view by the same key.
      e.stopPropagation()
      step(e.key === "ArrowLeft" ? -1 : 1)
    }
    window.addEventListener("keydown", handler, true)
    return () => window.removeEventListener("keydown", handler, true)
  }, [panelVisible, step])

  // Mousewheel zoom/pan reads effectiveMin/Max/Span, paddedMin/Max/Span and
  // viewWindow — all of which change on EVERY wheel tick once zoomed in.
  // Keeping those in the listener effect's own dependency array (as before)
  // meant the effect tore down and re-added the native "wheel" listener on
  // every single scroll step — during a fast trackpad pan (many events per
  // frame), that teardown/re-add churn could miss or reorder events between
  // the old listener being removed and the new one attaching, reading from
  // whichever closure happened to still be attached at that instant. That's
  // consistent with two related reports: a multi-second "freeze" during
  // fast horizontal panning, and stray tick marks that stopped tracking
  // further pans (rendered once against a stale effectiveMin/Max, then
  // never touched again if their listener generation got skipped). A ref
  // lets the listener itself be attached exactly ONCE (whenever
  // panelVisible flips true) while always reading the LATEST values on each
  // event, regardless of how fast they arrive.
  const wheelStateRef = useRef({ effectiveMin, effectiveMax, effectiveSpan, paddedMin, paddedMax, paddedSpan, viewWindow, hasHiddenRange })
  useEffect(() => {
    wheelStateRef.current = { effectiveMin, effectiveMax, effectiveSpan, paddedMin, paddedMax, paddedSpan, viewWindow, hasHiddenRange }
  })

  // Coalesces rapid wheel events (a trackpad's momentum-deceleration tail
  // can fire far faster than 60fps) into at most one setViewWindow per
  // animation frame — every event still updates `pendingViewWindowRef`
  // (so nothing is lost), only the actual React state write is throttled.
  // Wrapped in `{ window }` (rather than storing the window directly) so
  // "a reset-to-full-extent is pending" (window: null) stays distinguishable
  // from "nothing is pending yet" (the ref itself is null).
  const pendingViewWindowRef = useRef<{ window: { min: number; max: number } | null } | null>(null)
  const wheelRafIdRef = useRef<number | null>(null)
  const scheduleViewWindow = useCallback((window: { min: number; max: number } | null) => {
    pendingViewWindowRef.current = { window }
    if (wheelRafIdRef.current !== null) return
    wheelRafIdRef.current = requestAnimationFrame(() => {
      wheelRafIdRef.current = null
      const pending = pendingViewWindowRef.current
      pendingViewWindowRef.current = null
      if (pending) setViewWindow(pending.window)
    })
  }, [setViewWindow])

  // Attached imperatively (not a JSX onWheel) so preventDefault reliably
  // blocks page-scroll — React treats wheel listeners as passive by default.
  useEffect(() => {
    const el = trackRef.current
    if (!el || !panelVisible) return
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      hasZoomedRef.current = true
      adaptAxis()
      // Base this event's math off whatever's still PENDING (not yet
      // flushed to React state) rather than the last committed render's
      // wheelStateRef snapshot, whenever one exists — otherwise several
      // events coalesced into the same animation frame would each compute
      // their delta against the same stale starting point instead of
      // compounding on each other, undercounting the total pan/zoom by
      // however many events got batched into that frame.
      const pending = pendingViewWindowRef.current
      const committed = wheelStateRef.current
      const { paddedMin, paddedMax, paddedSpan, hasHiddenRange } = committed
      const effectiveMin = pending ? (pending.window?.min ?? paddedMin) : committed.effectiveMin
      const effectiveMax = pending ? (pending.window?.max ?? paddedMax) : committed.effectiveMax
      const effectiveSpan = effectiveMax - effectiveMin
      // A trackpad's two-finger swipe fires wheel events with deltaX
      // dominant (vs. deltaY for a mouse wheel / vertical scroll gesture) —
      // treat that as PAN instead of zoom, matching how every other
      // horizontally-zoomed surface (a browser page, a chart) responds to
      // the same gesture. Gated on hasHiddenRange (is there real content to
      // pan to), NOT on viewWindow already being set — same bug the pan
      // gutter had: the very first render can already have hasHiddenRange
      // true (an outlier tick clipped by the 2010 default-view floor) while
      // viewWindow is still null, and gating on viewWindow there silently
      // no-opped every pan tick while nearby near-vertical wheel noise (a
      // real trackpad swipe is rarely PURE deltaX) still fell through to the
      // zoom branch below and changed the view anyway — the mix of "nothing
      // happens" and "a little zoom happens" on alternating events is what
      // read as stutter, plus whatever tick sits mid-view staying visually
      // pinned since the pan itself never actually moved anything.
      const now = performance.now()
      const priorGesture = wheelGestureRef.current
      const isNewGesture = !priorGesture || now - priorGesture.lastEventTime > WHEEL_GESTURE_TIMEOUT_MS
      const mode: "pan" | "zoom" = isNewGesture
        ? (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? "pan" : "zoom")
        : priorGesture.mode
      wheelGestureRef.current = { mode, lastEventTime: now }
      if (isNewGesture || !gestureRectRef.current) gestureRectRef.current = el.getBoundingClientRect()
      const rect = gestureRectRef.current
      if (mode === "pan") {
        if (!hasHiddenRange) return
        const span = effectiveMax - effectiveMin
        const deltaMs = (e.deltaX / rect.width) * effectiveSpan
        let newMin = effectiveMin + deltaMs
        newMin = Math.max(paddedMin, Math.min(paddedMax - span, newMin))
        scheduleViewWindow({ min: newMin, max: newMin + span })
        return
      }
      const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
      const cursorDate = effectiveMin + frac * effectiveSpan
      const factor = e.deltaY < 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR
      const newSpan = Math.min(paddedSpan, Math.max(MIN_VISIBLE_SPAN_MS, effectiveSpan * factor))
      let newMin = cursorDate - frac * newSpan
      newMin = Math.max(paddedMin, Math.min(paddedMax - newSpan, newMin))
      const newMax = newMin + newSpan
      scheduleViewWindow(newSpan >= paddedSpan ? null : { min: newMin, max: newMax })
    }
    el.addEventListener("wheel", handleWheel, { passive: false })
    return () => {
      el.removeEventListener("wheel", handleWheel)
      if (wheelRafIdRef.current !== null) cancelAnimationFrame(wheelRafIdRef.current)
      wheelRafIdRef.current = null
      pendingViewWindowRef.current = null
    }
  }, [panelVisible, scheduleViewWindow, adaptAxis])

  if (!panelVisible) return null

  // Per-side display tick/caption/handle-position, computed once here for
  // every active+showing view — replaces the old tickA/tickB/captionLabelA/
  // captionLabelB/handleLeftPctA/handleLeftPctB pairs.
  const showingViews = activeViews.filter(showFor)
  // Compare dates from the timeline's header: one button puts historical
  // imagery on every view of the split, syncs the timeline's source pills
  // across them, and switches the split between overlay and side by side
  // (from off, side by side). Each view keeps its own date; one that has
  // none yet takes view A's.
  const toSide = state.splitStyle !== "side-by-side"
  const compareDates = () => {
    const next = toSide ? "side-by-side" : "overlay"
    const views: ViewId[] = next === "overlay" ? ["A", "B"] : GRID_LAYOUTS[(state.gridLayout ?? "2x1") as GridLayoutId].grid.flat()
    const aSource = stateField(state, viewFieldName("A", "historicalActiveSource", true)) ?? state.historicalActiveSource
    const aDate = stateField(state, viewFieldName("A", "date", true)) ?? state.date
    const patch: Record<string, unknown> = { splitStyle: next, basemapPerView: true }
    for (const side of views) {
      patch[viewFieldName(side, "basemapSource", true)] = "historical"
      if (!stateField(state, viewFieldName(side, "historicalActiveSource", true))) patch[viewFieldName(side, "historicalActiveSource", true)] = aSource
      if (!stateField(state, viewFieldName(side, "date", true))) patch[viewFieldName(side, "date", true)] = aDate
    }
    setState(patch)
    if (!syncEnabled) setSyncEnabled(true)
  }
  const CompareIcon = toSide ? Columns2 : Layers2
  const compareButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={compareDates}
            className="cursor-pointer p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent shrink-0"
            aria-label={toSide ? "Historical imagery on every view, side by side" : "Historical imagery on every view, overlaid"}
          >
            <CompareIcon className="h-4 w-4" />
          </button>
        }
      />
      <TooltipContent>{toSide ? "Compare dates side by side: historical imagery on every view, sources synced" : "Compare dates overlaid: historical imagery on both views, sources synced"}</TooltipContent>
    </Tooltip>
  )
  // The catalog items on a view as an overlay, for the timeline's pills.
  // Every active view, not only those on historical imagery: a catalog item
  // is dated whatever the basemap under it, so a view on Google Hybrid or
  // any static basemap with a catalog item as its overlay shows its pill too.
  // (Built from showingViews until 2026-12-10, so the pills appeared only
  // once the view moved onto Wayback or Bing, the only timeline sources a
  // view can sit on directly.) Every overlay with a known date gets its pill
  // whichever path added it: an item has one id (an Allmaps map is
  // `custom-basemap-cat-cat-allmaps--<map>` from Sources Coverage's "Use" and
  // on the timeline alike), and an overlay set by an item's raw address
  // matches its tick (lib/catalog-item-ref.ts). Overlays whose
  // item is not among the ticks of the view (kept from another place, a
  // search hit) take a tick of their own, so every dated overlay shows.
  const overlaysOfSide = (side: ViewId): string[] => (stateField(state, side === "A" ? "overlayBasemapIds" : `overlayBasemapIds${side}`) as string[] | undefined) ?? []
  const { byRef: overlayPillsByRef, extra: extraOverlayTicks } = overlayPillsByTick(
    activeViews.map((side) => [side, overlaysOfSide(side)] as const),
    items,
    (ref) => ownTickByItem.get(ref) ?? tickByRef.current.get(ref) ?? (catalogTick(ref) as unknown as TimelineTick | undefined),
  )
  // The ticks holding pills, once each: on the axis, or pinned to an edge
  // (a chevron chip) when the date is outside the window.
  const overlayTicks: TimelineTick[] = []
  {
    const seen = new Set<string>()
    for (const t of [...items, ...extraOverlayTicks]) {
      if (!t.ref || seen.has(t.ref) || !overlayPillsByRef.has(t.ref)) continue
      seen.add(t.ref)
      overlayTicks.push(t)
    }
  }
  const extraRefs = new Set(extraOverlayTicks.map((t) => t.ref))
  const tickPos = (t: TimelineTick): PillPos => (t.dateMs < effectiveMin ? "left" : t.dateMs > effectiveMax ? "right" : tickLeftPct(t))
  // Why a tick cannot take the dragged overlay, or null when it can: a
  // source that is never an overlay (Google Earth Historical, the schema's
  // overlay: false), or a tick that is not a catalog item (swapOverlayTick
  // only swaps those in). Refused ticks are ringed red, the pill shows
  // cursor: not-allowed and the reason, and a drop there does nothing.
  const overlayDropRefusal = (t: TimelineTick): string | null => {
    const label = SOURCE_CONFIG[t.source]?.label ?? t.source
    if (findDatedImagery(t.source)?.overlay === false) return `${label} cannot be an overlay: it draws only as a view's basemap`
    if (!t.ref || !catalogBasemap(t.ref)) return `${label} cannot take an overlay: only a catalog item can`
    return null
  }
  const dragTarget = overlayDrag ? nearestTickForClientX(overlayDrag.x) : null
  const dragRefusal = dragTarget && !sameOverlayItem(dragTarget.ref, overlayDrag?.ref) ? overlayDropRefusal(dragTarget) : null
  // The tick a dragged overlay pill would land on, ringed (red when refused).
  const renderDropRing = (t: TimelineTick) => {
    const isTarget = !!dragTarget && dragTarget.source === t.source && dragTarget.key === t.key && !sameOverlayItem(dragTarget.ref, overlayDrag?.ref)
    return isTarget ? <div className={cn("pointer-events-none absolute -inset-x-1.5 inset-y-0 rounded-sm ring-2", dragRefusal ? "ring-destructive" : "ring-primary")} /> : null
  }
  const tickBySide: Partial<Record<ViewId, TimelineTick>> = {}
  const captionBySide: Partial<Record<ViewId, string>> = {}
  const handleLeftPctBySide: Partial<Record<ViewId, number>> = {}
  for (const side of showingViews) {
    const tick = resolveDisplayTick(side)
    if (!tick) continue
    tickBySide[side] = tick
    // A wayback tick's own dateMs IS already the real resolved capture date
    // (see waybackTicks above) — no separate lookup needed, unlike before
    // the state.date/dateA-F consolidation.
    captionBySide[side] = tick.source === "wayback" ? new Date(tick.dateMs).toISOString().slice(0, 10) : (tickItemName(tick) ?? tick.label)
    handleLeftPctBySide[side] = tickLeftPct(tick)
  }
  // A view's own tick and a drop's target are drawn whatever the thinning kept.
  const drawnItems = [...thinnedItems]
  if (thinnedItems !== visibleItems) for (const t of [...Object.values(tickBySide), dragTarget]) if (t && !drawnItems.includes(t) && visibleItems.includes(t)) drawnItems.push(t)
  // What the marks depend on besides the list: the extra ones, and who is on which.
  const drawnKey = drawnItems.slice(thinnedItems.length).map((t) => `${t.source}-${t.key}`).join("|")
  const activeTicksKey = showingViews.map((s) => `${s}:${tickBySide[s]?.source}-${tickBySide[s]?.key}`).join("|")
  // What the catalogs on left out of the view, over the axis.
  const cutNotes = catalogsToLoad.flatMap((id) => (catalogCuts[id] && !catalogLoading[id] && selectedCatalogs.includes(id) ? [{ id, text: `${SOURCE_CONFIG[id]?.label ?? id}: ${stacCutText(catalogCuts[id])}` }] : []))
  // The "A: … / B: …" line under the axis, by the rule of the views' chips
  // (lib/view-source-label.ts): source · date, an item id only where two
  // views would read the same; the full name on hover.
  const sideLabels = viewSourceLabels(Object.fromEntries(showingViews.map((side) => {
    const tick = tickBySide[side]
    return [side, tick ? sourceLabelParts(`${SOURCE_CONFIG[tick.source]?.label ?? tick.source} · ${captionBySide[side]}`, new Date(tick.dateMs).toISOString().slice(0, 10)) : null]
  })) as Partial<Record<ViewId, SourceLabelParts | null>>)

  // Pills landing on the same tick (two views on the same date, a view's
  // basemap and an overlay on the same item, several views' overlays) or on
  // the same edge as chevron chips stack vertically, centred on the track
  // (lib/timeline-pills.ts): basemaps first, then overlays, in view order.
  // Until 2026-12-14 coincident basemap handles overlapped with a split
  // gradient and overlay pills sat side by side.
  // undefined (colorizeMapBorders off) means "use the plain primary-colored
  // CSS classes instead" — every caller applies those as a className
  // fallback rather than trying to render an undefined inline background.
  const handleBackground = (side: ViewId): string | undefined => {
    // The same rule in every layout, a single view included: the view's
    // colour with view colours on, the theme's primary otherwise. (Until
    // 2026-12-14 a single view's handle and pills were pure black, which
    // read as a hole in the light theme and ignored custom themes.)
    if (!colorizeMapBorders) return undefined
    return colorFor(side)
  }
  // A basemap handle and an overlay pill of the same view share their fill
  // and their letter's colour; only the shape tells them apart (a round
  // disc, a rounded square leading with the Layers2 icon).
  const pillFill = (side: ViewId): { className: string; style: React.CSSProperties } => {
    const bg = handleBackground(side)
    return bg ? { className: "text-white", style: { background: bg } } : { className: "bg-primary text-primary-foreground", style: {} }
  }
  const pillStack = stackPills([
    ...showingViews.filter((side) => tickBySide[side]).map((side) => ({ key: `b:${side}`, pos: tickPos(tickBySide[side]!) })),
    ...overlayTicks.flatMap((t) => (overlayPillsByRef.get(t.ref!) ?? []).map((p) => ({ key: `o:${p.side}:${p.id}`, pos: tickPos(t), size: OVERLAY_PILL_PX }))),
  ])
  const stackOffset = (key: string): number => { const st = pillStack.get(key); return st?.offset ?? 0 }

  // A handle's own date can fall outside the current zoomed viewWindow
  // (mousewheel zoom) while fracForTick still clamps its POSITION to
  // [0,1] — rendering the round handle pinned at the edge at the same time
  // as a separate off-screen indicator collided visually. Instead, off-
  // screen replaces the round handle entirely with one combined rect chip
  // (letter + chevron, see renderHandle below) — never both at once.
  const dirFor = (side: ViewId): "left" | "right" | null => {
    const tick = tickBySide[side]
    if (!tick) return null
    return tick.dateMs < effectiveMin ? "left" : tick.dateMs > effectiveMax ? "right" : null
  }

  const renderHandle = (side: ViewId) => {
    const tick = tickBySide[side]
    if (!tick) return null
    const dir = dirFor(side)
    const bg = handleBackground(side)
    const marginTop = stackOffset(`b:${side}`)
    if (dir) {
      return (
        <Tooltip key={side}>
          <TooltipTrigger
            render={
              <button
                type="button"
                // The track underneath has its own onPointerDown that scrubs
                // whichever side is active to the nearest tick under the
                // cursor (by pixel, across every source) — without stopping
                // propagation here the same way the in-range handle below
                // does, that pointerdown bubbles up from this button BEFORE
                // its own onClick fires, silently re-scrubbing this handle to
                // an unrelated nearby tick (a different source entirely, in
                // the worst case) a split second before the click's own
                // zoom-out actually runs. This button only ever widens the
                // shared view window — it must never touch any side's own
                // source/date.
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => expandViewWindowToward(dir, tick.dateMs)}
                className={cn(
                  "absolute top-1/2 -translate-y-1/2 z-30 cursor-pointer flex items-center rounded-full border-2 border-background shadow px-0.5 h-4 text-[8px] font-bold leading-none",
                  bg ? "text-white" : "bg-primary text-primary-foreground",
                  dir === "left" ? "left-0" : "right-0",
                )}
                style={{ marginTop, ...(bg ? { background: bg } : {}) }}
              >
                {dir === "left" && <ChevronLeft className="h-3 w-3" />}
                {showHandleLetters && side}
                {dir === "right" && <ChevronRight className="h-3 w-3" />}
              </button>
            }
          />
          <TooltipContent>{showHandleLetters ? `Basemap ${side}` : "Basemap"} — off-screen ({captionBySide[side]}), click to zoom out toward it</TooltipContent>
        </Tooltip>
      )
    }
    return (
      <Tooltip key={side}>
        <TooltipTrigger
          render={
            <div
              onPointerDown={(e: React.PointerEvent) => {
                e.stopPropagation()
                e.currentTarget.setPointerCapture(e.pointerId)
                setActiveSide(side)
                setActiveOverlay(null)
                if (showingViews.length > 1) setActiveView(side)
                if (e.ctrlKey || e.metaKey) {
                  const snapshot = showingViews
                    .filter((s) => s !== side && tickBySide[s])
                    .map((s) => ({
                      side: s,
                      originalIndex: indexInFlatList(tickBySide[s]!.source, tickBySide[s]!.key),
                    }))
                    .filter((s) => s.originalIndex >= 0)
                  ctrlGroupDragRef.current = {
                    dragSide: side,
                    dragOriginalIndex: indexInFlatList(tick.source, tick.key),
                    startClientX: e.clientX,
                    direction: 0,
                    snapshot,
                  }
                  // No scrubTo here (unlike the plain-drag branch below) — the
                  // click landed on the handle itself, already at its own
                  // current tick, so there's nothing to move yet until the
                  // pointer actually travels.
                } else {
                  ctrlGroupDragRef.current = null
                  scrubTo(side, e.clientX)
                }
              }}
              onPointerMove={(e: React.PointerEvent) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                const drag = ctrlGroupDragRef.current
                if (!drag || drag.dragSide !== side) {
                  scrubTo(side, e.clientX)
                  return
                }
                // Ctrl-drag: index space is the flattened, all-sources
                // combined list (nearestIndexForClientX/tickAtFlatOffset —
                // same list the plain drag's own nearestTickForClientX
                // already searches), not each handle's own source filtered
                // down on its own — so "N marks" means the same visual
                // distance along the timeline for every handle, dragged or
                // swept, regardless of which source each one happens to be
                // on.
                const newIdx = nearestIndexForClientX(e.clientX)
                if (newIdx === null) return
                const deltaN = newIdx - drag.dragOriginalIndex
                const draggedTick = tickAtFlatOffset(drag.dragOriginalIndex, deltaN)
                if (draggedTick) applyTick(draggedTick, side, true)
                if (drag.direction === 0) {
                  const dx = e.clientX - drag.startClientX
                  // Small dead-zone so a near-stationary click-then-jiggle
                  // doesn't lock in an arbitrary direction before the user's
                  // actual intent is clear.
                  if (Math.abs(dx) > 3) drag.direction = dx < 0 ? -1 : 1
                }
                if (drag.direction === 0) return
                // No "deltaN === 0 -> skip" shortcut here on purpose: dragging
                // back to the exact starting mark needs to re-apply deltaN=0
                // to every swept handle too, restoring each one to its own
                // original tick — an early return here would leave them
                // stuck at whatever the last nonzero deltaN had set them to.
                for (const snap of drag.snapshot) {
                  // Compare by flat-list INDEX, not date — a date comparison
                  // (the earlier version of this) is direction-asymmetric for
                  // a handle exactly coincident with the dragged one (a
                  // strict `<` can never be true for a tie, so it only ever
                  // classified as "right", meaning a coincident handle swept
                  // when dragging right but never when dragging left). Two
                  // distinct entries in `items` always have distinct indices
                  // even when their dates tie, so this has no tie case at all.
                  const isLeftOfDrag = snap.originalIndex < drag.dragOriginalIndex
                  if ((drag.direction === -1) !== isLeftOfDrag) continue
                  const newTick = tickAtFlatOffset(snap.originalIndex, deltaN)
                  if (newTick) setTickForSide(snap.side, newTick)
                }
              }}
              onPointerUp={(e: React.PointerEvent) => {
                e.currentTarget.releasePointerCapture(e.pointerId)
                ctrlGroupDragRef.current = null
              }}
              data-snapshot-plain
              role="img" aria-label={`${showHandleLetters ? `Basemap of view ${side}` : "Basemap"}: ${captionBySide[side] ?? ""}`}
              className={cn(
                "absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full border-2 border-background shadow cursor-grab active:cursor-grabbing z-30",
                !bg && "bg-primary",
                // The side the arrow keys act on (also picked from the map
                // pane's own date pill): same size, one more circle around it.
                // Not while an overlay pill is the selection.
                showingViews.length > 1 && side === activeSide && !activeOverlay && "z-10 outline outline-2 outline-offset-2 outline-foreground/80",
              )}
              style={{ left: `${handleLeftPctBySide[side]}%`, marginTop, ...(bg ? { background: bg } : {}) }}
            >
              {/* Letter whenever views are independent — even a LONE showing
                  handle needs it then (A on a plain basemap + B historical:
                  the single handle scrubs B, not "the" view). Split off is
                  the only truly anonymous case (see showHandleLetters). */}
              {showHandleLetters && (
                <span className={cn("absolute inset-0 flex items-center justify-center text-[8px] font-bold leading-none pointer-events-none select-none", bg ? "text-white" : "text-primary-foreground")}>{side}</span>
              )}
            </div>
          }
        />
        <TooltipContent>
          {showHandleLetters ? `Basemap ${side}` : "Basemap"} — {SOURCE_CONFIG[tick.source]?.label ?? tick.source}: {captionBySide[side]}
        </TooltipContent>
      </Tooltip>
    )
  }

  // An overlay pill: 18 px tall, at least 20 px wide (1 px border, 2 px side padding, 6 px corners)
  // holding the Layers2 icon and, with two views or more, the
  // view's letter with two views or more, the same fill as that view's
  // basemap handle. On the axis it sits on its tick (stacked with the other
  // pills there); drag it onto another tick to swap that view's overlay (the
  // tick it would land on is ringed while dragging); hovering it opens the
  // tick's card, as hovering the tick does. Its date outside the window: a
  // chip at that edge with a chevron, a click widens the window toward it,
  // as a basemap handle's chip does.
  const renderOverlayPill = (t: TimelineTick, pill: OverlayPill) => {
    const side = pill.side as ViewId
    const pos = tickPos(t)
    const fill = pillFill(side)
    const marginTop = stackOffset(`o:${pill.side}:${pill.id}`)
    const name = showHandleLetters ? `Overlay on view ${side}` : "Overlay"
    const caption = tickItemName(t) ?? t.label
    if (pos === "left" || pos === "right") {
      return (
        <Tip key={`o:${pill.side}:${pill.id}`} content={`${name} — off-screen (${caption}), click to zoom out toward it`}>
          <button type="button" aria-label={`${name}: off-screen, zoom out toward it`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => expandViewWindowToward(pos, t.dateMs)}
            className={cn("absolute top-1/2 -translate-y-1/2 z-20 cursor-pointer flex items-center gap-px rounded-[6px] border border-background shadow px-[2px] h-[18px] text-[8px] font-bold leading-none", fill.className, pos === "left" ? "left-0" : "right-0")}
            style={{ marginTop, ...fill.style }}
          >
            {pos === "left" && <ChevronLeft className="h-3 w-3" />}
            <Layers2 className="h-2.5 w-2.5 shrink-0" aria-hidden />
            {showHandleLetters && side}
            {pos === "right" && <ChevronRight className="h-3 w-3" />}
          </button>
        </Tip>
      )
    }
    const ghost = !!overlayDrag && overlayDrag.ref === pill.id && overlayDrag.side === side
    const selected = activeOverlay === pill.id && side === activeSide
    return (
      <Tip key={`o:${pill.side}:${pill.id}`} content={`${name}: drag onto another tick to swap it; selected, the arrow keys move it through the catalog items`}><div
        role="img" aria-label={`${name}: ${caption}`}
        className={cn("absolute top-1/2 z-20 h-[18px] min-w-5 -translate-x-1/2 -translate-y-1/2 rounded-[6px] border border-background px-[2px] py-px flex items-center justify-center gap-px text-[8px] font-bold leading-none shadow", fill.className, overlayDrag && dragRefusal ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing", selected && "outline outline-2 outline-offset-1 outline-foreground/80")}
        style={{ left: `${pos}%`, marginTop, ...fill.style, opacity: ghost ? 0.35 : 1 }}
        onPointerEnter={(e) => { setHoveredItem(t.ref ?? null); if (e.pointerType !== "touch" && !overlayDrag) showTickCard(t, e.currentTarget as HTMLElement) }}
        onPointerLeave={(e) => { setHoveredItem(null); if (e.pointerType !== "touch") hideTickCardSoon() }}
        onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); setTickCard(null); setActiveSide(side); setActiveOverlay(pill.id); setActiveView(null); setOverlayDrag({ ref: pill.id, side, x: e.clientX, y: e.clientY }) }}
        onPointerMove={(e) => { if (overlayDrag) setOverlayDrag((d) => (d ? { ...d, x: e.clientX, y: e.clientY } : d)) }}
        onPointerUp={(e) => { const d = overlayDrag; setOverlayDrag(null); if (!d) return; const target = nearestTickForClientX(e.clientX); if (target && !sameOverlayItem(target.ref, d.ref) && !overlayDropRefusal(target)) swapOverlayTick(d.ref, d.side, target) }}
        onPointerCancel={() => setOverlayDrag(null)}
      ><Layers2 className={cn("shrink-0", showHandleLetters ? "h-2 w-2" : "h-2.5 w-2.5")} aria-hidden />{showHandleLetters && <span>{side}</span>}</div></Tip>
    )
  }

  return (
    <div
      ref={setPanelRef}
      id="tour-historical-timeline"
      onPointerUp={adaptAxis}
      className={cn(
        // `absolute` (inside TerrainViewer's fixed inset-0 root), not
        // `fixed` — so this panel's bottom edge is by construction the SAME
        // edge the map panes (and their in-pane scalebar/attribution) end at.
        // As a viewport-fixed element it anchored to the layout viewport
        // instead, which on mobile could disagree with the app surface's own
        // bottom whenever browser chrome animated — the panel then stuck out
        // past the app/screen bottom and never quite lined up with the
        // minimap/scale clearances measured in the other frame.
        "absolute z-10 backdrop-blur-[2px] border border-border bg-background/95 shadow-sm transition-[background-color,right] duration-150",
        // Mobile: docked full-bleed. max-h + scroll is a backstop so the
        // panel can never swallow the whole screen (landscape phones); the
        // safe-area padding keeps the caption/year rows above the iPhone
        // home indicator (needs viewport-fit=cover, set in index.html).
        "bottom-0 left-0 right-0 rounded-none max-h-[65dvh] overflow-y-auto pb-[env(safe-area-inset-bottom)]",
        "sm:bottom-4 sm:left-4 sm:right-[var(--timeline-right-offset)] sm:rounded-xl sm:max-h-none sm:overflow-visible sm:pb-0",
        onBottomSheet && "left-2 right-2 rounded-2xl pb-0",
      )}
      style={{
        ["--timeline-right-offset" as string]: isSidebarOpen && !isMobile ? "26rem" : "1rem",
        // The docked elevation profile is the lowest panel: sit on it.
        ...(profileDockLift > 0 ? { bottom: (onBottomSheet ? BOTTOM_SHEET_STACK_GAP_PX : isMobile ? 0 : 16) + profileDockLift } : {}),
      }}
    >
      {controlsExpanded ? (
        <div ref={setTimelineHeaderEl} className="flex items-center justify-between px-4 pt-3 pb-3 border-b gap-3">
          {/* The title only in the wide layout: in the narrow one (a phone,
              a narrow docs embed) the Sources button needs the room, and
              the title overlapped it. */}
          <div className="flex items-center gap-1.5 shrink-0">
            {!compactSources && <h2 className="text-sm font-semibold shrink-0">Historical Timeline</h2>}
            {compareButton}
          </div>
          {/* One layout at every width: the Sources select (the sources on as
              colored pills in its trigger; its popover lists every source,
              filled when on, outlined when off) and the Catalogs button.
              Narrower, the pills become dots in their colors (useFitsIn), then
              the dots that do not fit drop out of sight, then the chevron,
              then the Catalogs word (its icon stays). */}
          <div className="flex flex-1 min-w-0 items-center justify-start gap-1.5">
            <Popover>
              <PopoverTrigger nativeButton={false} render={
                <div
                  onKeyDown={(e) => {
                    // Backspace takes the last pill off, as in a combobox of tags.
                    if (e.key === "Backspace" && timelineSourcesForPills.length) { e.preventDefault(); toggleSource(timelineSourcesForPills[timelineSourcesForPills.length - 1]) }
                  }}
                  className={cn(
                    // flex-wrap at a fixed height, overflow hidden: whatever
                    // does not fit on the first line (the pills past the
                    // width, then the chevron) goes to a second line, out of
                    // sight, never clipped halfway. No vertical padding: each
                    // line is the full 24 px inside the border, so a wrapped
                    // line cannot peek through the padding (the chevron used
                    // to show clipped at the bottom edge when narrow).
                    "relative cursor-pointer flex flex-[1_1_0%] min-w-16 flex-wrap items-start content-start gap-x-1 h-[26px] overflow-hidden rounded-full border border-border px-1 text-[11px] font-medium transition-colors hover:bg-accent",
                  )}
                  aria-label={`Timeline sources, ${timelineSourcesForPills.length} on: ${timelineSourcesForPills.map((id) => SOURCE_CONFIG[id]?.label ?? id).join(", ") || "none"}`}
                >
                  <span ref={setSourcePillsBoxEl} className={cn("flex basis-0 grow min-w-0 flex-wrap content-start gap-x-1 gap-y-3 h-6 overflow-hidden", sourcePillsFit ? "pt-[3px]" : "pt-[5px]")}>
                    {shownSourcePills.map((id) => {
                      const cfg = SOURCE_CONFIG[id]
                      const loadingHere = sourceLoading(id)
                      return sourcePillsFit ? (
                        <Tip key={id} content={`${cfg.fullLabel}: click to take it off`}>
                          <span
                            // A click on a pill takes the source off and does
                            // not open the popover.
                            onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggleSource(id) }}
                            className="group/pill inline-flex items-center gap-0.5 shrink-0 whitespace-nowrap rounded-full px-2 h-[18px] leading-[18px] text-slate-900 hover:brightness-95"
                            style={{ backgroundColor: cfg.color }}
                          >
                            <span>{cfg.label}</span>
                            {loadingHere
                              ? <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                              : <X className="h-2.5 w-2.5 shrink-0 opacity-50 group-hover/pill:opacity-100" aria-hidden />}
                          </span>
                        </Tip>
                      ) : (
                        // Not enough room for the labels: a dot per source,
                        // its name in the tooltip. Too many dots even for
                        // that wrap out of sight whole, never halved.
                        <Tip key={id} content={`${cfg.fullLabel}: click to take it off`}>
                          <span
                            onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggleSource(id) }}
                            className={cn("block shrink-0 h-3.5 w-3.5 rounded-full ring-1 ring-inset ring-black/10 hover:brightness-90", loadingHere && "animate-pulse")}
                            style={{ backgroundColor: cfg.color }}
                          />
                        </Tip>
                      )
                    })}
                    {shownSourcePills.length === 0 && <span className="px-1.5 leading-[18px] text-muted-foreground whitespace-nowrap">Sources</span>}
                  </span>
                  {/* The labelled row at its natural width, invisible, for
                      useFitsIn: whether the pills fit is read here, not on
                      the visible row (which wraps what overflows). */}
                  <span ref={setSourcePillsMeasureEl} aria-hidden className="invisible pointer-events-none absolute left-0 top-0 flex gap-x-1 whitespace-nowrap">
                    {shownSourcePills.map((id) => (
                      <span key={id} className="inline-flex items-center gap-0.5 shrink-0 rounded-full px-2 h-[18px]">
                        <span>{SOURCE_CONFIG[id].label}</span>
                        <span className="h-3 w-3 shrink-0" />
                      </span>
                    ))}
                  </span>
                  <span className="flex h-6 items-center shrink-0 mx-0.5" aria-hidden><ChevronDown className="h-3 w-3 text-muted-foreground" /></span>
                </div>
              } />
              <PopoverContent align="start" className="w-64 max-w-[calc(100vw-1rem)] p-1.5 max-h-[min(32rem,calc(100vh-7rem))] overflow-y-auto">
                <div className="flex flex-col min-w-0">
                  {/* Every source as a pill: filled in its color when on,
                      outlined in its color when off. A click toggles it. */}
                  <div role="group" aria-label="Timeline sources" className="flex flex-wrap gap-1 px-1 py-1 min-w-0">
                    {visibleSourceIds.filter((id) => SOURCE_CONFIG[id]).map((id) => {
                      const cfg = SOURCE_CONFIG[id]
                      const on = timelineSourcesForPills.includes(id)
                      return (
                        // One pill, two buttons: the label toggles the
                        // source, the (i) opens its record and tile URLs
                        // (builtin-source-info.tsx). The pill's box carries the
                        // color, so the two read as one control.
                        <span
                          key={id}
                          className={cn(
                            "inline-flex items-center max-w-full min-w-0 rounded-full border h-[22px] text-[11px] font-medium transition-[filter,background-color]",
                            on ? "text-slate-900" : "bg-transparent text-foreground",
                          )}
                          style={on ? { backgroundColor: cfg.color, borderColor: cfg.color } : { borderColor: cfg.color }}
                        >
                          <Tip content={`${cfg.fullLabel}: click to ${on ? "take it off" : "add it"}`}>
                            <button
                              type="button"
                              aria-pressed={on}
                              onClick={() => toggleSource(id)}
                              className={cn(
                                "cursor-pointer inline-flex items-center gap-1 min-w-0 h-full rounded-l-full pl-2 pr-1 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                                on ? "hover:bg-black/10" : "hover:bg-accent",
                              )}
                            >
                              <span className="truncate">{cfg.label}</span>
                              {sourceLoading(id) && <Loader2 className="h-3 w-3 animate-spin shrink-0" />}
                            </button>
                          </Tip>
                          {hasBuiltinSourceInfo(id) && (
                            <Tip content={`${cfg.fullLabel}: details and tile URLs`}>
                              <button
                                type="button"
                                aria-label={`${cfg.fullLabel}: details`}
                                data-source-info={id}
                                onClick={() => setSourceInfo({ id, dateMs: stateField<number>(state, viewFieldName(activeSide, "date", state.basemapPerView)) })}
                                className={cn(
                                  "cursor-pointer inline-flex items-center justify-center shrink-0 h-full w-5 rounded-r-full pr-0.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                                  on ? "hover:bg-black/10" : "hover:bg-accent",
                                )}
                              >
                                <Info className="h-3 w-3" />
                              </button>
                            </Tip>
                          )}
                        </span>
                      )
                    })}
                  </div>
                  <div role="separator" className="my-1 border-t border-border" />
                  {RESOLUTION_CLASSES.map(({ id, label }) => (
                    <label key={id} className="cursor-pointer flex items-center gap-2 min-w-0 rounded-md px-2 py-1.5 text-xs hover:bg-accent">
                      <Checkbox checked={resolutionClasses.includes(id)} onCheckedChange={() => toggleResolutionClass(id)} />
                      <span className="flex-1 min-w-0 truncate">{label}</span>
                    </label>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
            <BuiltinSourceInfoDialog info={sourceInfo} onClose={() => setSourceInfo(null)} />
            <TimelineCatalogPicker
              selected={selectedCatalogs}
              onChange={(ids) => setState({ timelineCatalogs: ids })}
              center={state.lng != null && state.lat != null ? [state.lng, state.lat] : undefined}
            />
            {hasPlanetKey && <PlanetTileCounter />}
          </div>
          {/* Grouped into one flex item (not separate siblings of the header's
              own justify-between) so the sync toggle always sits immediately
              left of the collapse button regardless of how much space the
              pills above take — justify-between would otherwise spread N
              siblings evenly across the whole row instead of keeping this
              trailing cluster adjacent. Sync/side-picker only exist while the
              controls are expanded — hidden along with the pills otherwise. */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Which side's pill selection the source/resolution chips above
                edit — only meaningful (and only shown) while sync is off,
                since a shared pill state has no separate "side" to pick. */}
            {dualUnsynced && (
              <div className="flex items-center rounded-md border border-border overflow-hidden">
                {activeViews.map((side) => {
                  const bg = colorFor(side)
                  return (
                    <button
                      key={side}
                      type="button"
                      onClick={() => setActiveSide(side)}
                      className={cn(
                        "cursor-pointer px-2 py-0.5 text-[11px] font-semibold transition-colors",
                        activeSide === side
                          ? (bg ? "text-white" : "bg-primary text-primary-foreground")
                          : "text-muted-foreground hover:bg-accent",
                      )}
                      style={activeSide === side && bg ? { backgroundColor: bg } : undefined}
                    >
                      {side}
                    </button>
                  )
                })}
              </div>
            )}
            {dualMode && activeViews.length > 1 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button type="button" onClick={sortViewsByDate} className="cursor-pointer p-1 rounded shrink-0 text-muted-foreground hover:text-foreground" aria-label="Sort views by date">
                      <ArrowDownNarrowWide className="h-4 w-4" />
                    </button>
                  }
                />
                <TooltipContent>Reorder the views chronologically, oldest in A; views showing a plain (undated) basemap go last</TooltipContent>
              </Tooltip>
            )}
            {dualMode && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button type="button" onClick={allViewsToHistorical} className="cursor-pointer p-1 rounded shrink-0 text-muted-foreground hover:text-foreground" aria-label="All views to historical imagery">
                      <History className="h-4 w-4" />
                    </button>
                  }
                />
                <TooltipContent>Put historical imagery on every view, A to H, whatever grid is picked - each keeps its own date</TooltipContent>
              </Tooltip>
            )}
            {dualMode && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={toggleSync}
                      className={cn(
                        "cursor-pointer p-1 rounded shrink-0",
                        syncEnabled ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
                      )}
                      aria-label={syncEnabled ? "Unsync per-view source & resolution pills" : "Sync per-view source & resolution pills"}
                    >
                      <Link2 className="h-4 w-4" />
                    </button>
                  }
                />
                <TooltipContent>{syncEnabled ? "Source/resolution pills shared between every view — the scrubbed date is always independent per side" : "Source/resolution pills set independently per side (use the letters above to pick which)"}</TooltipContent>
              </Tooltip>
            )}
            {rasterBasemapOff && (
              <Tooltip>
                <TooltipTrigger
                  render={<TriangleAlert className="h-4 w-4 text-primary shrink-0" />}
                />
                <TooltipContent>Raster Basemap is off (Visualization Modes) — historical imagery won't be visible on the map</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => setControlsExpanded((v) => !v)}
                    className={cn(
                      "cursor-pointer p-1 rounded shrink-0",
                      controlsExpanded ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                    aria-label={controlsExpanded ? "Hide source/resolution controls" : "Show source/resolution controls"}
                  >
                    <Settings2 className="h-4 w-4" />
                  </button>
                }
              />
              <TooltipContent>Sources & resolution</TooltipContent>
            </Tooltip>
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              className="cursor-pointer p-1 text-muted-foreground hover:text-foreground shrink-0"
              aria-label="Collapse timeline"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : (
        // Minimal mode: no dedicated header row at all — just a small
        // floating chip hovering over the track's own top-right corner, so
        // the panel doesn't grow a whole extra line just to hold 2 buttons.
        <div className="absolute top-2 right-3 z-20 flex items-center gap-0.5 rounded-md border border-border bg-background/90 backdrop-blur-sm shadow-sm px-0.5 py-0.5">
          {compareButton}
          {rasterBasemapOff && (
            <Tooltip>
              <TooltipTrigger
                render={<TriangleAlert className="h-4 w-4 text-primary shrink-0 mx-1" />}
              />
              <TooltipContent>Raster Basemap is off (Visualization Modes) — historical imagery won't be visible on the map</TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => setControlsExpanded((v) => !v)}
                  className="cursor-pointer p-1 rounded text-muted-foreground hover:text-foreground shrink-0"
                  aria-label="Show source/resolution controls"
                >
                  <Settings2 className="h-4 w-4" />
                </button>
              }
            />
            <TooltipContent>Sources & resolution</TooltipContent>
          </Tooltip>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="cursor-pointer p-1 text-muted-foreground hover:text-foreground shrink-0"
            aria-label="Collapse timeline"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="px-4 py-3 space-y-1">
        {cutNotes.length > 0 && (
          // Clear of the buttons floating at the right in minimal mode.
          <div role="status" className={cn("mx-2 min-w-0 text-[11px] text-foreground/80", !controlsExpanded && "pr-28")}>
            {cutNotes.map((n) => <p key={n.id} className="flex min-w-0 items-start gap-1"><TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-primary" aria-hidden /><span className="min-w-0 break-words">{n.text}</span></p>)}
          </div>
        )}
        <div className="flex items-center gap-2">
          <div
            ref={setTrackRef}
            className="relative flex-1 h-12 mx-2 cursor-default touch-none"
            onPointerDown={(e) => {
              // Middle button: pan the whole visible window, like a
              // horizontal wheel, instead of moving a handle. Only while
              // the window is narrower than the full range.
              if (e.button === 1) {
                e.preventDefault()
                if (!hasHiddenRange) return
                hasZoomedRef.current = true
                const track = e.currentTarget
                track.setPointerCapture(e.pointerId)
                midPanRef.current = { startClientX: e.clientX, startMin: effectiveMin, widthPx: track.getBoundingClientRect().width, dx: 0 }
                // Endless drag, Blender style: lock the pointer so the cursor
                // hides and movement keeps coming past the screen edge; one
                // press pans as far as the range goes. A browser that refuses
                // the lock (or a user's Escape) leaves plain pointer capture.
                try {
                  const p = track.requestPointerLock?.() as Promise<void> | void
                  if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => {})
                } catch { /* pointer capture still works */ }
                return
              }
              const which = showingViews.length === 1 ? showingViews[0] : activeSide
              setActiveSide(which)
              scrubTo(which, e.clientX)
            }}
            onPointerMove={(e) => {
              const pan = midPanRef.current
              const locked = document.pointerLockElement === e.currentTarget
              if (!pan || !(locked || e.currentTarget.hasPointerCapture(e.pointerId))) return
              pan.dx += e.movementX
              const span = effectiveMax - effectiveMin
              // Dragging the ticks right shows earlier dates: the window moves the other way.
              // Locked, clientX stays put and only movementX tells how far the drag went.
              const deltaMs = -((locked ? pan.dx : e.clientX - pan.startClientX) / pan.widthPx) * span
              const newMin = Math.max(paddedMin, Math.min(paddedMax - span, pan.startMin + deltaMs))
              scheduleViewWindow({ min: newMin, max: newMin + span })
            }}
            onPointerUp={(e) => { if (midPanRef.current) { midPanRef.current = null; e.currentTarget.releasePointerCapture(e.pointerId); if (document.pointerLockElement) document.exitPointerLock() } }}
            onPointerCancel={(e) => { if (midPanRef.current) { midPanRef.current = null; e.currentTarget.releasePointerCapture(e.pointerId); if (document.pointerLockElement) document.exitPointerLock() } }}
            onAuxClick={(e) => { if (e.button === 1) e.preventDefault() }}
          >
            {/* overflow-hidden here (not on the outer track div) is a
                deliberate backstop, not just cosmetic — the track sits
                inside a fixed-position panel with no other clipping, so a
                tick position that's ever wrong (nudged past the edge, a
                stale calc, etc.) must never be able to render outside the
                track and appear to float over the map. Scoped to just the
                gridlines/ticks (not the whole track) so the per-side handles
                below — always correctly clamped to [0,100] via
                fracForTick's own min/max — don't get clipped in half when
                sitting exactly at the oldest/newest edge. */}
            <div className="absolute inset-0 overflow-hidden">
              <div className="absolute left-0 right-0 top-1/2 h-px bg-border" />
              {yearMarks.map((mark) => (
                <div
                  key={`grid-${mark.t}`}
                  className={`absolute top-0 bottom-0 w-px pointer-events-none ${mark.major ? "bg-border" : "bg-border/40"}`}
                  style={{ left: `${mark.frac * 100}%` }}
                />
              ))}
              <DrawnOnChange deps={[drawnKey, thinnedItems, activeTicksKey, dragTarget, dragRefusal, waybackSettling, tickLeftPct, applyTick, showTickCard, hideTickCardSoon]} draw={() => drawnItems.map((t) => {
                // Which view(s) (if any) currently have this exact tick
                // active — shown as the last line of its tooltip.
                const activeSides = showingViews.filter((s) => tickBySide[s]?.source === t.source && tickBySide[s]?.key === t.key)
                return t.source === "wayback" ? (
                  <WaybackTickMark key={`${t.source}-${t.key}`} tick={t} leftPct={tickLeftPct(t)} activeSides={activeSides} dateLoading={waybackSettling} onSelect={() => applyTick(t)} />
                ) : (
                  <div
                    key={`${t.source}-${t.key}`}
                    // See WaybackTickMark's own comment — stopPropagation
                    // here so clicking this exact mark always picks THIS
                    // source's tick, not whichever tied source sorts
                    // earlier under the track's nearest-pixel fallback.
                    onPointerDown={(e) => { e.stopPropagation(); applyTick(t) }}
                    onPointerEnter={(e) => { setHoveredItem(t.ref ?? null); if (e.pointerType !== "touch") showTickCard(t, e.currentTarget as HTMLElement) }}
                    onPointerLeave={(e) => { setHoveredItem(null); if (e.pointerType !== "touch") hideTickCardSoon() }}
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-11 cursor-pointer"
                    style={{ left: `${tickLeftPct(t)}%` }}
                  >
                    <div
                      // Dashed, as Wayback's ticks whose imagery date is not known yet: an item
                      // whose image is not published (nothing to put on a view).
                      className={cn("absolute inset-x-0 top-1/2 -translate-y-1/2 h-10 mx-auto", isPickableTick(t) ? "w-1" : "w-0.5")}
                      style={isPickableTick(t) ? { backgroundColor: SOURCE_CONFIG[t.source]?.color ?? "var(--muted-foreground)", opacity: 0.85 } : { background: tickDashes(SOURCE_CONFIG[t.source]?.color ?? "var(--muted-foreground)") }}
                    />
                    {renderDropRing(t)}
                  </div>
                )
              })} />
              {overlayTicks.filter((t) => extraRefs.has(t.ref) && typeof tickPos(t) === "number").map((t) => (
                <div key={`overlay-${t.ref}`}
                  onPointerEnter={(e) => { setHoveredItem(t.ref ?? null); if (e.pointerType !== "touch") showTickCard(t, e.currentTarget as HTMLElement) }}
                  onPointerLeave={(e) => { setHoveredItem(null); if (e.pointerType !== "touch") hideTickCardSoon() }}
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-11 cursor-pointer z-20"
                  style={{ left: `${tickLeftPct(t)}%` }}
                >
                  <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-10 mx-auto w-1 opacity-60" style={{ backgroundColor: SOURCE_CONFIG[t.source]?.color ?? "var(--muted-foreground)" }} />
                  {renderDropRing(t)}
                </div>
              ))}
            </div>
            {/* Off-screen (dirFor(side) set): ONE combined rounded-rect chip —
                letter + chevron pointing which way to look, e.g. "A>" or
                "<A" — replacing the round handle entirely rather than
                rendering both at the same clamped edge position (which
                collided visually). Clicking recenters the view on that
                handle's actual date. In-bounds: the normal round handle,
                draggable as before. Rendered in REVERSE activeViews order
                (A last) so A ends up on top and gets first pointer priority
                whenever multiple handles coincide — per the user's
                requested preference order (A, then B, then C, ...), the
                opposite of DOM order's default "later element wins". */}
            {/* A placed timelapse video's dates and current date (video-timeline-bracket.tsx). */}
            <VideoTimelineBracket min={effectiveMin} max={effectiveMax} trackRef={trackRef} />
            {/* The overlay pills, above the ticks and outside their clip, so
                a stack can rise past the track (lib/timeline-pills.ts). */}
            {overlayTicks.flatMap((t) => (overlayPillsByRef.get(t.ref!) ?? []).map((p) => renderOverlayPill(t, p)))}
            {[...showingViews].reverse().map(renderHandle)}
          </div>
        </div>

        {/* Horizontal pan gutter — always rendered (so the panel's own height
            never changes between zoomed and not), just transparent/inert at
            full extent since there's nowhere to pan to then. The track's own
            click/drag is already claimed by tick-scrubbing, so panning lives
            here instead: drag the thumb (sized/positioned to represent the
            current zoomed window's share of the full date range) to shift
            the view, or click the gutter background to jump the window
            there.

            Visibility is keyed on `hasHiddenRange` (is the full date range
            actually wider than what's currently shown), NOT on `viewWindow`
            being set — those are different things. `viewWindow` is only
            non-null once the user has manually zoomed/panned; the very
            first render already has real hidden content whenever the 2010
            default-view floor (defaultMin, see effectiveMin above) clips off
            an older outlier tick (Google Earth Historical's occasional
            1945-era mark for well-covered cities). Gating on `viewWindow`
            instead left the gutter fully transparent AND pointer-events-none
            in exactly that case — reachable only by first nudging the wheel
            zoom (which sets viewWindow), reading as "there's nothing back
            there" when there actually was. Toggling a source pill off/on
            reproduces this immediately: turning Google Earth back on adds
            its 1945 tick back into fullMin without ever setting viewWindow,
            so the gutter needs to react to that on its own. */}
        <div
          className={cn("relative h-1.5 mx-2 rounded-full", hasHiddenRange ? "bg-border/60 cursor-pointer" : "bg-transparent pointer-events-none")}
          onPointerDown={(e) => {
            if (!hasHiddenRange) return
            hasZoomedRef.current = true
            const rect = e.currentTarget.getBoundingClientRect()
            const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
            const span = effectiveMax - effectiveMin
            const newMin = Math.max(paddedMin, Math.min(paddedMax - span, paddedMin + frac * paddedSpan - span / 2))
            setViewWindow({ min: newMin, max: newMin + span })
          }}
        >
          <div
            onPointerDown={(e: React.PointerEvent) => {
              if (!hasHiddenRange) return
              hasZoomedRef.current = true
              e.stopPropagation()
              e.currentTarget.setPointerCapture(e.pointerId)
              gutterDragRef.current = {
                startClientX: e.clientX,
                startMin: effectiveMin,
                gutterWidthPx: e.currentTarget.parentElement!.getBoundingClientRect().width,
              }
            }}
            onPointerMove={(e: React.PointerEvent) => {
              const drag = gutterDragRef.current
              if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return
              const deltaMs = ((e.clientX - drag.startClientX) / drag.gutterWidthPx) * paddedSpan
              const span = effectiveMax - effectiveMin
              const newMin = Math.max(paddedMin, Math.min(paddedMax - span, drag.startMin + deltaMs))
              setViewWindow({ min: newMin, max: newMin + span })
            }}
            onPointerUp={(e: React.PointerEvent) => { e.currentTarget.releasePointerCapture(e.pointerId); gutterDragRef.current = null }}
            className={cn(
              "absolute top-0 bottom-0 rounded-full touch-none",
              hasHiddenRange ? "bg-muted-foreground/50 hover:bg-muted-foreground/70 cursor-grab active:cursor-grabbing" : "bg-transparent",
            )}
            style={{
              left: hasHiddenRange ? `${((effectiveMin - paddedMin) / paddedSpan) * 100}%` : "0%",
              width: hasHiddenRange ? `${Math.max(4, (effectiveSpan / paddedSpan) * 100)}%` : "100%",
            }}
          />
        </div>

        {/* Aligned to the track's own inset (mx-2 = 0.5rem on both sides,
            now that the removed play/pause/prev/next buttons no longer push
            the track's left edge in further than that). */}
        <div className="relative h-3 mx-2">
          {yearMarks.map((mark) => (
            <span
              key={mark.t}
              className={`absolute -translate-x-1/2 tabular-nums whitespace-nowrap ${mark.major ? "text-[11px] text-foreground/90 font-bold" : "text-[9px] text-muted-foreground"}`}
              style={{ left: `${mark.frac * 100}%` }}
            >
              {mark.label}
            </span>
          ))}
        </div>

        {/* The A/B date-caption row only ever fits 2 sides side by side — so
            it's strictly a 2x1-dual-mode row (for any bigger grid — 3x1,
            2x2, 3x2, 4x1 — the per-handle tooltips above already carry each
            side's own date/source, and the panel is simply shorter by this
            row's height instead). Within 2x1, each side's caption shows
            independently: A only if A is actually on a historical source, B
            only if B is — a non-historical side keeps an empty span
            placeholder so justify-between doesn't drift the other caption
            (or the centered launcher below) sideways. Gating on
            showingViews.length === 2 (the previous version) got both halves
            wrong: a 2x2 with exactly two historical views showed the row
            (mislabeled as if A/B), and a 2x1 with only one historical side
            hid a perfectly good caption.
            Terrain mode's own "Open in..." launcher is ALSO centered between
            the two captions here when the grid is 2x1 — a second copy
            alongside the one at the bottom of Compare and Blend
            (comparison-mix-section.tsx, both app modes), since this row
            (and the whole timeline panel it's part of) only shows once a
            historical basemap is actually active and expanded. */}
        {overlayDrag && (
          <div className={cn("pointer-events-none fixed z-[70] h-4 min-w-4 -translate-x-1/2 -translate-y-1/2 rounded-[4px] border-2 border-background px-0.5 flex items-center justify-center gap-px text-[8px] font-bold leading-none shadow", pillFill(overlayDrag.side).className)}
            style={{ left: overlayDrag.x, top: overlayDrag.y, ...pillFill(overlayDrag.side).style }}>
            <Layers2 className="h-2.5 w-2.5 shrink-0" aria-hidden />{showHandleLetters && overlayDrag.side}
            {/* The reason, under the pill: a hover tooltip cannot open while the pointer is captured. */}
            {dragRefusal && (
              <span role="tooltip" className="absolute left-1/2 top-full mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-popover px-2 py-1 text-[11px] font-normal text-popover-foreground shadow-md ring-1 ring-foreground/10">
                {dragRefusal}
              </span>
            )}
          </div>
        )}
        {tickCard && (
          <TickCard
            tick={tickCard.tick} left={tickCard.left} top={tickCard.top}
            sourceLabel={SOURCE_CONFIG[tickCard.tick.source]?.label ?? tickCard.tick.source}
            headline={tickHeadline(tickCard.tick)} itemName={tickCardItemName(tickCard.tick)}
            activeSides={showingViews.filter((s) => tickBySide[s]?.source === tickCard.tick.source && tickBySide[s]?.key === tickCard.tick.key)}
            // Every view of the split, not only the ones already on historical
            // imagery: the grid is how an item reaches a view still on Esri or
            // Google (as an overlay, or as its basemap). With showingViews it
            // shrank to a single "put" button whenever one view alone was
            // historical, which is how the grid went missing.
            views={activeViews}
            gridLayout={gridLayoutForTimeline}
            asOverlay={!!tickCard.tick.ref && goesAsOverlay(tickCard.tick)}
            isOn={(side) => { const item = tickItemRef(tickCard.tick); return !!item && (goesAsOverlay(tickCard.tick) ? overlaysOfSide(side).some((id) => itemRefOf(id) === item) : activeBasemapSourceFor(side) === item) }}
            kept={!!tickCard.tick.ref && customBasemaps.some((b) => !b.transient && itemRefOf(b.id) === tickItemRef(tickCard.tick))}
            bounds={tickBounds(tickCard.tick)}
            viewCenter={[state.lng, state.lat]}
            viewBounds={tickCard.view}
            viewZoom={state.zoom}
            // An overlay on a view: its opacity, the sidebar row's own value
            // (the source's), so it applies on every view it is on.
            opacity={(() => {
              const ref = tickCard.tick.ref
              if (!ref || !activeViews.some((side) => overlaysOfSide(side).some((id) => sameOverlayItem(id, ref)))) return undefined
              const own = customBasemaps.find((b) => sameOverlayItem(b.id, ref))
              return own ? (own.opacity ?? 100) / 100 : undefined
            })()}
            onOpacity={(v) => { const ref = tickCard.tick.ref; if (ref) setCustomBasemaps((prev) => prev.map((b) => (sameOverlayItem(b.id, ref) ? { ...b, opacity: Math.round(v * 100) } : b))) }}
            onFit={() => { const b = tickBounds(tickCard.tick); if (b) mapRef.current?.getMap()?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 600 }) }}
            onSend={(side) => sendTickTo(tickCard.tick, side, goesAsOverlay(tickCard.tick) ? "overlay" : "basemap")}
            onKeep={() => { keepTick(tickCard.tick); if (tickCard.tick.source !== "eli") sendTickTo(tickCard.tick, resolveSide(), "overlay") }}
            onEnter={keepTickCard} onLeave={hideTickCardSoon}
          />
        )}
        {dualMode && gridLayoutForTimeline === "2x1" && (
          <div className="flex items-center justify-between gap-2 text-[10px] tabular-nums mx-2">
            {(["A", "B"] as const).map((side, idx) => (
              <Fragment key={side}>
                {idx === 1 && state.appMode !== "historical" && (
                  <OpenInLinksButton state={state} mapRef={mapRef} className="shrink-0 h-6 px-2 text-[10px]" />
                )}
                {isHistoricalFor(side) ? (
                  <span style={{ color: colorFor(side) }} className="min-w-0 truncate" title={sideLabels[side] ? `${side}: ${sideLabels[side]!.full}` : undefined}>
                    {`${side}: ${sideLabels[side]?.label ?? "—"}`}
                  </span>
                ) : (
                  <span />
                )}
              </Fragment>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
