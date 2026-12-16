import type { AppState, AppStateUpdater } from "@/lib/app-state"
import type React from "react"
import { useState, useMemo, useCallback, useEffect, useRef  } from "react"
import { useQueryStates } from "nuqs"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { PanelRightOpen, PanelRightClose, PanelBottomOpen, PanelBottomClose, ChevronsDownUp, ChevronsUpDown, ArrowLeftRight, Layers, BookOpen } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { transparentUiAtom, activeSliderAtom, activeProjectConfigAtom, vizModePinnedAtom, vizActivationAtom, type AppMode, revealSectionAtom, dataLayersModalOpenAtom, activeViewAtom, settingsDialogOpenAtom } from "@/lib/settings-atoms"
import { useCoverageUseRequest } from "@/lib/use-coverage-use-request"
import { ProductTour } from "./product-tour"
import type { MapRef } from "react-map-gl/maplibre"

import { useSourceConfig, useTheme, type Bounds } from "@/lib/controls-utils"
import { SettingsDialog } from "./settings-dialog"
import { DataLayersModal } from "./data-layers-modal"
import { LibraryDialogHost } from "./sample-sources-modal"
import { VectorLibraryPanel } from "./vector-library-panel"
import { ModePicker } from "./ModePicker"
import { GeneralSettings } from "./general-settings"
import { ComparisonMixSection } from "./comparison-mix-section"
import { TerrainSourceSection } from "./terrain-source-section"
import { DownloadSection } from "./download-section"
import { BookmarksSection } from "./bookmarks-section"
import { VisualizationModesSection } from "./visualization-modes-section"
import { HillshadeOptionsSection } from "./hillshade-options-section"
import { LightingEffectsOptionsSection } from "./lighting-effects-options-section"
import { HypsometricTintOptionsSection } from "./hypsometric-tint-options-section"
import { TerrainAnalysisOptionsSection } from "./terrain-analysis-section"
import { ReliefVisualizationOptionsSection } from "./relief-visualization-section"
import { DetectorMoundsSection } from "./detector-mounds-section"
import { RasterBasemapSection } from "./raster-basemap-section"
import { ContourOptionsSection } from "./contour-options-section"
import { BackgroundOptionsSection } from "./background-options-section"
import { FooterSection } from "./footer-section"
import { TooltipIconButton, MacroSeparator } from "./controls-components"

import { useTerraDraw, TerraDrawSection, drawingUrlsAtom, linkStartsIterator } from "./TerraDrawSystem"
import { RiverRemSections } from "./river-rem-sections"
import { riverRemSectionsOpenAtom, RIVER_REM_SECTION_KEYS, riverRemOn } from "@/lib/river-rem-atoms"
import { coverageOverlaysAtom } from "@/lib/coverage-overlays"
import {AnimationSection, parseAsSnapshot} from "./CameraUtilities"
import { ElevationPickerSection } from "./ElevationPickerSection"
import { GeorefSection } from "./GeorefSection"
import { SunShadowCalculatorSection } from "./sun-shadow-calculator-section"
import { SourceInfoSection } from "./SourceInfoSection"
import { useIsMobile, useIsBottomSheet } from '@/hooks/use-mobile'
import { bottomSheetSnapAtom, bottomSheetBarHeightAtom, BOTTOM_SHEET_HALF_FRACTION, BOTTOM_SHEET_FULL_GAP_PX, clamp, type BottomSheetSnap } from '@/lib/layout-constants'
import { useSpaceToggleContext } from '@/lib/use-space-toggle-context'
import { useShiftTapToggle } from '@/lib/use-shift-tap-toggle'
import { useCtrlTapToggle } from '@/lib/use-ctrl-tap-toggle'
import { useGeocoderShortcut } from '@/lib/use-geocoder-shortcut'
import { useBlendToggleShortcut } from "@/lib/use-blend-toggle-shortcut"
import { useUrlStateHistory } from "@/lib/use-url-state-history"
import { cn } from "@/lib/utils"
import { embedSafeStorage } from "@/lib/embed-storage"
import { withRasterBasemapOn } from "@/lib/raster-auto-on"

// --- Persisted state ---
export const isSidebarOpenAtom = atomWithStorage("isSidebarOpen", true, embedSafeStorage<boolean>())

export const SECTION_KEYS = [
  "general",
  "comparisonMix",
  "terrainSource",
  "download",
  "bookmarks",
  "visualizationModes",
  "hillshade",
  "lightingEffects",
  "hypsometricTint",
  "terrainAnalysis",
  "reliefVisualization",
  "tellsDetector",
  "rasterBasemap",
  "contour",
  "background",
  "drawing",
  "elevationPicker",
  "sunShadowCalculator",
  "georef",
  "animation",
  "sourceInfo",
  "footer"
] as const

export type SectionKey = (typeof SECTION_KEYS)[number]

/** ?scrollTo= value -> DOM id (the product tour's anchors). */
export const SCROLL_TARGETS: Record<string, string> = {
  general: "tour-general-settings",
  lightDirection: "shadow-light-direction",
  terrainSource: "tour-terrain-section",
  rasterBasemap: "tour-basemap-section",
  download: "tour-download-section",
  visualizationModes: "tour-viz-modes",
  hillshade: "tour-hillshade-section",
  hypsometricTint: "tour-hypso-section",
  lightingEffects: "tour-lighting-effects-section",
  reliefVisualization: "tour-relief-visualization-section",
  terrainAnalysis: "tour-terrain-analysis-section",
  contour: "tour-contour-section",
  tools: "tour-tools-group",
  drawing: "tour-drawing-section",
  elevationPicker: "tour-elevation-picker-section",
  sunShadowCalculator: "tour-sun-shadow-section",
  georef: "tour-georef-section",
  animation: "tour-animation-section",
  comparisonMix: "tour-historical-compare-blend",
  tellsDetector: "tour-tells-detector-section",
  // The Bookmarks section's Remote group (the saved views, once a section
  // of their own in name): bookmarks-section.tsx unfolds it.
  savedViews: "bookmarks-remote",
  remoteBookmarks: "bookmarks-remote",
  cloudStorage: "bookmarks-remote",
}

/** ?scrollTo= targets inside a section, not sections themselves: the
 *  section each lives in, opened with it. lightDirection is Lighting
 *  Effects' shared light pad (opened, with the section's advanced mode, by
 *  lighting-effects-options-section.tsx); featureIterator is the Drawing
 *  section's iterator, which starts itself (TerraDrawSystem.tsx). */
export const SCROLL_TARGET_SECTION: Record<string, SectionKey> = {
  lightDirection: "lightingEffects",
  featureIterator: "drawing",
  savedViews: "bookmarks",
  remoteBookmarks: "bookmarks",
  cloudStorage: "bookmarks",
}

/** Which macro group a reveal target lives under, so revealing it also
 *  expands the group it is buried in. Anything unlisted is in Options, which
 *  is where every visualization mode's own section sits. */
export const SECTION_MACRO_GROUP: Record<string, MacroGroupKey> = {
  general: "General",
  visualizationModes: "General",
  comparisonMix: "General",
  bookmarks: "General",
  download: "General",
  terrainSource: "Sources",
  rasterBasemap: "Sources",
  tellsDetector: "Detectors",
  tools: "Tools",
  drawing: "Tools",
  elevationPicker: "Tools",
  georef: "Tools",
  sunShadowCalculator: "Tools",
  animation: "Tools",
}
type SectionOpenState = Record<SectionKey, boolean>

// Exported for ShareSection's "Copy URL with panel state" — the copied link
// only carries openSections/closeSections keys that DIFFER from these.
export const DEFAULT_OPEN_STATE: SectionOpenState = {
  general: true,
  comparisonMix: false,
  visualizationModes: true,
  download: false,
  bookmarks: false,
  terrainSource: false,
  hillshade: false,
  lightingEffects: false,
  hypsometricTint: false,
  terrainAnalysis: false,
  reliefVisualization: false,
  tellsDetector: false,
  rasterBasemap: false,
  contour: false,
  background: false,
  drawing: false,
  elevationPicker: false,
  georef: false,
  sunShadowCalculator: false,
  animation: false,
  sourceInfo: false,
  footer: false,
}

export const sectionOpenAtom = atomWithStorage<SectionOpenState>("sectionOpen", DEFAULT_OPEN_STATE)
const sidebarScrollAtom = atomWithStorage("sidebarScroll", 0)

// Fold state for the labeled macro-group separators (Sources/Options/Detectors/
// Tools) — each one collapses every section rendered between it and the next
// separator. Independent of per-section sectionOpenAtom (folding a group just
// hides its sections; each section's own open/closed state is preserved
// underneath and reappears as-is when the group is expanded again).
// "General" (2026-10-12, Jonathan) heads the top sections: General
// Settings, Visualization Modes, Compare and Blend, Bookmarks, Download. A
// stored record from before it has no General key: read it as open.
export const MACRO_GROUP_KEYS = ["General", "Sources", "Options", "Detectors", "Tools"] as const
export type MacroGroupKey = (typeof MACRO_GROUP_KEYS)[number]
type MacroGroupOpenState = Partial<Record<MacroGroupKey, boolean>>
export const macroGroupOpenAtom = atomWithStorage<MacroGroupOpenState>("macroGroupOpen", {
  General: true, Sources: true, Options: true, Detectors: true, Tools: true,
})

interface TerrainControlPanelProps {
  state: AppState
  // Second param mirrors nuqs's own setter signature (the real value always
  // passed in from TerrainViewer.tsx's useQueryStates) — `shallow: false` is
  // how AnimationSection's scrub-complete makes a frame's values shareable.
  setState: AppStateUpdater
  getMapBounds: () => Bounds
  mapRef: React.RefObject<MapRef | null>
  /** Every view's map ref (A to H), for what works on all of them: drawing. */
  viewMapRefs?: React.RefObject<MapRef | null>[]
}

/** A list kept in the URL (nuqs state) and mirrored in a jotai atom, both
 *  ways: the URL seeds the atom and a change made through the atom writes
 *  back. `synced` is the last list both sides agreed on, so each side only
 *  pushes a change of its own. The earlier version compared the two sides
 *  directly in two effects: on the first commit the atom effect saw the
 *  atom's stale empty value and wrote it over the URL's list, and the two
 *  effects then swapped the lists forever (React #185, a blank page on
 *  ?coverageOverlays=... in a fresh browser, 2026-11-13). */
function useTwoWayListSync(stateList: string[] | undefined, atomList: string[], setAtom: (list: string[]) => void, setStateList: (list: string[]) => void) {
  const stateKey = (stateList ?? []).join("\n")
  const atomKey = atomList.join("\n")
  const synced = useRef<string | null>(null)
  const prevAtomKey = useRef(atomKey)
  useEffect(() => {
    if (stateKey === synced.current) return
    synced.current = stateKey
    if (stateKey !== atomKey) setAtom(stateList ?? [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey])
  useEffect(() => {
    if (atomKey === prevAtomKey.current) return
    prevAtomKey.current = atomKey
    if (atomKey === synced.current) return
    synced.current = atomKey
    setStateList(atomList)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atomKey])
}

export function TerrainControlPanel({
  state,
  setState,
  getMapBounds,
  mapRef,
  viewMapRefs,
}: TerrainControlPanelProps) {
  const [isSidebarOpen, setIsSidebarOpen] = useAtom(isSidebarOpenAtom)
  const [isSettingsOpen, setIsSettingsOpen] = useAtom(settingsDialogOpenAtom)
  const [isDataLayersOpen, setIsDataLayersOpen] = useAtom(dataLayersModalOpenAtom)
  // "Use as terrain / basemap for view A" from the coverage click modal.
  useCoverageUseRequest(setState)
  const [isModePickerOpen, setIsModePickerOpen] = useState(false)
  // Nuqs-backed (state.appMode), like every other shareable field — not a
  // local jotai atom — so a link/bookmark can carry which sidebar layout was
  // showing. Historical mode is a deliberately stripped-down sidebar for
  // browsing historical imagery — see the ModePicker render below and its
  // gating throughout this component's JSX (Sources/Options/Detectors
  // groups, GeneralSettings' View Mode row, Tools' Elevation Picker/Source
  // Info).
  const appMode: AppMode = state.appMode
  const historicalMode = appMode === "historical"
  // River REM mode: the terrain sidebar with its own River / Detrending /
  // Display group in place of the Options and Detectors groups.
  const remMode = appMode === "rem"
  // ?openDataLayers=true - one-shot, like ?bookmarksGallery=true and
  // ?openLibrary=: opens the Data layers picker on arrival.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("openDataLayers") === "true") setIsDataLayersOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const { getTilesUrl, getSourceConfig } = useSourceConfig()
  const { theme } = useTheme()

  // animPose1Delta/animPose2Delta live in AnimationSection's own useQueryStates
  // (CameraUtilities.tsx), not in the shared `state` bag above — Object.keys(state)
  // in handleGoHome below never touches them. nuqs supports multiple independent
  // useQueryStates hooks targeting the same URL keys (they all stay in sync), so
  // this second declaration is just for Home to be able to null them out too.
  const [, setAnimPoseParams] = useQueryStates({
    animPose1Delta: parseAsSnapshot,
    animPose2Delta: parseAsSnapshot,
  }, { shallow: true })

  // AnimationSection's "complete" mode interpolates numeric leaves of this app state;
  // shallow defaults true so per-frame animation writes don't spam browser history —
  // callers (e.g. manual scrub) can pass shallow=false to make a value shareable.
  const setAppState = useCallback((updates: Record<string, unknown>, shallow = true) => {
    setState(updates, { shallow })
  }, [setState])
  // Basemap section (terrain mode): any write that picks, restyles, adds or
  // stacks a basemap while the Basemap viz mode is off also turns it on.
  // Choosing imagery and seeing nothing change looked like a silent failure;
  // the add paths already did this, the pickers and sliders did not.
  // Historical mode always shows the basemap, so its section is left alone.
  // An overlay list counts only when it gains an id: unchecking an overlay
  // with the section off used to switch the section back on, so every other
  // overlay and the basemap started loading tiles again.
  // The state through a ref: the callback stays stable across camera moves.
  const basemapStateRef = useRef(state)
  basemapStateRef.current = state
  // A basemap picked or an overlay switched on for a view turns the mode on
  // for that view only, with per-view modes (lib/raster-auto-on.ts); a
  // restyle (opacity, per-view basemaps) turns it on when no view shows it.
  // A restyle (opacities, overlay stack) turns it on for the view selected
  // through its pill, else everywhere when no view shows it.
  const activeView = useAtomValue(activeViewAtom)
  const activeViewRef = useRef(activeView)
  activeViewRef.current = activeView
  const setBasemapState = useCallback((updates: Record<string, unknown>, options?: { shallow?: boolean }) => {
    setState(withRasterBasemapOn(basemapStateRef.current as Record<string, unknown>, updates, activeViewRef.current), options)
  }, [setState])
  const { draw } = useTerraDraw(mapRef, viewMapRefs)
  // drawingUrl (state list) <-> drawingUrlsAtom, both ways: the URL seeds
  // the atom, and a layer imported with "Keep in the link" or deleted in the
  // Drawing panel writes back. Compared as strings so equal lists never loop.
  const [drawingUrls, setDrawingUrls] = useAtom(drawingUrlsAtom)
  useTwoWayListSync(state.drawingUrl as string[] | undefined, drawingUrls, setDrawingUrls, (list) => setState({ drawingUrl: list }))
  // coverageOverlays (state list) <-> coverageOverlaysAtom, both ways: the
  // URL seeds the picker and the picker writes back, so a selection made in
  // Source Info is shareable. Same shape as drawingUrl above.
  const [coverageOverlays, setCoverageOverlays] = useAtom(coverageOverlaysAtom)
  useTwoWayListSync(state.coverageOverlays as string[] | undefined, coverageOverlays, setCoverageOverlays, (list) => setState({ coverageOverlays: list }))
  const isMobile = useIsMobile()
  // Space re-toggles the last-clicked viz-mode checkbox even after a map drag
  // steals focus onto the maplibre canvas (wheel-zoom never did) — see the hook.
  useSpaceToggleContext()
  // Tapping either Shift key alone toggles the raster basemap — a quick way
  // to peek at (or hide) satellite/street imagery under whatever terrain
  // visualization is active without reaching for the sidebar. (Alt was tried
  // first but the browser's own Alt-alone menu-bar-focus behavior conflicts
  // with it.)
  useShiftTapToggle(() => setState({ showRasterBasemap: !state.showRasterBasemap }), !historicalMode)
  // Ctrl/Cmd+K jumps focus to the geocoder search box from anywhere.
  useGeocoderShortcut()
  // B flips the Overlay split's Blend Mode effect on and off (the switch in
  // Compare and Blend); the picked mode stays. See the hook.
  useBlendToggleShortcut(state.splitStyle === "overlay", () => setState({ splitBlendModeEnabled: !state.splitBlendModeEnabled }))
  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or +Y) walk the URL state back and
  // forth: every control's change, camera excluded. See the hook.
  useUrlStateHistory(state, setState, (pose) => {
    const map = mapRef.current?.getMap()
    if (!map) return
    map.easeTo({
      ...(pose.lat != null && pose.lng != null ? { center: [pose.lng, pose.lat] as [number, number] } : {}),
      ...(pose.zoom != null ? { zoom: pose.zoom } : {}),
      ...(pose.pitch != null ? { pitch: pose.pitch } : {}),
      ...(pose.bearing != null ? { bearing: pose.bearing } : {}),
      duration: 700,
    })
  })
  // Tapping either Ctrl key alone hides every overlay visualization mode down
  // to just the plain basemap imagery, and restores every mode's previous
  // on/off state on the next tap — a quick "what's actually under here"
  // toggle, complementary to Shift's "peek at the basemap underneath"
  // (which leaves the other modes running). Saved state lives in a ref, not
  // component state, since it's a one-shot stash/restore rather than
  // something any UI needs to read.
  const savedVizModesRef = useRef<Record<string, unknown> | null>(null)
  useCtrlTapToggle(() => {
    if (savedVizModesRef.current) {
      setState(savedVizModesRef.current)
      savedVizModesRef.current = null
    } else {
      savedVizModesRef.current = {
        showContoursAndGraticules: state.showContoursAndGraticules,
        showHillshade: state.showHillshade,
        showLightingEffects: state.showLightingEffects,
        showRasterBasemap: state.showRasterBasemap,
        showColorRelief: state.showColorRelief,
        showReliefVisualization: state.showReliefVisualization,
        showTerrainAnalysis: state.showTerrainAnalysis,
        showBackground: state.showBackground,
      }
      // The detector overlay stays: it is the thing being checked against
      // the imagery, not a rendering of the terrain.
      setState({
        showContoursAndGraticules: false,
        showHillshade: false,
        showLightingEffects: false,
        showRasterBasemap: true,
        showColorRelief: false,
        showReliefVisualization: false,
        showTerrainAnalysis: false,
        showBackground: false,
      })
    }
  }, !historicalMode)
  const [activeSlider] = useAtom(activeSliderAtom)
  const [transparentUi] = useAtom(transparentUiAtom)

  // Add scroll position management
  const [scrollPosition, setScrollPosition] = useAtom(sidebarScrollAtom)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  // Scroll the sidebar itself to an element (8 px under its top edge), not
  // el.scrollIntoView: that also scrolls every scrollable ancestor, and in a
  // docs iframe (same origin) the docs page jumped to the embed.
  const panelOffset = (el: HTMLElement) => {
    const panel = scrollContainerRef.current
    return panel ? el.getBoundingClientRect().top - panel.getBoundingClientRect().top - 8 : 0
  }
  const scrollPanelTo = (el: HTMLElement, behavior: ScrollBehavior) => {
    const panel = scrollContainerRef.current
    if (!panel) return
    panel.scrollTo({ top: panel.scrollTop + panelOffset(el), behavior })
  }
  // Restore scroll position when the sidebar opens — deliberately depends only
  // on isSidebarOpen, not scrollPosition. handleScroll below updates
  // scrollPosition on every scroll event, so including it here would re-run
  // this effect (and re-assert scrollTop) on every tick of a live scroll —
  // during a fast fling, React's render lags the flurry of native scroll
  // events enough that the value being re-applied is already a tick stale,
  // which fought the browser's own momentum scrolling and showed up as the
  // panel visibly jumping/jittering with no further input.
  useEffect(() => {
    if (isSidebarOpen && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollPosition
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSidebarOpen])

  // Scroll-fade (shadcn/ui "scroll-fade" util): soften the top/bottom edges of
  // the panel with a mask gradient, but ONLY the edge that actually has more
  // content past it — so the very first/last row is never faded when there's
  // nothing to scroll to. `fade` holds which edges are currently active.
  const [fade, setFade] = useState({ top: false, bottom: false })
  const updateFade = useCallback((el: HTMLElement | null) => {
    if (!el) return
    const top = el.scrollTop > 4
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4
    setFade((f) => (f.top === top && f.bottom === bottom ? f : { top, bottom }))
  }, [])

  // Save scroll position on scroll (and refresh the fade edges).
  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    setScrollPosition(el.scrollTop)
    updateFade(el)
  }, [setScrollPosition, updateFade])

  // Recompute fade when content height changes (sections expand/collapse) or the
  // panel resizes, not just on scroll — otherwise expanding a section below the
  // fold wouldn't turn the bottom fade on until the first scroll tick.
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    updateFade(el)
    const ro = new ResizeObserver(() => updateFade(el))
    ro.observe(el)
    for (const child of Array.from(el.children)) ro.observe(child)
    return () => ro.disconnect()
  }, [updateFade, isSidebarOpen])

  const FADE_PX = 56
  const scrollMask = `linear-gradient(to bottom, ${fade.top ? "transparent" : "#000"} 0, #000 ${FADE_PX}px, #000 calc(100% - ${FADE_PX}px), ${fade.bottom ? "transparent" : "#000"} 100%)`

  // Records when each viz-mode is switched on so the corresponding Section can
  // show its 3s breathing dot. Lives here (a component that never unmounts)
  // because the Options sections themselves unmount while off — see
  // vizActivationAtom. The first run only seeds the baseline (no pulse for
  // whatever's already on at load / URL-restored).
  const [, setVizActivation] = useAtom(vizActivationAtom)
  const prevVizRef = useRef<Record<string, boolean> | null>(null)
  useEffect(() => {
    const flags: Record<string, boolean> = {
      showHillshade: state.showHillshade, showColorRelief: state.showColorRelief,
      showRasterBasemap: state.showRasterBasemap, showContoursAndGraticules: state.showContoursAndGraticules,
      showBackground: state.showBackground, showLightingEffects: state.showLightingEffects,
      showReliefVisualization: state.showReliefVisualization, showTerrainAnalysis: state.showTerrainAnalysis,
    }
    const prev = prevVizRef.current
    if (prev) {
      const now = Date.now()
      const updates: Record<string, number> = {}
      for (const k in flags) if (flags[k] && !prev[k]) updates[k] = now
      if (Object.keys(updates).length) setVizActivation((p) => ({ ...p, ...updates }))
    }
    prevVizRef.current = flags
  }, [
    state.showHillshade, state.showColorRelief, state.showRasterBasemap, state.showContoursAndGraticules,
    state.showBackground, state.showLightingEffects, state.showReliefVisualization, state.showTerrainAnalysis,
    setVizActivation,
  ])


  const [sectionOpen, setSectionOpen] = useAtom(sectionOpenAtom)

  // ?scrollTo=<section key or DOM id> - one-shot: opens that section (when
  // the value is a section key) and scrolls the panel to it, so a link can
  // land on, say, the hillshade light pad. Targets resolve to the product
  // tour's own ids (SCROLL_TARGETS), then to any element id.
  const setRiverRemOpenForLink = useSetAtom(riverRemSectionsOpenAtom)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    // The iterator's own link parameters imply scrollTo=featureIterator.
    const target = params.get("scrollTo") ?? (linkStartsIterator(params) ? "featureIterator" : null)
    if (!target) return
    // An explicit sidebarCollapsed=true keeps the sidebar folded (a docs
    // embed showing the map alone): the sections still open, and the panel
    // lands on the target the first time the reader opens it (below).
    const keepFolded = params.get("sidebarCollapsed") === "true"
    const openSidebar = () => { if (!keepFolded) setIsSidebarOpen(true) }
    // A target inside a section (SCROLL_TARGET_SECTION) opens that section;
    // either way its macro group is unfolded too, or the target is hidden.
    const section = SCROLL_TARGET_SECTION[target] ?? target
    if ((SECTION_KEYS as readonly string[]).includes(section)) {
      setSectionOpen((prev) => ({ ...prev, [section]: true }))
      setMacroGroupOpen((prev) => ({ ...prev, [SECTION_MACRO_GROUP[section] ?? "Options"]: true }))
      openSidebar()
    }
    // A River REM section (river-rem-display-section, ...): its group and
    // the section itself are folds of their own (riverRemSectionsOpenAtom).
    const remKey = /^river-rem-(\w+)-section$/.exec(target)?.[1]
    if (remKey) {
      setRiverRemOpenForLink((prev) => ({ ...prev, group: true, [remKey]: true }))
      openSidebar()
    }
    // The target may mount late (a mode's sections, a slow first load in a
    // docs iframe): look for it for a few seconds before giving up. Once
    // found, keep it at the top while the panel settles: sections above it
    // grow as the map loads (source info, building stats), which left a
    // one-shot smooth scroll short of the light pad in a real browser. Stops
    // as soon as the reader touches the panel.
    const id = SCROLL_TARGETS[target] ?? SCROLL_TARGETS[section] ?? target
    if (keepFolded) { pendingScrollRef.current = id; return }
    let panel: HTMLDivElement | null = null
    let tries = 0
    let held = 0
    let stopped = false
    let t: ReturnType<typeof setTimeout>
    const stop = () => { stopped = true; clearTimeout(t) }
    const userEvents = ["wheel", "touchstart", "pointerdown", "keydown"] as const
    const attempt = () => {
      if (stopped) return
      const el = document.getElementById(id)
      if (el && el.getClientRects().length) {
        // The panel may mount with the sidebar, after this effect.
        if (!panel && (panel = scrollContainerRef.current)) userEvents.forEach((e) => panel!.addEventListener(e, stop, { passive: true }))
        // Smooth the first time, then a plain jump if it drifted.
        if (!held || Math.abs(panelOffset(el)) > 12) scrollPanelTo(el, held ? "auto" : "smooth")
        if (++held < 10) t = setTimeout(attempt, 600)
        return
      }
      if (++tries < 12) t = setTimeout(attempt, 500)
    }
    t = setTimeout(attempt, 900)
    return () => {
      stop()
      userEvents.forEach((e) => panel?.removeEventListener(e, stop))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A ?scrollTo= target held back by sidebarCollapsed=true: scrolled to
  // when the sidebar first opens, after the scroll restore above.
  const pendingScrollRef = useRef<string | null>(null)
  useEffect(() => {
    const id = pendingScrollRef.current
    if (!isSidebarOpen || !id) return
    pendingScrollRef.current = null
    const t = setTimeout(() => {
      const el = document.getElementById(id)
      if (el) scrollPanelTo(el, "smooth")
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSidebarOpen])

  const [macroGroupOpen, setMacroGroupOpen] = useAtom(macroGroupOpenAtom)
  // revealSectionAtom: the runtime twin of ?scrollTo=. Opens the section (and
  // the macro group it lives in, or it would open inside something collapsed),
  // then scrolls to its anchor once it has actually mounted.
  const [revealSection, setRevealSection] = useAtom(revealSectionAtom)
  useEffect(() => {
    if (!revealSection) return
    setIsSidebarOpen(true)
    setMacroGroupOpen((prev) => ({ ...prev, [SECTION_MACRO_GROUP[revealSection] ?? "Options"]: true }))
    setSectionOpen((prev) => ({ ...prev, [revealSection]: true }))
    const id = SCROLL_TARGETS[revealSection] ?? revealSection
    const t = setTimeout(() => {
      const el = document.getElementById(id)
      if (el) scrollPanelTo(el, "smooth")
      setRevealSection(null)
    }, 120)
    return () => clearTimeout(t)
    // scrollPanelTo is a new function each render that reads only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealSection, setRevealSection, setIsSidebarOpen, setMacroGroupOpen, setSectionOpen])
  const groupOpen = (key: MacroGroupKey) => macroGroupOpen[key] !== false
  const toggleMacroGroup = (key: MacroGroupKey) => setMacroGroupOpen((prev) => ({ ...prev, [key]: !groupOpen(key) }))

  // Mound Candidates (Detectors) only shows in the sidebar while both its
  // beta flag AND its own Visualization Modes master checkbox
  // (showTellsDetector) are on — beta alone just unlocks the *option*, it
  // isn't a reason to already show a whole section of veto-threshold sliders
  // nobody asked for. showTellsDetector is deliberately a separate flag from
  // tellsMarkersVisible (the section's own "Show mound candidates" checkbox,
  // a pure paint-visibility toggle) — toggling markers visibility on/off
  // must never also collapse the section it lives in or uncheck the
  // Visualization Modes master switch. Live, not latched: unchecking the Viz
  // Modes checkbox hides the section again immediately — that's the one
  // control meant to do that; tellsMarkersVisible never does.
  const [activeProjectConfig] = useAtom(activeProjectConfigAtom)
  const [vizModePinned] = useAtom(vizModePinnedAtom)
  const hideSourcePanels = activeProjectConfig?.hideSourcePanels ?? false
  const hiddenSections = activeProjectConfig?.hiddenSections ?? []
  // A project can hide the mound detector on its own ("tellsDetector"), and
  // hiding Terrain Analysis still takes the Detectors group with it.
  const showDetectors = state.tellsBeta && state.showTellsDetector
    && !hiddenSections.includes("tellsDetector") && !hiddenSections.includes("terrainAnalysis")

  // Each section in the Options group returns null unless its viz mode is on
  // (Hillshade→showHillshade, Elevation Hypso→showColorRelief, etc.), so with
  // only Raster Basemap active the whole group is empty. Mirror those exact
  // gates here so the "Options" label+chevron row hides too instead of sitting
  // above nothing (raster-basemap options live in Sources / source meta).
  const optionsHasContent =
    (!hiddenSections.includes("contour") && state.showContoursAndGraticules) ||
    state.showHillshade ||
    state.showColorRelief ||
    (!hiddenSections.includes("reliefVisualization") && state.showReliefVisualization) ||
    (!hiddenSections.includes("terrainAnalysis") && state.showTerrainAnalysis) ||
    state.showLightingEffects ||
    state.showBackground

  // A pinned section (currently just Visualization Modes, via its own pin
  // toggle) is excluded from the "is everything folded" check and left
  // untouched when folding — it only ever closes via its own chevron.
  const isPinned = (k: SectionKey) => k === "visualizationModes" && vizModePinned
  // The River REM mode's three sections keep their fold state in their own
  // atom (they only exist in that mode); fold all / expand all moves them too.
  const [riverRemOpen, setRiverRemOpen] = useAtom(riverRemSectionsOpenAtom)
  const remSections = remMode || riverRemOn(state)
  const allFolded = SECTION_KEYS.every((k) => isPinned(k) || !sectionOpen[k])
    && (!remSections || RIVER_REM_SECTION_KEYS.every((k) => !riverRemOpen[k]))

  const handleFoldExpandAll = () => {
    const next = allFolded
    setSectionOpen((prev) => Object.fromEntries(SECTION_KEYS.map((k) =>
      [k, isPinned(k) && !next ? prev[k] : next]
    )) as SectionOpenState)
    if (remSections) setRiverRemOpen((prev) => ({ ...prev, river: next, detrending: next, display: next }))
  }

  // With a project active, clears every other URL param back to default, then
  // re-applies that project's own initialState/initialViewMode on top — `project`
  // stays sticky so there's always somewhere to "go home" to (see
  // lib/project-config.ts). Re-applying is needed because nulling alone would only
  // restore the app's generic hardcoded defaults, not the project's curated view;
  // the original implementation got this "for free" via a full page reload (which
  // re-ran the once-only embed-config effect from scratch), but a plain reset
  // still needs it done explicitly. Without a project, a bare reset would fall
  // back to the hardcoded Mont Blanc default view, which isn't "home" in any
  // meaningful sense — so zoom out to the whole world instead.
  //
  // Camera fields (lat/lng/zoom/pitch/bearing) are excluded from the setState
  // batch and commanded on the map directly instead: react-map-gl's
  // `initialViewState` (see TerrainViewer.tsx) only seeds the camera once on
  // mount and is otherwise uncontrolled — only the map's own onMoveEnd writes
  // those fields back into the URL. A setState alone would just get silently
  // overwritten by the next moveend firing with the (unchanged) current camera.
  const CAMERA_KEYS = ["lat", "lng", "zoom", "pitch", "bearing"] as const
  const handleGoHome = () => {
    const resets: Record<string, unknown> = {}
    for (const key of Object.keys(state)) {
      if (key === "project") continue
      resets[key] = null
    }
    if (activeProjectConfig) {
      Object.assign(resets, activeProjectConfig.initialState)
      if (activeProjectConfig.initialViewMode) resets.viewMode = activeProjectConfig.initialViewMode
    }
    const camera = {
      lat: (activeProjectConfig?.initialState?.lat as number | undefined) ?? 21.4208,
      lng: (activeProjectConfig?.initialState?.lng as number | undefined) ?? 0,
      zoom: (activeProjectConfig?.initialState?.zoom as number | undefined) ?? 1.52,
      pitch: (activeProjectConfig?.initialState?.pitch as number | undefined) ?? 0,
      bearing: (activeProjectConfig?.initialState?.bearing as number | undefined) ?? 0,
    }
    for (const key of CAMERA_KEYS) delete resets[key]
    setState(resets)
    setAnimPoseParams({ animPose1Delta: null, animPose2Delta: null })
    mapRef.current?.getMap()?.jumpTo({
      center: [camera.lng, camera.lat],
      zoom: camera.zoom,
      pitch: camera.pitch,
      bearing: camera.bearing,
    })
  }

  const toggle = (key: SectionKey) => (open: boolean) =>
    setSectionOpen((prev) => ({ ...prev, [key]: open }))

  // Historical mode has no Visualization Modes / View Mode toggle to switch
  // out of 2D with (both are hidden entirely below) — this is the one place
  // enforcing that invariant, so nothing upstream (a restored bookmark, a
  // project's own initialViewMode, etc.) can leave the map in 3D/globe while
  // the simplified sidebar is showing.
  useEffect(() => {
    if (historicalMode && state.viewMode !== "2d") setState({ viewMode: "2d" })
  }, [historicalMode, state.viewMode, setState])

  // Same reasoning, for the raster basemap: historical mode has no
  // Visualization Modes checkbox to turn it back on with (it's the only
  // thing this mode shows at all), but the global Shift-tap/Ctrl-tap
  // shortcuts (useShiftTapToggle/useCtrlTapToggle above) can still flip
  // showRasterBasemap off regardless of app mode — leaving a blank map with
  // no visible way to recover. Keep it force-on continuously here, not just
  // as a one-time nudge when switching into the mode (handleSelectMode below).
  useEffect(() => {
    if (historicalMode && !state.showRasterBasemap) setState({ showRasterBasemap: true })
  }, [historicalMode, state.showRasterBasemap, setState])

  // Every other viz-mode master toggle (Hillshade/Lighting Effects/Shadows/
  // Color Relief/Terrain Analysis/Relief Visualization/Plane Slicer/Tells/
  // Contours+Graticules/Background) needs no equivalent reset effect here —
  // historical mode's whole Options/Visualization Modes/Detectors/Elevation
  // Picker groups are hidden entirely, but rather than un-checking a flag a
  // visitor left on from Terrain mode, TerrainViewer.tsx gates every one of
  // those Sources/Layers on `!isHistoricalMode` directly at render time, so
  // the underlying state is left untouched (still restorable on switching
  // back) and nothing ever actually renders while historical either way.

  const handleSelectMode = (next: AppMode) => {
    setState({ appMode: next })
    setIsModePickerOpen(false)
    // Only switching INTO historical mode needs a nudge beyond the two
    // continuous-enforcement effects above — it unlocks the beta flag gating
    // historical basemaps at all, and expands the raster-basemap section
    // (rather than leaving the visitor to find and open it themselves).
    // Switching back to Terrain needs no equivalent nudge; every one of its
    // sections is just hidden, not disabled, so nothing needs restoring.
    if (next === "historical" && !historicalMode) {
      setState({ viewMode: "2d" })
      setSectionOpen((prev) => ({ ...prev, rasterBasemap: true }))
    }
  }

  // Phones: a TAP on the map closes the panel; a drag pans the map and leaves
  // it open. MapLibre's "click" only fires for a tap, so listening to it (on
  // view A) is the whole rule. No backdrop any more: it covered the map, so a
  // pan with the panel open was impossible and the tap that closed it never
  // reached the map. Now that same tap goes on to the map too, so with the
  // Elevation Picker armed the first tap already places a point. Desktop
  // never closes the panel on a map click.
  useEffect(() => {
    if (!isMobile || !isSidebarOpen) return
    const map = mapRef?.current?.getMap()
    if (!map) return
    const close = () => setIsSidebarOpen(false)
    map.on("click", close)
    return () => { map.off("click", close) }
  }, [isMobile, isSidebarOpen, mapRef, setIsSidebarOpen])

  // Phone in portrait: the panel is a bottom sheet (useIsBottomSheet).
  // Collapsed = isSidebarOpen false, so the map tap above collapses it; open,
  // it sits at half or full height (bottomSheetSnapAtom). The grab handle row
  // (handle + title bar) drags between the three; a tap on it toggles
  // collapsed / half. The collapsed bar's height goes to
  // bottomSheetBarHeightAtom, which lifts the timeline, minimap and scale bar
  // above it (TerrainViewer.tsx); an open sheet covers them.
  const isBottomSheet = useIsBottomSheet()
  const [sheetSnap, setSheetSnap] = useAtom(bottomSheetSnapAtom)
  const setSheetBarHeight = useSetAtom(bottomSheetBarHeightAtom)
  const sheetBarRef = useRef<HTMLDivElement>(null)
  // The Card itself (a plain function component: a ref on it never reaches
  // the DOM in React 18).
  const sheetCard = () => sheetBarRef.current?.parentElement ?? null
  // The title bar's own height, for the collapsed sheet's CSS height.
  const [sheetBarPx, setSheetBarPx] = useState(0)
  // Zero-width probe whose height is env(safe-area-inset-bottom), in px.
  const safeAreaProbeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = sheetBarRef.current
    const probe = safeAreaProbeRef.current
    if (!isBottomSheet || !bar || !probe) { setSheetBarHeight(0); return }
    const measure = () => {
      const barPx = bar.getBoundingClientRect().height
      setSheetBarPx(barPx)
      setSheetBarHeight(Math.round(barPx + probe.getBoundingClientRect().height))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(bar)
    ro.observe(probe)
    measure()
    return () => { ro.disconnect(); setSheetBarHeight(0) }
  }, [isBottomSheet, setSheetBarHeight])
  // The live height while the handle is dragged (null otherwise: the snap
  // decides it, through CSS).
  const [sheetDragPx, setSheetDragPx] = useState<number | null>(null)
  const sheetDragRef = useRef<{ pointerId: number; startY: number; startH: number; h: number; moved: boolean; lastY: number; lastT: number; v: number } | null>(null)
  const sheetSnapHeights = () => {
    const card = sheetCard()
    const rootH = (card?.offsetParent as HTMLElement | null)?.clientHeight ?? window.innerHeight
    const collapsed = (card ? parseFloat(getComputedStyle(card).paddingBottom) : 0) + sheetBarPx
    return { collapsed, half: rootH * BOTTOM_SHEET_HALF_FRACTION, full: rootH - BOTTOM_SHEET_FULL_GAP_PX }
  }
  const applySheetSnap = (snap: BottomSheetSnap | "collapsed") => {
    if (snap === "collapsed") { setIsSidebarOpen(false); return }
    setSheetSnap(snap)
    setIsSidebarOpen(true)
  }
  const toggleSheet = () => applySheetSnap(isSidebarOpen ? "collapsed" : "half")
  const onSheetPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    // The title (mode picker) and the icon buttons keep their own taps.
    if ((e.target as HTMLElement).closest("button, a, h2, input, select, textarea")) return
    const h = sheetCard()?.getBoundingClientRect().height ?? 0
    sheetDragRef.current = { pointerId: e.pointerId, startY: e.clientY, startH: h, h, moved: false, lastY: e.clientY, lastT: e.timeStamp, v: 0 }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onSheetPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = sheetDragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    const dy = e.clientY - d.startY
    if (!d.moved && Math.abs(dy) < 6) return
    d.moved = true
    const { collapsed, full } = sheetSnapHeights()
    d.h = clamp(d.startH - dy, collapsed, full)
    // Upward speed in px/ms, smoothed, for a flick on release.
    const dt = e.timeStamp - d.lastT
    if (dt > 0) d.v = 0.7 * ((d.lastY - e.clientY) / dt) + 0.3 * d.v
    d.lastY = e.clientY
    d.lastT = e.timeStamp
    setSheetDragPx(d.h)
  }
  const onSheetPointerEnd = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const d = sheetDragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    sheetDragRef.current = null
    if (!d.moved) { if (!cancelled) toggleSheet(); return }
    setSheetDragPx(null)
    const heights = sheetSnapHeights()
    const order = ["collapsed", "half", "full"] as const
    let snap = order.reduce((a, b) => Math.abs(heights[b] - d.h) < Math.abs(heights[a] - d.h) ? b : a)
    // A flick goes to the next stop in its direction, past the nearest one.
    if (Math.abs(d.v) > 0.5) {
      const above = order.filter((k) => heights[k] > d.h + 1)
      const below = order.filter((k) => heights[k] < d.h - 1)
      snap = d.v > 0 ? (above[0] ?? "full") : (below[below.length - 1] ?? "collapsed")
    }
    applySheetSnap(snap)
  }
  const onSheetKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleSheet() }
    else if (e.key === "ArrowUp") { e.preventDefault(); applySheetSnap(isSidebarOpen ? "full" : "half") }
    else if (e.key === "ArrowDown") { e.preventDefault(); applySheetSnap(isSidebarOpen && sheetSnap === "full" ? "half" : "collapsed") }
  }
  const sheetHeight = sheetDragPx != null
    ? `${sheetDragPx}px`
    : !isSidebarOpen
      ? `calc(${sheetBarPx}px + env(safe-area-inset-bottom))`
      : sheetSnap === "full"
        ? `calc(100% - ${BOTTOM_SHEET_FULL_GAP_PX}px)`
        : `${BOTTOM_SHEET_HALF_FRACTION * 100}%`
  // A collapsed sheet's sections are clipped away; keep them out of the tab
  // order and the accessibility tree too (inert is not a React 18 prop).
  useEffect(() => {
    scrollContainerRef.current?.toggleAttribute("inert", isBottomSheet && !isSidebarOpen)
  }, [isBottomSheet, isSidebarOpen])

  useMemo(() => {
    document.documentElement.classList.toggle("dark", theme === "dark")
  }, [theme])

  return (
    <>
    <TooltipProvider delay={0} timeout={0}>
      {/* A closed sidebar only HIDES the card (below): unmounting it took
          every tool's map listeners with it, so the Elevation Picker, Sun
          Shadow and the georeferencer stopped answering taps the moment the
          panel closed - on a phone, where the panel covers the map and has to
          be closed to reach it, the picker could never work at all. */}
      {!isSidebarOpen && !isBottomSheet && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button variant="secondary" size="icon" className="absolute right-4 top-4 cursor-pointer" data-picture-hide="panel" onClick={() => setIsSidebarOpen(true)}>
                <PanelRightOpen className="h-5 w-5" />
              </Button>
            }
          />
          <TooltipContent>
            <p>Open sidebar</p>
          </TooltipContent>
        </Tooltip>
      )}

      {/* The header (title + fold-all/home/settings/close buttons) lives OUTSIDE
          the scrolling area entirely now, as its own flex sibling — a real,
          non-scrolling element rather than `sticky`. That's what actually fixes
          the "button group shifts left/right when the scrollbar pops in/out"
          issue: previously the header was `sticky` INSIDE the scrolling div, so
          its own layout width was still computed against that div's content box,
          which shrank/grew a few pixels whenever a real scrollbar appeared. Now
          only the plain content div below the header scrolls, and the header's
          width comes from Card's own (fixed, scrollbar-independent) box.
          Card owns the rounded corners directly (no separate clipping wrapper
          needed) — its scrollbar, produced by the nested content div, sits well
          inside Card's own padding rather than flush against Card's rounded
          edge, so it never has the old "scrollbar squares off the corner"
          problem despite Card itself carrying `overflow-hidden`. */}
      <Card
        id="tour-sidepanel"
        data-sheet-snap={isBottomSheet ? (isSidebarOpen ? sheetSnap : "collapsed") : undefined}
        className={cn(
          "absolute z-50 overflow-hidden flex flex-col p-0 gap-0 backdrop-blur-[2px] text-base",
          isBottomSheet
            // The bottom sheet: full width along the app's bottom edge, its
            // height from the snap (or the finger, while dragged). The safe
            // area pads the bottom, so the collapsed bar clears the iPhone
            // home indicator.
            ? cn(
              "left-0 right-0 bottom-0 rounded-t-2xl rounded-b-none border-x-0 border-b-0 shadow-[0_-4px_16px_rgba(0,0,0,0.12)] pb-[env(safe-area-inset-bottom)]",
              sheetDragPx == null ? "transition-[height,background-color] duration-200 ease-out" : "transition-[background-color] duration-150",
            )
            : cn(
              "right-0 top-0 bottom-0 w-80 rounded-none",
              "sm:right-4 sm:top-4 sm:bottom-4 sm:w-96 sm:rounded-xl",
              "transition-[background-color] duration-150",
            ),
          transparentUi && activeSlider
            ? "bg-background/20"
            : "bg-background/95",
          !isSidebarOpen && !isBottomSheet && "hidden",
        )}
        style={isBottomSheet ? { height: sheetHeight } : undefined}
        aria-hidden={(!isSidebarOpen && !isBottomSheet) || undefined}
      >
        {isBottomSheet && <div ref={safeAreaProbeRef} aria-hidden className="absolute left-0 bottom-0 w-0 h-[env(safe-area-inset-bottom)] pointer-events-none" />}
        {/* In the sheet, the grab handle and the title bar are one drag
            zone (touch-action none: the browser must not scroll or zoom
            under the finger); the title and the icon buttons keep their taps. */}
        <div
          ref={sheetBarRef}
          className={cn("shrink-0", isBottomSheet && "touch-none select-none")}
          onPointerDown={isBottomSheet ? onSheetPointerDown : undefined}
          onPointerMove={isBottomSheet ? onSheetPointerMove : undefined}
          onPointerUp={isBottomSheet ? (e) => onSheetPointerEnd(e) : undefined}
          onPointerCancel={isBottomSheet ? (e) => onSheetPointerEnd(e, true) : undefined}
        >
        {isBottomSheet && (
          <div
            data-sheet-handle
            role="button"
            tabIndex={0}
            aria-label={isSidebarOpen ? "Collapse the panel (drag to resize)" : "Expand the panel (drag to resize)"}
            aria-expanded={isSidebarOpen}
            onKeyDown={onSheetKeyDown}
            className="flex h-6 items-center justify-center cursor-grab active:cursor-grabbing"
          >
            <div className="h-1.5 w-10 rounded-full bg-muted-foreground/40" />
          </div>
        )}
        <div className={cn("shrink-0 flex items-center justify-between px-4 pb-3 border-b", isBottomSheet ? "pt-0" : "pt-4")}>
          <Tooltip>
            <TooltipTrigger
              render={
                <h2
                  id="tour-mode-label"
                  className="flex items-center gap-1.5 text-xl font-semibold cursor-pointer hover:text-muted-foreground"
                  onClick={() => setIsModePickerOpen(true)}
                >
                  {activeProjectConfig?.name || (historicalMode ? "Historical Satellite" : remMode ? "River REM" : "Terrain Viewer")}
                  <ArrowLeftRight className="h-4 w-4 shrink-0 opacity-60" />
                </h2>
              }
            />
            <TooltipContent>
              <p>Switch mode</p>
            </TooltipContent>
          </Tooltip>
          <ModePicker open={isModePickerOpen} onOpenChange={setIsModePickerOpen} mode={appMode} onSelect={handleSelectMode} />
          <div className="flex gap-1 items-center">
            <TooltipIconButton
              icon={allFolded ? ChevronsUpDown : ChevronsDownUp}
              tooltip={allFolded ? "Expand all sections" : "Fold all sections"}
              onClick={handleFoldExpandAll}
            />
            {/* Also in the Visualization Modes section header, next to its
                pin. This copy exists because that header scrolls away with
                the list, and the picker is how you change layer from
                anywhere in the panel. */}
            {!historicalMode && (
              <TooltipIconButton
                icon={Layers}
                tooltip="Data layers: every visualization mode, with a picture"
                onClick={() => setIsDataLayersOpen(true)}
              />
            )}
            {/* The same link as in the Settings dialog's header, one click
                away. Relative "docs/" for the same reason as there. */}
            <TooltipIconButton icon={BookOpen} tooltip="Documentation" href="docs/overview/" />
            <DataLayersModal open={isDataLayersOpen} onOpenChange={setIsDataLayersOpen} state={state} setState={setState} />
            <SettingsDialog isOpen={isSettingsOpen} onOpenChange={setIsSettingsOpen} state={state} setState={setState} historicalMode={historicalMode}/>
            {/* The one Library dialog the libraries render into (sample-sources-modal.tsx); the Vector tab is its child. */}
            <LibraryDialogHost><VectorLibraryPanel mapRef={mapRef} terrainTab={!historicalMode} state={state} setState={setState} /></LibraryDialogHost>
            {isBottomSheet ? (
              <TooltipIconButton
                icon={isSidebarOpen ? PanelBottomClose : PanelBottomOpen}
                tooltip={isSidebarOpen ? "Collapse the panel" : "Expand the panel"}
                onClick={toggleSheet}
              />
            ) : (
              <TooltipIconButton
                icon={PanelRightClose}
                tooltip="Close sidebar"
                onClick={() => setIsSidebarOpen(false)}
              />
            )}
          </div>
        </div>
        </div>

        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          // min-h-0 is required for a flex child to actually shrink below its
          // content's natural height — without it, overflow-y-auto here would
          // never kick in and this div would just keep growing Card taller.
          className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 pt-4 pb-4 space-y-2"
          style={{ maskImage: scrollMask, WebkitMaskImage: scrollMask }}
        >
        {/* The top sections under a "General" group row like the others
            (Jonathan, 2026-10-12), folding them together. */}
        <MacroSeparator label="General" isOpen={groupOpen("General")} onToggle={() => toggleMacroGroup("General")} />
        {groupOpen("General") && (
          <>
        <GeneralSettings state={state} setState={setState} isOpen={sectionOpen.general} onOpenChange={toggle("general")} historicalMode={historicalMode} mapRef={mapRef} onGoHome={handleGoHome} />
        {/* Compare and Blend sits right under General Settings in historical
            mode, where comparing dates is the point, and under Visualization
            Modes in terrain mode, where picking what to draw comes first. */}
        {historicalMode && (
          <ComparisonMixSection state={state} setState={setState} isOpen={sectionOpen.comparisonMix} onOpenChange={toggle("comparisonMix")} historicalMode={historicalMode} mapRef={mapRef} />
        )}
        {!historicalMode && (
          <>
            <VisualizationModesSection state={state} setState={setState} isOpen={sectionOpen.visualizationModes} onOpenChange={toggle("visualizationModes")} />
            <ComparisonMixSection state={state} setState={setState} isOpen={sectionOpen.comparisonMix} onOpenChange={toggle("comparisonMix")} historicalMode={historicalMode} mapRef={mapRef} />
          </>
        )}
        {!hiddenSections.includes("bookmarks") && (
          <BookmarksSection state={state} setState={setState} mapRef={mapRef} isOpen={sectionOpen.bookmarks} onOpenChange={toggle("bookmarks")} />
        )}
        <DownloadSection state={state} setState={setState} getMapBounds={getMapBounds} getSourceConfig={getSourceConfig} mapRef={mapRef} isOpen={sectionOpen.download} onOpenChange={toggle("download")} historicalMode={historicalMode} />
          </>
        )}
        {/* In rem mode always; in terrain mode while River REM is ticked. */}
        {remSections && <RiverRemSections state={state} setState={setState} draw={draw} />}
        {/* Whole "Sources" group (label+chevron row AND its sections) is hidden
            when the project config hides source panels — otherwise the chevron/
            label row would sit there with nothing to expand. Historical mode
            has the same group without the terrain-source picker (only basemap
            imagery is a valid "source" there): Basemaps and Overlays, then
            Sources Coverage, between General and Tools. */}
        {!hideSourcePanels && !historicalMode && (
          <>
            <MacroSeparator label="Sources" isOpen={groupOpen("Sources")} onToggle={() => toggleMacroGroup("Sources")} />
            {groupOpen("Sources") && (
              <>
                <TerrainSourceSection state={state} setState={setState} getTilesUrl={getTilesUrl} getMapBounds={getMapBounds} mapRef={mapRef} isOpen={sectionOpen.terrainSource} onOpenChange={toggle("terrainSource")} />
                <RasterBasemapSection state={state} setState={setBasemapState} mapRef={mapRef} isOpen={sectionOpen.rasterBasemap} onOpenChange={toggle("rasterBasemap")} withSeparator={!hiddenSections.includes("sourceInfo")} />
                {/* Coverage footprints and provenance of what is on screen:
                    a Sources matter, next to the pickers it informs. */}
                {!hiddenSections.includes("sourceInfo") && (
                  <SourceInfoSection state={state} setState={setState} mapRef={mapRef} historicalMode={historicalMode} isOpen={sectionOpen.sourceInfo} onOpenChange={toggle("sourceInfo")} withSeparator={false} />
                )}
              </>
            )}
          </>
        )}
        {!hideSourcePanels && historicalMode && (
          <>
            <MacroSeparator label="Sources" isOpen={groupOpen("Sources")} onToggle={() => toggleMacroGroup("Sources")} />
            {groupOpen("Sources") && (
              <>
                <RasterBasemapSection state={state} setState={setState} mapRef={mapRef} isOpen={sectionOpen.rasterBasemap} onOpenChange={toggle("rasterBasemap")} withSeparator={!hiddenSections.includes("sourceInfo")} historicalMode />
                {!hiddenSections.includes("sourceInfo") && (
                  <SourceInfoSection state={state} setState={setState} mapRef={mapRef} historicalMode={historicalMode} isOpen={sectionOpen.sourceInfo} onOpenChange={toggle("sourceInfo")} withSeparator={false} />
                )}
              </>
            )}
          </>
        )}
        {/* The whole Options group (contours/hillshade/hypso/relief/terrain
            analysis/lighting/background) is terrain-only — historical mode has
            no elevation source to derive any of it from. */}
        {!historicalMode && !remMode && optionsHasContent && (
          <MacroSeparator label="Options" isOpen={groupOpen("Options")} onToggle={() => toggleMacroGroup("Options")} />
        )}
        {!historicalMode && !remMode && optionsHasContent && groupOpen("Options") && (
          <>
            {!hiddenSections.includes("contour") && (
              <ContourOptionsSection state={state} setState={setState} isOpen={sectionOpen.contour} onOpenChange={toggle("contour")} mapRef={mapRef} />
            )}
            {/* Native Hillshade sits between Contours and Elevation Hypso here,
                mirroring Visualization Modes' own list order (Raster Basemap,
                the only mode between them there, lives under Sources instead). */}
            <HillshadeOptionsSection state={state} setState={setState} isOpen={sectionOpen.hillshade} onOpenChange={toggle("hillshade")} />
            <HypsometricTintOptionsSection state={state} setState={setState} isOpen={sectionOpen.hypsometricTint} onOpenChange={toggle("hypsometricTint")} mapRef={mapRef} viewMapRefs={viewMapRefs} />
            {!hiddenSections.includes("reliefVisualization") && (
              <ReliefVisualizationOptionsSection
                state={state}
                setState={setState}
                isOpen={sectionOpen.reliefVisualization}
                onOpenChange={toggle("reliefVisualization")}
                terrainTileSize={getSourceConfig(state.sourceA)?.tileSize ?? 256}
                mapRef={mapRef}
                draw={draw}
              />
            )}
            {!hiddenSections.includes("terrainAnalysis") && (
              <TerrainAnalysisOptionsSection
                state={state}
                setState={setState}
                isOpen={sectionOpen.terrainAnalysis}
                onOpenChange={toggle("terrainAnalysis")}
              />
            )}
            {/* "Lighting Effects" (Matcap + Phong) is last in the Options group,
                after Terrain Analysis, matching Visualization Modes' own list
                order. */}
            <LightingEffectsOptionsSection state={state} setState={setState} isOpen={sectionOpen.lightingEffects} onOpenChange={toggle("lightingEffects")} />
            <BackgroundOptionsSection state={state} setState={setState} theme={theme} isOpen={sectionOpen.background} onOpenChange={toggle("background")} />
          </>
        )}
        {!historicalMode && !remMode && showDetectors && (
          <MacroSeparator label="Detectors" isOpen={groupOpen("Detectors")} onToggle={() => toggleMacroGroup("Detectors")} />
        )}
        {!historicalMode && !remMode && showDetectors && groupOpen("Detectors") && (
          <DetectorMoundsSection
            state={state}
            setState={setState}
            isOpen={sectionOpen.tellsDetector}
            onOpenChange={toggle("tellsDetector")}
            terrainTileSize={getSourceConfig(state.sourceA)?.tileSize ?? 256}
            mapRef={mapRef}
          />
        )}
        {!historicalMode && !remMode && showDetectors && <MacroSeparator />}
        {/* Single id spanning the separator AND every section below it (own
            "space-y-2" replicates the scroll container's own spacing, lost by
            wrapping — see controls-components.tsx) — so the product tour's
            own Tools step can spotlight the whole group as one block instead
            of just the separator's own thin label row. */}
        <div id="tour-tools-group" className="space-y-2 scroll-mt-[100px]">
          <MacroSeparator label="Tools" isOpen={groupOpen("Tools")} onToggle={() => toggleMacroGroup("Tools")} />
          {groupOpen("Tools") && (
            <>
              {/* Wrappers only exist to give the level-2 Tools walkthrough a
                  stable anchor per tool (product-tour.tsx's TOOLS_STEPS). */}
              <div id="tour-drawing-section" className="scroll-mt-[100px]">
                <TerraDrawSection draw={draw} mapRef={mapRef} isOpen={sectionOpen.drawing} onOpenChange={toggle("drawing")} />
              </div>
              {/* Elevation Picker reads elevation off the active terrain (DEM)
                  source — meaningless in historical mode, which has none. */}
              {!historicalMode && !hiddenSections.includes("elevationPicker") && (
                <div id="tour-elevation-picker-section" className="scroll-mt-[100px]">
                  <ElevationPickerSection state={state} setState={setState} mapRef={mapRef} viewMapRefs={viewMapRefs} draw={draw} isOpen={sectionOpen.elevationPicker} onOpenChange={toggle("elevationPicker")} />
                </div>
              )}
              {!hiddenSections.includes("sunShadowCalculator") && (
                <div id="tour-sun-shadow-section" className="scroll-mt-[100px]">
                  <SunShadowCalculatorSection state={state} setState={setState} mapRef={mapRef} viewMapRefs={viewMapRefs} draw={draw} isOpen={sectionOpen.sunShadowCalculator} onOpenChange={toggle("sunShadowCalculator")} />
                </div>
              )}
              {!hiddenSections.includes("georef") && state.georefBeta && (
                <div id="tour-georef-section" className="scroll-mt-[100px]">
                  <GeorefSection state={state} setState={setState} mapRef={mapRef} isOpen={sectionOpen.georef} onOpenChange={toggle("georef")} />
                </div>
              )}
              {/* In every mode: historical mode has no terrain to fly through,
                  but a still camera stepping the timeline's dates is a
                  timelapse (Animation → Timelapse in the docs). */}
              <div id="tour-animation-section" className="scroll-mt-[100px]">
                <AnimationSection
                  mapRef={mapRef}
                  viewMapRefs={viewMapRefs}
                  isOpen={sectionOpen.animation}
                  onOpenChange={toggle("animation")}
                  appState={state}
                  setAppState={setAppState}
                  setAppStateSafe={setAppState}
                  withSeparator={false}
                />
              </div>
            </>
          )}
        </div>
        <FooterSection isOpen={sectionOpen.footer} onOpenChange={toggle("footer")} />
        </div>
      </Card>
    </TooltipProvider>
    {/* One return for both states, so the tour stays mounted across an
        isSidebarOpen flip the tour itself triggers (product-tour.tsx). */}
    <ProductTour state={state} setState={setState} switchAppMode={handleSelectMode} mapRef={mapRef} />
    </>
  )
}