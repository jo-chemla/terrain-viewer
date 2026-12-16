import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useAtom, useSetAtom, getDefaultStore, type ExtractAtomValue } from "jotai"
import { Coachmark, useCoachmark } from "coachmark"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Layers } from "lucide-react"
import { track } from "@/lib/analytics"
import {
  hasSeenTourAtom, isTourOpenAtom, tourProgressAtom, terrainAnalysisAdvancedAtom, reliefVisualizationAdvancedAtom,
  elevationPickerActiveAtom, elevationPickerModeAtom, elevationPickerPointsAtom, sunShadowActiveAtom, sunShadowModeAtom, sunShadowPicksAtom, sunShadowHeightAtom, orbitRequestAtom, type PickedLngLat,
  isHillshadeXYPadOpenAtom, type AppMode, terrainLibraryOpenAtom, dataLayersModalOpenAtom, hypsoAutoRangeRequestAtom, customTerrainSourcesAtom, type CustomTerrainSource, isHistoricalHostname, maxPitchAtom, clampMaxPitch } from "@/lib/settings-atoms"
import type { MapRef } from "react-map-gl/maplibre"
import { coverageOverlaysAtom } from "@/lib/coverage-overlays"
import customSources from "@/lib/custom-sources.json"
import { isSidebarOpenAtom, sectionOpenAtom, macroGroupOpenAtom } from "./TerrainControlPanel"
import { colorizeMapBordersAtom, isComparisonMixAdvancedOpenAtom } from "@/lib/layout-constants"
import { Tip } from "@/components/ui/tooltip"

// ─── Step model ─────────────────────────────────────────────────────────────
//
// Every step targets a plain DOM id — either one already present on an
// existing control (e.g. the "hillshade" checkbox's own id) or one added
// alongside this file (see the `id`/`id="tour-..."` props sprinkled through
// general-settings.tsx, hillshade-options-section.tsx, etc.). The one
// exception is the map viewport itself: it isn't a single well-defined
// element (split/grid layouts render several panes), and a full-bleed
// container as an anchor breaks floating-ui's placement math (every side is
// "off target" when the target already fills the viewport). MAP_ANCHOR_ID
// is a small, fixed, invisible marker (rendered below) pinned to the
// viewport center instead, padded out to a generously-sized spotlight — also
// reused by the branch-choice step, which has no single control to point at.
const MAP_ANCHOR_ID = "tour-map-anchor"

// Portaled popup content (Select/Combobox listboxes, color-picker/other
// Popover content, DropdownMenu content) renders to document.body as a
// SIBLING of whatever visually triggered it, not a descendant — so a plain
// DOM-containment check against a step's target element misses clicks on
// this content even when it was opened from inside that target. See
// handleOpenChange's outside-press exemption below.
const PORTAL_CONTENT_SELECTOR = '[data-slot="select-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]'

type TourBranch = "terrain" | "historical" | "tools" | "byod" | "ndsm" | null

type SectionOpen = ExtractAtomValue<typeof sectionOpenAtom>
type MacroGroupOpen = ExtractAtomValue<typeof macroGroupOpenAtom>

type TourActions = {
  state: AppState
  setState: SetAppState
  switchAppMode: (mode: AppMode) => void
  sectionOpen: SectionOpen
  setSectionOpen: (updater: (prev: SectionOpen) => SectionOpen) => void
  macroGroupOpen: MacroGroupOpen
  setMacroGroupOpen: (updater: (prev: MacroGroupOpen) => MacroGroupOpen) => void
  isSidebarOpen: boolean
  setIsSidebarOpen: (open: boolean) => void
  hillshadeXYPadOpen: boolean
  setHillshadeXYPadOpen: (open: boolean) => void
  taAdvanced: boolean
  setTaAdvanced: (v: boolean) => void
  rvAdvanced: boolean
  setRvAdvanced: (v: boolean) => void
  colorizeMapBorders: boolean
  setColorizeMapBorders: (v: boolean) => void
  comparisonMixAdvancedOpen: boolean
  setComparisonMixAdvancedOpen: (v: boolean) => void
  setTerrainLibraryOpen: (v: boolean) => void
  setDataLayersOpen: (v: boolean) => void
  coverageOverlays: string[]
  setCoverageOverlays: (ids: string[]) => void
  // The two point-picking tools, so a demo step can arm one and place a real
  // pair rather than describing what a click would do.
  setElevationPickerActive: (v: boolean) => void
  /** Single point ("point") or the two-point profile ("profile"). */
  setElevationPickerMode: (m: "point" | "profile") => void
  setElevationPickerPoints: (p: PickedLngLat[]) => void
  setSunShadowActive: (v: boolean) => void
  setSunShadowMode: (m: "forward" | "reverse") => void
  setSunShadowPicks: (p: { base: PickedLngLat | null; tip: PickedLngLat | null }) => void
  setSunShadowHeight: (m: number) => void
  setOrbit: (v: boolean) => void
  // The map is its own source of truth for the camera: state.lat/lng/zoom feed
  // <Map initialViewState> and nothing reads them again, so setState alone
  // rewrites the URL and leaves the camera exactly where it was. Every demo
  // that flies somewhere has to go through here.
  setCamera: (c: { lat: number; lng: number; zoom: number; pitch?: number; bearing?: number }) => void
  /** Frame a set of lng/lat points, keeping a given pitch/bearing. For a demo
   *  whose subject is the points themselves — a fixed zoom cannot guarantee
   *  they are on screen once terrain has had its say about the camera. */
  fitCameraTo: (points: { lng: number; lat: number }[], opts?: { pitch?: number; bearing?: number; padding?: number }) => void
  /** Ask the hypsometric ramp to fit the tiles on screen (it polls for them). */
  requestHypsoAutoRange: () => void
  /** Load a Library sample (and, for a difference, its two operands) into the
   *  visitor's terrain sources and make it active. Anything this ADDS is
   *  removed again on close — the tour does not get to leave sources behind. */
  loadLibrarySource: (id: string) => void
  /** Run `fn` a beat later, but only if the tour is still sitting on `stepKey`.
   *  For a demo whose payload is only legible once tiles have arrived —
   *  placing it into a half-loaded map is worse than placing it late. The
   *  guard is what keeps a late callback from leaving picks behind on a step
   *  that has already been left, or after the tour has closed. */
  deferForStep: (stepKey: string, ms: number, fn: () => void) => void
}

// Every nuqs `state` key any prepare function below ever writes — snapshotted
// verbatim at tour start and restored verbatim on close, regardless of which
// combination of steps/branches the tour actually visited (including fields
// switchAppMode's own historical-mode nudge touches internally, in
// TerrainControlPanel.tsx's handleSelectMode).
const TOUR_STATE_KEYS = [
  "appMode", "viewMode", "showRasterBasemap",
  "showHillshade", "showLightingEffects", "showShadows", "showColorRelief",
  "showTerrainAnalysis", "showReliefVisualization", "showPlaneSlicer", "showTellsDetector",
  "showContoursAndGraticules", "showContours", "showGraticules", "showBackground",
  "showSlope", "showCurvature", "showLrm", "showSvf",
  "hillshadeOpacity", "colorReliefOpacity", "terrainAnalysisOpacity", "reliefVisualizationOpacity",
  "showCaptureDatePill", "matchColorsToA", "matchColorsColorSpace",
  // The active terrain source: the nDSM demo switches it to a Library entry.
  "sourceA",
  "basemapSource", "basemapSourceA", "basemapSourceB", "basemapPerView",
  "splitStyle", "gridLayout", "splitBlendModeEnabled", "splitBlendMode", "overlayOpacity",
  // The per-view modes step: masks, sources on every view, its own modes.
  "vizSync", "vizViews", "sourceB", "sourceC", "sourceD", "basemapSourceC", "basemapSourceD",
  "showMatcap", "showPhong", "matcapTextureId", "slopeMaxDegrees",
  "historicalTimelineCollapsed", "historicalControlsExpanded",
  // The camera. Level-1 never touches it - a shared link's viewport survives
  // the tour untouched - but the level-2 demos fly somewhere with real terrain
  // to show a tool working on, so it has to come back.
  "lat", "lng", "zoom", "pitch", "bearing",
  // The shared light. The sun/shadow demo SOLVES for it and writes the answer
  // into the same fields the light pad drives, which is the point of that tool
  // - so without these the visitor's own lighting would not come back.
  "illuminationDir", "illuminationAlt", "lightDayOfYear", "lightTimeOfDay", "lightUseDatetime",
  // Plane slicer, driven by the elevation-picker demo.
  "showPlaneSlicer", "planeSlicerValue", "planeSlicerOpacity", "planeSlicerSide", "planeSlicerReferenceMode",
  // The hypsometric range, which the coverage step re-fits to the whole world.
  "customHypsoMinMax", "minElevation", "maxElevation", "hypsoSliderMinBound", "hypsoSliderMaxBound", "hypsoSymmetric",
] as const

// The map-viewport step's own popup — sidebar and any pre-existing
// split/historical-timeline chrome deliberately CLOSED/cleared here, so its
// full-screen spotlight (see fullScreenSpotlight below) centers on an
// actually-empty viewport instead of fighting whatever panels happened to be
// open when the tour was started. prepareSidepanelIntro (next step) is what
// reopens the sidebar once there's something to point at.
// On the historical-satellite host the walkthrough stays in historical mode
// (the mode the visitor landed in, 2026-11-12): the general steps all have
// their anchors there, the "Terrain vs Historical" step then describes the
// other mode, and the branch step still offers either. Elsewhere terrain,
// the app's own default.
function prepareGeneralIntro(a: TourActions) {
  const historical = typeof window !== "undefined" && isHistoricalHostname(window.location.hostname)
  a.switchAppMode(historical ? "historical" : "terrain")
  a.setIsSidebarOpen(false)
  a.setSectionOpen((prev) => ({ ...prev, general: true }))
  a.setState(historical
    ? { splitStyle: "off", basemapSource: "historical", basemapSourceA: "historical" }
    : { splitStyle: "off", basemapSource: "esri", basemapSourceA: "esri" })
}

function prepareSidepanelIntro(a: TourActions) {
  a.setIsSidebarOpen(true)
  a.setSectionOpen((prev) => ({ ...prev, general: true }))
}

// Shared setup for every step in the terrain branch — opens every section/
// macro-group the branch's steps might target and expands both Advanced
// toggles, but deliberately leaves every individual viz mode (Hillshade,
// Hypso, Terrain Analysis, Relief Visualization) untouched: the very first
// terrain step (the Visualization Modes overview) runs this alone, so a
// visitor sees the app's own natural default state rather than everything
// switched on at once. Each later mode-specific step (prepareHillshadeOnly
// etc. below) layers its own isolation on top via `extraState`, MERGED into
// this same single `setState` call rather than a separate one of its own —
// two sequential setState calls in one synchronous onEnter turned out to
// race (see the "back-then-forward" bug this fixed): the second call's
// object doesn't reliably merge with the first's before nuqs's own state
// read settles, so fields from the first call could silently get dropped —
// exactly the mode-toggle fields that gate whether that step's target
// section mounts at all. Also always forces a single unified map (splitStyle
// "off") — a demoed mode is easiest to see on one full map, not split across
// two panes leftover from earlier experimentation (in this tour run or
// before it started).
function prepareTerrainBase(a: TourActions, extraState: Record<string, unknown> = {}) {
  a.switchAppMode("terrain")
  a.setIsSidebarOpen(true)
  a.setSectionOpen((prev) => ({
    ...prev,
    general: true, visualizationModes: true, terrainSource: true, rasterBasemap: true,
    hillshade: true, hypsometricTint: true, terrainAnalysis: true, reliefVisualization: true,
  }))
  a.setMacroGroupOpen((prev) => ({ ...prev, Sources: true, Options: true, Tools: true }))
  a.setHillshadeXYPadOpen(true)
  a.setTaAdvanced(true)
  a.setRvAdvanced(true)
  a.setState({ splitStyle: "off", basemapSource: "esri", basemapSourceA: "esri", ...extraState })
}

// The only mode here — full opacity, no other layer to share visual weight
// with.
function prepareHillshadeOnly(a: TourActions) {
  prepareTerrainBase(a, { showHillshade: true, hillshadeOpacity: 1, showColorRelief: false, showTerrainAnalysis: false, showReliefVisualization: false })
}

// Layer stays ON (dimmed to 30% — a subtle relief base underneath the step's
// own mode, which gets the full 100%) but its own SECTION is force-collapsed
// here — prepareTerrainBase force-OPENS every Options section regardless of
// which mode is being demoed, which previously didn't matter for the ones
// being switched off (their section unmounts entirely once showX is false,
// taking zero height). With Hillshade's layer staying on, its section
// actually renders — full method selector, light-direction pad, and all —
// and stacked on top of the step's own (already sizeable) section, the
// combined height stopped fitting/centering in the viewport at all
// (confirmed live). Collapsing it keeps the header (and its checked
// checkbox) visible while dropping its content back to zero height.
function prepareHypsoOnly(a: TourActions) {
  prepareTerrainBase(a, { showHillshade: true, hillshadeOpacity: 0.3, showColorRelief: true, colorReliefOpacity: 1, showTerrainAnalysis: false, showReliefVisualization: false })
  a.setSectionOpen((prev) => ({ ...prev, hillshade: false }))
}

function prepareTerrainAnalysisOnly(a: TourActions) {
  prepareTerrainBase(a, {
    showHillshade: true, hillshadeOpacity: 0.3, showColorRelief: false, showReliefVisualization: false,
    showTerrainAnalysis: true, terrainAnalysisOpacity: 1, showSlope: true, showCurvature: false,
    slopeMinDegrees: 0, slopeMaxDegrees: 90,
  })
  a.setSectionOpen((prev) => ({ ...prev, hillshade: false }))
}

function prepareReliefVisualizationOnly(a: TourActions) {
  prepareTerrainBase(a, {
    showHillshade: true, hillshadeOpacity: 0.3, showColorRelief: false, showTerrainAnalysis: false,
    showReliefVisualization: true, reliefVisualizationOpacity: 1, showLrm: true,
  })
  a.setSectionOpen((prev) => ({ ...prev, hillshade: false }))
}

// Every tool section's own sectionOpen key (TerrainControlPanel.tsx's Tools
// group) — folded (not unmounted: these have no showX gate, just a
// collapsed/expanded header like every other Section) so the Tools step's
// target (the wrapping "tour-tools-group" div around the separator AND every
// section below it) is just a compact stack of titles, letting one spotlight
// cover all of them at once instead of whichever one happened to be expanded
// coming in. Includes terrain-only keys (elevationPicker/animation) even
// though the historical branch's own Tools step never renders those
// sections — an unused sectionOpen key is harmless.
// Every terrain-library footprint, for the coverage step. Read from the
// shipped library rather than coverageGroups() so it needs no map context.
const TERRAIN_LIBRARY_COVERAGE_IDS: string[] = (customSources.SAMPLE_TERRAIN_SOURCES as { id: string; bounds?: number[] }[])
  .filter((s) => s.bounds)
  .map((s) => `lib:${s.id}`)

const TOOL_SECTION_KEYS = ["drawing", "elevationPicker", "sunShadowCalculator", "georef", "animation"] as const

// ─── Where the demos happen ─────────────────────────────────────────────────
//
// Real ground with real relief, because a tool demonstrated over flat terrain
// shows nothing. Every one of these goes through TourActions.setCamera, not
// setState — see its comment. The camera is restored on close (the fields are
// in TOUR_STATE_KEYS, and closeAndRestore jumps the map back too).

/** Whole earth, centred so both hemispheres are on screen. 1.5 rather than 0
 *  because below ~1.2 the map is smaller than the viewport and the footprints
 *  float on a background instead of covering it. */
const WORLD = { lat: 20, lng: 5, zoom: 1.5, pitch: 0, bearing: 0 }
/** Zermatt valley looking at the Matterhorn, tilted and turned so the 2 777 m
 *  the profile climbs is visible AS relief rather than as a number. Framing
 *  taken from a view that reads well in the app, not derived. */
const ZERMATT = { lat: 46.0038, lng: 7.6892, zoom: 12.8, pitch: 40.1, bearing: -56.1 }
/** The two picks for that step: Zermatt town to the Matterhorn summit.
 *  8.56 km apart, +2 777.3 m. Elevations are deliberately left null — the
 *  section samples them off whichever DEM is loaded, so the numbers are real
 *  rather than typed in here (measured 1 606.5 m and 4 383.8 m on Mapterhorn). */
const ZERMATT_PICKS = [
  { lng: 7.748280, lat: 46.020926, elevation: null },
  { lng: 7.657986, lat: 45.976327, elevation: null },
]
/** The Mapterhorn massif, centred rather than off in a corner. */
const MATTERHORN = { lat: 45.9597, lng: 7.5941, zoom: 11.85, pitch: 0, bearing: 0 }
/** Tour Montparnasse: 210 m, standing alone, so its shadow is unambiguous —
 *  the one building in Paris this actually works on. Centred on the base pick
 *  and zoomed in far enough that the tower and its shadow fill the view. */
const MONTPARNASSE = { lat: 48.8425, lng: 2.3215, zoom: 16.6, pitch: 0, bearing: 0 }
/** Central Paris for the nDSM demo — dense, uniform-ish Haussmannian roofline
 *  with the odd tower, so "0 is the street and the colour is the roof" is
 *  legible at a glance. IGN Lidar HD covers it at 0.5 m. */
const PARIS_NDSM = { lat: 48.8566, lng: 2.3400, zoom: 15.2, pitch: 0, bearing: 0 }
/** The Library entry the nDSM steps load: IGN Lidar HD DSM − DTM, 0.5 m. */
const IGN_NDSM_ID = "custom-fr-ign-lidarhd-nhm"
/** Same massif as MATTERHORN, tilted 45° so the spin reads as an orbit rather
 *  than a rotating flat map. */
const MATTERHORN_ORBIT = { ...MATTERHORN, pitch: 45, bearing: -35 }

// Hillshade only — the Tools step isn't about any viz mode, so this clears
// every OTHER mode back down to just its own collapsed section, leaving the
// panel's remaining room to the Tools group below it (already forced open
// by prepareTerrainBase's own setMacroGroupOpen call). Hillshade itself
// stays on so the map isn't a completely flat, mode-less basemap underneath.
function prepareTerrainTools(a: TourActions) {
  prepareTerrainBase(a, { showHillshade: true, hillshadeOpacity: 1, showColorRelief: false, showTerrainAnalysis: false, showReliefVisualization: false })
  // hillshade: false — same reason as prepareHypsoOnly/etc above (its layer
  // stays on, but its own expanded section would otherwise add unrelated
  // height above the Tools group this step actually spotlights).
  a.setSectionOpen((prev) => ({ ...prev, hillshade: false, ...Object.fromEntries(TOOL_SECTION_KEYS.map((k) => [k, false])) }))
}

// The Library modal covers the panel, so the terrain section underneath is
// left as the BYOD step set it up: only the modal is new.
function prepareTerrainLibrary(a: TourActions) {
  a.setTerrainLibraryOpen(true)
}

// The Data layers picker is the picture version of the Visualization Modes
// list: one card per mode with a thumbnail. Hillshade-only underneath, so a
// card clicked during the step turns on exactly one more thing.
function prepareDataLayers(a: TourActions) {
  prepareHillshadeOnly(a)
  a.setDataLayersOpen(true)
}

// Sources Coverage sits in the Sources group (under Terrain and Basemap), so
// that group has to be open, with the two pickers folded, before its
// coverage picker can be spotlighted. Mapterhorn's own coverage is turned on
// so the step has something to point at on the map.
function prepareCoverageOverlays(a: TourActions) {
  prepareTerrainTools(a)
  a.setMacroGroupOpen((prev) => ({ ...prev, Sources: true }))
  a.setSectionOpen((prev) => ({ ...prev, sourceInfo: true, terrainSource: false, rasterBasemap: false, hypsometricTint: false }))
  // Mapterhorn's own coverage plus every terrain-library footprint: the two
  // halves of the question "is there better data here than the default?".
  a.setCoverageOverlays(["mapterhorn", ...TERRAIN_LIBRARY_COVERAGE_IDS])
  // Whole world. These footprints are national and continental - shown over
  // wherever the visitor happened to be parked, most of them are off-screen
  // and the step reads as "two patches near me" instead of "here is what
  // exists, everywhere".
  a.setCamera(WORLD)
  // Imagery plus hillshade, and explicitly NOT the hypsometric ramp. This step
  // is about footprints drawn ON the map, so the map underneath should be the
  // plainest legible thing there is. A colour ramp fights the overlays for the
  // same pixels - and whatever ramp the visitor had selected comes with them,
  // so a diverging one (centred on zero, for differences) ends up applied to
  // world elevation, where it means nothing at all.
  a.setState({
    showColorRelief: false,
    showRasterBasemap: true, rasterBasemapOpacity: 1,
    showHillshade: true, hillshadeOpacity: 1,
  })
}

// Same single-setState-call merging as prepareTerrainBase above, via
// `extraState` threaded down through prepareHistoricalGrid.
function prepareHistoricalIntro(a: TourActions, extraState: Record<string, unknown> = {}) {
  a.switchAppMode("historical")
  a.setState({ basemapSource: "historical", basemapSourceA: "historical", ...extraState })
  a.setSectionOpen((prev) => ({ ...prev, comparisonMix: true }))
}

function prepareHistoricalOverlayBlend(a: TourActions) {
  prepareHistoricalIntro(a, { splitStyle: "overlay", splitBlendModeEnabled: true, splitBlendMode: "multiply", overlayOpacity: 0.5 })
}

function prepareHistoricalGrid(a: TourActions, extraState: Record<string, unknown> = {}) {
  prepareHistoricalIntro(a, {
    splitStyle: "side-by-side", gridLayout: "2x2", basemapPerView: true, basemapSourceB: "historical",
    showCaptureDatePill: "source-date", ...extraState,
  })
  a.setColorizeMapBorders(true)
  a.setComparisonMixAdvancedOpen(true)
}

// Tools group renders identically regardless of app mode (TerrainControlPanel.tsx
// doesn't gate its MacroSeparator on historicalMode) — only the mode-specific
// content it lists differs (see HISTORICAL_TOOLS_STEP vs TERRAIN_TOOLS_STEP's
// own description). Back to the plain intro state (no grid/timeline) since
// this step isn't about imagery comparison.
function prepareHistoricalTools(a: TourActions) {
  prepareHistoricalIntro(a)
  a.setMacroGroupOpen((prev) => ({ ...prev, Tools: true }))
  a.setSectionOpen((prev) => ({ ...prev, ...Object.fromEntries(TOOL_SECTION_KEYS.map((k) => [k, false])) }))
}

function prepareHistoricalTimeline(a: TourActions) {
  // C/D aren't historical (only A/B are, per prepareHistoricalGrid) — gives
  // the demo grid a mix of static references alongside the two historical
  // views the timeline itself actually drives. matchColorsToA reset to false:
  // the Match Colors step enables it, and it should not persist here.
  prepareHistoricalGrid(a, {
    historicalTimelineCollapsed: false, historicalControlsExpanded: true,
    basemapSourceC: "bing", basemapSourceD: "esri",
    matchColorsToA: false,
  })
}

interface TourStepDef {
  key: string
  domId: string
  title: string
  description: React.ReactNode
  side?: "top" | "bottom" | "left" | "right"
  align?: "start" | "center" | "end"
  spotlightPadding?: number
  spotlightRadius?: number
  onEnter?: (a: TourActions) => void
  // Renders a "pick a path" footer (two choice buttons + Back/Skip) instead
  // of the usual Skip/Back/Next row — see chooseBranch below.
  kind?: "branch"
  // MAP_ANCHOR_ID-targeting steps have no real element to size a spotlight
  // against — spotlightPadding is computed live from the viewport instead
  // (see mapSpotlightPadding below) so the cutout fills as much of the
  // screen as possible on any aspect ratio, not just a fixed square tuned
  // for desktop.
  fullScreenSpotlight?: boolean
  // Pins the popup to the viewport's bottom-left corner instead of beside
  // its target. For a step whose target is a wide centred dialog (the Data
  // layers picker, 64rem): beside it there is no room under ~1700 px and
  // the popup ran off the left edge; over it, the cards are what the step
  // is about. The corner sits over the map, which the dialog already dims.
  pinBottomLeft?: boolean
  // Overrides which element goToIndex/chooseBranch's own scrollTargetIntoView
  // scrolls to — defaults to this step's own `domId` (the Coachmark target
  // itself) when absent. Used by a step whose most useful scroll destination
  // ISN'T its own target: byod-terrain's target is a button ROW, but
  // scrolling to the section's own TOP shows more of it above that row.
  scrollTargetId?: string
  // Overrides scrollTargetIntoView's own default ("start") for this step —
  // unused today (every step redirecting via scrollTargetId is happy with
  // "start"), kept for the next one that isn't.
  scrollBlock?: ScrollLogicalPosition
  // false disables Coachmark's OWN internal scroll-to-target for this step —
  // needed whenever scrollTargetId redirects OUR OWN scroll elsewhere:
  // without this, Coachmark's internal (separate, less reliable — see
  // scrollTargetIntoView's own comment) attempt still aims at THIS step's own
  // domId and can fight with ours over final scroll position.
  scrollIntoView?: boolean
  // Renders a small "curious about the other mode?" link (below the normal
  // Skip/Back/Finish row) that jumps straight into whichever branch this one
  // ISN'T — set on each branch's own last step (see the render logic's
  // `otherBranch` for how the target branch is derived).
  offerOtherBranch?: boolean
  // Renders "straight to Terrain / Historical" links under the normal row.
  // Set on the FIRST step so someone who already knows the app can skip the
  // five-step intro instead of clicking Next through it.
  offerSkipToBranch?: boolean
}

// ─── Step groups ────────────────────────────────────────────────────────────
//
// The tour runs GENERAL_STEPS, then BRANCH_STEP (a fork, not a plain step),
// then whichever of TERRAIN_STEPS/HISTORICAL_STEPS the visitor picks — see
// getStepsForBranch. Each branch ends with its own Keyboard Shortcuts
// wrap-up (KEYBOARD_SHORTCUTS_STEP / HISTORICAL_KEYBOARD_SHORTCUTS_STEP —
// the lists differ because the viz-mode shortcuts (Shift/Ctrl/L) are
// Terrain-only and deliberately disabled in Historical mode) followed by a
// shared "Dive Deeper in the Docs" pointer step (makeDocsStep).

const GENERAL_STEPS: TourStepDef[] = [
  {
    key: "map", domId: MAP_ANCHOR_ID, side: "bottom", align: "center",
    offerSkipToBranch: true,
    fullScreenSpotlight: true, spotlightRadius: 24,
    title: "The Map Viewport",
    description: (
      <>
        <p className="pb-3">This is your workspace — pan by dragging, zoom with the scroll wheel, and (in 3D/Globe view) rotate and tilt by right-click-dragging. Every visualization mode renders live, directly on this map.</p>
        {/* The docs pointer also closes the tour (makeDocsStep), but that is
            several branches away and only reached by whoever sits through the
            whole thing. Repeating it up front costs one line and catches the
            reader who wants the reference rather than the walkthrough.
            Relative "docs/" href — same subpath reasoning as settings-dialog's
            BookOpen button and makeDocsStep's links. */}
        <a
          href="docs/overview/"
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-full no-underline")}
        >
          For more depth, see the full documentation →
        </a>
      </>
    ),
    onEnter: prepareGeneralIntro,
  },
  {
    key: "sidepanel", domId: "tour-sidepanel", side: "left", align: "start",
    title: "The Control Panel",
    description: "Everything else lives here: general settings, visualization modes, data sources, and every mode's detailed options — grouped into collapsible sections.",
    onEnter: prepareSidepanelIntro,
  },
  {
    key: "general-settings", domId: "tour-general-settings", side: "left", align: "start",
    title: "General Settings",
    description: "Switch between 2D, Globe, and 3D view, adjust terrain exaggeration, and control Split Mode. Import/Export Project also lives here — bundles your bookmarks (viewport + visualization-mode groups), local terrain/basemap COGs, and drawings into one shareable file.",
  },
  {
    key: "historical-mode-intro", domId: "tour-mode-label", side: "left", align: "start",
    title: "Terrain vs Historical Satellite Modes",
    description: (
      <>
        <p className="pb-2">Two distinct modes — switch back and forth any time with this arrows icon:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Terrain</span> (default) — live 2D/3D/Globe terrain: hillshade, hypsometric color, terrain analysis (slope, curvature etc), relief visualization, and more.</li>
          <li><span className="font-semibold text-foreground">Historical Satellite</span> — a reworked panel for browsing historical aerial and satellite imagery over time, with a timeline panel and N-grid view.</li>
        </ul>
      </>
    ),
  },
  {
    key: "settings-persistence", domId: "tour-download-section", side: "left", align: "start",
    title: "Everything is Saved",
    description: (
      <>
        <p className="pb-2"><span className="font-semibold text-foreground">Visual state in URL: </span>The entire view — camera position, every mode, every setting — lives in the URL, so any link is shareable and bookmarkable.</p>
        <p className="pb-2"><span className="font-semibold text-foreground">Local storage persistence: </span>Custom sources, color ramps, API keys, and preferences persist in your browser's local storage; see Settings → Browser Local Storage Persistence to inspect or clear it.</p>
        <p><span className="font-semibold text-foreground">Download and Snapshot: </span>This section covers exporting what you're currently seeing instead — a static image, or the underlying GeoTIFF/GeoJSON data.</p>
      </>
    ),
    onEnter: (a) => { a.setSectionOpen((prev) => ({ ...prev, download: true })) },
  },
]

const BRANCH_STEP: TourStepDef = {
  key: "branch-choice", domId: MAP_ANCHOR_ID, side: "bottom", align: "center",
  fullScreenSpotlight: true, spotlightRadius: 24,
  kind: "branch",
  title: "Where to next?",
  description: "That's the essentials. Want to go deeper on the terrain visualization tools, or jump straight into browsing historical satellite imagery?",
}

// Terrain-only wrap-up — Historical mode has its own dedicated, simplified
// keyboard-shortcut surface (mostly just the timeline's own arrow-key
// stepping), so this Terrain-specific list doesn't apply there.
const KEYBOARD_SHORTCUTS_STEP: TourStepDef = {
  key: "settings-shortcuts", domId: MAP_ANCHOR_ID, side: "bottom", align: "center",
  fullScreenSpotlight: true, spotlightRadius: 24,
  title: "Keyboard Shortcuts",
  description: (
    <>
      <p className="pb-2">A few handy ones that make switching between visualization modes fast, without ever touching the checkboxes:</p>
      <ul className="list-disc pl-4 space-y-1">
        <li>Shift — peek at the raster basemap</li>
        <li>Ctrl — hide every mode down to just the basemap</li>
        <li>Space — re-toggle whichever mode you last clicked</li>
        <li>L + drag on the map — set the hillshade light direction</li>
        <li>←/→ — step through this tour itself, or loop through any select options</li>
        {/* Deep-links the always-up-to-date docs page (the same shared
            content Settings → Keyboard Shortcuts renders inline) rather
            than a plain "go open Settings" instruction that can't be
            clicked. Relative href, same subpath reasoning as
            settings-dialog.tsx's Open Documentation button. */}
        <li>
          Full list:{" "}
          <a href="docs/features/keyboard-shortcuts/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            Keyboard Shortcuts docs
          </a>{" "}
          (also in Settings → Keyboard Shortcuts)
        </li>
      </ul>
    </>
  ),
}

// Historical-branch wrap-up — same shape as the Terrain one above, but only
// the shortcuts that actually work in Historical mode (the viz-mode set —
// Shift/Ctrl/L — is deliberately disabled there, see TerrainControlPanel's
// useShiftTapToggle/useCtrlTapToggle `!historicalMode` gates and
// LightControlOverlay's own appMode check).
const HISTORICAL_KEYBOARD_SHORTCUTS_STEP: TourStepDef = {
  key: "historical-settings-shortcuts", domId: MAP_ANCHOR_ID, side: "bottom", align: "center",
  fullScreenSpotlight: true, spotlightRadius: 24,
  title: "Keyboard Shortcuts",
  description: (
    <>
      <p className="pb-2">A few handy ones for scrubbing and comparing imagery:</p>
      <ul className="list-disc pl-4 space-y-1">
        <li>←/→ after picking a timeline date — step it one mark at a time</li>
        <li>Ctrl + drag a timeline handle — sweep every other handle on that side with it</li>
        <li>Ctrl+K — jump to the search box from anywhere</li>
        <li>Esc — cancel the active drawing tool; ←/→/N/P step the drawing Feature Iterator</li>
        <li>
          Full list:{" "}
          <a href="docs/features/keyboard-shortcuts/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            Keyboard Shortcuts docs
          </a>{" "}
          (also in Settings → Keyboard Shortcuts)
        </li>
      </ul>
    </>
  ),
}

// Shared final step for BOTH branches — a pointer to the full docs site for
// everything the tour only skims. Built via a factory (not one shared object)
// so each branch's instance gets a unique `key`: the same object appearing in
// both TERRAIN_STEPS and HISTORICAL_STEPS would land twice in ALL_STEPS,
// breaking key-based step lookups. offerOtherBranch lives here (moved off the
// Keyboard Shortcuts steps) since this is now each branch's true last step.
// Relative "docs/" hrefs — same subpath reasoning as settings-dialog.tsx's
// Open Documentation button.
const makeDocsStep = (key: string): TourStepDef => ({
  key, domId: MAP_ANCHOR_ID, side: "bottom", align: "center",
  fullScreenSpotlight: true, spotlightRadius: 24,
  offerOtherBranch: true,
  title: "Dive Deeper in the Docs",
  description: (
    <>
      <p className="pb-2">
        This tour only skims the surface — the{" "}
        <a href="docs/overview/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
          documentation site
        </a>{" "}
        covers every feature in detail:
      </p>
      <ul className="list-disc pl-4 space-y-1">
        <li><a href="docs/features/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Features</a> — every visualization mode, split/compare, export &amp; share, bring-your-own-data</li>
        <li><a href="docs/features/walkthrough/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Walkthrough</a> — this same tour as a screenshot gallery, for later reference</li>
        <li><a href="docs/changelog/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Changelog</a> — what's new (also in Settings → What's New)</li>
      </ul>
    </>
  ),
})
const TERRAIN_DOCS_STEP = makeDocsStep("terrain-docs")
const HISTORICAL_DOCS_STEP = makeDocsStep("historical-docs")
// The level-2 tours end on the same card. Without it they stopped dead on
// their last lesson with no way on to the others, which made finishing one
// feel like falling off the end rather than reaching it.
const TOOLS_DOCS_STEP = makeDocsStep("tools-docs")
const BYOD_DOCS_STEP = makeDocsStep("byod-docs")

const TERRAIN_STEPS: TourStepDef[] = [
  {
    key: "viz-modes", domId: "tour-viz-modes", side: "left", align: "start",
    title: "Visualization Modes",
    description: (
      <>
        <p className="pb-2">Each checkbox turns one layer on or off, with its own opacity slider alongside it. Once a mode is switched on, its detailed options appear in the Options group further down this panel — only available here, in Terrain mode.</p>
        <p>Not sure which mode fits? The layers button <Layers className="inline h-3.5 w-3.5 align-[-2px] text-foreground" aria-label="layers icon" /> in this heading (and in the panel's title bar) opens a picker that shows every mode with a picture; it is the next step.</p>
      </>
    ),
    // Standard hillshade alone, nothing else. This is the first thing the
    // terrain branch shows, and whatever the visitor had stacked up before
    // (hypso over relief over analysis) makes the map an unreadable pile
    // right where the point is "each checkbox is ONE layer". The next four
    // steps each turn on exactly one mode from this same clean base.
    onEnter: (a) => {
      prepareHillshadeOnly(a)
      a.setState({ hillshadeMethod: "standard" })
      a.setCamera(MATTERHORN)
    },
  },
  {
    key: "data-layers", domId: "tour-data-layers", side: "left", align: "start", pinBottomLeft: true,
    title: "Data Layers: Every Mode With a Picture",
    description: "The same list as a gallery: one card per visualization mode, with a thumbnail of what it draws. Click a card to turn that mode on or off, the way the checkboxes do. Open it any time from the layers button in the panel's title bar or next to the Visualization Modes heading.",
    onEnter: prepareDataLayers,
  },
  {
    key: "hillshade", domId: "tour-hillshade-section", side: "left", align: "start",
    title: "Hillshade",
    description: "Shades relief from a virtual light source. The method selector above and the light-direction pad below it are both part of this same Hillshade Options block — drag the pad directly (Free mode), or switch to Datetime mode to set a real date, time, and location and derive the azimuth/elevation from the actual sun position instead.",
    onEnter: prepareHillshadeOnly,
  },
  {
    key: "hypso-section", domId: "tour-hypso-section", side: "left", align: "start",
    title: "Color by Elevation (Hypsometric)",
    description: "Elevation Hypso paints terrain by altitude. Choose from dozens of curated color ramps (Classic, CET, cpt-city, and more) or build a custom one, and check Min/Max below to set a custom elevation range yourself — drag the slider, type exact values, or click the mountain-snow icon to auto-set it from the DEM tiles currently loaded in your viewport.",
    onEnter: prepareHypsoOnly,
  },
  {
    key: "terrain-analysis-section", domId: "tour-terrain-analysis-section", side: "left", align: "start",
    title: "Terrain Analysis",
    description: (
      <>
        <p className="pb-2">Derivatives and statistics of the surface:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Surface derivatives</span>: Slope, Aspect, Curvature.</li>
          <li><span className="font-semibold text-foreground">Neighborhood statistics</span>: TPI, TRI, Roughness, and more.</li>
          <li><span className="font-semibold text-foreground">Principal components</span>: Blobness, Eigenvalue Ratio, Orientation.</li>
        </ul>
        <p className="pt-2">Each sub-mode has its own checkbox, and checking one reveals its own color ramp and range options directly beneath it. Slope is switched on here as an example.</p>
      </>
    ),
    onEnter: prepareTerrainAnalysisOnly,
  },
  {
    key: "relief-visualization-section", domId: "tour-relief-visualization-section", side: "left", align: "start",
    title: "Relief Visualization",
    description: (
      <>
        <p className="pb-2">Multi-scale relief and visibility modes:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Local Relief Model</span>: relative elevation to neighborhood, computed by subtracting the lower-resolution terrain altitude interpolation.</li>
          <li><span className="font-semibold text-foreground">Sky View Factor, Openness, and Local Dominance</span>: heavier computations that reveal subtle terrain structure standard hillshading misses. Sky View Factor and the others are ray-marched and noticeably slower but beautiful, worth trying once you're exploring your own data.</li>
        </ul>
      </>
    ),
    onEnter: prepareReliefVisualizationOnly,
  },
  {
    key: "terrain-section", domId: "tour-terrain-section", side: "left", align: "start",
    title: "Terrain Sources",
    description: "Picks the elevation (DEM) data itself — distinct from the raster Basemap imagery next.",
    // "start" (not the default "center") — this section grows arbitrarily
    // tall once BYOD custom sources pile up; scrollIntoView:false disables
    // Coachmark's own (still "center") check for this step specifically, so
    // it can't re-fight over the final position — see scrollTargetIntoView's
    // own comment.
    scrollBlock: "start",
    scrollIntoView: false,
    // Back to plain Hillshade for the rest of the Terrain branch (this step
    // through Split Mode) — these steps are about data SOURCES, not viz
    // modes, so the Relief Visualization state from the previous step
    // shouldn't still be showing.
    onEnter: prepareHillshadeOnly,
  },
  {
    key: "basemap-section", domId: "tour-basemap-section", side: "left", align: "start",
    title: "Raster Basemap",
    description: "Satellite or aerial imagery draped over your terrain as basemap or overlay — including Historical Imagery (ESRI Wayback, Google Earth etc), covered in the other half of this tour.",
    // Same reasoning as terrain-section above — its own BYOD basemap list.
    scrollBlock: "start",
    scrollIntoView: false,
  },
  {
    key: "byod-terrain", domId: "tour-byod-terrain-row", side: "left", align: "center",
    title: "Bring Your Own Data",
    description: "Add your own COG, VRT, or WMS terrain source with \"Add Dataset\", batch-edit every source as JSON, or click Sample to pick from the ready-made national and global datasets, one at a time or all at once — the same options exist for basemaps too.",
    // Scrolling straight to this button row (its own target) can push the
    // Terrain Sources section's own title off the top of the panel if there's
    // a long list of sources above it. Scrolling the SECTION's top into view
    // instead shows as much of it as fits, title included, even if the
    // button row ends up right at the bottom edge (or just past it) when the
    // list is long.
    scrollTargetId: "tour-terrain-section",
    scrollIntoView: false,
  },
  {
    key: "terrain-library", domId: "tour-source-library", side: "left", align: "center",
    title: "The Terrain Library",
    description: (
      <>
        <p className="pb-2">A curated list of elevation data you can load in one click — no URL to find, no account to create. Around fifty datasets: national mapping agencies (IGN, swisstopo, Kartverket, USGS 3DEP…), global products, and single surveys.</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li>Each row is graded against the built-in Mapterhorn terrain — <span className="font-semibold text-foreground">Finer</span>, <span className="font-semibold text-foreground">New</span> where Mapterhorn has no national data, or <span className="font-semibold text-foreground">Coarser</span>.</li>
          <li><span className="font-semibold text-foreground">DTM</span> is bare ground, <span className="font-semibold text-foreground">DSM</span> includes buildings and trees, <span className="font-semibold text-foreground">nDSM</span> is their difference.</li>
          <li>The basemap side has its own Library button, with imagery instead of elevation.</li>
        </ul>
      </>
    ),
    onEnter: prepareTerrainLibrary,
    scrollIntoView: false,
  },
  {
    key: "coverage-overlays", domId: "tour-coverage-overlays", side: "left", align: "start",
    title: "Where does a source actually have data?",
    description: (
      <>
        <p className="pb-2">Sources Coverage → <span className="font-semibold text-foreground">Coverage overlays</span> draws the footprint of any dataset on the map, whether or not it is loaded — so a blank area can be told apart from a slow one before you switch source.</p>
        <p className="pb-2">Two are on now, and the camera has pulled back to the whole earth so you can see all of them at once. <span className="font-semibold text-foreground">Mapterhorn</span>: each patch is the national dataset the default terrain ingested there, hollow where it falls back to global 30 m. <span className="font-semibold text-foreground">Terrain library</span>: every dataset from the Library you just saw, loaded or not.</p>
        <p className="pb-2">Imagery and hillshade underneath, deliberately: this step is about the footprints drawn <i>on</i> the map, so everything else is turned down out of their way.</p>
        <p>Where they overlap, the library has an alternative to the default — hover for the resolution and producer, click for a link and a "use this source" button. Basemaps and the OpenStreetMap imagery index can be drawn the same way.</p>
      </>
    ),
    onEnter: prepareCoverageOverlays,
    scrollBlock: "start",
    scrollIntoView: false,
  },
  {
    key: "split-mode", domId: "tour-historical-compare-blend", side: "left", align: "start",
    title: "Compare and Blend",
    description: (
      <>
        <p className="pb-2">Home for every split, grid and blend control — split style, grid layout, blend mode and opacity, colour matching, and per-view border colours. Split mode can be:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Off</span>: single map view pane, classic.</li>
          <li><span className="font-semibold text-foreground">Overlay</span>: two sources blended in place with adjustable gutter.</li>
          <li><span className="font-semibold text-foreground">Side</span>: panes side by side, up to a 4×2 grid — compare terrain or basemap sources directly against each other, every view synced.</li>
        </ul>
      </>
    ),
    onEnter: (a) => a.setSectionOpen((prev) => ({ ...prev, comparisonMix: true })),
  },
  {
    key: "viz-per-view", domId: "tour-viz-modes", side: "left", align: "start",
    title: "Modes per View",
    description: (
      <>
        <p className="pb-2">In a split or grid, every mode draws on every view by default. Switch <span className="font-semibold text-foreground">Sync viz modes across views</span> off and each checkbox becomes the view grid: a cell puts that mode, or sub-mode, on that view only.</p>
        <p className="pb-2">Here, four views of the same terrain: imagery on A, hillshade with contours on B, hillshade with slope on C, matcap on D. The pill under each view names what it draws that the others do not.</p>
        <p className="pb-2">Two shortcuts: clicking the <span className="font-semibold text-foreground">name</span> of a mode, or of a terrain, basemap or overlay source, switches it on for every view at once, and off everywhere when it already is on all of them. Clicking a view's <span className="font-semibold text-foreground">pill</span> selects that view: every grid in the sidebar collapses to that one letter, so a mode or source then applies to the selected view only. Esc, the pill again or its x deselects.</p>
        <p>Mostly for advanced users, hence the toggle.</p>
      </>
    ),
    onEnter: (a) => {
      a.setIsSidebarOpen(true)
      a.setSectionOpen((prev) => ({ ...prev, visualizationModes: true, comparisonMix: false }))
      a.setState({
        splitStyle: "side-by-side", gridLayout: "2x2", vizSync: false,
        vizViews: "showSlope:C;showTerrainAnalysis:AC;showContoursAndGraticules:B;showHillshade:BC;showRasterBasemap:A;showMatcap:D",
        showRasterBasemap: true, showHillshade: true, showTerrainAnalysis: true, showSlope: true, showContoursAndGraticules: true, showContours: true,
        showLightingEffects: true, showMatcap: true, showPhong: false, matcapTextureId: "basic_1", slopeMaxDegrees: 54,
        showColorRelief: false, showReliefVisualization: false,
        sourceA: "esri", sourceB: "esri", sourceC: "esri", sourceD: "esri", basemapSourceC: "google", basemapSourceD: "esri",
      })
      a.setCamera({ lat: 44.9185, lng: 6.8913, zoom: 12.42, pitch: 44, bearing: 0 })
    },
  },
  {
    key: "terrain-tools", domId: "tour-tools-group", side: "left", align: "start",
    title: "Tools",
    description: (
      <>
        <p className="pb-2">A grab bag of map-based utilities, independent of any visualization mode:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Drawing</span> — sketch points, lines, and polygons directly on the map.</li>
          <li><span className="font-semibold text-foreground">Elevation Picker</span> — click anywhere on the terrain to read off its elevation.</li>
          <li><span className="font-semibold text-foreground">Sun/Shadow Calculator</span> — estimate shadow length and direction for a chosen date, time, and location.</li>
          <li><span className="font-semibold text-foreground">Animation</span> — fly the camera along a scripted path through the scene.</li>
          <li><span className="font-semibold text-foreground">Source Info</span> — provenance and attribution for the active terrain/basemap source.</li>
        </ul>
      </>
    ),
    onEnter: prepareTerrainTools,
  },
  KEYBOARD_SHORTCUTS_STEP,
  TERRAIN_DOCS_STEP,
]

const HISTORICAL_STEPS: TourStepDef[] = [
  {
    key: "historical-compare-blend", domId: "tour-historical-compare-blend", side: "left", align: "start",
    title: "Compare and Blend",
    description: (
      <>
        <p className="pb-2">Historical mode's home for every split/grid/blend control — split style, grid layout, blend mode and opacity, and per-view border colorization. Split mode can be:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Off</span>: single map view pane, classic.</li>
          <li><span className="font-semibold text-foreground">Overlay</span>: two sources blended in place with adjustable gutter.</li>
          <li><span className="font-semibold text-foreground">Side</span>: N-Grid panes side by side — compare 2+ basemap sources directly against each other, up to 4×2 synced views.</li>
        </ul>
      </>
    ),
    // Explicit "off" — without it, going Back into this step after Blend
    // Modes/Grid Layout (which each switch splitStyle themselves) would
    // leave whichever of those still active, contradicting "single map view
    // pane" above.
    onEnter: (a) => prepareHistoricalIntro(a, { splitStyle: "off" }),
  },
  {
    key: "historical-blend-mode", domId: "tour-historical-split-and-mode", side: "left", align: "center",
    title: "Overlay Blend Modes",
    description: (
      <>
        <p className="pb-2">With <span className="font-semibold text-foreground">Overlay</span> active, blend two views together live — e.g. Multiply (shown here), Difference, or Screen. This is the same compositing modes you'd find in an image editor, applied to two points in time.</p>
        <p>On the map itself, the gutter can be dragged horizontally to move the clip between views A and B, and the circular pill on it can be dragged vertically to set view B's opacity — revealing map A underneath, or diminishing the blend effect.</p>
      </>
    ),
    onEnter: prepareHistoricalOverlayBlend,
  },
  {
    key: "historical-grid-layout", domId: "tour-historical-split-and-mode", side: "left", align: "start",
    title: "Split Side Grid Layout",
    description: (
      <>
        <p className="pb-2"><span className="font-semibold text-foreground">Side mode</span> splits into a full grid — up to 4×2 panes. Each view can get its own colored border, matching the colored handle for that same view on the timeline bottom panel.</p>
        <p>Every basemap source now also shows a corresponding-shaped button group — A, B, C... up to however many views are active — to pick which map view that source applies to.</p>
      </>
    ),
    onEnter: prepareHistoricalGrid,
  },
  {
    key: "historical-match-colors", domId: "tour-historical-match-colors", side: "left", align: "center",
    title: "Match Colors",
    description: "Performs histogram matching onto reference View A — a quick RGB-channel CSS filter by default, or slower HSL/HSV/LAB/LCH modes when a closer match is worth the extra cost.",
    onEnter: (a) => prepareHistoricalGrid(a, { matchColorsToA: true, matchColorsColorSpace: "rgb" }),
  },
  {
    key: "historical-timeline", domId: "tour-historical-timeline", side: "top", align: "center",
    title: "Historical Imagery Timeline",
    description: (
      <>Timeline activates automatically once at least one grid view is set to the <span className="font-semibold text-foreground">Historical Imagery</span> raster basemap source. Aggregates ESRI Wayback, Google Earth Historical, Bing, Planet Monthly, NASA HLS, and EOX Sentinel-2 into one scrubbable timeline. Click any tick to jump that view to its resolved capture date — each view's handle is colored to match its border above. Dates may take a moment to resolve.</>
    ),
    // Tried scrolling to "tour-basemap-section" (the evidence every view
    // resolved to a historical source) instead of this step's own target —
    // confirmed live it isn't reliably possible: the panel's scroll range
    // is exhausted right around there regardless of "start" vs "center"
    // alignment, and squeezing the basemap section into view left no room
    // above for this step's own `side="top"` popup, which floating-ui then
    // couldn't place on-screen at all. Left at the default (scroll this
    // step's own target) instead.
    onEnter: prepareHistoricalTimeline,
  },
  {
    key: "historical-tools", domId: "tour-tools-group", side: "left", align: "start",
    title: "Tools",
    description: (
      <>
        <p className="pb-2">Historical mode keeps a smaller subset — just the ones that make sense without a live elevation source:</p>
        <ul className="list-disc pl-4 space-y-1.5">
          <li><span className="font-semibold text-foreground">Drawing</span> — sketch points, lines, and polygons directly on the map.</li>
          <li><span className="font-semibold text-foreground">Sun/Shadow Calculator</span> — estimate shadow length and direction for a chosen date, time, and location.</li>
          <li><span className="font-semibold text-foreground">Source Info</span> — provenance and attribution for the active historical imagery source.</li>
        </ul>
      </>
    ),
    onEnter: prepareHistoricalTools,
  },
  HISTORICAL_KEYBOARD_SHORTCUTS_STEP,
  HISTORICAL_DOCS_STEP,
]

// ─── Level 2 ────────────────────────────────────────────────────────────────
//
// Short, self-contained follow-ups, offered once either level-1 branch is
// finished. They reuse prepareTerrainTools/prepareTerrainBase so the panel is
// in a known shape, and each opens exactly the one section it is about.

function prepareOneTool(a: TourActions, key: string) {
  prepareTerrainTools(a)
  a.setSectionOpen((prev) => ({
    ...prev,
    ...Object.fromEntries(TOOL_SECTION_KEYS.map((k) => [k, k === key])),
  }))
}

const TOOLS_STEPS: TourStepDef[] = [
  {
    key: "l2-drawing", domId: "tour-drawing-section", side: "left", align: "start",
    onEnter: (a) => prepareOneTool(a, "drawing"),
    title: "Drawing",
    description: (
      <>
        <p className="pb-2">Sketch on the map, or bring geometry in: GeoJSON, KML, GPX, FlatGeobuf and Shapefile, from a file or from a URL. Layers are named and styled separately.</p>
        <p><b>Don&rsquo;t miss the Feature Iterator</b> — the loop button on a layer row steps through that layer&rsquo;s features one at a time, framing each on the map, with <kbd>&rarr;</kbd>/<kbd>&larr;</kbd> to move and <kbd>D</kbd> to delete. It is the fastest way to review an imported inventory of sites.</p>
      </>
    ),
  },
  {
    key: "l2-elevation-picker", domId: "tour-elevation-picker-section", side: "left", align: "start",
    onEnter: (a) => {
      prepareOneTool(a, "elevationPicker")
      // Tilted, not nadir: the whole point of this pair is 2.8 km of vertical,
      // which a top-down view flattens away entirely. Imagery on, so the valley
      // and the ridge read as terrain rather than as a hillshade.
      a.setCamera(ZERMATT)
      a.setState({ showRasterBasemap: true, rasterBasemapOpacity: 1,
        showPlaneSlicer: true, planeSlicerReferenceMode: "absolute",
        planeSlicerSide: "below", planeSlicerValue: 2100, planeSlicerOpacity: 0.45 })
      // The pair is a profile: the Profile / route tool, not the single point.
      a.setElevationPickerMode("profile")
      a.setElevationPickerActive(true)
      // Deferred for the same reason as the sun/shadow picks, but with a worse
      // failure mode: the two seeded points are sampled against the ACTIVE DEM,
      // and on a cold map that DEM has not decoded yet. Every sample came back
      // the same value, so the draped line's elevation gradient collapsed to a
      // single stop - 160 stops all `rgb(0,0,4)`, a near-black line over dark
      // imagery, which is why the 2D profile drew but the line on the map
      // appeared missing.
      //
      // The camera is re-asserted in the same callback: a pitched jumpTo onto
      // terrain that is still loading gets recalculated as the ground rises
      // under it (measured: z12.8 settling to z13.44), which pushed both
      // endpoints off-screen. Re-issuing it once terrain is up lands on the
      // framing this view was actually chosen at.
      a.deferForStep("l2-elevation-picker", 1400, () => {
        a.setElevationPickerPoints(ZERMATT_PICKS)
        a.fitCameraTo(ZERMATT_PICKS, { pitch: ZERMATT.pitch, bearing: ZERMATT.bearing })
      })
    },
    title: "Elevation Picker",
    description: (
      <>
        <p className="pb-2">Two points are already placed, from <b>Zermatt</b> up to the <b>Matterhorn summit</b> — the panel is reading their heights off whichever DEM is loaded. On Mapterhorn that is 1 606.5 m and 4 383.8 m: <b>8.56 km</b> apart, <b>&Delta; +2 777.3 m</b>, with a full profile along the line.</p>
        <p className="pb-2">This is the <b>Profile / route</b> tool: you place the two points by clicking, and the profile can follow a straight line or a real routed path. <b>Pick elevation on click</b>, above it, reads one point instead: its height, slope, aspect, sky view and sunlight.</p>
        <p>The blue wash is the <b>Plane Slicer</b>, flooding everything below 2 100 m — the same tool, independent of the two points.</p>
      </>
    ),
  },
  {
    key: "l2-sun-shadow", domId: "tour-sun-shadow-section", side: "left", align: "start",
    onEnter: (a) => {
      prepareOneTool(a, "sunShadowCalculator")
      // A shadow is only checkable against imagery that shows it, so the
      // aerial basemap goes on for this step - on a vector or hillshade
      // backdrop there is nothing to match the picked tip against.
      a.setCamera(MONTPARNASSE)
      // Imagery ONLY. A hillshade over a 30 m DEM in central Paris is a flat
      // grey wash that just dims the one thing this step is about - the
      // building's real shadow in the aerial capture. Every other viz mode is
      // already off via prepareTerrainTools; hillshade is the one it leaves on.
      a.setState({ showRasterBasemap: true, rasterBasemapOpacity: 1,
        basemapSource: "esri", basemapSourceA: "esri", showHillshade: false })
      a.setSunShadowActive(true)
      a.setSunShadowMode("reverse")
      a.setSunShadowHeight(210)  // Tour Montparnasse, roof height
      // Placed a beat LATE, on purpose. The two picks and the white edge drawn
      // between them are the whole demonstration, and dropping them onto a map
      // that is still fetching z16 imagery put them over blank tiles - by the
      // time the aerial arrived the eye had already moved on, and the line
      // between base and tip was never seen against the shadow it traces.
      // deferForStep drops the placement entirely if the step is left first.
      a.deferForStep("l2-sun-shadow", 1200, () => {
        // Read off the Esri World Imagery capture itself: the tower's base and
        // the tip of the shadow it casts in that frame. ~227 m long on a 210 m
        // tower, bearing ~344 deg, which solves to a sun around 43 deg altitude
        // in the SSE - a near-midday capture, roughly equinox.
        a.setSunShadowPicks({
          base: { lng: 2.321549, lat: 48.842027, elevation: null },
          tip: { lng: 2.320672, lat: 48.843986, elevation: null },
        })
      })
    },
    title: "Sun and Shadow Calculator",
    description: (
      <>
        <p className="pb-2">The rest of the app points the light and shows you the shadow. This runs it <b>backwards</b>.</p>
        <p className="pb-2">Placed on the aerial imagery: the base of the <b>Tour Montparnasse</b>, the tip of the shadow it casts in that very frame, and its 210 m height. The solver turns those three numbers into a date and a time — the bearing gives the azimuth, the height-to-length ratio gives the sun&rsquo;s elevation.</p>
        <p>The answer is written into the same light every other mode reads, so hillshade and cast shadows snap to it.</p>
      </>
    ),
  },
  {
    key: "l2-animation", domId: "tour-animation-section", side: "left", align: "start",
    onEnter: (a) => {
      prepareOneTool(a, "animation")
      // Parked on the Matterhorn, tilted, so "orbit this" is an obvious thing
      // to want rather than an abstraction.
      // Actually spin, rather than parking the camera and describing a spin.
      // animPlaying360 is ordinary state, so it is snapshotted with everything
      // else and stops when the tour closes.
      a.setCamera(MATTERHORN_ORBIT)
      a.setOrbit(true)
    },
    title: "Animation",
    description: (
      <>
        <p className="pb-2">It is orbiting the Matterhorn now — that is the <b>360°</b> button, one click, no keyframes needed.</p>
        <p className="pb-2">For anything else, set keyframe camera poses and interpolate between them, exportable as a rendered video at a chosen size and frame rate.</p>
        <p>Terrain mode only: historical mode has no continuous surface to fly over.</p>
      </>
    ),
  },
  TOOLS_DOCS_STEP,
]

// Bring-your-own-data and nDSM used to be two separate level-2 tours. They are
// one: both start in Add Terrain, the second is what you do with two of the
// sources the first loaded, and splitting them meant three steps of setup twice
// over. Run as one arc — load data, see where it exists, then difference it.
const BYOD_STEPS: TourStepDef[] = [
  {
    key: "l2-byod-add", domId: "tour-byod-terrain-row", side: "left", align: "center",
    onEnter: (a) => { prepareTerrainBase(a); a.setSectionOpen((prev) => ({ ...prev, terrainSource: true })) },
    title: "Your own elevation data",
    description: (
      <>
        <p className="pb-2"><b>Add Terrain</b> takes far more than a tile URL: a Cloud-Optimized GeoTIFF (remote or straight off your disk), a WMS or WCS that serves raw float elevation, an ArcGIS tiled service, Cesium quantized mesh, or a TileJSON.</p>
        <p>Anything not already in Web Mercator is routed through titiler automatically.</p>
      </>
    ),
  },
  {
    key: "l2-byod-library", domId: "tour-source-library", side: "left", align: "center",
    onEnter: prepareTerrainLibrary,
    title: "The Library, and catalogs",
    description: (
      <>
        <p className="pb-2">Dozens of national and global datasets, graded against the built-in Mapterhorn so you can see at a glance where one is genuinely finer.</p>
        <p>Below them sit <b>Catalogs</b>: searchable archives rather than single datasets. <b>Browse</b> opens the catalog search over your current view — that is where per-scene DEMs live, and you can save your own endpoint there too.</p>
      </>
    ),
  },
  {
    key: "l2-byod-coverage", domId: "tour-coverage-overlays", side: "left", align: "center",
    onEnter: prepareCoverageOverlays,
    title: "Where does it actually have data?",
    description: <p>Before loading anything, draw its footprint — pulled back to the whole earth here so every one is on screen at once. Mapterhorn&rsquo;s own coverage shows which national source it used where; the library footprints show what else is available there. The selection travels in the link.</p>,
  },
  {
    key: "l2-ndsm-add", domId: "tour-byod-terrain-row", side: "left", align: "center",
    onEnter: (a) => { prepareTerrainBase(a); a.setSectionOpen((prev) => ({ ...prev, terrainSource: true })) },
    title: "Subtracting one source from another",
    description: (
      <>
        <p className="pb-2">In <b>Add Terrain</b>, the <b>Difference of two sources</b> type subtracts two loaded terrain sources tile by tile.</p>
        <p>A surface model minus a terrain model gives a <b>normalised height model</b>: 0 is bare earth and 25 m is a 25 m tree, whatever the hill underneath. Two dates of the same place give change instead.</p>
      </>
    ),
  },
  {
    // Targets the nDSM group itself (tour-ndsm-group, the wrapper around the
    // heading and its derived rows in terrain-source-section.tsx) rather than
    // the whole terrain section — the group IS the lesson here, and
    // spotlighting the entire section buried it among a dozen plain sources.
    key: "l2-ndsm-list", domId: "tour-ndsm-group", side: "left", align: "center",
    onEnter: (a) => {
      prepareTerrainBase(a)
      a.setSectionOpen((prev) => ({ ...prev, terrainSource: true }))
      // Load the real thing rather than describe it: IGN Lidar HD DSM minus
      // DTM at 0.5 m, over Paris. Both operands come along automatically, and
      // all three are removed again on close.
      a.loadLibrarySource(IGN_NDSM_ID)
      a.setCamera(PARIS_NDSM)
      // The ramp is set HERE, not only on the next step, because that is where
      // the difference first renders — left on whatever range the previous
      // step had, a 0–40 m building-height signal reads as one flat colour.
      a.setState({
        showColorRelief: true, colorReliefOpacity: 1, hillshadeOpacity: 0.3,
        customHypsoMinMax: true, hypsoSymmetric: false,
        minElevation: 0, maxElevation: 40,
        hypsoSliderMinBound: -10, hypsoSliderMaxBound: 60,
      })
    },
    title: "nDSM and Comparison",
    description: (
      <>
        <p className="pb-2">Derived sources get their own group, below the datasets you loaded — <b>IGN Lidar HD DSM − DTM</b> at 0.5 m over central Paris is in it now, and both operands came with it.</p>
        <p>This is also where you make one: <b>Add Terrain → Difference of two sources</b> puts a new entry here, from any two sources already in the list above. Pick the group&rsquo;s own entry to render the difference instead of either input.</p>
      </>
    ),
  },
  {
    key: "l2-ndsm-ramp", domId: "tour-hypso-section", side: "left", align: "start",
    // Deliberately light: only the hypsometric switch plus opening its own
    // section. Re-running prepareTerrainBase here remounted half the panel
    // under the transition and the step never settled - it sat on the
    // previous step until the next click finished the tour outright.
    onEnter: (a) => {
      a.setState({
        showColorRelief: true, colorReliefOpacity: 1, hillshadeOpacity: 0.3,
        // 0-40 m over Paris: 0 is the street, and the ramp's top end lands
        // around a Haussmannian roofline, so the whole city reads as building
        // height rather than as the ground it stands on.
        customHypsoMinMax: true, hypsoSymmetric: false,
        minElevation: 0, maxElevation: 40,
        hypsoSliderMinBound: -10, hypsoSliderMaxBound: 60,
      })
      a.setSectionOpen((prev) => ({ ...prev, hypsometricTint: true }))
    },
    title: "Reading the result",
    description: (
      <>
        <p className="pb-2">A difference is elevation as far as everything else is concerned, so every mode works on it — the ramp is set to <b>0–40 m</b> here, which over Paris is a <b>building-height</b> map: 0 is the street, and the colour is how far the roof is above it.</p>
        <p>Over forest the same thing is canopy height. For change detection between two dates use the ramp&rsquo;s <b>Symmetric Range</b>, which centres zero so gain and loss read as opposite colours.</p>
      </>
    ),
  },
  BYOD_DOCS_STEP,
]

// The full union, for building/resolving target refs — every possible step's
// DOM id gets resolved on every transition regardless of which branch is
// actually active (cheap: just N getElementById calls), so switching
// branches (or going Back into one after picking the other) never hits an
// unresolved target.
const ALL_STEPS: TourStepDef[] = [...GENERAL_STEPS, BRANCH_STEP, ...TERRAIN_STEPS, ...HISTORICAL_STEPS, ...TOOLS_STEPS, ...BYOD_STEPS]

/** The level-2 tours. Unlike the level-1 branches these do NOT replay the
 *  general intro: they are entered by someone who has already finished one,
 *  either from the end of it or from the sidebar button, so starting over at
 *  "The Map Viewport" would be a tax rather than a help. Each is short and
 *  self-contained, and they are deliberately unordered with respect to each
 *  other - a menu, not a chain. */
export const LEVEL2_TOURS = [
  { key: "tools" as const, label: "The Tools", blurb: "Drawing, the elevation picker, the sun/shadow calculator and the animation path." },
  { key: "byod" as const, label: "BYOD — Bring Your Own Data, and nDSM", blurb: "Load a COG, a WMS elevation service or a catalog search as a terrain source — then difference two of them into an nDSM." },
]

function getStepsForBranch(branch: TourBranch): TourStepDef[] {
  if (branch === "terrain") return [...GENERAL_STEPS, BRANCH_STEP, ...TERRAIN_STEPS]
  if (branch === "historical") return [...GENERAL_STEPS, BRANCH_STEP, ...HISTORICAL_STEPS]
  if (branch === "tools") return TOOLS_STEPS
  // "ndsm" is kept as an alias rather than dropped: it is a public deep link
  // (?startTour=ndsm) and was the end-of-tour menu's own key, so old links and
  // stored progress keep working - they just land in the merged tour now.
  if (branch === "byod" || branch === "ndsm") return BYOD_STEPS
  return [...GENERAL_STEPS, BRANCH_STEP]
}

// Coachmark.Next's built-in last-step "finish" shortcut closes the popover's
// own internal presentation state directly, without going through
// Popover.Close's real close path — so it never reaches this component's
// controlled onOpenChange (confirmed in coachmark's source: CoachmarkNext's
// onClick is unconditionally context.next, and next() on the last step calls
// an internal finish()/close() that bypasses the Root's onOpenChange wiring
// entirely). Coachmark.Close (a thin Popover.Close wrapper) does go through
// that real path, so the last step renders Close instead of Next.
//
// Both branches also carry a `data-tour-nav` marker the ←/→ keyboard
// shortcut (see the keydown effect below) looks up directly, rather than
// re-deriving "what should Next do" itself.
function NextOrFinishButton({ className }: { className: string }) {
  const { isLastStep } = useCoachmark()
  if (isLastStep) {
    return <Coachmark.Close data-tour-nav="next" className={className}>Finish</Coachmark.Close>
  }
  return <Coachmark.Next data-tour-nav="next" className={className}>Next</Coachmark.Next>
}

// A mode-specific step's onEnter doesn't just toggle a boolean — it flips a
// `state.showX` flag that conditionally MOUNTS a whole options section (e.g.
// HillshadeOptionsSection returns null until showHillshade is true), routed
// through nuqs's own URL-driven setState, not a plain useState. That mount is
// necessary but not sufficient: Section's own Collapsible (opened via a
// SEPARATE jotai atom, sectionOpen[key], in the same onEnter) can still be
// collapsed at the exact instant the wrapping element first appears, if that
// atom's update settles on a different render pass than nuqs's. Base UI's
// Collapsible.Panel carries data-open/data-closed specifically so this is
// checkable — waiting for existence alone let Coachmark position/spotlight
// against a collapsed (header-only) rect that then grows a moment later,
// which is what a popup that "quickly pops then leaves" actually was: sized
// and placed correctly for a rect that was about to change size out from
// under it.
function isTargetReady(domId: string): boolean {
  const el = document.getElementById(domId)
  if (!el) return false
  const stillCollapsed = el.querySelector('[data-slot="collapsible-content"][data-closed]')
  return !stillCollapsed
}

// A fixed rAF-frame-count wait (tried first) wasn't reliably long enough for
// either the mount or the collapsible-expand above, and still wasn't at 30
// frames for some steps. A MutationObserver sidesteps the guessing entirely:
// it's a real notification the instant something changes anywhere under
// <body> — both childList (the element mounting) and attributes
// (data-open/data-closed swapping on an already-mounted one) — with no
// dependency on animation-frame cadence, which also makes it immune to the
// frame-rate throttling a backgrounded/busy tab can suffer from. The timeout
// is just a backstop in case the target genuinely never becomes ready (a bad
// domId, or a section that can't actually open), not the normal path.
function waitForTarget(domId: string, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    if (isTargetReady(domId)) { resolve(); return }
    const done = () => {
      observer.disconnect()
      clearTimeout(timeout)
      resolve()
    }
    const observer = new MutationObserver(() => {
      if (isTargetReady(domId)) done()
    })
    observer.observe(document.body, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ["data-open", "data-closed"],
    })
    const timeout = setTimeout(done, timeoutMs)
  })
}

// Existence + open-state (waitForTarget above) still doesn't guarantee the
// target's actual on-screen RECT has settled — mounting/collapsing a
// completely different section a moment earlier in this same onEnter (e.g.
// switching from Hillshade's section to Hypso's) reflows every sibling below
// it in the scrollable sidebar, which can still be resizing/repositioning
// for a frame or two after the element we care about first satisfies
// isTargetReady. Coachmark measures once, when this promise resolves — if
// that measurement lands mid-reflow, the spotlight/popup are positioned
// against a rect that's about to move, which is exactly what a step whose
// popup "quickly pops then leaves" looks like from the outside. Polling the
// bounding rect across consecutive frames until two in a row agree confirms
// layout has actually stopped moving before committing to it.
// NOTE: verified live that rAF itself can be fully suspended (not just
// slow) whenever the tab loses OS-level window focus — confirmed by a bare
// requestAnimationFrame loop never firing a single callback across 15+
// real seconds in that state, while a plain setTimeout in the same page
// fired right on schedule. The frame-count cap below is USELESS as a
// safety net against that: if rAF never calls back even once, `check` never
// runs again after the first call, and this promise would hang forever —
// exactly the kind of hang that would make the WHOLE tour freeze (not just
// one step) the moment a real user's tab loses focus mid-tour, which is a
// far worse failure mode than the bug this function exists to fix. The
// setTimeout-based `timeoutMs` backstop is what actually guarantees this
// resolves regardless of rAF's state; the frame polling is just how it
// resolves EARLY when rAF is actually running normally.
function waitForStableRect(domId: string, timeoutMs = 1500): Promise<void> {
  return new Promise((resolve) => {
    let lastRect: DOMRect | null = null
    let settled = false
    function sameRect(a: DOMRect, b: DOMRect) {
      return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height
    }
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve()
    }
    const timeout = setTimeout(finish, timeoutMs)
    function check() {
      if (settled) return
      const el = document.getElementById(domId)
      const rect = el?.getBoundingClientRect() ?? null
      if (rect && lastRect && sameRect(rect, lastRect)) { finish(); return }
      lastRect = rect
      requestAnimationFrame(check)
    }
    check()
  })
}

// Coachmark's own built-in scroll-into-view (triggered internally off the
// `stepIndex` prop, via the native Element.scrollIntoView + a scroll/scrollend
// listener race) turns out to be unreliable for a target buried deep in the
// sidebar's own scroll container: confirmed live that for a target requiring
// a large scroll distance (e.g. Hypsometric/Terrain Analysis/Relief
// Visualization — each progressively further down the Options list than
// Hillshade above them), its internal wait can resolve before the actual
// scroll has gone far enough, leaving the popup positioned against a target
// rect that's still (partly) below the fold — visually indistinguishable
// from "no popup at all", just the dimmed backdrop. This function, awaited
// before a step is ever committed (see goToIndex/chooseBranch), sidesteps
// that race entirely — by the time Coachmark's own attempt runs, the target
// is already in view, so its internal path finds nothing left to do.
// NOTE: tried disabling Coachmark's own scrollIntoView globally (since this
// function makes it redundant) — confirmed live that broke something ELSE:
// its own scroll phase also does some internal re-measurement step this
// codebase doesn't fully understand, and skipping that phase entirely could
// leave a LATER step positioned against a stale/wrong-sized anchor rect even
// once this function's own scroll had already landed correctly. Left at
// Coachmark's own default (true) for that reason — only steps whose
// `scrollTargetId` redirects the scroll elsewhere disable it per-step (see
// `scrollIntoView` on TourStepDef), since leaving Coachmark's own attempt
// aimed at the step's own domId in THOSE cases would fight this one over the
// final scroll position.
// `block: "center"` DEFAULT — deliberately matches Coachmark's own internal
// default (`defaultScrollIntoViewOptions` in its source, hardcoded, not
// derived from a step's side/align). This isn't just tidiness: since
// Coachmark's own scroll-check still runs (see Root's own scrollIntoView
// comment below) and independently re-computes a target position on every
// step, using a DIFFERENT block value than it does made that redundant check
// land on a genuinely different resting spot — a real second jump, not a
// negligible correction (confirmed live: this codebase used to default to
// "start", which is why that jump was so visible). Matching its default
// means its redundant check always agrees with where we already put the
// target, so it's truly a no-op.
// Per-step `scrollBlock: "start"` (Raster Basemap/Terrain Sources, below) is
// the deliberate exception — those targets grow arbitrarily tall once BYOD
// custom sources pile up, and centering a very tall element pushes its own
// title off the top of the viewport even though plenty of it is technically
// "in view" further down. Those two steps also set `scrollIntoView: false`
// (disabling Coachmark's own check for THEM specifically) — same reasoning
// as byod-terrain's existing redirect below, since leaving Coachmark's own
// "center" attempt enabled there would reintroduce exactly the race this
// default alignment is meant to avoid everywhere else.
// `behavior: "smooth"` when the tab has focus — matches Coachmark's own
// internal default (also "smooth"), so a visitor doesn't lose visual context
// on a long scroll like Raster Basemap/BYOD/Tools. Two earlier attempts at
// this were reverted, but both actually failed for the BLOCK MISMATCH above
// (our "start" vs Coachmark's hardcoded "center"), not the animation itself:
// our own scrollTargetIntoView → waitForStableRect → setStepIndex chain
// completes BEFORE setStepIndex ever commits, but Coachmark's own internal
// scroll-check only runs AFTER that commit — so it always fires second, and
// with mismatched block values it was re-computing a genuinely DIFFERENT
// resting position, producing a real second jump. Now that both target the
// same "center" alignment, that redundant check converges on the position
// this scroll is already animating toward, instead of fighting it.
// Falls back to "instant" when unfocused: confirmed live a smooth scroll can
// fully stall in a backgrounded tab (same rAF/compositor suspension
// documented elsewhere in this file), and unlike a merely-slow scroll, a
// STALLED one never lets waitForStableRect's timeout catch up to the right
// position — the popup would render against a target that never actually
// finished moving.
function scrollTargetIntoView(domId: string, block: ScrollLogicalPosition = "center") {
  const behavior: ScrollBehavior = document.hasFocus() ? "smooth" : "instant"
  document.getElementById(domId)?.scrollIntoView({ behavior, block })
}

interface ProductTourProps {
  state: AppState
  setState: SetAppState
  switchAppMode: (mode: AppMode) => void
  mapRef: React.RefObject<MapRef | null>
}

export function ProductTour({ state, setState, switchAppMode, mapRef }: ProductTourProps) {
  const [hasSeenTour, setHasSeenTour] = useAtom(hasSeenTourAtom)
  // Completion, per branch. Level-2 tours unlock once EITHER level-1 branch is
  // done: terrain and historical are alternatives, so requiring both would make
  // a terrain-only visitor sit through the historical tour to reach the tools.
  const [tourProgress, setTourProgress] = useAtom(tourProgressAtom)
  const level1Done = !!(tourProgress.terrain || tourProgress.historical)
  const [isTourRequested, setIsTourRequested] = useAtom(isTourOpenAtom)
  const [isSidebarOpen, setIsSidebarOpen] = useAtom(isSidebarOpenAtom)
  const [sectionOpen, setSectionOpen] = useAtom(sectionOpenAtom)
  const [macroGroupOpen, setMacroGroupOpen] = useAtom(macroGroupOpenAtom)
  const [hillshadeXYPadOpen, setHillshadeXYPadOpen] = useAtom(isHillshadeXYPadOpenAtom)
  const [taAdvanced, setTaAdvanced] = useAtom(terrainAnalysisAdvancedAtom)
  const [rvAdvanced, setRvAdvanced] = useAtom(reliefVisualizationAdvancedAtom)
  const [colorizeMapBorders, setColorizeMapBorders] = useAtom(colorizeMapBordersAtom)
  const [comparisonMixAdvancedOpen, setComparisonMixAdvancedOpen] = useAtom(isComparisonMixAdvancedOpenAtom)
  const setTerrainLibraryOpen = useSetAtom(terrainLibraryOpenAtom)
  const setDataLayersOpen = useSetAtom(dataLayersModalOpenAtom)
  const [coverageOverlays, setCoverageOverlays] = useAtom(coverageOverlaysAtom)
  const setElevationPickerActive = useSetAtom(elevationPickerActiveAtom)
  const setElevationPickerMode = useSetAtom(elevationPickerModeAtom)
  const setElevationPickerPoints = useSetAtom(elevationPickerPointsAtom)
  const setSunShadowActive = useSetAtom(sunShadowActiveAtom)
  const setSunShadowMode = useSetAtom(sunShadowModeAtom)
  const setSunShadowPicks = useSetAtom(sunShadowPicksAtom)
  const setSunShadowHeight = useSetAtom(sunShadowHeightAtom)
  const setOrbit = useSetAtom(orbitRequestAtom)
  const setHypsoAutoRangeRequest = useSetAtom(hypsoAutoRangeRequestAtom)
  const [, setCustomTerrainSources] = useAtom(customTerrainSourcesAtom)

  // Ids this run ADDED to the visitor's terrain sources, so close can remove
  // exactly those and leave anything they already had alone.
  const borrowedSourceIdsRef = useRef<string[]>([])
  const loadLibrarySource = useCallback((id: string) => {
    const samples = customSources.SAMPLE_TERRAIN_SOURCES as CustomTerrainSource[]
    const wanted = samples.find((s) => s.id === id)
    if (!wanted) return
    // A difference source is nothing without its two operands, exactly as the
    // Library's own add does.
    const needed = [wanted.diffMinuendId, wanted.diffSubtrahendId, id]
      .filter((k): k is string => !!k)
      .map((k) => samples.find((s) => s.id === k))
      .filter((s): s is CustomTerrainSource => !!s)
    setCustomTerrainSources((prev) => {
      const have = new Set(prev.map((s) => s.id))
      const missing = needed.filter((s) => !have.has(s.id))
      borrowedSourceIdsRef.current = [
        ...new Set([...borrowedSourceIdsRef.current, ...missing.map((s) => s.id)]),
      ]
      return missing.length ? [...prev, ...missing] : prev
    })
    setState({ sourceA: id })
  }, [setCustomTerrainSources, setState])

  // Camera. setState writes the URL; the map only ever READ those fields once,
  // as <Map initialViewState>. So a demo that says "we are at the Matterhorn"
  // has to command the map itself, and the URL is kept in step alongside so the
  // snapshot/restore and the shareable link still agree with what is on screen.
  // jumpTo, not flyTo: a step's popup is positioned against a settled layout,
  // and a multi-second animated fly would have the coachmark describing a view
  // the visitor cannot see yet.
  // Which step onEnter last ran for. Set BEFORE onEnter (not from stepIndex,
  // which only commits after the settle) so a deferred callback scheduled
  // inside that onEnter can check it. Cleared on close.
  const currentStepKeyRef = useRef<string | undefined>(undefined)
  const deferForStep = useCallback((stepKey: string, ms: number, fn: () => void) => {
    setTimeout(() => {
      if (currentStepKeyRef.current !== stepKey) return
      fn()
    }, ms)
  }, [])

  const cameraMovedRef = useRef(false)
  const setCamera = useCallback((c: { lat: number; lng: number; zoom: number; pitch?: number; bearing?: number }) => {
    cameraMovedRef.current = true
    const pitch = c.pitch ?? 0
    const map = mapRef.current?.getMap()
    // A tilted demo is a 3D demo. 2D is a strict nadir view enforced by
    // `maxPitch={0}` on the <Map> element, so jumpTo({pitch: 45}) is silently
    // clamped to 0 for a visitor who happened to be in 2D - which is exactly
    // what "you did not tilt the camera" was. viewMode is in TOUR_STATE_KEYS,
    // so 2D comes back on close.
    //
    // setMaxPitch as well as the state write: maxPitch is a React prop and
    // only reaches the map on the next render, whereas jumpTo runs on this
    // tick. Setting it imperatively first is what makes the pitch actually
    // stick rather than being clamped one last time on the way in.
    if (pitch > 0) {
      setState({ viewMode: "3d" })
      map?.setMaxPitch(clampMaxPitch(getDefaultStore().get(maxPitchAtom)))
    }
    setState({ lat: c.lat, lng: c.lng, zoom: c.zoom, pitch, bearing: c.bearing ?? 0 })
    map?.jumpTo({ center: [c.lng, c.lat], zoom: c.zoom, pitch, bearing: c.bearing ?? 0 })
  }, [setState, mapRef])

  // A fixed zoom is not enough when the subject is a pair of points: with 3D
  // terrain and pitch, maplibre recalculates zoom/centre as the ground rises
  // under the camera (measured: a jumpTo at z12.8 settling at z13.44, which
  // pushed one of the two picks 342 px off the left edge). fitBounds re-derives
  // the zoom from the points themselves, so they are on screen whatever the
  // terrain does afterwards.
  const fitCameraTo = useCallback((points: { lng: number; lat: number }[], opts?: { pitch?: number; bearing?: number; padding?: number }) => {
    if (points.length === 0) return
    cameraMovedRef.current = true
    const lngs = points.map((p) => p.lng)
    const lats = points.map((p) => p.lat)
    const map = mapRef.current?.getMap()
    if (!map) return
    if ((opts?.pitch ?? 0) > 0) { setState({ viewMode: "3d" }); map.setMaxPitch(clampMaxPitch(getDefaultStore().get(maxPitchAtom))) }
    map.fitBounds(
      [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
      { padding: opts?.padding ?? 140, pitch: opts?.pitch ?? 0, bearing: opts?.bearing ?? 0, duration: 0 },
    )
  }, [mapRef, setState])

  const [open, setOpen] = useState(false)
  const [stepIndex, setStepIndex] = useState(0)
  // True for the whole onEnter→scroll→settle window goToIndex/chooseBranch
  // run through below. Coachmark has its own "concealed" state that does
  // exactly this (backdrop cutout disappears) during ITS OWN scroll phase —
  // but it's read-only via useCoachmark(), and relying on it instead of our
  // own scroll would mean going back to the ORIGINAL bug this whole tour fix
  // started from (its internal scroll can resolve before actually
  // finishing). Drives Coachmark.Backdrop's own `style` prop instead (below)
  // to force its existing cutout away during our transition — no separate
  // overlay needed, since Backdrop's own clipPath already falls back to
  // whatever we pass it whenever Coachmark's own "concealed" is false.
  const [isTransitioning, setIsTransitioning] = useState(false)
  // null until the branch-choice step is answered — see chooseBranch/BRANCH_STEP.
  const [branch, setBranch] = useState<TourBranch>(null)
  const activeSteps = useMemo(() => getStepsForBranch(branch), [branch])

  // Live viewport size — drives both the MAP_ANCHOR_ID steps' spotlight size
  // (mapSpotlightPadding, below) and a narrow-viewport override of every
  // side="left"/"right" step's placement (isNarrowViewport): on a narrow
  // portrait phone the sidebar panel spans nearly the full screen width, so
  // "position the popup to the left of the target" has nowhere on-screen to
  // put it — it ends up mostly off-screen. Falling back to side="bottom"
  // there keeps the popup fully visible regardless of how wide its target is.
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1280,
    height: typeof window !== "undefined" ? window.innerHeight : 800,
  }))
  useEffect(() => {
    const update = () => setViewportSize({ width: window.innerWidth, height: window.innerHeight })
    update()
    window.addEventListener("resize", update)
    return () => window.removeEventListener("resize", update)
  }, [])
  // Half the LARGER viewport dimension (plus a small buffer): expanding a
  // spotlight by this much in every direction from a centered point always
  // covers the full screen on any aspect ratio, portrait or landscape, rather
  // than a fixed padding tuned for one desktop size that leaves bands
  // uncovered on a tall/narrow phone.
  const mapSpotlightPadding = Math.max(viewportSize.width, viewportSize.height) / 2 + 40
  const isNarrowViewport = viewportSize.width < 640

  // Always-latest snapshot of everything a step's onEnter/restore might read
  // or call — updated every render (a plain assignment, not an effect) so
  // the async goToIndex/close handlers below never close over stale props or
  // atom values, without needing a sprawling useCallback dependency array.
  const actionsRef = useRef<TourActions | null>(null)
  actionsRef.current = {
    state, setState, switchAppMode,
    sectionOpen, setSectionOpen, macroGroupOpen, setMacroGroupOpen,
    isSidebarOpen, setIsSidebarOpen,
    hillshadeXYPadOpen, setHillshadeXYPadOpen,
    taAdvanced, setTaAdvanced, rvAdvanced, setRvAdvanced,
    colorizeMapBorders, setColorizeMapBorders,
    comparisonMixAdvancedOpen, setComparisonMixAdvancedOpen,
    setTerrainLibraryOpen, setDataLayersOpen, coverageOverlays, setCoverageOverlays,
    setElevationPickerActive, setElevationPickerMode, setElevationPickerPoints,
    setSunShadowActive, setSunShadowMode, setSunShadowPicks, setSunShadowHeight, setOrbit,
    setCamera, fitCameraTo, requestHypsoAutoRange: () => setHypsoAutoRangeRequest((n) => n + 1),
    deferForStep,
    loadLibrarySource,
  }

  // One stable ref-shaped object per step (across every branch — see
  // ALL_STEPS), populated by resolveAllRefs below right before Coachmark is
  // allowed to render/reposition against it — a plain mutable `{ current }`
  // object (not a real useRef, since building N real refs would need N hook
  // calls) structurally satisfies Coachmark's RefObject<HTMLElement | null>
  // target.
  const targets = useMemo(() => {
    const map: Record<string, { current: HTMLElement | null }> = {}
    for (const step of ALL_STEPS) map[step.key] = { current: null }
    return map
  }, [])

  const resolveAllRefs = useCallback(() => {
    for (const step of ALL_STEPS) {
      targets[step.key].current = document.getElementById(step.domId)
    }
  }, [targets])

  // Snapshot taken once, at the very start of a tour run — restored verbatim
  // on close so a user who takes the tour lands back exactly where they
  // started (sidebar/section/macro-group open state, every forced-on
  // visualization mode, and whichever app mode they were actually in) —
  // regardless of which branch they ended up exploring.
  const snapshotRef = useRef<null | {
    isSidebarOpen: boolean
    sectionOpen: SectionOpen
    macroGroupOpen: MacroGroupOpen
    hillshadeXYPadOpen: boolean
    taAdvanced: boolean
    rvAdvanced: boolean
    colorizeMapBorders: boolean
    comparisonMixAdvancedOpen: boolean
    coverageOverlays: string[]
    stateFields: Record<string, unknown>
  }>(null)

  // Guards goToIndex/chooseBranch's async prepare chain against overlapping
  // calls — e.g. Next clicked again before the previous transition's own
  // wait finished, or Coachmark's own internal transition (which runs BEFORE
  // ever calling onStepChange, i.e. before goToIndex even starts) takes long
  // enough that a second call starts in the meantime. Confirmed live: without
  // this, a slower stale chain resolving AFTER a newer one already committed
  // could call setStepIndex with ITS OWN (now stale) index, silently
  // reverting the visible step while the app state a differently-ordered
  // onEnter left behind stays put — stepper and panel state visibly
  // disagreeing on which step is "current". Each call stamps its own
  // generation; only the chain whose generation is still current when its
  // wait resolves is allowed to actually commit.
  const transitionGenerationRef = useRef(0)

  /** Hands back everything the step we are LEAVING borrowed — the Library
   *  modal, the coverage footprints, both tools' picks, the flood plane, the
   *  orbit. Anything a step put on the map is a loan for that one step; left
   *  behind it reads as state the visitor set themselves, and it travels in
   *  the link.
   *
   *  Takes the step being entered, so a step keeps its own loans. Called from
   *  goToIndex AND chooseBranch — chooseBranch had no teardown at all, so
   *  jumping into a level-2 tour (from the end-of-tour menu, the sidebar, or a
   *  ?startTour= link) while a previous run had left the picker armed carried
   *  those picks straight into it. */
  const returnStepLoans = useCallback((enteringKey: string | undefined) => {
    if (enteringKey !== "terrain-library") setTerrainLibraryOpen(false)
    if (enteringKey !== "data-layers") setDataLayersOpen(false)
    if (enteringKey !== "coverage-overlays" && enteringKey !== "l2-byod-coverage") setCoverageOverlays([])
    if (enteringKey !== "l2-elevation-picker") {
      setElevationPickerActive(false); setElevationPickerPoints([])
      setState({ showPlaneSlicer: false })
    }
    if (enteringKey !== "l2-sun-shadow") { setSunShadowActive(false); setSunShadowPicks({ base: null, tip: null }) }
    if (enteringKey !== "l2-animation") setOrbit(false)
    // The hypsometric auto-range POLLS for decoded tiles (up to ~6 s), so a
    // request made on the coverage step could still be in flight two steps
    // later and rewrite the ramp under whatever is on screen then - observed
    // live: a whole-world -426..2553 m range landing on the Paris nDSM step.
    // Zero is the cancel: the effect early-returns on a falsy nonce, so its
    // cleanup aborts the pending poll.
    if (enteringKey !== "coverage-overlays" && enteringKey !== "l2-byod-coverage") setHypsoAutoRangeRequest(0)
  }, [setTerrainLibraryOpen, setDataLayersOpen, setCoverageOverlays, setElevationPickerActive, setElevationPickerPoints, setState, setSunShadowActive, setSunShadowPicks, setOrbit, setHypsoAutoRangeRequest])

  // Moves to `newIndex` within the CURRENT branch's step list: runs that
  // step's own onEnter (forcing whatever sidebar/section/mode state its
  // target needs to exist), waits for that to actually land in the DOM,
  // re-resolves every step's target fresh, then commits the index (and, the
  // very first time, opens the tour) so Coachmark only ever positions
  // against an already-settled DOM.
  const goToIndex = useCallback((newIndex: number) => {
    const step = activeSteps[newIndex]
    if (!step) return
    const generation = ++transitionGenerationRef.current
    setIsTransitioning(true)
    currentStepKeyRef.current = step.key
    returnStepLoans(step.key)
    step.onEnter?.(actionsRef.current!)
    void waitForTarget(step.domId).then(() => {
      scrollTargetIntoView(step.scrollTargetId ?? step.domId, step.scrollBlock)
    }).then(() => waitForStableRect(step.domId)).then(() => {
      if (transitionGenerationRef.current !== generation) return
      resolveAllRefs()
      setStepIndex(newIndex)
      setOpen(true)
      setIsTransitioning(false)
    })
  }, [activeSteps, resolveAllRefs, returnStepLoans])

  // The branch-choice step's two buttons — unlike goToIndex, this can't rely
  // on `activeSteps` (still the pre-choice list until React re-renders with
  // the new `branch` state), so it computes the post-choice list directly.
  // chooseBranch is defined below this effect; a ref keeps the deep-link
  // handler from depending on declaration order.
  const startLevel2Ref = useRef<((k: Exclude<TourBranch, null>) => void) | null>(null)

  // `atIndex` overrides where in that branch to land. Only "last" is used
  // today (the intro's shortcut straight to Dive Deeper in the Docs, for a
  // visitor who wants the reference rather than the tour), but the mechanism
  // is the same one the branch buttons use, so it inherits the whole
  // onEnter/settle/generation discipline rather than being a second path.
  const chooseBranch = useCallback((next: Exclude<TourBranch, null>, atIndex?: number | "last") => {
    const steps = getStepsForBranch(next)
    // A level-2 tour is its own whole list and starts at 0; the level-1
    // branches continue after the shared intro and the fork.
    const defaultIndex = (next === "terrain" || next === "historical") ? GENERAL_STEPS.length + 1 : 0
    const targetIndex = atIndex === "last" ? steps.length - 1 : atIndex ?? defaultIndex
    const step = steps[targetIndex]
    const generation = ++transitionGenerationRef.current
    setIsTransitioning(true)
    setBranch(next)
    currentStepKeyRef.current = step?.key
    returnStepLoans(step?.key)
    step?.onEnter?.(actionsRef.current!)
    void waitForTarget(step?.domId ?? "").then(() => {
      if (step) scrollTargetIntoView(step.scrollTargetId ?? step.domId, step.scrollBlock)
    }).then(() => waitForStableRect(step?.domId ?? "")).then(() => {
      if (transitionGenerationRef.current !== generation) return
      resolveAllRefs()
      setStepIndex(targetIndex)
      // Harmless when the tour is already up (the branch-choice case), and
      // required when a level-2 tour is entered cold from ?startTour=<key>.
      setOpen(true)
      setIsTransitioning(false)
    })
  }, [resolveAllRefs, returnStepLoans])

  /** Capture the visitor's own configuration, once, before any step touches
   *  it. Both start() and a direct level-2 entry need this. */
  const ensureSnapshot = useCallback(() => {
    if (snapshotRef.current) return
    const a = actionsRef.current!
    snapshotRef.current = {
      isSidebarOpen: a.isSidebarOpen,
      sectionOpen: a.sectionOpen,
      macroGroupOpen: a.macroGroupOpen,
      hillshadeXYPadOpen: a.hillshadeXYPadOpen,
      taAdvanced: a.taAdvanced,
      rvAdvanced: a.rvAdvanced,
      colorizeMapBorders: a.colorizeMapBorders,
      comparisonMixAdvancedOpen: a.comparisonMixAdvancedOpen,
      coverageOverlays: a.coverageOverlays,
      stateFields: Object.fromEntries(TOUR_STATE_KEYS.map((k) => [k, a.state[k]])),
    }
  }, [])

  const start = useCallback(() => {
    if (snapshotRef.current) return
    ensureSnapshot()
    track("app-tour", { action: "start" })
    setBranch(null)
    goToIndex(0)
  }, [goToIndex, ensureSnapshot])

  startLevel2Ref.current = (k) => {
    ensureSnapshot()
    track("app-tour", { action: "start", branch: k })
    chooseBranch(k)
  }

  const handleStepChange = useCallback((newIndex: number) => {
    goToIndex(newIndex)
  }, [goToIndex])

  const closeAndRestore = useCallback(() => {
    // Finish and abandon both land here (the last step's Finish button is a
    // Coachmark.Close) — step vs steps tells them apart on the dashboard.
    track("app-tour", { action: "close", step: stepIndex + 1, steps: activeSteps.length, branch: branch ?? "none" })
    // Reaching the last step counts as finishing that branch; abandoning in the
    // middle does not, so a level-2 tour is not unlocked by skipping level 1.
    if (branch && stepIndex === activeSteps.length - 1) setTourProgress((prev) => ({ ...prev, [branch]: true }))
    setOpen(false)
    const snap = snapshotRef.current
    const a = actionsRef.current!
    if (snap) {
      a.setState(snap.stateFields)
      // ...and put the MAP back, not just the URL. Same asymmetry as setCamera:
      // restoring lat/lng/zoom into state leaves the camera parked on whatever
      // the last demo flew to. Only when a step actually moved it - otherwise
      // a tour that never touched the camera would still yank it to the
      // snapshot, undoing any panning the visitor did during the tour.
      const cam = snap.stateFields as Record<string, number>
      if (cameraMovedRef.current && typeof cam.lat === "number" && typeof cam.lng === "number") {
        mapRef.current?.getMap()?.jumpTo({
          center: [cam.lng, cam.lat], zoom: cam.zoom, pitch: cam.pitch ?? 0, bearing: cam.bearing ?? 0,
        })
      }
      cameraMovedRef.current = false
      a.setSectionOpen(() => snap.sectionOpen)
      a.setMacroGroupOpen(() => snap.macroGroupOpen)
      a.setIsSidebarOpen(snap.isSidebarOpen)
      a.setHillshadeXYPadOpen(snap.hillshadeXYPadOpen)
      a.setTaAdvanced(snap.taAdvanced)
      a.setRvAdvanced(snap.rvAdvanced)
      a.setColorizeMapBorders(snap.colorizeMapBorders)
      a.setComparisonMixAdvancedOpen(snap.comparisonMixAdvancedOpen)
      a.setCoverageOverlays(snap.coverageOverlays)
      a.setElevationPickerActive(false); a.setElevationPickerPoints([])
      a.setSunShadowActive(false); a.setSunShadowPicks({ base: null, tip: null })
      a.setOrbit(false)
      snapshotRef.current = null
    }
    // Give back any Library sources the nDSM demo loaded — but only the ones
    // this run actually added, so a source the visitor already had (or added
    // themselves mid-tour) survives.
    if (borrowedSourceIdsRef.current.length) {
      const borrowed = new Set(borrowedSourceIdsRef.current)
      setCustomTerrainSources((prev) => prev.filter((s) => !borrowed.has(s.id)))
      borrowedSourceIdsRef.current = []
    }
    currentStepKeyRef.current = undefined
    setStepIndex(0)
    setBranch(null)
    setIsTourRequested(false)
    setHasSeenTour(true)
  }, [setIsTourRequested, setHasSeenTour, setTourProgress, stepIndex, activeSteps.length, branch, mapRef, setCustomTerrainSources])

  // Coachmark's spotlight cutout lets clicks reach the actual live control
  // underneath it (that's the whole point of a spotlight) — but that control
  // is a real, unrelated part of the app's own DOM, not part of the popover
  // itself, so Base UI's dismiss-on-outside-press logic can't tell it apart
  // from clicking anywhere else and closes the tour. A press that lands
  // inside the CURRENT step's own target element, or inside some OTHER
  // portaled popup content it opened (a Select/Combobox/color-picker
  // dropdown renders to document.body, a sibling of the target, not a
  // descendant of it, hence the separate check), is treated as "interacting
  // with the lesson", not "leaving it".
  //
  // NOTE: this is a best-effort mitigation, not a full fix. Coachmark's own
  // internal `presentedOpen` state is already set false, synchronously,
  // before this callback ever runs (confirmed in its source) — even when we
  // return here without closing, Coachmark's own layout effect has to notice
  // the resulting resolvedOpen/presentedOpen mismatch and re-run its full
  // "preparing-open" sequence to bring the popup back, which can still be
  // visible as a brief interruption rather than a perfectly seamless
  // no-op. A guaranteed fix would mean patching coachmark's own dismiss
  // wiring, not something achievable through its public props.
  //
  // Plain DOM containment (checked directly below) covers checkboxes/sliders
  // reliably, but not every interaction: a native <button>'s own click can
  // still register as "outside" in some cases, and picking a Select item
  // definitely does (the listbox closes and, depending on timing, floating-ui
  // may evaluate the outside-press check against state that no longer shows
  // it as live-target-contained). lastLiveInteractionAtRef (kept warm by the
  // pointerdown listener effect just below) is a time-windowed backstop for
  // exactly those cases — "a press inside our own territory JUST happened"
  // is treated as still part of that same interaction for a short while
  // after, even if this particular dismiss-triggering event's own target
  // can't be pinned down as contained.
  const lastLiveInteractionAtRef = useRef(0)
  const isWithinLiveTerritory = useCallback((target: EventTarget | null) => {
    const currentStep = activeSteps[stepIndex]
    const liveTarget = currentStep ? targets[currentStep.key]?.current : null
    const withinLiveTarget = target instanceof Node && liveTarget?.contains(target)
    const withinPortaledControl = target instanceof Element && target.closest(PORTAL_CONTENT_SELECTOR)
    return Boolean(withinLiveTarget || withinPortaledControl)
  }, [activeSteps, stepIndex, targets])

  // Passive observer only — never prevents/stops anything, so it can't
  // interfere with the click actually reaching the control it's on (unlike
  // trying to intercept the SAME event to cancel Coachmark's own dismiss,
  // which would also have to block React's own delegated handling of it).
  // Listens on several event types since it's not certain which one actually
  // precedes a given control's own dismiss-triggering behavior — pointerdown
  // covers the common press-and-release case, focusin also catches a
  // keyboard-activated (Enter/Space) button that never fires a pointer event
  // at all.
  useEffect(() => {
    if (!open) return
    const markInteraction = (e: Event) => {
      if (isWithinLiveTerritory(e.target)) lastLiveInteractionAtRef.current = Date.now()
    }
    const events = ["pointerdown", "focusin", "click"] as const
    events.forEach((type) => document.addEventListener(type, markInteraction, true))
    return () => events.forEach((type) => document.removeEventListener(type, markInteraction, true))
  }, [open, isWithinLiveTerritory])

  const handleOpenChange = useCallback((nextOpen: boolean, eventDetails?: { reason?: string; event?: Event }) => {
    if (nextOpen) return // this component only ever opens via start()
    if (eventDetails?.reason === "outside-press") {
      const recentLiveInteraction = Date.now() - lastLiveInteractionAtRef.current < 1500
      if (isWithinLiveTerritory(eventDetails.event?.target ?? null) || recentLiveInteraction) return
    }
    closeAndRestore()
  }, [isWithinLiveTerritory, closeAndRestore])

  // External "please open" signal — the sidebar header button and Settings
  // dialog's "Take the Tour" entry both just flip isTourOpenAtom; this is
  // the one place that actually starts the (possibly async) prepare sequence.
  useEffect(() => {
    if (isTourRequested && !open && !snapshotRef.current) start()
  }, [isTourRequested, open, start])

  // Auto-start once, ever, on first visit — hasSeenTour flips true right away
  // (not just on finish) so a visitor who reloads mid-tour isn't re-prompted.
  // The delay lets the app's own URL-restored state/map settle first.
  //
  // Depends on `hasSeenTour` itself (not an empty array) deliberately:
  // atomWithStorage can render its default value on the very first tick
  // before syncing in the real persisted value from localStorage. An empty
  // dependency array would capture whatever `hasSeenTour` happened to be at
  // that first tick and never look again — if it started as the default
  // `false` and only became `true` a moment later, this effect would already
  // have queued its timer and would never notice the real value settling,
  // re-showing the tour on every reload despite it being marked seen.
  // Depending on the real value lets the effect re-run (and its cleanup
  // cancel the stale timer) the moment the persisted value actually arrives.
  // The query string as it was on arrival, captured before the app's own
  // nuqs writes (a first map settle commits lat/lng/zoom within a second) can
  // make a plain visit look like a shared link.
  const arrivedWithParamsRef = useRef<boolean | null>(null)
  if (arrivedWithParamsRef.current === null && typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search)
    params.delete("startTour")
    arrivedWithParamsRef.current = [...params.keys()].length > 0
  }

  useEffect(() => {
    if (hasSeenTour) return
    // Never inside an iframe: an embed is someone else's page, and the tour
    // would open over a small map for a visitor who did not ask for it.
    // ?startTour=true (below) still works there. hasSeenTour is left alone,
    // so the same browser still gets the tour on a direct first visit.
    if (window.self !== window.top) return
    // Never over a shared link either. The visitor followed it to see one
    // particular view; the tour would set up its own state on top (it is
    // restored on close, but only the fields TOUR_STATE_KEYS lists) and bury
    // what they came for behind a coachmark. A bare visit to the app still
    // gets it, and ?startTour=true still forces it.
    if (arrivedWithParamsRef.current) return
    const t = setTimeout(() => {
      setHasSeenTour(true)
      setIsTourRequested(true)
    }, 1500)
    return () => clearTimeout(t)
  }, [hasSeenTour, setHasSeenTour, setIsTourRequested])

  // Explicit "?startTour=true" deep link — same auto-start delay as above
  // (lets URL-restored state/map settle first), but fires regardless of
  // hasSeenTour so a shared link always opens the tour, not just a first
  // visit. Not a real nuqs param on purpose: it's a one-shot trigger, not
  // persistent view state, so it's read directly off the URL and stripped
  // right back out via replaceState once consumed — reloading or sharing
  // the resulting URL should never re-open the tour unexpectedly.
  useEffect(() => {
    if (typeof window === "undefined") return
    const params = new URLSearchParams(window.location.search)
    const requested = params.get("startTour")
    // "true" is the whole walkthrough from the top; a level-2 key jumps
    // straight into that one (?startTour=tools|byod|ndsm), which is what the
    // docs link to and what makes a single tour shareable on its own.
    const level2 = LEVEL2_TOURS.find((t) => t.key === requested)?.key
    if (requested !== "true" && !level2) return
    const t = setTimeout(() => {
      if (level2) startLevel2Ref.current?.(level2)
      else setIsTourRequested(true)
      params.delete("startTour")
      const query = params.toString()
      window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`)
    }, 1500)
    return () => clearTimeout(t)
  }, [setIsTourRequested])

  // ←/→ step through the tour the same way clicking Back/Next would — looks
  // up the actual rendered button rather than re-deriving "what should Next
  // do" (last-step Finish vs. plain Next, first-step disabled Back), so this
  // can never drift out of sync with the click path. Ignored while typing in
  // any real input, so it doesn't hijack e.g. the search box or a text field.
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      const el = e.target
      const isTyping = el instanceof HTMLElement && (
        el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable
      )
      // ...but an EMPTY text box has nothing for an arrow key to do, and the
      // Library step opens a dialog that autofocuses its filter box - which
      // silently ate Back/Next for that whole step. Only defer to the field
      // once there is actually text in it to move a caret through.
      const emptyTextBox = el instanceof HTMLInputElement
        && (el.type === "text" || el.type === "search" || el.type === "")
        && el.value === ""
      if (isTyping && !emptyTextBox) return
      if (e.key === "ArrowRight") {
        const btn = document.querySelector('[data-tour-nav="next"]')
        if (btn instanceof HTMLElement) { e.preventDefault(); btn.click() }
      } else if (e.key === "ArrowLeft") {
        const btn = document.querySelector('[data-tour-nav="previous"]')
        if (btn instanceof HTMLElement && !btn.hasAttribute("disabled")) { e.preventDefault(); btn.click() }
      }
    }
    // CAPTURE phase, deliberately. The Library step opens a dialog that stops
    // keydown propagation before it reaches window, so a bubble-phase listener
    // never ran there at all and Back/Next were dead for that whole step -
    // measured, not guessed: the event simply never arrived. Capture runs
    // top-down, before anything downstream can swallow it.
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [open])

  const buttonBase = "cursor-pointer"
  // Whichever branch this ISN'T — drives the "curious about the other
  // mode?" suggestion on each branch's own last step (offerOtherBranch).
  const otherBranch: "terrain" | "historical" | null = branch === "terrain" ? "historical" : branch === "historical" ? "terrain" : null

  return (
    <>
      {/* Small fixed, invisible anchor for the "map viewport" and
          branch-choice steps — see MAP_ANCHOR_ID's comment above for why a
          real map-pane element doesn't work as either step's target. */}
      <div id={MAP_ANCHOR_ID} className="pointer-events-none fixed left-1/2 top-1/2 h-px w-px -translate-x-1/2 -translate-y-1/2" aria-hidden />
      <Coachmark.Root
        open={open}
        onOpenChange={handleOpenChange}
        stepIndex={stepIndex}
        onStepChange={handleStepChange}
        modal={false}
        // Left at Coachmark's own default (true) — goToIndex's own
        // scrollTargetIntoView (see its comment) is the reliable one and
        // always runs regardless, but disabling this globally (tried twice
        // now) has a real cost: confirmed live, twice, it reproduces a
        // stale-anchor regression on the Hypsometric step every time. Only
        // individual steps whose scrollTargetId redirects OUR scroll
        // elsewhere disable this (scrollIntoView: false on their own
        // TourStepDef, below) — those are exactly the ones where leaving
        // Coachmark's own attempt aimed at the step's own domId would fight
        // with ours over the final scroll position. Both scrolls are instant
        // now, so even where this stays enabled, ours always wins the race
        // (it runs first and completes synchronously) — Coachmark's own
        // attempt finds nothing left to do.
        scrollIntoView
      >
      {/* Backdrop's own `style` prop is exactly the escape hatch for
          isTransitioning's own dimming, above — its internal clipPath only
          falls back to Coachmark's OWN geometry-based cutout when we don't
          supply one ourselves and its OWN "concealed" is false (which it is,
          the whole time we're mid-onEnter/scroll/settle, since that's not
          Coachmark's own transition). No separate overlay needed. */}
      <Coachmark.Backdrop
        className="fixed inset-0 z-[60] bg-black/50 transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0"
        style={isTransitioning ? { clipPath: "none" } : undefined}
      />
      {activeSteps.map((step) => {
        const flipToBottom = isNarrowViewport && (step.side === "left" || step.side === "right")
        const side = flipToBottom ? "bottom" : (step.side ?? "bottom")
        const align = flipToBottom ? "center" : (step.align ?? "center")
        const spotlightPadding = step.fullScreenSpotlight ? mapSpotlightPadding : (step.spotlightPadding ?? 8)
        return (
          <Coachmark.Step
            key={step.key}
            target={targets[step.key]}
            spotlightPadding={spotlightPadding}
            spotlightRadius={step.spotlightRadius ?? 8}
            scrollIntoView={step.scrollIntoView}
          >
            <Coachmark.Positioner
              side={side}
              align={align}
              sideOffset={step.fullScreenSpotlight ? 0 : 12}
              className={cn(
                "z-[70]",
                // fullScreenSpotlight steps have no real element to anchor
                // to — floating-ui's own side/align math positions off a
                // single centered point, but that's an edge (where the
                // popup's TOP lands), not the popup's own center, and a
                // post-hoc CSS shift to compensate doesn't reliably survive
                // floating-ui's own collision-avoidance pass (which only
                // knows about ITS un-shifted math, not a transform layered
                // on after). Overriding straight to a plain `inset + margin:
                // auto` box sidesteps floating-ui's placement entirely —
                // that CSS trick centers a fixed element of unknown size
                // perfectly on both axes, with no measurement or transform
                // math needed, immune to content length.
                step.fullScreenSpotlight && "!fixed !inset-4 !m-auto !h-fit !w-fit !transform-none",
                step.pinBottomLeft && "!fixed !left-4 !bottom-4 !top-auto !right-auto !h-fit !w-fit !transform-none",
              )}
            >
              <Coachmark.Popup
                className={cn(
                  "relative box-border flex w-[min(22rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)]",
                  "origin-(--transform-origin) flex-col gap-3 rounded-md border bg-popover p-4",
                  "text-popover-foreground shadow-lg outline-hidden transition-[transform,opacity]",
                  "data-starting-style:scale-95 data-starting-style:opacity-0",
                  "data-ending-style:scale-95 data-ending-style:opacity-0",
                  // Belt-and-suspenders alongside the Positioner override
                  // above: caps how tall the popup can get so it can never
                  // exceed the `inset-4` frame it's centered within,
                  // scrolling its own content instead.
                  step.fullScreenSpotlight && "max-h-[calc(100vh-4rem)] overflow-y-auto",
                )}
              >
                <Coachmark.Stepper className="text-[0.68rem] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  {({ stepIndex: i, stepCount }) => `Step ${i + 1} of ${stepCount}`}
                </Coachmark.Stepper>
                <div className="space-y-1.5">
                  <Coachmark.Title className="text-base font-semibold">{step.title}</Coachmark.Title>
                  {/* render={<div/>}: Popover.Description defaults to a <p>,
                      which can't legally contain the <ul> some step
                      descriptions (e.g. Keyboard Shortcuts) use. */}
                  <Coachmark.Description render={<div />} className="text-sm leading-5 text-muted-foreground">
                    {step.description}
                  </Coachmark.Description>
                </div>
                {step.kind === "branch" ? (
                  <div className="flex flex-col gap-2 pt-1">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => chooseBranch("terrain")}
                        className={cn(buttonVariants({ variant: "default", size: "sm" }), buttonBase, "w-full")}
                      >
                        Terrain Tools
                      </button>
                      <button
                        type="button"
                        onClick={() => chooseBranch("historical")}
                        className={cn(buttonVariants({ variant: "default", size: "sm" }), buttonBase, "w-full")}
                      >
                        Historical Imagery
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <Coachmark.Close className={cn(buttonVariants({ variant: "ghost", size: "sm" }), buttonBase)}>
                        Skip
                      </Coachmark.Close>
                      <Coachmark.Previous data-tour-nav="previous" keepMounted className={cn(buttonVariants({ variant: "outline", size: "sm" }), buttonBase)}>
                        Back
                      </Coachmark.Previous>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2 pt-1">
                    {step.offerSkipToBranch && (
                      <div className="flex flex-col gap-1 pb-1">
                        <p className="text-[11px] text-muted-foreground">Been here before? Jump straight to:</p>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => chooseBranch("terrain")}
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), buttonBase, "flex-1 h-auto whitespace-normal py-1 leading-snug")}
                          >
                            Terrain tools
                          </button>
                          <button
                            type="button"
                            onClick={() => chooseBranch("historical")}
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), buttonBase, "flex-1 h-auto whitespace-normal py-1 leading-snug")}
                          >
                            Historical imagery
                          </button>
                        </div>
                        {/* ...or past the tour entirely, to its last card: the
                            links into the documentation. Someone who wants the
                            reference should not have to click Next twenty
                            times to reach it. */}
                        <button
                          type="button"
                          onClick={() => chooseBranch("terrain", "last")}
                          className={cn(buttonVariants({ variant: "ghost", size: "sm" }), buttonBase, "h-auto whitespace-normal py-1 leading-snug text-muted-foreground")}
                        >
                          …or straight to the docs →
                        </button>
                      </div>
                    )}
                    {step.offerOtherBranch && otherBranch && (
                      <button
                        type="button"
                        onClick={() => chooseBranch(otherBranch)}
                        className={cn(buttonVariants({ variant: "default", size: "sm" }), buttonBase, "w-full h-auto whitespace-normal py-1.5 text-center leading-snug")}
                      >
                        Continue to {otherBranch === "historical" ? "Historical Satellite mode" : "the Terrain tools"} →
                      </button>
                    )}
                    {/* Level 2, offered at the end of EITHER level-1 branch (and
                        only once one is finished). A menu rather than a chain:
                        these three are independent of each other. */}
                    {step.offerOtherBranch && level1Done && (
                      <div className="flex flex-col gap-1 pt-1 border-t">
                        <p className="text-[11px] text-muted-foreground pt-1">Go deeper on one thing:</p>
                        {LEVEL2_TOURS.map((t) => (
                          <Tip key={t.key} content={t.blurb}><button
                            type="button"
                            onClick={() => chooseBranch(t.key)}
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), buttonBase, "w-full h-auto whitespace-normal py-1.5 text-left leading-snug justify-start")}
                          >
                            {tourProgress[t.key] ? "✓ " : ""}{t.label} →
                          </button></Tip>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3">
                      <Coachmark.Close className={cn(buttonVariants({ variant: "ghost", size: "sm" }), buttonBase)}>
                        Skip
                      </Coachmark.Close>
                      <div className="flex items-center gap-1.5">
                        <Coachmark.Previous data-tour-nav="previous" keepMounted className={cn(buttonVariants({ variant: "outline", size: "sm" }), buttonBase)}>
                          Back
                        </Coachmark.Previous>
                        <NextOrFinishButton className={cn(buttonVariants({ variant: "default", size: "sm" }), buttonBase)} />
                      </div>
                    </div>
                  </div>
                )}
              </Coachmark.Popup>
            </Coachmark.Positioner>
          </Coachmark.Step>
        )
      })}
      </Coachmark.Root>
    </>
  )
}
