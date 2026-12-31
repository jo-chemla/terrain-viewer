"use client"

import { registerHostDownFix } from "@/lib/host-health"
import { gpuLevelCache, gpuStats } from "@iconem/dem-core"
import { openSettingsAt } from "@/lib/toast-actions"
import { BuildingShadowLayer } from "@/components/LayersAndSources/BuildingShadowLayer"
import { LandmarksLayers } from "@/components/LayersAndSources/LandmarksLayers"
import { LANDMARK_SOURCE_IDS } from "@/lib/landmark-sources"
import { CatalogFootprintsLayer } from "@/components/LayersAndSources/CatalogFootprintsLayer"
import { TimelineItemOutlinesLayer } from "@/components/LayersAndSources/TimelineItemOutlinesLayer"
import { solarPosition } from "@/lib/solar-position"
import { utcOffsetHoursAt, utcInstantForDayOfYear } from "@/lib/timezone"
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useQueryStates, parseAsBoolean, parseAsString, parseAsFloat, parseAsInteger, parseAsStringLiteral, parseAsArrayOf } from "nuqs"
import Map, {
  type MapRef,
  ScaleControl,
  type ViewStateChangeEvent,
} from "react-map-gl/maplibre"
import { TerrainControlPanel, isSidebarOpenAtom } from "./TerrainControlPanel/TerrainControlPanel"
import { ToastHost, pushToast } from "@/components/ui/toast"
import { PosterExport } from "@/components/PosterExport"
import { slidePadding } from "@/lib/poster"
import { stateField } from "@/lib/app-state"
import { ensureTitilerReachable, needsTitiler, TITILER_CACHE_KEY } from "@/lib/titiler-health"

import GeocoderControl from "./MapControls/GeocoderControl"
import NavigationControlThemed from "./MapControls/NavigationControlThemed"
import AttributionControlCollapsed from "./MapControls/AttributionControlCollapsed"
import FullscreenControlThemed from "./MapControls/FullscreenControlThemed"
import OpenInNewTabControl, { isInIframe } from "./MapControls/OpenInNewTabControl"
import GeolocateControlThemed from "./MapControls/GeolocateControlThemed"
import { GEOREF_TYPE_IDS } from "@/lib/georef"
import { mapZoomLimits } from "@/lib/map-zoom-limits"
import { parseVizViews, viewDrawsMode, viewDrawsTerrain, distinctModeLabels, allModeLabels } from "@/lib/viz-views"
import { COLOR_RAMP_IDS, computePropertyRampExpression, parseAsCustomRampStops, DEFAULT_SLOPE_CUSTOM_STOPS, DEFAULT_SHAPE_INDEX_CUSTOM_STOPS, rampSessionOverridesAtom } from "@/lib/color-ramps"
import {HILLSHADE_METHODS, type TerrainSource } from "@/lib/terrain-types"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import {
  mapboxKeyAtom, maptilerKeyAtom, hereKeyAtom, planetKeyAtom, customTerrainSourcesAtom, titilerEndpointAtom, customBasemapSourcesAtom, customVectorSourcesAtom, highResTerrainAtom,
  viewportCenterAtom, activeProjectConfigAtom, activeViewAtom, useCogProtocolVsTitilerAtom, cacheVizTilesAtom, cesiumIonKeyAtom, cesiumDetailOffsetAtom, tellsBetaEnabledAtom, georefBetaEnabledAtom,
  appModeAtom, type AppMode, isHistoricalHostname, isRemHostname, isProdHostname,
  type CustomTerrainSource, type CustomBasemapSource, terrainLibraryOpenAtom, basemapLibraryOpenAtom, vectorLibraryOpenAtom, modeColorRampsAtom, addTerrainSourceOpenAtom, dataLayersModalOpenAtom, timelineWindowRequestAtom, shadowLiveUnsupportedAtom, historicalTimelineSyncAtom, mapBoundsAtom, MAP_BOUNDS_DEFAULTS, verticalFovAtom, clampVerticalFov, maxPitchAtom, clampMaxPitch, cameraUnderTerrainAtom, narrowLensTilesAtom, coverageVisibleAtom, isSettingsStreamingOpenAtom, isSettingsBetaOpenAtom, posterSlideAtom } from "@/lib/settings-atoms"
import { setCameraUnderTerrain } from "@/lib/camera-under-terrain"
import { setNarrowLensTiles } from "@/lib/narrow-lens-tiles"
import { hydrateAllPersistedCogs, localFileId, localFileVersionAtom } from "@/lib/local-file-store"
import { withTileResultCache, setTileResultCacheEnabled } from "@/lib/tile-result-cache"
import { withSlowTileStats, resetSlowTileProgress } from "@/lib/tile-timing-stats"
import { builtinBasemap } from "@/lib/basemap-sources"
import { autoFence, bufferBounds, keepViewInside, keepZoomAllowed, resolveCustomSourceBounds, outsideFence, statedFootprint, viewBox, type FenceFootprint, type FenceLayer, type LngLatBoundsTuple } from "@/lib/max-bounds"
import { findVectorSource, resolveVectorUrl, appFileUrl } from "@/lib/vector-sources"
import { tiltHint } from "@/lib/tilt-hint"
import { vectorDatasetExtent, geometriesBounds } from "@/lib/dataset-extent"
import { drawingFeaturesAtom, drawingsVisibleAtom } from "./TerrainControlPanel/TerraDrawSystem"
import { sectionOpenAtom } from "./TerrainControlPanel/TerrainControlPanel"
import { getProjectConfig } from "@/lib/project-config"
import { useTheme } from "@/lib/controls-utils"
import { onEmbedTheme } from "@/lib/embed-bridge"
import { useBingCaptureDate } from "@/lib/bing"
import { track } from "@/lib/analytics"
import { isWorldwideDefault, findTerrainSource, withWorldwideDefaults } from "@/lib/terrain-catalog"
import { BUILTIN_TERRAIN_SOURCES } from "@/lib/terrain-sources"
import { BUILTIN_BASEMAP_OPTIONS, BASEMAP_SHORT_LABELS } from "./TerrainControlPanel/raster-basemap-section"
import { terrainShortLabel } from "@/lib/terrain-sources"
import { HistoricalTimelinePanel, SOURCE_CONFIG } from "./TerrainControlPanel/historical-timeline-panel"
import { isHistoricalSourceActive, resolveActiveHistoricalSource, TIMELINE_SOURCE_IDS, timelineSourceOn } from "@/lib/historical-sources"
import { isEliBasemapId } from "@/lib/eli-timeline"
import { rebuildTerrainOnContextRestore } from "@/lib/webgl-context-loss"
import { isCatalogBasemapId, catalogBasemap, catalogTick, catalogStatusAtom, historicalTimelineGroupOn, resolveCatalogSourceId } from "@/lib/timeline-catalogs"
import { itemRefOf } from "@/lib/catalog-item-ref"
import { sourceLabelParts, viewSourceLabels, type SourceLabelParts } from "@/lib/view-source-label"
import { useEsriLiveCaptureDate } from "@/lib/wayback"
import { LIGHT_TILE_THROTTLE_MS, useDebouncedValue, useThrottledValue } from "./TerrainControlPanel/use-debounced-state"
import customSourcesData from "@/lib/custom-sources.json"

const SAMPLE_TERRAIN_SOURCES = customSourcesData["SAMPLE_TERRAIN_SOURCES"] as CustomTerrainSource[]
const BUILTIN_TERRAIN_IDS = new Set(BUILTIN_TERRAIN_SOURCES.map((s) => s.id))
const SAMPLE_BASEMAP_SOURCES = customSourcesData["SAMPLE_BASEMAPS_SOURCES"] as CustomBasemapSource[]
import { MinimapInternal } from "./MapControls/MinimapControl";
import { LightControlOverlay } from "./MapControls/LightControlOverlay";
import { HistogramMatchFilter } from "./MapControls/HistogramMatchFilter";
import { COLOR_SPACES } from "@/lib/histogram-matching";
import { HistoricalTimelineToggle } from "./MapControls/HistoricalTimelineToggle";
import { SplitPill } from "./MapControls/SplitResizeHandle";
import { useIsMobile, useIsBottomSheet } from '@/hooks/use-mobile'
import { getSidebarFootprintPx, MAP_CTRL_EDGE_MARGIN_PX, splitRatioAtom, SPLIT_RATIO_MIN, SPLIT_RATIO_OVERLAY_MIN, SPLIT_RATIO_MAX, clamp, historicalTimelinePanelHeightAtom, sideColorOverridesAtom, colorizeMapBordersAtom, colorizeMapBordersInsetAtom, timelineActiveSideAtom, timelineActiveOverlayAtom, profileDockHeightAtom, profileDockLiftPx, bottomSheetBarHeightAtom, BOTTOM_SHEET_HALF_FRACTION, BOTTOM_SHEET_STACK_GAP_PX, BOTTOM_SHEET_EDGE_MARGIN_PX } from "@/lib/layout-constants"
import { ArrowLeftRight, X } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { URL_KEYS, getUrlParam } from "@/lib/url-keys"
import { findUnknownSourceIds, unknownSourceMessages } from "@/lib/unknown-source-ids"
import { reloadIntoNewerBuild } from "@/lib/newer-build"
import { bookmarksAtom, mergeImportedBookmarks, type Bookmark } from "@/lib/bookmarks"
import { COVERAGE_ID_ALIASES, coverageGroups, parseAsCoverageOverlays } from "@/lib/coverage-overlays"
import { GRID_LAYOUTS, visibleViews, GRID_LAYOUT_IDS, VIEW_IDS, viewFieldName, sharedBasemapForViewA, sourceFieldName, permuteViewsUpdates, bottomRightView, rightmostViewsPerRow, SPLIT_STYLES, splitBlendCss, compositeSteps, compositeUsesEdges, effectiveSideColor, tintedCompositeOn, edgeFilterPrimitives, EDGE_FILTER_ID, EDGE_FILTER_A_ID, BLEND_MODES, type ViewId, type GridLayoutId } from "@/lib/grid-layouts"
import { cn } from "@/lib/utils"

import * as maplibregl from 'maplibre-gl'
import { getTransform, ensureLegacyTransform, styleLoaded, terrainTileCache } from '@/lib/maplibre-internals'
import { ARRIVAL_QUANTILES, viewElevationRange } from '@/lib/hypso-view-range'
import { registerProtocol } from '@/lib/protocol-registry'
import { GLYPH_SCHEME, glyphProtocol } from '@/lib/style-overlay'
// Region readers (WMS, VRT, difference) for exports: see lib/region-readers.ts.
import '@/lib/region-readers'
import { isPosePlaybackActive } from '@/components/TerrainControlPanel/CameraUtilities'
import { applyBoundedView, registerFenceAllViews, registerFenceEscape, sanitizeBounds } from '@/lib/underzoom'
import { cogProtocol, getCogMetadata } from '@geomatico/maplibre-cog-protocol'
import { cogContourProtocol } from '@/lib/cog-contour-protocol'
import { float32demProtocol } from '@/lib/float32dem-protocol'
import { vrtProtocol } from '@/lib/vrt-protocol'
import { slopeProtocol } from '@/lib/slope-protocol'
import { demDiffProtocol } from '@/lib/demdiff-protocol'
import { lercProtocol } from '@/lib/lerc-protocol'
import { quantizedMeshProtocol, setCesiumIonToken, setQuantizedMeshDetailOffset } from '@/lib/quantized-mesh-protocol'
import { pmtilesTile } from '@/lib/pmtiles-readers'
import { aspectProtocol } from '@/lib/aspect-protocol'
import { triProtocol } from '@/lib/tri-protocol'
import { curvatureProtocol } from '@/lib/curvature-protocol'
import { tpiProtocol } from '@/lib/tpi-protocol'
import { roughnessProtocol } from '@/lib/roughness-protocol'
import { lrmProtocol, lrmMetricOf, LRM_METRIC_DEFAULT_SCALES, LRM_METRIC_DEFAULT_WEIGHTS } from '@/lib/lrm-protocol'
import { riverRemProtocol } from '@/lib/river-rem-protocol'
import { riverRemShownAtom, riverRemOn } from '@/lib/river-rem-atoms'
import { RiverRemLayers } from './RiverRem/RiverRemLayers'
import { lumaProtocol } from '@/lib/luma-protocol'
import { isobandProtocol } from '@/lib/isoband-protocol'
import { unpaperProtocol } from '@/lib/unpaper-protocol'
import { deshadowProtocol, DESHADOW_SHOWS, type DeshadowSettings } from '@/lib/deshadow-protocol'
import { DESHADOW_METHODS } from '@/lib/deshadow'
import { tileTransformProtocol } from '@/lib/tile-transform-protocol'
import { epsg3395Protocol, epsg4326Protocol } from '@/lib/epsg3395-protocol'
import { googleTimelapseProtocol } from '@/lib/google-timelapse'
import { pcMosaicProtocol } from '@/lib/pc-mosaic'
import { glihtProtocol } from '@/lib/gliht-protocol'
import { captureProtocol } from '@/lib/capture-mosaic'
import { planetTileProtocol } from '@/lib/planet-tiles'
import { ISOLINE_MEASURE_IDS } from '@/lib/isoline-measures'
import { IsolineLayers } from './LayersAndSources/IsolineLayers'
import { parseSourceNames, parseSourceMeta } from '@/lib/portable-share-url'
import { useCogCaptureDates } from "@/lib/use-cog-capture-dates"
import { blobnessProtocol } from '@/lib/blobness-protocol'
import { svfProtocol } from '@/lib/svf-protocol'
import { opennessProtocol } from '@/lib/openness-protocol'
import { localDominanceProtocol } from '@/lib/local-dominance-protocol'
import { tellsProtocol, MOUND_GPU_POLICY } from '@/lib/tells-protocol'
import { normalsProtocol } from '@/lib/normals-protocol'
import { matcapProtocol } from '@/lib/matcap-protocol'
import { phongProtocol } from '@/lib/phong-protocol'
import { shadowProtocolLatestLight } from '@/lib/shadow-protocol'
import { MATCAP_TEXTURES, DEFAULT_MATCAP_ID } from '@/lib/matcap-textures'

import { TerrainSources, RasterBasemapSource, OverlayBasemapSources, SlopeSource, AspectSource, TriSource, CurvatureSource, TpiSource, LrmSource, NdsmSource, RoughnessSource, ShapeIndexSource, BlobnessSource, EigenRatioSource, OrientationSource, SvfSource, OpennessSource, LocalDominanceSource, TellsSource, MatcapSource, PhongSource, ShadowSource } from "./LayersAndSources/MapSources"
import { PhongLiveGlLayer } from "./LayersAndSources/PhongLiveGlLayer"
import { ShadowLiveGlLayer } from "./LayersAndSources/ShadowLiveGlLayer"
import { ProfileDock } from "./ProfileDock"
import { MatcapLiveGlLayer } from "./LayersAndSources/MatcapLiveGlLayer"
import {
  LayerOrderSlots,
  RasterLayer,
  OverlayBasemapLayers,
  BackgroundLayer,
  HillshadeLayer,
  MatcapRasterLayer,
  PhongRasterLayer,
  ShadowRasterLayer,
  ColorReliefLayer,
  SlopeReliefLayer,
  AspectReliefLayer,
  TriReliefLayer,
  CurvatureReliefLayer,
  TpiReliefLayer,
  LrmReliefLayer,
  NdsmReliefLayer,
  RoughnessReliefLayer,
  ShapeIndexReliefLayer,
  BlobnessReliefLayer,
  EigenRatioReliefLayer,
  OrientationReliefLayer,
  SvfReliefLayer,
  OpennessReliefLayer,
  LocalDominanceReliefLayer,
  TellsMarkersLayer,
  TellsUnfilteredLoaderLayer,
  TellsInspectPopup,
  TELLS_MEASURED_SCALE_MULTIPLIER_DEFAULT,
  PlaneSlicerLayer,
  GeorefImageLayer,
  LAYER_SLOTS,
  computeHillshadePaint,
  computeColorReliefPaint,
  computePlaneSlicerPaint,
} from "./LayersAndSources/MapLayers"
import { ContoursLayer } from "./LayersAndSources/ContoursLayer"
import { MODE_RELIEF } from "@/lib/mode-relief"
import { GraticuleLayer } from "./LayersAndSources/GraticuleLayer"
import { CoverageOverlayLayer } from "./LayersAndSources/CoverageOverlayLayer"
import { VectorOverlayLayers } from "./LayersAndSources/VectorOverlayLayers"
import { IteratorHighlightLayer } from "./LayersAndSources/IteratorHighlightLayer"
import { DrawingLabelsLayer } from "./LayersAndSources/DrawingLabelsLayer"
import { IteratorChevrons } from "./MapControls/IteratorChevrons"

import { createParser } from 'nuqs'
import { parseAsColor } from "@/lib/nuqs-parser-color"

const parseAsFloatPrecise = createParser({
  parse: (value) => {
    const num = parseFloat(value)
    return isNaN(num) ? null : parseFloat(num.toFixed(6)) // 4 decimals
  },
  serialize: (value) => value.toFixed(4)
})

// Not exported: a non-component export here breaks React Fast Refresh (Vite
// falls back to full remounting this whole tree on every edit), which was
// causing spurious mid-teardown crashes in ContoursLayer/TerraDraw during dev.
const VIEW_MODES = ['2d', 'globe', '3d'] as const
const APP_MODES = ['terrain', 'historical', 'rem'] as const
// Shared by both the CSS-var minimap/scale clearance (see
// measuredPanelClearance below) and the camera bottom-padding correction
// (mapPaddingFor) — one gap value, not two independently-guessed ones.
const PANEL_CLEARANCE_GAP_PX = 16
// Shared by the map-padding ease and the pane-geometry CSS transition, so the
// camera's vanishing-point shift and the panes' own resize stay in step when a
// side/bottom panel opens or closes.
const PADDING_EASE_MS = 200
// How far the camera's target height may sit off the ground under it before
// the terrain settle bothers re-anchoring (metres). Sized to be well below
// anything visible at normal pitch/zoom, while still being comfortably above
// the sub-metre wobble between one re-anchor's chosen center and the next —
// see resettleTerrainElevation for why an exact test would never converge.
const ELEVATION_SETTLE_EPSILON_M = 1
// 'shape-index' stays a valid internal curvature:// mode (ShapeIndexSource
// below reads it directly) even though nothing in the UI exposes setting
// curvatureMode to it anymore — it moved to its own standalone toggle instead
// of living in Curvature's mode dropdown.
const CURVATURE_MODES = ['combined', 'profile', 'plan', 'det-hessian', 'casorati', 'shape-index'] as const
const OPENNESS_MODES = ['positive', 'negative'] as const
const HORIZON_PRECISIONS = ['precise', 'fast'] as const
// The local relief model's smoothing: an ancestor tile of the pyramid (a
// radius in pixels), or Gaussians whose radii are in metres (lib/lrm-protocol.ts).
const LRM_METHODS = ['pyramid', 'gaussian'] as const
// Shared by Plane Slicer, Contours, and the Elevation Picker — all three read
// elevation off either real altitude ("absolute") or LRM's height above/below
// the local neighborhood mean ("lrm", see lib/lrm-protocol.ts).
const PLANE_SLICER_REFERENCE_MODES = ['absolute', 'lrm'] as const
const PLANE_SLICER_SIDES = ['above', 'below'] as const
const TELLS_STYLES = ['outline', 'byBlobness', 'byPlan', 'byDetHessian', 'byLrm'] as const
const TELL_VETO_RESOLUTIONS = ['fine', 'coarse'] as const
const TELLS_POLARITIES = ['mounds', 'pits', 'both'] as const
const TELLS_METHODS = ['lrm', 'dog'] as const

function matcapUrlFor(textureId: string): string {
  return (MATCAP_TEXTURES.find((t) => t.id === textureId) ?? MATCAP_TEXTURES.find((t) => t.id === DEFAULT_MATCAP_ID)!).url
}

// The full nuqs parser config for every field this app persists to the URL —
// hoisted to module scope (rather than inline inside useQueryStates below) so
// lib/bookmarks.ts's restoreBookmarkInPlace can reuse the exact same parsers to
// turn a saved query string back into typed state without a page reload.

// Tiles that never land, or land too slowly. MapLibre keeps every raster
// request in one queue of 16 and a custom protocol holds its slot for the
// whole handler, so a backlog of slow horizon-search tiles - or a service
// that stopped answering - leaves a layer loading with nothing to show.
// Nothing in the app can drain that queue; a reload can.
//
// Watched per source: a source that has not had ALL its tiles for
// STALL_AFTER_MS is stalled, whether or not some of its tiles landed in the
// meantime (a map-wide "nothing landed" never fired while SVF alone was
// stuck beside a busy basemap). Each stall is an episode: it ends when the
// source has every tile, or when the map moves (a pan or zoom asks for new
// tiles, so the clock starts over). One toast per episode, so a stall after
// a pan raises it again.
const STALL_AFTER_MS = 20_000
type StallWatch = { pendingSince: globalThis.Map<string, number>; toasted: Set<string>; timer: ReturnType<typeof setInterval> }
const stallWatchers = new WeakMap<object, StallWatch>()
const SOURCE_LABELS: Record<string, string> = {
  terrainSource: "Terrain", hillshadeSource: "Hillshade", "raster-basemap-source": "Basemap", "contour-source": "Contours",
  slopeSource: "Slope", aspectSource: "Aspect", curvatureSource: "Curvature", tpiSource: "TPI", triSource: "TRI",
  roughnessSource: "Roughness", lrmSource: "LRM", ndsmSource: "nDSM", svfSource: "SVF", opennessSource: "Openness",
  localDominanceSource: "Local Dominance", blobnessSource: "Blobness", eigenRatioSource: "Eigen Ratio",
  shapeIndexSource: "Shape Index", orientationSource: "Orientation", matcapSource: "Matcap", phongSource: "Phong",
  shadowSource: "Hard Shadows", tellsSource: "Mound Detector", tellsSourceUnfiltered: "Mound Detector",
}
/** "svfSource" -> "SVF"; an unlisted id is split into words and capitalised. */
const sourceLabel = (id: string) =>
  SOURCE_LABELS[id] ?? id.replace(/[-_]?[Ss]ource$/, "").replace(/[-_]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, (c) => c.toUpperCase())
function watchForStalledTiles(map: maplibregl.Map) {
  if (stallWatchers.has(map)) return
  const w: StallWatch = { pendingSince: new globalThis.Map(), toasted: new Set(), timer: 0 as unknown as ReturnType<typeof setInterval> }
  // New tiles requested: every open episode starts over.
  map.on("moveend", () => { w.pendingSince.clear(); w.toasted.clear() })
  map.on("remove", () => { clearInterval(w.timer); stallWatchers.delete(map) })
  w.timer = setInterval(() => {
    const now = Date.now()
    const managers = (map as unknown as { style?: { tileManagers?: Record<string, { loaded(): boolean }> } }).style?.tileManagers
    if (!managers) return
    const stalled: string[] = []
    let fresh = false
    // A source taken off the map ends its episode: back later (a hovered item's outline), it starts over.
    for (const id of w.pendingSince.keys()) if (!(id in managers)) { w.pendingSince.delete(id); w.toasted.delete(id) }
    for (const [id, tm] of Object.entries(managers)) {
      let loaded = true
      try { loaded = tm.loaded() } catch { continue }
      if (loaded) { w.pendingSince.delete(id); w.toasted.delete(id); continue }
      const since = w.pendingSince.get(id) ?? now
      w.pendingSince.set(id, since)
      if (now - since > STALL_AFTER_MS) {
        stalled.push(id)
        if (!w.toasted.has(id)) { w.toasted.add(id); fresh = true }
      }
    }
    if (!fresh) return
    const names = [...new Set(stalled.map(sourceLabel))]
    const list = names.map((n, i) => (
      <Fragment key={n}>{i > 0 && (i === names.length - 1 ? " and " : ", ")}<b className="text-popover-foreground">{n}</b></Fragment>
    ))
    pushToast({
      key: "tiles-stalled",
      tone: "warn", title: "Some tiles have stopped arriving",
      body: <>{list} {names.length === 1 ? "has" : "have"} been waiting on tiles for over 20 seconds. The source may be down, or the tile queue is wedged behind slow requests. Reloading keeps your view: it is all in the URL.</>,
      duration: 15000,
      action: { label: "Reload", onClick: () => window.location.reload() },
    })
  }, 5000)
  stallWatchers.set(map, w)
}

export const QUERY_STATE_PARSERS = {
    // Embed/project convenience params: `project` looks up a named preset in
    // lib/projects.json (see lib/project-config.ts); terrainUrl/basemapUrl let an
    // embedder point straight at a raw tile/COG URL without registering a custom
    // source first — see the embed-config effect below. Note this object's key
    // order does NOT control the resulting URL's param order (nuqs extends
    // whatever's already in location.search plus queued-update insertion order) —
    // `project` is put first in the actual URL via src/main.tsx's
    // processUrlSearchParams instead.
    project: parseAsString.withDefault(""),
    terrainUrl: parseAsString.withDefault(""),
    basemapUrl: parseAsString.withDefault(""),
    // Explicit source type for terrainUrl/basemapUrl when it's a raw URL (not an
    // existing source id) — type can't always be inferred from the URL shape alone
    // (e.g. a titiler VRT vs a plain COG both being a bare https URL). Falls back
    // to the existing includes("{z}") heuristic when omitted.
    terrainType: parseAsString.withDefault(""),
    basemapType: parseAsString.withDefault(""),
    viewMode: parseAsStringLiteral(VIEW_MODES).withDefault("3d"),
    // Which sidebar layout the ModePicker (TerrainControlPanel.tsx) shows —
    // "historical" strips it down to just basemap browsing. Shareable/
    // bookmarkable like every other field here; appModeAtom below only
    // remembers the last choice for a fresh session with no URL param.
    appMode: parseAsStringLiteral(APP_MODES).withDefault("terrain"),
    // Master split control — replaces the old plain splitScreen boolean.
    // "off" keeps every *A-only default exactly as before (no behavior change
    // for existing single-map bookmarks missing this param entirely).
    splitStyle: parseAsStringLiteral(SPLIT_STYLES).withDefault("off"),
    // Only meaningful once splitStyle !== "off"; "overlay" always behaves as
    // "2x1" regardless of this value (see the splitContainer render below).
    gridLayout: parseAsStringLiteral(GRID_LAYOUT_IDS).withDefault("2x1"),
    // "overlay"-only: pane B's CSS mix-blend-mode + opacity against pane A.
    splitBlendMode: parseAsStringLiteral(BLEND_MODES).withDefault("difference"),
    // Lets a picked blend mode be toggled off (falls back to plain "normal")
    // without losing/resetting it — a quick way to flip back and forth
    // between a blended and a plain overlay comparison for the same picked
    // mode, instead of re-selecting "Normal" and then the real mode again.
    splitBlendModeEnabled: parseAsBoolean.withDefault(false),
    overlayOpacity: parseAsFloat.withDefault(1.0),
    // Split gutter position (overlay clip boundary / side-by-side divider)
    // as a 0-1 ratio of the available width. Shareable/bookmarkable — but
    // the LIVE value during a drag stays in splitRatioAtom (jotai, also
    // the cross-session memory); this param seeds the atom once at load
    // and receives a debounced mirror of it (see the effects below), so
    // dragging the pill never spams URL/history updates per frame.
    splitRatio: parseAsFloat.withDefault(0.5),
    // "overlay"-only: "Match Colors (View A as reference)" — live-samples
    // both panes' CURRENTLY RENDERED canvases (whatever tiles are actually
    // loaded in the viewport, re-sampled at most once/second) and recolors
    // pane B onto pane A's histogram via a per-channel CSS LUT filter, so a
    // color-graded mismatch between two imagery sources doesn't read as a
    // seam under the overlay clip/blend. Applies to EVERY non-A active view
    // (overlay: just B; grid/side-by-side: each of B..H independently), all
    // matched onto A. See HistogramMatchFilter.tsx.
    matchColorsToA: parseAsBoolean.withDefault(false),
    // Which color space the matching above is computed/applied in — "rgb"
    // (default) is a live CSS filter; the others are a real per-pixel JS
    // conversion, capped to a low working resolution (see
    // HistogramMatchFilter.tsx's WORKING_MAX_DIM) since they're much more
    // expensive than the RGB path.
    matchColorsColorSpace: parseAsStringLiteral(COLOR_SPACES).withDefault("rgb"),
    // Compare and Blend's "Show Capture Date" toggle — a small per-view pill
    // for whichever views are actually on a dated historical source. "date"
    // shows just the formatted date; "source-date" prefixes it with that
    // source's short brand name (historical-timeline-panel.tsx's
    // SOURCE_CONFIG[...].shortLabel, e.g. "ESRI", "Google"). See the per-pane
    // render below for placement (bottom-left / bottom-center / top-center
    // depending on grid shape and whether the timeline panel is docked below it).
    // "auto" (the default) resolves to "source-date" while split/blend is
    // active and "off" otherwise — kept as a distinct literal (rather than
    // flipping the default) so an explicit "off" chosen by the user is never
    // resurrected by turning split back on. The sidebar toggle only ever
    // shows/writes the three explicit values (see comparison-mix-section.tsx).
    showCaptureDatePill: parseAsStringLiteral(["auto", "off", "date", "source-date"] as const).withDefault("auto"),
    // What a view's pill names in a split: "auto" only when the views differ
    // on it, "always", or "never" (Compare and Blend, Advanced).
    pillTerrain: parseAsStringLiteral(["auto", "always", "never"] as const).withDefault("auto"),
    pillBasemap: parseAsStringLiteral(["auto", "always", "never"] as const).withDefault("auto"),
    pillModes: parseAsStringLiteral(["auto", "always", "never"] as const).withDefault("auto"),
    sourceA: parseAsString.withDefault("mapterhorn"), // can have custom id in addition to @/lib/terrain-sources
    sourceB: parseAsString.withDefault("aws"),   // aws needs no API key, unlike maptiler/mapbox — safe default for a fresh visitor's first split view
    // C-H only ever matter for gridLayout "2x2"/"3x1"/"3x2"/"4x1"/"4x2" — same
    // shape as sourceA/B, just extra slots so bigger grids need no schema change.
    // All Mapterhorn like A (they used to alternate aws / mapterhorn /
    // maptiler, so "every view on Mapterhorn" wrote four params and a
    // keyless visitor's E and H asked for a MapTiler key).
    sourceC: parseAsString.withDefault("mapterhorn"),
    sourceD: parseAsString.withDefault("mapterhorn"),
    sourceE: parseAsString.withDefault("mapterhorn"),
    sourceF: parseAsString.withDefault("mapterhorn"),
    sourceG: parseAsString.withDefault("mapterhorn"),
    sourceH: parseAsString.withDefault("mapterhorn"),
    basemapSource: parseAsString.withDefault("esri"), // can have custom id in addition to @/lib/terrain-sources
    basemapPerView: parseAsBoolean.withDefault(true),
    basemapSourceA: parseAsString.withDefault("esri"),
    basemapSourceB: parseAsString.withDefault("google"),
    basemapSourceC: parseAsString.withDefault("esri"),
    basemapSourceD: parseAsString.withDefault("google"),
    basemapSourceE: parseAsString.withDefault("esri"),
    basemapSourceF: parseAsString.withDefault("google"),
    basemapSourceG: parseAsString.withDefault("esri"),
    basemapSourceH: parseAsString.withDefault("google"),
    // 'overlay'-role custom basemap sources currently stacked on top of the active
    // basemap (see basemap-byod-section.tsx's checkbox list), in both basemap
    // modes; view A's list, and every view's with basemapPerView off.
    overlayBasemapIds: parseAsArrayOf(parseAsString).withDefault([]),
    // Per-view overlay lists for split / grid layouts when basemapPerView is
    // on (view A keeps overlayBasemapIds), picked with the same grid toggle
    // as the per-view basemaps.
    overlayBasemapIdsB: parseAsArrayOf(parseAsString).withDefault([]),
    overlayBasemapIdsC: parseAsArrayOf(parseAsString).withDefault([]),
    overlayBasemapIdsD: parseAsArrayOf(parseAsString).withDefault([]),
    overlayBasemapIdsE: parseAsArrayOf(parseAsString).withDefault([]),
    overlayBasemapIdsF: parseAsArrayOf(parseAsString).withDefault([]),
    overlayBasemapIdsG: parseAsArrayOf(parseAsString).withDefault([]),
    overlayBasemapIdsH: parseAsArrayOf(parseAsString).withDefault([]),
    // Vector overlays (building footprints, lib/vector-sources.ts) by source
    // id, drawn above the shading and under the contours. Per view like the
    // raster overlays: view A's list is the plain one, B-H have their own
    // when basemapPerView is on. How each is drawn (flat or 3D, colors) is
    // local (vectorOverlayStylesAtom), not in a link.
    vectorOverlayIds: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsB: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsC: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsD: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsE: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsF: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsG: parseAsArrayOf(parseAsString).withDefault([]),
    vectorOverlayIdsH: parseAsArrayOf(parseAsString).withDefault([]),
    // Landmarks (components/LayersAndSources/LandmarksLayers.tsx, the
    // maplibre-landmarks library, three.js loaded only when this is on):
    // 3D models of open catalogs merged in one, Overture roofs on extruded Overture walls,
    // and trees from Protomaps tiles. Bring Your Own Data, Landmarks.
    showLandmarks: parseAsBoolean.withDefault(false),
    landmarksModels: parseAsBoolean.withDefault(true), // 3D models of landmarks, from the catalogs of landmarksSources
    landmarksSources: parseAsArrayOf(parseAsStringLiteral(LANDMARK_SOURCE_IDS)).withDefault([...LANDMARK_SOURCE_IDS]), // Model catalogs merged in one, a building in two drawn once: Open Landmarks, Barrelman, OpenCities, Codriver (all by default)
    landmarksRoofs: parseAsBoolean.withDefault(true), // Buildings: Overture buildings extruded (the name predates flat roofs)
    landmarksRoofStyle: parseAsStringLiteral(["real", "inferred", "flat"] as const).withDefault("real"), // Roofs of the buildings: real shapes and colors where Overture has them, the same plus a guessed shape on untagged buildings (inferred), or flat
    landmarksFacades: parseAsBoolean.withDefault(true), // Overture facade colors on the walls
    landmarksTrees: parseAsBoolean.withDefault(true), // Trees from Protomaps tiles with a Protomaps key, else from Overture's base theme (keyless)
    landmarksSeason: parseAsStringLiteral(["sun", "today", "spring", "summer", "autumn", "winter"] as const).withDefault("sun"), // Tree season; sun follows the light's day of year
    landmarksTreeDensity: parseAsFloat.withDefault(0.6), // Share of trees drawn, 0 to 1
    landmarksTheme: parseAsStringLiteral(["day", "dawn", "dusk", "night"] as const).withDefault("day"), // Lights and palettes of the 3D layers
    // The ONE scrubbed date (epoch ms) for whichever concrete historical
    // source is active on this side (historicalActiveSource(A/B) below) —
    // Wayback/HLS/GE-Historical/Planet/EOX-S2/Bing all share this single
    // field now, instead of a separate date field per source. Wayback is the
    // one source whose own tile lookup isn't directly keyed by a timestamp
    // (its releases are addressed by a release NUMBER); lib/wayback.ts's
    // useResolvedWaybackRelease resolves this date to the nearest actual
    // release at render time, so that indirection never needs to leak into
    // app state. 0 means "not yet picked", resolved to the newest available
    // tick once its catalog loads (see historical-timeline-panel.tsx).
    date: parseAsInteger.withDefault(0),
    dateA: parseAsInteger.withDefault(0),
    dateB: parseAsInteger.withDefault(0),
    dateC: parseAsInteger.withDefault(0),
    dateD: parseAsInteger.withDefault(0),
    dateE: parseAsInteger.withDefault(0),
    dateF: parseAsInteger.withDefault(0),
    dateG: parseAsInteger.withDefault(0),
    dateH: parseAsInteger.withDefault(0),
    // Which concrete underlying source (wayback/hls/ge-historical/planet/
    // eox-s2) actually renders when basemapSource(A/B) === "historical" — the
    // sidebar only ever exposes one combined "Historical Imagery" entry;
    // picking a tick on the timeline for a source that isn't Bing sets both
    // the relevant date field AND this field (see historical-timeline-
    // panel.tsx's setTickForSide). Bing bypasses this: its tick sets
    // basemapSource(A/B) = "bing" directly, never "historical".
    // The view's historical source: a provider (wayback, hls, ge-historical,
    // planet, eox-s2), "bing", an ELI layer (eli:…) or a catalog item's
    // basemap id: whatever tick the view's handle sits on. The view's
    // basemapSource stays "historical" for all of them.
    historicalActiveSource: parseAsString.withDefault("wayback"),
    historicalActiveSourceA: parseAsString.withDefault("wayback"),
    historicalActiveSourceB: parseAsString.withDefault("wayback"),
    historicalActiveSourceC: parseAsString.withDefault("wayback"),
    historicalActiveSourceD: parseAsString.withDefault("wayback"),
    historicalActiveSourceE: parseAsString.withDefault("wayback"),
    historicalActiveSourceF: parseAsString.withDefault("wayback"),
    historicalActiveSourceG: parseAsString.withDefault("wayback"),
    historicalActiveSourceH: parseAsString.withDefault("wayback"),
    // Which historical sources' ticks are aggregated onto the shared timeline
    // (pill toggles in historical-timeline-panel.tsx) — independent of which
    // single source is actually "active"/rendered on the map. "planet" is
    // deliberately left out of the default — it needs an API key, so it only
    // shows up here once a user with a key explicitly toggles its pill on.
    // HLS and EOX Sentinel-2-cloudless also start off by default (HLS's
    // ticks are synthetic monthly placeholders, not real capture dates, per
    // lib/hls.ts; EOX is a once-a-year mosaic, coarser than the other three)
    // — both only show up once explicitly toggled on via their own pill.
    timelineSources: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    // Catalogs whose items covering the view become timeline ticks
    // (lib/timeline-catalogs.ts), picked from the timeline's Catalogs tree.
    timelineCatalogs: parseAsArrayOf(parseAsString).withDefault([]),
    // Per-side variants of timelineSources above — only meaningful when both
    // basemapPerView AND splitStyle!=="off" are on (dualMode) AND the timeline's
    // sync toggle is off, letting each active view aggregate a different
    // subset of sources (e.g. Wayback+GE for A, HLS+Bing for B). When sync is
    // on (the default) every side shares timelineSources instead.
    timelineSourcesA: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesB: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesC: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesD: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesE: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesF: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesG: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    timelineSourcesH: parseAsArrayOf(parseAsString).withDefault(["wayback", "ge-historical", "bing"]),
    // Whether the historical timeline's full bar (header + track) is
    // collapsed down to just the small floating clock-icon toggle button.
    historicalTimelineCollapsed: parseAsBoolean.withDefault(false),
    // The side panel, folded. Mirrors isSidebarOpenAtom (localStorage, the
    // UI's own source of truth) both ways - see the sync effects below - so
    // a shared link or an iframe can carry a closed panel while a plain
    // visit still remembers the visitor's own choice.
    sidebarCollapsed: parseAsBoolean.withDefault(false),
    // Split and compare -> Colorize Map Borders: each view of a split framed
    // in its color. URL state only (never localStorage); mirrored into the
    // in-memory colorizeMapBordersAtom both ways for the panels that read it.
    colorizeMapBorders: parseAsBoolean.withDefault(false),
    // Coverage footprints drawn on the map (Source Info -> Coverage
    // overlays). Mirrored into coverageOverlaysAtom by TerrainControlPanel,
    // so the picker stays the source of truth in the UI while the selection
    // is shareable. The parser folds a wholly-selected build-time group back
    // to its key on the way out (library, basemapLibrary) and expands it on
    // the way in; the session-only groups (eli, yourTerrain, yourBasemaps)
    // can only be expanded with the runtime lists, which the once-only
    // effect below does.
    coverageOverlays: parseAsCoverageOverlays,
    // Sources Coverage's master switch (its title row): false hides every
    // coverage footprint, catalog item footprint and timeline item outline at
    // once, the selection kept. URL state only, mirrored into the in-memory
    // coverageVisibleAtom both ways.
    coverageVisible: parseAsBoolean.withDefault(true),
    // Remote vector data in the Drawing tool, one layer per URL (comma-
    // separated; nuqs encodes commas inside an item). Mirrored into
    // drawingUrlsAtom by TerrainControlPanel; fetched by useTerraDraw.
    drawingUrl: parseAsArrayOf(parseAsString).withDefault([]),
    // Whether the timeline's title/source-pills/resolution-chips header row
    // is shown (true) or the panel is in its minimal, track-only mode with
    // just a small floating cog+collapse chip (false). Lifted up (not local
    // state in the panel component) because TerrainViewer needs to know it
    // too — the panel is visibly shorter in minimal mode, so the minimap/
    // scale/attribution clearance above it differs between the two.
    historicalControlsExpanded: parseAsBoolean.withDefault(true),
    // Resolution-class filter alongside the source pills above — "vhr"
    // (Wayback/GE Historical/Bing, sub-meter-ish) vs "medium" (HLS's 10-30m
    // Landsat/Sentinel-2, Planet's ~4.7m monthly mosaic) — see SOURCE_CONFIG's
    // resClass in historical-timeline-panel.tsx. Both on by default.
    resolutionClasses: parseAsArrayOf(parseAsString).withDefault(["vhr", "medium"]),
    // colorRamp: parseAsString.withDefault("mby"),
    colorRamp: parseAsStringLiteral(COLOR_RAMP_IDS).withDefault("mby"),
    // The ramp tab (classic, topqgs, topo, cet, sdr, temp, topobath) the ramp
    // was picked in: 31 ramp names are in two tabs. Empty: the first tab
    // that holds the ramp.
    colorRampTab: parseAsString.withDefault(""),
    customStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    customStopsDiscrete: parseAsBoolean.withDefault(false),
    // Native MapLibre Hillshade — its own independent viz mode, entirely
    // separate from "Lighting Effects" (Matcap/Phong) below. Paint built by
    // computeHillshadePaint (MapLayers.tsx) from hillshadeMethod/
    // illuminationDir/illuminationAlt/shadowColor/highlightColor/
    // hillshadeExag/accentColor further down this block.
    showHillshade: parseAsBoolean.withDefault(true),
    hillshadeOpacity: parseAsFloat.withDefault(1.0),
    // "Lighting Effects" viz mode — master toggle/opacity, housing two
    // sub-modes: Matcap first, Phong second (see
    // lighting-effects-options-section.tsx). Composites (multiplies) with
    // each sub-mode's own opacity below, same master-vs-submode pattern as
    // Relief Visualization's LRM/SVF/Openness.
    showLightingEffects: parseAsBoolean.withDefault(false),
    lightingEffectsOpacity: parseAsFloat.withDefault(1.0),
    // "Matcap" sub-mode (lib/matcap-protocol.ts) — a plain raster overlay
    // (draped over 3D terrain the same automatic way the raster basemap is)
    // that looks up color from a material-capture image using the surface
    // normal as UV, instead of a directional light.
    showMatcap: parseAsBoolean.withDefault(false),
    matcapOpacity: parseAsFloat.withDefault(1.0),
    matcapTextureId: parseAsString.withDefault(DEFAULT_MATCAP_ID),
    // "Sphere Rotation" — spins the matcap lookup independently of the map's
    // own bearing (a raster tile is baked once per z/x/y, so it can't track
    // live bearing the way a real-time GPU shader could).
    matcapRotationDeg: parseAsFloat.withDefault(0),
    // "raster" (default): lib/matcap-protocol.ts's plain raster-tile
    // pipeline — drapes correctly over 3D terrain exaggeration AND globe,
    // but every rotation/exaggeration change costs a real tile refetch.
    // "live": lib/matcap-live-gl-layer.ts's CustomLayerInterface — instant
    // GPU-uniform updates, zero refetch, draped onto 3D terrain the same
    // way the live Phong layer is (see phongRenderer below); see
    // lighting-effects-options-section.tsx for the UI toggle.
    matcapRenderer: parseAsStringLiteral(["raster", "live"] as const).withDefault("live"),
    // "Light Anchor", ported from Phong's phongLightRelativeToCamera — only
    // meaningful in "live" (2D Fast): off (Absolute) samples the material
    // by the tile-space normal, pinned to compass directions and identical
    // in convention to the raster pipeline; on (Camera, the default per the
    // user's 2026-07-28 request) samples by the view-space normal — the
    // classic matcap lookup, following the camera's real pitch/bearing
    // (analytic basis). The earlier per-fragment reflected-ray versions
    // (hand-derived trig, then inverse-projection unprojection) painted a
    // screen-locked blob of the matcap's center over flat terrain and are
    // gone — see lib/matcap-live-gl-layer.ts's header comment.
    matcapLightRelativeToCamera: parseAsBoolean.withDefault(true),
    // "Phong" sub-mode (lib/phong-protocol.ts) — a plain raster overlay doing
    // real ambient+diffuse+specular shading from a compass-fixed light
    // (state.illuminationDir/illuminationAlt below — the same fields the
    // on-map "hold L, drag" light control uses). Albedo intentionally has no
    // field of its own — it reuses rasterBasemapOpacity directly, per the
    // request that spawned this ("Albedo (raster basemap opacity)").
    showPhong: parseAsBoolean.withDefault(true),
    phongOpacity: parseAsFloat.withDefault(1.0),
    phongDiffuseStrength: parseAsFloat.withDefault(0.8),
    phongSpecularStrength: parseAsFloat.withDefault(0.2),
    // Fresnel rim on the live Phong renderer: strength 0 = off, power = falloff.
    phongFresnelStrength: parseAsFloat.withDefault(0),
    phongFresnelPower: parseAsFloat.withDefault(3),
    // Off (default — briefly flipped to Camera on 2026-08-20, reverted the
    // same day on the user's follow-up): illuminationDir is a compass
    // azimuth, fixed to the world, matching maplibre's own hillshade
    // illumination-direction — the light doesn't move when you rotate the
    // map. On: the light is fixed relative to the CAMERA instead —
    // illuminationDir + the map's own bearing is baked into the phong://
    // tile as its effective azimuth (see the PhongSource lightDir prop
    // below), so the light appears to stay "over your shoulder" as you
    // spin the view. state.bearing only settles 500ms after a rotate
    // gesture ends (see commitViewState) rather than updating continuously
    // mid-drag, so this doesn't turn map rotation into a rapid-fire
    // tile-recompute trigger the way it would if bearing were live-tracked.
    // (Matcap's own anchor keeps Camera as ITS default — the material
    // lookup is what a camera-held sphere means — unlike a scene light.)
    phongLightRelativeToCamera: parseAsBoolean.withDefault(true),
    // Up to three Phong lights (live renderer): light 1 is the app light
    // (illuminationDir/Alt) with its own colour; lights 2 and 3 have their
    // own direction and colour and only affect Phong. Defaults: a white
    // key light, a blue light from the north-east, an orange one from the
    // south-east, the duotone hillshade palette.
    phongLightCount: parseAsInteger.withDefault(1),
    phongLight1Color: parseAsColor().withDefault("#ffffff"),
    phongLight2Dir: parseAsFloat.withDefault(45),
    phongLight2Alt: parseAsFloat.withDefault(35),
    phongLight2Color: parseAsColor().withDefault("#4a90d9"),
    phongLight3Dir: parseAsFloat.withDefault(135),
    phongLight3Alt: parseAsFloat.withDefault(35),
    phongLight3Color: parseAsColor().withDefault("#b8692e"),
    // "raster" (default): lib/phong-protocol.ts's plain raster-tile pipeline —
    // drapes correctly over 3D terrain exaggeration AND globe, but every
    // light/strength/exaggeration change costs a real tile refetch (~150ms
    // debounced). "live": lib/phong-live-gl-layer.ts's CustomLayerInterface —
    // instant GPU-uniform updates, zero refetch, mercator and globe; with 3D
    // terrain on it is draped by MapLibre through renderToTerrainTile (see
    // lib/live-dem-gl-layer.ts). See lighting-effects-options-section.tsx
    // for the UI toggle.
    phongRenderer: parseAsStringLiteral(["raster", "live"] as const).withDefault("live"),
    // "Shadows" sub-mode (lib/shadow-protocol.ts) — a plain binary raster
    // mask: for each pixel, marches toward the sun's actual azimuth
    // (state.illuminationDir/illuminationAlt below — same shared light as
    // Hillshade/Phong, no separate light control here) and darkens it if
    // something between it and the sun rises above the sun's own altitude.
    showShadows: parseAsBoolean.withDefault(false),
    shadowOpacity: parseAsFloat.withDefault(0.6),
    // "Search Radius": how far toward the sun, in same-zoom pixels, an
    // obstruction is looked for (2 to 512; SHADOW_RADIUS_DEFAULT_PX and
    // SHADOW_RADIUS_MAX_PX in lib/shadow-protocol.ts; 32 before 2026-11-25).
    shadowRadiusPx: parseAsFloat.withDefault(256),
    // "live" (default): lib/shadow-live-gl-layer.ts, rays marched per pixel on
    // the GPU over a Float32 mosaic of the view's DEM tiles: the sun moves in
    // real time and shadows reach the view's edge plus a tile (no Search
    // Radius). "raster": the shadow:// tiles, always used by exports and the
    // Iso-line, and the fallback where the live layer cannot draw
    // (shadowLiveUnsupportedAtom). Lighting Effects, Shadows, Renderer.
    shadowRenderer: parseAsStringLiteral(["raster", "live"] as const).withDefault("live"),
    // Live renderer only: a soft shadow edge from the sun's 0.53° disc (the
    // fraction of the disc above the horizon); false draws it hard, as the
    // tiles. Lighting Effects, Shadows, Soft Edge.
    shadowSoft: parseAsBoolean.withDefault(true),
    // Shadows cast by OSM buildings on flat ground at their foot
    // (components/LayersAndSources/BuildingShadowLayer.tsx): heights from
    // OpenFreeMap's building layer, same light as the other shadows.
    showBuildingShadows: parseAsBoolean.withDefault(false),
    buildingShadowOpacity: parseAsFloat.withDefault(0.5),
    // The vector source the building shadows take footprints and heights
    // from, by id (lib/building-tiles.ts): OpenFreeMap's OSM tiles by
    // default, "overture-buildings", or a vector source of the user's own
    // that has a height field. An id that is gone falls back to the default.
    // The literal is DEFAULT_BUILDING_SOURCE_ID (the URL reference reads it here).
    buildingShadowSource: parseAsString.withDefault("osm-buildings-openfreemap"),
    // "Datetime-based" light: when on, illuminationDir/illuminationAlt are
    // driven from a physically-plausible sun position (see lib/solar-position.ts)
    // computed from the viewport-center lat/lng + these day-of-year (1–365) and
    // time-of-day (local solar hours, 0–24) values, instead of the free XY-pad
    // pick. The XY pad still just reflects the resulting illuminationDir/Alt.
    // Shared by both Phong (Lighting Effects) and native Hillshade — see
    // light-direction-control.tsx — since both ultimately read the same
    // illuminationDir/illuminationAlt fields.
    lightUseDatetime: parseAsBoolean.withDefault(false),
    lightDayOfYear: parseAsFloat.withDefault(172), // ~summer solstice
    lightTimeOfDay: parseAsFloat.withDefault(15),  // mid-afternoon
    // Which clock convention lightTimeOfDay is expressed in — "local": the
    // real civil wall-clock time at the viewport lat/lng, including that
    // location's actual DST rules (see lib/timezone.ts); "utc": UTC directly,
    // regardless of viewport location. Either way this is only ever a
    // *display/input* convention — light-direction-control.tsx converts it to
    // true solar time (see solar-position.ts) before computing the sun
    // position, and rebases lightTimeOfDay across a mode switch so toggling
    // this doesn't itself move the light.
    lightTimeMode: parseAsStringLiteral(["local", "utc"] as const).withDefault("local"),
    // Per-view visualization modes (lib/viz-views.ts): vizSync true draws
    // every mode on every view; false draws each mode on the views listed in
    // vizViews ("showSlope:AC;showLrm:B"), chosen with the view grid in the
    // sidebar. Tells show on every view; contours and graticules stay on view A.
    vizSync: parseAsBoolean.withDefault(true),
    vizViews: parseAsString.withDefault(""),
    showColorRelief: parseAsBoolean.withDefault(false),
    colorReliefOpacity: parseAsFloat.withDefault(0.35),
    // Master toggles for what used to be one merged "Slope and More" viz mode,
    // now split into Terrain Analysis (surface derivatives + neighborhood
    // statistics: Slope/Aspect/Curvature/Det Hessian/Blobness/TPI/TRI/Roughness —
    // see terrain-analysis-section.tsx) and Relief Visualization (multi-scale
    // relief/visibility: LRM/SVF/Openness — see relief-visualization-section.tsx).
    // Each mirrors showContoursAndGraticules's master-toggle pattern. Slope is the
    // only Terrain Analysis sub-mode on by default; the rest default off, matching
    // the old standalone-Slope-toggle behavior the first time this is turned on.
    showTerrainAnalysis: parseAsBoolean.withDefault(false),
    // Master opacity for Terrain Analysis — composites (multiplies) with each
    // sub-mode's own opacity below, rather than replacing it.
    terrainAnalysisOpacity: parseAsFloat.withDefault(1.0),
    showReliefVisualization: parseAsBoolean.withDefault(false),
    reliefVisualizationOpacity: parseAsFloat.withDefault(1.0),
    showSlope: parseAsBoolean.withDefault(true),
    slopeOpacity: parseAsFloat.withDefault(1.0),
    slopeColorRamp: parseAsString.withDefault("slope-plantopo"),
    slopeMinDegrees: parseAsFloat.withDefault(0),
    slopeMaxDegrees: parseAsFloat.withDefault(55),
    slopeInvertColorRamp: parseAsBoolean.withDefault(false),
    // Only read when slopeColorRamp === "custom" — see computeColorReliefPaint's
    // dedicated branch for that ramp id in MapLayers.tsx.
    slopeCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    // When the custom ramp is selected, render its stops as hard discrete bands
    // (each color holds until the next stop) instead of a continuous gradient.
    slopeCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showAspect: parseAsBoolean.withDefault(false),
    aspectOpacity: parseAsFloat.withDefault(0.5),
    aspectColorRamp: parseAsString.withDefault("aspect-compass"),
    aspectMinDegrees: parseAsFloat.withDefault(0),
    aspectMaxDegrees: parseAsFloat.withDefault(360),
    aspectShiftDegrees: parseAsFloat.withDefault(0),
    aspectInvertColorRamp: parseAsBoolean.withDefault(false),
    aspectCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    aspectCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showTri: parseAsBoolean.withDefault(false),
    triOpacity: parseAsFloat.withDefault(1.0),
    triColorRamp: parseAsString.withDefault("tri-default"),
    triMin: parseAsFloat.withDefault(0),
    triMax: parseAsFloat.withDefault(50),
    triInvertColorRamp: parseAsBoolean.withDefault(false),
    triCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    triCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showCurvature: parseAsBoolean.withDefault(false),
    curvatureOpacity: parseAsFloat.withDefault(1.0),
    curvatureMode: parseAsStringLiteral(CURVATURE_MODES).withDefault("combined"),
    curvatureColorRamp: parseAsString.withDefault("curvature-diverging"),
    // ±1 matches Mean/Combined's defaultMagnitude (curvature-options-section.tsx).
    curvatureMin: parseAsFloat.withDefault(-1),
    curvatureMax: parseAsFloat.withDefault(1),
    curvatureInvertColorRamp: parseAsBoolean.withDefault(false),
    curvatureSymmetric: parseAsBoolean.withDefault(true),
    curvatureCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    curvatureCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showTpi: parseAsBoolean.withDefault(false),
    tpiOpacity: parseAsFloat.withDefault(1.0),
    tpiColorRamp: parseAsString.withDefault("tpi-diverging"),
    tpiMin: parseAsFloat.withDefault(-20),
    tpiMax: parseAsFloat.withDefault(20),
    tpiInvertColorRamp: parseAsBoolean.withDefault(false),
    tpiSymmetric: parseAsBoolean.withDefault(true),
    tpiCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    tpiCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showLrm: parseAsBoolean.withDefault(true),
    lrmOpacity: parseAsFloat.withDefault(1.0),
    lrmColorRamp: parseAsString.withDefault("lrm-diverging"),
    lrmMin: parseAsFloat.withDefault(-20),
    lrmMax: parseAsFloat.withDefault(20),
    lrmInvertColorRamp: parseAsBoolean.withDefault(false),
    lrmSymmetric: parseAsBoolean.withDefault(true),
    lrmRadius: parseAsFloat.withDefault(16),
    lrmMethod: parseAsStringLiteral(LRM_METHODS).withDefault("pyramid"),
    lrmScalesM: parseAsString.withDefault(LRM_METRIC_DEFAULT_SCALES),
    lrmScaleWeights: parseAsString.withDefault(LRM_METRIC_DEFAULT_WEIGHTS),
    lrmCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    lrmCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    // nDSM / DEM difference mode (lib/ndsm-mode.ts): the view's own terrain
    // minus ndsmSubtrahend (a terrain source id), drawn over the view, which
    // keeps its terrain for hillshade and 3D. Off by default: it needs a
    // subtrahend. ndsmInvert swaps the operands (subtrahend minus terrain);
    // ndsmOffset is added to every difference, as the difference source's
    // own offset is. ndsmDeadband, the panel's Min. Change (m, 0 = off, at
    // most NDSM_DEADBAND_MAX = 15):
    // differences smaller than that either way are not drawn, so changes
    // below the DEMs' own error leave the map underneath visible; applied to
    // the tiles' values (demdiff-protocol.ts), so any ramp, invert, offset or
    // range works with it. Defaults are lib/ndsm-mode.ts NDSM_DEFAULT_LOOK: a
    // diverging ramp, symmetric around 0, ±25 m, always the start (the
    // difference can find odd things on either side).
    showNdsm: parseAsBoolean.withDefault(false),
    ndsmSubtrahend: parseAsString.withDefault(""),
    ndsmInvert: parseAsBoolean.withDefault(false),
    ndsmOffset: parseAsFloat.withDefault(0),
    ndsmDeadband: parseAsFloat.withDefault(0), // Min. Change of the nDSM / Difference mode, in metres (0 = off, up to 15): differences smaller than this either way, offset included, are not drawn and count as no change in the change volume
    ndsmOpacity: parseAsFloat.withDefault(1.0),
    ndsmColorRamp: parseAsString.withDefault("diverging-blue-transparent-red"),
    ndsmMin: parseAsFloat.withDefault(-25),
    ndsmMax: parseAsFloat.withDefault(25),
    ndsmInvertColorRamp: parseAsBoolean.withDefault(false),
    ndsmSymmetric: parseAsBoolean.withDefault(true),
    ndsmCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    ndsmCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    // River REM mode (appMode=rem): height above the river, the DEM minus a
    // trend surface that follows the river's water level (lib/river-rem.ts).
    // Where the centerline comes from: OpenStreetMap's main river in view (length times how well it is described), its longest named river, every waterway in view (tributaries too), one river picked by name, or a drawn or imported line.
    remRiver: parseAsStringLiteral(["main", "longest", "all", "named", "drawn"] as const).withDefault("main"),
    // Which OpenStreetMap waterways are read: rivers only, or rivers, streams and canals.
    remWaterways: parseAsStringLiteral(["river", "all"] as const).withDefault("river"),
    // The river's OpenStreetMap name when remRiver is "named".
    remRiverName: parseAsString.withDefault(""),
    // The drawn centerline when remRiver is "drawn": encoded polylines (5 decimals) joined by ";".
    remLine: parseAsString.withDefault(""),
    // Distance in metres between two heights read along the centerline; 0 spreads 1000 points over its length, as RiverREM does.
    remSpacing: parseAsFloat.withDefault(0),
    // Inverse-distance weighting exponent of the trend surface (weights 1 / distance^power); RiverREM uses 1.
    remPower: parseAsFloat.withDefault(1),
    // Nearest river samples averaged at each point of the trend surface; 0 guesses it from the river's sinuosity, as RiverREM does.
    remNeighbors: parseAsInteger.withDefault(0),
    // How the sampled water levels are made to fall downstream: running minimum, monotone least-squares fit, or left as read.
    remMonotone: parseAsStringLiteral(["min", "fit", "none"] as const).withDefault("min"),
    // How the river's level is spread over the view: the level at the nearest place on the centerline found by a distance transform (edt, the default), by a jump flood on the GPU (jfa) or by an exact scan on a coarse grid (nearest), or inverse-distance weighting of the nearest samples (idw, RiverREM's).
    remInterp: parseAsStringLiteral(["edt", "jfa", "nearest", "idw"] as const).withDefault("edt"),
    // Nearest-centerline methods: how far the level is blended across the lines where two reaches are equally near, as a share of the distance to the river (0 keeps the creases).
    remBlend: parseAsFloat.withDefault(0.5),
    // Cells on the longer side of the trend grid of the distance-transform and jump-flood methods (256 to 2048); 0 follows the screen, one cell for two pixels.
    remGrid: parseAsInteger.withDefault(0),
    // The steps of the water level read along the river (rounded heights, survey seams, the running minimum's treads) are turned into ramps.
    remSmooth: parseAsBoolean.withDefault(true),
    // What the mode draws: the REM (height above the river) or the terrain source's own elevation, each with its own range.
    remShow: parseAsStringLiteral(["rem", "elevation"] as const).withDefault("rem"),
    // Elevation display: the range follows the heights in view; false uses remElevMin and remElevMax.
    remElevAuto: parseAsBoolean.withDefault(true),
    // Elevation display: height in metres at the start of the color ramp, when remElevAuto is false.
    remElevMin: parseAsFloat.withDefault(0),
    // Elevation display: height in metres at the end of the color ramp, when remElevAuto is false.
    remElevMax: parseAsFloat.withDefault(100),
    // Contour lines of the height above the river (of the elevation, in the Elevation display).
    remContours: parseAsBoolean.withDefault(false),
    // Interval of those contour lines, in metres.
    remContourInterval: parseAsFloat.withDefault(1),
    // How many zoom levels deeper than the screen needs the heights are read (0 to 2): finer heights where a source rounds them by zoom, four times the tiles per level. -1 (auto) is 1, and 0 for a WMS read as raw floats.
    remDetail: parseAsInteger.withDefault(-1),
    // Height above the river, in metres, at the start of the color ramp.
    remMin: parseAsFloat.withDefault(0),
    // Height above the river, in metres, at the end of the color ramp.
    remMax: parseAsFloat.withDefault(10),
    remColorRamp: parseAsString.withDefault("rem-mako"),
    remInvertColorRamp: parseAsBoolean.withDefault(false),
    // How the ramp is spread over the range: log (RiverREM's, most colors near the water), power (remGamma) or linear.
    remStretch: parseAsStringLiteral(["log", "power", "linear"] as const).withDefault("log"),
    // Exponent of the power stretch; under 1 gives more colors near the water.
    remGamma: parseAsFloat.withDefault(0.5),
    remOpacity: parseAsFloat.withDefault(1.0),
    // Draws the centerline in use over the REM.
    remShowLine: parseAsBoolean.withDefault(true),
    // Hides the centerline once the REM is drawn, and shows it again while a new REM is computed.
    remLineAuto: parseAsBoolean.withDefault(true),
    // The River REM viz mode; unset follows the app mode (on in rem mode, off elsewhere).
    showRiverRem: parseAsBoolean,
    showRoughness: parseAsBoolean.withDefault(false),
    roughnessOpacity: parseAsFloat.withDefault(1.0),
    roughnessColorRamp: parseAsString.withDefault("roughness-default"),
    roughnessMin: parseAsFloat.withDefault(0),
    roughnessMax: parseAsFloat.withDefault(50),
    roughnessInvertColorRamp: parseAsBoolean.withDefault(false),
    roughnessCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    roughnessCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showShapeIndex: parseAsBoolean.withDefault(false),
    shapeIndexOpacity: parseAsFloat.withDefault(1.0),
    shapeIndexColorRamp: parseAsString.withDefault("custom"),
    shapeIndexMin: parseAsFloat.withDefault(-1),
    shapeIndexMax: parseAsFloat.withDefault(1),
    shapeIndexInvertColorRamp: parseAsBoolean.withDefault(false),
    shapeIndexSymmetric: parseAsBoolean.withDefault(true),
    shapeIndexCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SHAPE_INDEX_CUSTOM_STOPS),
    shapeIndexCustomStopsDiscrete: parseAsBoolean.withDefault(true),
    showBlobness: parseAsBoolean.withDefault(false),
    blobnessOpacity: parseAsFloat.withDefault(1.0),
    blobnessColorRamp: parseAsString.withDefault("blobness-default"),
    blobnessMin: parseAsFloat.withDefault(0),
    blobnessMax: parseAsFloat.withDefault(50),
    blobnessInvertColorRamp: parseAsBoolean.withDefault(false),
    blobnessCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    blobnessCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showEigenRatio: parseAsBoolean.withDefault(false),
    eigenRatioOpacity: parseAsFloat.withDefault(1.0),
    eigenRatioColorRamp: parseAsString.withDefault("eigen-ratio-default"),
    eigenRatioMin: parseAsFloat.withDefault(0),
    eigenRatioMax: parseAsFloat.withDefault(100),
    eigenRatioInvertColorRamp: parseAsBoolean.withDefault(false),
    eigenRatioCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    eigenRatioCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showOrientation: parseAsBoolean.withDefault(false),
    orientationOpacity: parseAsFloat.withDefault(1.0),
    orientationColorRamp: parseAsString.withDefault("orientation-default"),
    orientationMin: parseAsFloat.withDefault(0),
    orientationMax: parseAsFloat.withDefault(180),
    orientationInvertColorRamp: parseAsBoolean.withDefault(false),
    orientationCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    orientationCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showSvf: parseAsBoolean.withDefault(false),
    svfOpacity: parseAsFloat.withDefault(1.0),
    svfColorRamp: parseAsString.withDefault("svf-default"),
    svfMin: parseAsFloat.withDefault(0),
    svfMax: parseAsFloat.withDefault(100),
    svfInvertColorRamp: parseAsBoolean.withDefault(false),
    svfRadius: parseAsFloat.withDefault(8),
    svfPrecision: parseAsStringLiteral(HORIZON_PRECISIONS).withDefault("fast"),
    svfCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    svfCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    showOpenness: parseAsBoolean.withDefault(false),
    opennessOpacity: parseAsFloat.withDefault(1.0),
    opennessColorRamp: parseAsString.withDefault("openness-default"),
    opennessMin: parseAsFloat.withDefault(-15),
    opennessMax: parseAsFloat.withDefault(15),
    opennessInvertColorRamp: parseAsBoolean.withDefault(false),
    opennessSymmetric: parseAsBoolean.withDefault(true),
    opennessRadius: parseAsFloat.withDefault(8),
    opennessMode: parseAsStringLiteral(OPENNESS_MODES).withDefault("positive"),
    opennessPrecision: parseAsStringLiteral(HORIZON_PRECISIONS).withDefault("fast"),
    opennessCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    opennessCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    // Local Dominance (Hesse 2016) — Relief Visualization mode, see
    // lib/local-dominance-protocol.ts. Mean downward view angle onto the terrain
    // over the [min,max]-radius annulus; grayscale, dark=depression/light=mound.
    // Range in degrees, defaulting to the local-dominance-default ramp's own
    // stops (small positive baseline on flat ground, hence the asymmetric range).
    showLocalDominance: parseAsBoolean.withDefault(false),
    localDominanceOpacity: parseAsFloat.withDefault(1.0),
    localDominanceColorRamp: parseAsString.withDefault("local-dominance-default"),
    localDominanceMin: parseAsFloat.withDefault(-5),
    localDominanceMax: parseAsFloat.withDefault(15),
    localDominanceInvertColorRamp: parseAsBoolean.withDefault(false),
    localDominanceSymmetric: parseAsBoolean.withDefault(false),
    localDominanceMinRadius: parseAsFloat.withDefault(8),
    localDominanceMaxRadius: parseAsFloat.withDefault(32),
    localDominanceCustomStops: parseAsCustomRampStops.withDefault(DEFAULT_SLOPE_CUSTOM_STOPS),
    localDominanceCustomStopsDiscrete: parseAsBoolean.withDefault(false),
    // Plane Slicer — Tools: Elevation Picker sub-section. Paints one solid color
    // above or below a chosen elevation/LRM-height plane. See PlaneSlicerLayer/
    // computePlaneSlicerPaint in MapLayers.tsx.
    showPlaneSlicer: parseAsBoolean.withDefault(false),
    // Georeference tool (Tools): a plain image drawn on the map from control
    // points. georefImage is a URL (a disk file stays session-only in
    // georefImageAtom); georefGcps is "px,py,lng,lat;..." (lib/georef.ts).
    showGeoref: parseAsBoolean.withDefault(true),
    georefImage: parseAsString.withDefault(""),
    georefGcps: parseAsString.withDefault(""),
    georefType: parseAsStringLiteral(GEOREF_TYPE_IDS).withDefault("helmert"),
    georefOpacity: parseAsFloat.withDefault(0.8),
    planeSlicerReferenceMode: parseAsStringLiteral(PLANE_SLICER_REFERENCE_MODES).withDefault("absolute"),
    // Absolute and LRM keep independent threshold values — the two reference
    // frames have wildly different natural ranges (metres of real elevation vs.
    // ±metres of local relief), so switching between them restores each mode's
    // own last value instead of dragging one number across both. planeSlicerValue
    // is the Absolute one; planeSlicerValueLrm the LRM one. The active value is
    // picked by planeSlicerReferenceMode (see planeSlicerPaint / plane-slicer-fields).
    planeSlicerValue: parseAsFloat.withDefault(0),
    planeSlicerValueLrm: parseAsFloat.withDefault(0),
    planeSlicerSide: parseAsStringLiteral(PLANE_SLICER_SIDES).withDefault("below"),
    planeSlicerColor: parseAsString.withDefault("#3388ff"),
    planeSlicerOpacity: parseAsFloat.withDefault(0.6),
    // Same Absolute/LRM reference as Plane Slicer, for the Elevation Picker's
    // point/profile sampling itself (lib/elevation-query.ts) — "LRM" here has
    // no 3D-mesh equivalent (map.queryTerrainElevation() only ever reflects
    // the real terrain, not a synthetic relief value), so LRM mode always
    // samples client-side regardless of view mode; see ElevationPickerSection.
    elevationPickerReferenceMode: parseAsStringLiteral(PLANE_SLICER_REFERENCE_MODES).withDefault("absolute"),
    // Master on/off (Visualization Modes' "Tells (Mound Detector)" checkbox) —
    // gates the sidebar's Mound Candidates section as well as the map layer.
    // Independent from tellsMarkersVisible below: this is "is the detector
    // active at all", not "are its markers currently painted".
    showTellsDetector: parseAsBoolean.withDefault(false),
    // Mound Candidates section's own "Show mound candidates" checkbox — a pure
    // paint-visibility toggle for markers already being computed, independent
    // of showTellsDetector so it can't also collapse the section it lives in,
    // and independent of tellsStyle so switching color-by styles never needs
    // to remember/restore a "last visible style" the way a single combined
    // hidden|outline|byLrm|... field used to require.
    tellsMarkersVisible: parseAsBoolean.withDefault(true),
    tellsStyle: parseAsStringLiteral(TELLS_STYLES).withDefault("outline"),
    tellsOutlineColor: parseAsColor().withDefault("#ef4444"),
    // Only meaningful with tellMeasureScale on: draw each marker at
    // tellsScaleMultiplier x its measured diameter (real-world meters,
    // zoom-scaled) instead of fixed px.
    tellsScaleMarkers: parseAsBoolean.withDefault(true),
    tellsScaleMultiplier: parseAsFloat.withDefault(TELLS_MEASURED_SCALE_MULTIPLIER_DEFAULT),
    tellSize: parseAsFloat.withDefault(100),
    tellRadius: parseAsFloat.withDefault(4),
    tellMinRelief: parseAsFloat.withDefault(1.5),
    tellBlobnessMin: parseAsFloat.withDefault(0),
    tellPlanMin: parseAsFloat.withDefault(0),
    tellDetHessianMin: parseAsFloat.withDefault(0),
    tellMeasureScale: parseAsBoolean.withDefault(true),
    tellVetoResolution: parseAsStringLiteral(TELL_VETO_RESOLUTIONS).withDefault("coarse"),
    // Which extrema the detector reports: mounds (local maxima of the relief,
    // the archaeological tell), pits (minima: quarries, sinkholes, craters,
    // cisterns, robbed-out tombs) or both. Pits draw in tellsPitColor.
    tellsPolarity: parseAsStringLiteral(TELLS_POLARITIES).withDefault("mounds"),
    tellsPitColor: parseAsColor().withDefault("#3b82f6"),
    // The detector: "lrm" (the first: a DoG of two LRM pyramid levels, maxima
    // merged by tellSize, three shape vetoes) or "dog" (the scale-space blob
    // detector, lib/dog-blobs.ts: σ from a diameter range, extrema in position
    // and scale, each candidate with its own size). The tellDog* settings are
    // read by "dog" only; their defaults are TELLS_DOG_DEFAULTS
    // (lib/tells-protocol.ts), written out so the URL reference reads them.
    tellsMethod: parseAsStringLiteral(TELLS_METHODS).withDefault("lrm"),
    // Smallest and largest mound diameter (m) the DoG method searches: the σ range, σ = d / 2√2.
    tellDogMinDiameter: parseAsFloat.withDefault(10),
    tellDogMaxDiameter: parseAsFloat.withDefault(60),
    // Least relief (m) a DoG candidate stands above, or a pit sinks below, its surroundings.
    tellDogThreshold: parseAsFloat.withDefault(0.5),
    // Largest ratio of the DoG response's two curvatures (SIFT's edge test): lower drops banks and ridges.
    tellDogEdgeRatio: parseAsFloat.withDefault(6),
    // "dog" circles are drawn at this many times the detected diameter: 1,
    // the default, outlines the mound's footprint.
    tellDogMarkerScale: parseAsFloat.withDefault(1),
    // "Frozen" pins the currently-computed candidates in place (snapshotted
    // into a plain geojson source, see the tellsFrozenSnapshot state and
    // TellsSource's frozen/frozenSnapshot props below) so panning/zooming
    // no longer fetches new tells:// tiles or recomputes detections — "Live"
    // (the default) resumes the normal fetch-as-you-pan vector source.
    tellsFrozen: parseAsBoolean.withDefault(false),
    showContoursAndGraticules: parseAsBoolean.withDefault(false),
    showContours: parseAsBoolean.withDefault(true),
    showContourLabels: parseAsBoolean.withDefault(true),
    showGraticules: parseAsBoolean.withDefault(false),
    showRasterBasemap: parseAsBoolean.withDefault(false),
    showBackground: parseAsBoolean.withDefault(false),
    // Sky/horizon/fog colors for the Background + Fog/Sky mode (background-
    // options-section.tsx) — URL-shareable state like every other viz-mode
    // field, not a localStorage preference (was previously a plain, entirely
    // unpersisted jotai atom — skyConfigAtom — lost on every reload; moved
    // here rather than to atomWithStorage so a shared/bookmarked URL carries
    // the exact same sky look, consistent with color ramps and every other
    // per-mode setting).
    matchThemeColors: parseAsBoolean.withDefault(true),
    skyColor: parseAsColor().withDefault("#80ccff"),
    skyHorizonBlend: parseAsFloat.withDefault(0.5),
    horizonColor: parseAsColor().withDefault("#ccddff"),
    horizonFogBlend: parseAsFloat.withDefault(0.5),
    fogColor: parseAsColor().withDefault("#fcf0dd"),
    fogGroundBlend: parseAsFloat.withDefault(0.2),
    backgroundLayerActive: parseAsBoolean.withDefault(true),
    // Viz-mode master opacity (the "Raster Basemap" checkbox's own slider) — composites
    // (multiplies) with basemapSourceOpacity below for the single/split basemap layer,
    // same pattern as Slope-and-More's master-vs-submode opacity. Overlay layers use
    // this value directly (100% × master), since they have no solo slider of their own.
    rasterBasemapOpacity: parseAsFloat.withDefault(1.0),
    // Basemap-solo opacity (the "Basemap Opacity" slider inside the Basemap Source
    // section) — only affects the single/split basemap layer, not overlays.
    basemapSourceOpacity: parseAsFloat.withDefault(1.0),
    // Shadow removal on the imagery basemap (beta; lib/deshadow.ts): the
    // terrain's shading and cast shadows for one sun, divided out of the
    // image tiles. The sun is where the image's own sun was (deshadowAz
    // clockwise from north, deshadowAlt above the horizon), set by hand or
    // by "Estimate from the image"; deshadowSky is sky light over sunlight
    // (more of it lifts shadows less); deshadowStrength 0..2 (1 is the
    // model's own correction). deshadowMethod is how the light is taken out
    // (c: ratio with sky light, the default; ratio: plain division with a
    // floor; log: brightness alone, hue kept; full: no guard).
    // deshadowShow draws the corrected image, the modelled light (incidence
    // and cast shadows) or the image as served.
    deshadow: parseAsBoolean.withDefault(false),
    deshadowStrength: parseAsFloat.withDefault(1),
    deshadowAz: parseAsFloat.withDefault(135),
    deshadowAlt: parseAsFloat.withDefault(45),
    deshadowSky: parseAsFloat.withDefault(0.3),
    deshadowMethod: parseAsStringLiteral(DESHADOW_METHODS).withDefault("c"),
    deshadowShow: parseAsStringLiteral(DESHADOW_SHOWS).withDefault("corrected"),
    // Zooms added to the finest zoom the light is computed at (14): finer
    // and shorter shadows, for buildings in a surface model.
    deshadowDetail: parseAsInteger.withDefault(0),
    // OpenStreetMap's buildings stood on the elevations before the light is
    // computed: their cast shadows, where the terrain is a bare-earth model.
    deshadowBuildings: parseAsBoolean.withDefault(false),
    // Unsharp mask on the imagery basemap, with or without the shadow
    // removal: sharpenAmount times (image - blur), the blur of sharpenRadius px.
    sharpen: parseAsBoolean.withDefault(false),
    sharpenAmount: parseAsFloat.withDefault(0.6),
    sharpenRadius: parseAsFloat.withDefault(1),
    // Every overlay basemap at once (the Overlays heading's pill); each
    // overlay's own opacity (its pill) is the source's `opacity` in local
    // storage. Not overlayOpacity above, which is the compare-blend fade.
    overlaysOpacity: parseAsFloat.withDefault(1.0),
    // Where every overlay sits in the layer stack: under the relief layers,
    // above the colour relief ("relief") or above every terrain layer.
    overlaysStack: parseAsStringLiteral(["under", "relief", "top"] as const).withDefault("under"),
    exaggeration: parseAsFloat.withDefault(1),
    // Whole-earth start, the same view handleGoHome resets to and historical
    // mode already used. The old Matterhorn start looked good but dropped a
    // first-time visitor into one alpine valley with no idea the app is
    // worldwide; the preset bookmarks still take them there in one click.
    lat: parseAsFloat.withDefault(21.4208),
    lng: parseAsFloat.withDefault(0),
    zoom: parseAsFloat.withDefault(1.52),
    // -- try getting out of pitch 0 loop in 3d
    // pitch: parseAsFloat.withDefault(60.001),
    pitch: parseAsFloatPrecise.withDefault(0),
    bearing: parseAsFloat.withDefault(0),
    // --
    hillshadeMethod: parseAsStringLiteral(HILLSHADE_METHODS).withDefault("combined"),
    illuminationDir: parseAsFloat.withDefault(315),
    illuminationAlt: parseAsFloat.withDefault(45),
    // shadowColor: parseAsString.withDefault("#000000"),
    // highlightColor: parseAsString.withDefault("#FFFFFF"),
    // accentColor: parseAsString.withDefault("#808080"),
    shadowColor: parseAsColor().withDefault("#000000"),
    highlightColor: parseAsColor().withDefault("#FFFFFF"),
    accentColor: parseAsColor().withDefault("#808080"),
    // graticuleColor: parseAsString.withDefault("#000"),
    // graticuleColor: parseAsString, // don't use default to sync with theme
    hillshadeExag: parseAsFloat.withDefault(1.0),
    // Absolute ("real altitude") vs LRM ("height above/below the local
    // neighborhood mean") — same reference concept Plane Slicer introduced
    // (PLANE_SLICER_REFERENCE_MODES above), applied to what the contour LINES
    // themselves trace: iso-altitude lines vs iso-relief lines. See
    // ContoursLayer.tsx for how LRM mode swaps the DEM source it contours.
    contourReferenceMode: parseAsStringLiteral(["absolute", "lrm"] as const).withDefault("absolute"),
    // The Iso-line (Contours & GeoGrid): a line where a measure (the
    // elevation, any derived mode, a light's shading) crosses a value, with
    // a raster fill of the area above, or a line every interval of the
    // measure; independent of the contours (lib/isoline-measures.ts).
    showIsoline: parseAsBoolean.withDefault(false),
    isolineMeasure: parseAsStringLiteral(ISOLINE_MEASURE_IDS).withDefault("slope"),
    isolineMode: parseAsStringLiteral(["value", "interval"] as const).withDefault("value"),
    isolineValue: parseAsFloat.withDefault(30),
    isolineInterval: parseAsFloat.withDefault(10),
    isolineFill: parseAsBoolean.withDefault(false),
    // Slope at a value only: cliff teeth along the line, pointing into the
    // steep area (both edges of a steep band get them).
    isolineCliff: parseAsBoolean.withDefault(false),
    // Iso-line at a value: box blur of the measure, in pixels (0 to 16),
    // before the line and its fill are traced.
    isolineSmooth: parseAsFloat.withDefault(0),
    isolineFillOpacity: parseAsFloat.withDefault(0.35),
    isolineWeight: parseAsFloat.withDefault(2),
    isolineColor: parseAsString.withDefault("#ef4444"),
    contourMinor: parseAsFloat.withDefault(50),
    contourMajor: parseAsFloat.withDefault(200),
    // Absolute and LRM keep independent interval values, same reasoning as
    // planeSlicerValue/planeSlicerValueLrm — LRM's natural range (roughly
    // ±100m of local relief) is much narrower than real elevation's, so a
    // 50/200m default interval would produce zero (or a handful of very
    // widely-spaced) LRM contour lines. Scaled down ~10x, same 1:4 minor:major
    // ratio.
    contourMinorLrm: parseAsFloat.withDefault(5),
    contourMajorLrm: parseAsFloat.withDefault(20),
    // Multiplies both major and minor contour line-width — default (1) keeps
    // today's major-vs-minor ratio, 2/4 make both proportionally bolder.
    contourWeight: parseAsFloat.withDefault(1),
    // Contour line / graticule colors — empty string means "auto" (theme-adaptive:
    // the contour lines fall back to translucent black/white by theme, the grid to
    // themeAntiColor). A non-empty hex from the color pickers (contour-options-
    // section.tsx) overrides that and stops adapting to the theme.
    contourColor: parseAsString.withDefault(""),
    customHypsoMinMax: parseAsBoolean.withDefault(false),
    // Min/Max mirrored around 0 (one magnitude), like the curvature ramp:
    // for height-above-ground or elevation-change grids (DSM − DTM, dh).
    hypsoSymmetric: parseAsBoolean.withDefault(false),
    // The hypsometric range follows the view: the 1st to 99th percentile of
    // the elevations on screen, re-read when the map settles.
    hypsoAutoRange: parseAsBoolean.withDefault(false),
    minElevation: parseAsFloat.withDefault(0),
    maxElevation: parseAsFloat.withDefault(8100),
    hypsoSliderMinBound: parseAsFloat.withDefault(-8000),
    hypsoSliderMaxBound: parseAsFloat.withDefault(5000),
    graticuleWidth: parseAsFloat.withDefault(1.0),
    graticuleColor: parseAsString.withDefault(""),
    showGraticuleLabels: parseAsBoolean.withDefault(false),
    graticuleDensity: parseAsFloat.withDefault(0),
    minimapMinimized: parseAsBoolean.withDefault(true),
    // A place name to show in the geocoder, expanded, as its placeholder: set
    // by links that open a named site (the docs' Research References), so the
    // view says where it is. Not a search; typing replaces it.
    place: parseAsString.withDefault(""),
    // Keyframe/360 animation state (animDuration, animLoopMode, animSmoothCamera,
    // animPlaying, animPlaying360, animPose1, animPose2Delta) lives in its own nuqs
    // hook inside CameraUtilities.tsx, not in this shared bag.
    invertColorRamp: parseAsBoolean.withDefault(false),
    // Max map bounds (Settings > Map Bounds) are local since 2026-12-14
    // (mapBoundsAtom in lib/settings-atoms.ts), no longer URL fields.
}

// A view's zoom range as its terrain or basemap reports it (zoomRanges in
// the component).
type ZoomRange = { minzoom: number; maxzoom: number; isCustom: boolean }
const sameRange = (a: ZoomRange | undefined, b: ZoomRange) => !!a && a.minzoom === b.minzoom && a.maxzoom === b.maxzoom && a.isCustom === b.isCustom

export function TerrainViewer() {
  // Per-view map refs/loaded-flags, keyed by ViewId (A-H) — generalizes what
  // used to be a hardcoded mapARef/mapBRef + mapALoaded/mapBLoaded pair. Eight
  // plain useRef calls (VIEW_IDS.length is a compile-time constant, never
  // conditional, so this doesn't violate the rules of hooks) rather than one
  // ref-per-active-view, since the set of *active* views changes at runtime
  // (gridLayout/splitStyle) and several child components (MatcapLiveGlLayer,
  // BackgroundLayer, TellsInspectPopup, LightControlOverlay, ...) need a
  // real, stable RefObject<MapRef | null> prop, not a plain mutable lookup. Views
  // beyond the current grid's shape just sit unused/null.
  const mapRefA = useRef<MapRef>(null)
  const mapRefB = useRef<MapRef>(null)
  const mapRefC = useRef<MapRef>(null)
  const mapRefD = useRef<MapRef>(null)
  const mapRefE = useRef<MapRef>(null)
  const mapRefF = useRef<MapRef>(null)
  const mapRefG = useRef<MapRef>(null)
  const mapRefH = useRef<MapRef>(null)
  const mapRefs = useMemo<Record<ViewId, React.RefObject<MapRef | null>>>(() => ({
    A: mapRefA, B: mapRefB, C: mapRefC, D: mapRefD, E: mapRefE, F: mapRefF, G: mapRefG, H: mapRefH,
  }), [])
  const viewMapRefList = useMemo(() => VIEW_IDS.map((v) => mapRefs[v]), [mapRefs])
  // The stalled-tiles watchdog goes on each map as soon as it exists, not in
  // onLoad: MapLibre's "load" waits for the first complete render, which a
  // wedged tile queue never produces, so the watchdog used to be missing in
  // exactly the case it exists for. Idempotent (a WeakMap guards it), and
  // cheap enough to check after every render.
  // Maps whose one-time setup (renderMap's onMapReady) has run, and each
  // view's latest onMapReady, so the hook below can run it before "load".
  const readyMaps = useRef(new WeakSet<object>()).current
  const readyHandlers = useRef<Partial<Record<ViewId, () => void>>>({})
  const styleLoadHooked = useRef(new WeakSet<object>()).current
  useEffect(() => {
    for (const side of VIEW_IDS) {
      const m = mapRefs[side].current?.getMap()
      if (!m) continue
      watchForStalledTiles(m)
      // The same early start for the view's setup: MapLibre's "load" waits
      // for every tile of every source, which a slow or wedged one never
      // delivers - the style document being in is enough for terrain.
      if (!styleLoadHooked.has(m)) {
        styleLoadHooked.add(m)
        if ((m as unknown as { style?: { _loaded?: boolean } }).style?._loaded) readyHandlers.current[side]?.()
        else m.once("style.load", () => readyHandlers.current[side]?.())
      }
    }
  })
  const isSyncing = useRef(false)
  const [mapLibreReady, setMapLibreReady] = useState(false)
  const [mapLoaded, setMapLoaded] = useState<Partial<Record<ViewId, boolean>>>({})
  const setViewLoaded = useCallback((side: ViewId, loaded: boolean) => {
    setMapLoaded((prev) => ({ ...prev, [side]: loaded }))
  }, [])
  const viewStateUpdateTimer = useRef<NodeJS.Timeout | null>(null)
  const isMobile = useIsMobile()
  // Phone in portrait: the side panel is a bottom sheet (TerrainControlPanel).
  const isBottomSheet = useIsBottomSheet()

  // Split-screen A/B divider — tracked in real pixels (not a flex ratio) so
  // the divider can sit at a persisted fraction of the space actually
  // available for map content (viewport minus the floating sidebar's
  // footprint when open), and be user-draggable. Seeded synchronously from
  // getBoundingClientRect on mount (see effect below) to avoid a 0-width
  // flash before the first ResizeObserver callback fires.
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const [splitContainerWidth, setSplitContainerWidth] = useState(0)
  // Height is only actually needed for 2-row grids' uneven row-height split
  // (see paneLayouts below) — width alone used to be enough since the old
  // row split was a plain equal percentage. Measured the same way as width.
  const [splitContainerHeight, setSplitContainerHeight] = useState(0)
  const [splitRatio, setSplitRatio] = useAtom(splitRatioAtom)
  // Settings → Map Bounds (local, lib/settings-atoms.ts); a stored record
  // from before a field existed takes the default for it.
  const mapBoundsStored = useAtomValue(mapBoundsAtom)
  const mapBounds = { ...MAP_BOUNDS_DEFAULTS, ...mapBoundsStored }
  // Settings → Camera (local): every view's vertical field of view and the
  // steepest pitch of 3D/globe (2D stays at 0).
  const verticalFov = clampVerticalFov(useAtomValue(verticalFovAtom))
  const maxPitchSetting = clampMaxPitch(useAtomValue(maxPitchAtom))
  const cameraUnderTerrain = useAtomValue(cameraUnderTerrainAtom)
  const narrowLensTiles = useAtomValue(narrowLensTilesAtom)
  const [colorizeMapBorders] = useAtom(colorizeMapBordersAtom)
  const [colorizeMapBordersInset] = useAtom(colorizeMapBordersInsetAtom)
  const [sideColorOverrides] = useAtom(sideColorOverridesAtom)
  useLayoutEffect(() => {
    const el = splitContainerRef.current
    // mapLibreReady gates the entire return (see "if (!mapLibreReady) return
    // null" below) — this div doesn't exist in the DOM at all until then, so
    // this effect (deliberately re-run when mapLibreReady flips, not just on
    // an empty-deps mount) would otherwise measure a null ref once and never
    // retry once the real layout actually mounts.
    if (!el) return
    const rect = el.getBoundingClientRect()
    setSplitContainerWidth(rect.width)
    setSplitContainerHeight(rect.height)
    const observer = new ResizeObserver((entries) => {
      setSplitContainerWidth(entries[0].contentRect.width)
      setSplitContainerHeight(entries[0].contentRect.height)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [mapLibreReady])

  const [mapboxKey] = useAtom(mapboxKeyAtom)
  const [maptilerKey] = useAtom(maptilerKeyAtom)
  const [hereKey] = useAtom(hereKeyAtom)
  const [planetKey] = useAtom(planetKeyAtom)
  const [customTerrainSources, setCustomTerrainSources] = useAtom(customTerrainSourcesAtom)
  const [customBasemapSources, setCustomBasemapSources] = useAtom(customBasemapSourcesAtom)
  const customVectorSourcesForLinks = useAtomValue(customVectorSourcesAtom)
  // Read so the pills re-render when a catalog loads: a view on a catalog
  // item's raw address takes the item's label then (basemapPillPartsFor).
  useAtomValue(catalogStatusAtom)
  const bumpLocalFileVersion = useSetAtom(localFileVersionAtom)
  // One-shot, on mount: repopulate this session's in-memory local-file-store
  // (see its header comment) from OPFS for every "cog-local" source already
  // in customTerrainSourcesAtom or customBasemapSourcesAtom, so a persisted
  // local COG is usable again without the "Re-select file…" prompt. Only
  // needs to run once — sources added *after* mount get their File registered
  // live by the normal pick flow (custom-terrain-source-modal.tsx /
  // custom-basemap-modal.tsx), not through this path.
  useEffect(() => {
    const all = [...customTerrainSources, ...customBasemapSources].filter((s) => s.type === "cog-local" || s.type === "image-local")
    const ids = all.map((s) => localFileId(s.url))
    if (ids.length === 0) return
    let cancelled = false
    void hydrateAllPersistedCogs(ids, () => {
      if (!cancelled) bumpLocalFileVersion((v) => v + 1)
    }).then((missing) => {
      // Persistence keeps the BYTES in OPFS, best-effort — the browser can
      // evict them under storage pressure, the file can have been cleared from
      // Settings, or persistence can simply have been off when it was picked.
      // Either way the source is still listed and now renders nothing, so say
      // which ones and what to do about it.
      if (cancelled || missing.length === 0) return
      const names = all.filter((s) => missing.includes(localFileId(s.url))).map((s) => s.name)
      pushToast({
        key: "local-cog-not-restored",
        tone: "alert", title: missing.length === 1 ? "A local file could not be restored" : `${missing.length} local files could not be restored`,
        body: `${names.slice(0, 3).join(", ")}${names.length > 3 ? `, +${names.length - 3} more` : ""} — the browser no longer has the bytes. Use “Re-select file…” on the source to pick it again.`,
        duration: 9000,
      })
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [titilerEndpoint] = useAtom(titilerEndpointAtom)
  const [useCogProtocolVsTitiler] = useAtom(useCogProtocolVsTitilerAtom)
  const [highResTerrain] = useAtom(highResTerrainAtom)
  // Latches true the first time the detector is turned on (showTellsDetector),
  // and then stays true — this is TellsSource's mount gate instead of
  // showTellsDetector itself, so toggling the detector (or just its markers'
  // visibility, tellsMarkersVisible — a separate, independent flag) back off
  // never unmounts the vector source / discards its already-fetched tiles the
  // way tying the source's `enabled` directly to either flag would.
  const [tellsEverActivated, setTellsEverActivated] = useState(false)
  const [isSidebarOpen, setIsSidebarOpen] = useAtom(isSidebarOpenAtom)
  // sidebarCollapsed <-> isSidebarOpenAtom. On load the URL wins only when
  // it says so explicitly (a default-valued field is absent from it); after
  // that the atom drives the field, so the address bar always reflects the
  // panel and a link copied from it reproduces it.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("sidebarCollapsed")) setIsSidebarOpen(!state.sidebarCollapsed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (state.sidebarCollapsed !== !isSidebarOpen) setState({ sidebarCollapsed: !isSidebarOpen })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSidebarOpen])
  const historicalTimelinePanelHeightPx = useAtomValue(historicalTimelinePanelHeightAtom)
  // The docked elevation profile is the lowest bottom panel: it lifts the
  // timeline and every bottom control by its height (ProfileDock.tsx).
  const profileDockHeightPx = useAtomValue(profileDockHeightAtom)
  // The collapsed bottom sheet's bar (0 without a sheet): the lowest strip of
  // the bottom stack on a phone in portrait, below even the docked profile.
  const bottomSheetBarPx = useAtomValue(bottomSheetBarHeightAtom)
  const [activeProjectConfig, setActiveProjectConfig] = useAtom(activeProjectConfigAtom)
  const [, setSectionOpen] = useAtom(sectionOpenAtom)
  const hasAppliedEmbedConfig = useRef(false)
  // Camera command computed by the once-only embed-config effect below but
  // stashed for later: that effect runs on FIRST mount, while mapLibreReady
  // is still false and the whole return is `null` — no <Map> exists yet, so
  // mapRefs.A.current is null and a direct jumpTo would silently no-op
  // (exactly what shipped: historical-satellite kept its Mont Blanc
  // initialViewState because the whole-earth jump had no map to land on).
  // Applied by the mapLoaded.A effect below the embed-config effect.
  const pendingCameraJumpRef = useRef<(() => void) | null>(null)
  // Snapshotted during render — BEFORE any effect runs — not read live inside
  // the hasAppliedEmbedConfig effect below: an effect that persists state
  // fires first on mount (effects run in declaration order), so a live
  // localStorage read there would always see a just-written entry. Used
  // below to avoid overriding a returning visitor's deliberate panel choices
  // on the historical-satellite hostname. (The app mode needs no such
  // snapshot: that hostname opens in historical mode whatever is stored,
  // unless the link names an appMode — see isHistoricalHostname below.)
  const hadStoredSectionAtMount = useRef<boolean>((() => {
    try { return window.localStorage.getItem("sectionOpen") !== null } catch { return false }
  })())

  const [queryState, setQueryState] = useQueryStates(QUERY_STATE_PARSERS,
  {
    // sourceA..H are written as terrainSourceA..H (see lib/url-keys.ts).
    urlKeys: URL_KEYS,
    history: 'replace', // push to remember past interactions, or replace to avoid cluttering history
    limitUrlUpdates: {
      method: 'throttle', // throttle or debounce debounce correctly fires only have paused setState, but flashes
      timeMs: 500
    }
  })
  // The beta gates (tells, the georeferencer) are
  // this browser's settings, stored locally and never in the URL: a shared
  // link does not switch them, and the Home button, which clears the URL,
  // does not either. They ride in `state` next to the URL fields so every
  // section reads state.tellsBeta as before, and a setState({ tellsBeta })
  // lands in the atom.
  const [tellsBeta, setTellsBeta] = useAtom(tellsBetaEnabledAtom)
  const [georefBeta, setGeorefBeta] = useAtom(georefBetaEnabledAtom)
  type BetaKeys = { tellsBeta: boolean; georefBeta: boolean }
  type AppState = typeof queryState & BetaKeys
  const state: AppState = useMemo(() => ({ ...queryState, tellsBeta, georefBeta }), [queryState, tellsBeta, georefBeta])
  const betaRef = useRef<BetaKeys>({ tellsBeta, georefBeta }); betaRef.current = { tellsBeta, georefBeta }
  const setState = useCallback((updates: Partial<AppState> | null | ((prev: AppState) => Partial<AppState> | null), options?: Parameters<typeof setQueryState>[1]) => {
    const takeBetas = (u: Partial<AppState> | null) => {
      if (!u) return u
      const { tellsBeta: t, georefBeta: g, ...rest } = u
      if (t !== undefined) setTellsBeta(!!t)
      if (g !== undefined) setGeorefBeta(!!g)
      return rest as Partial<typeof queryState>
    }
    return typeof updates === "function"
      ? setQueryState((prev) => takeBetas(updates({ ...prev, ...betaRef.current })), options)
      : setQueryState(takeBetas(updates), options)
  }, [setQueryState, setTellsBeta, setGeorefBeta])
  // The search box's text, then the result picked, go to the link (`place`):
  // whoever opens it reads the name there. Typing settles first.
  const placeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const setSearchedPlace = useCallback((text: string) => {
    clearTimeout(placeTimer.current)
    placeTimer.current = setTimeout(() => setState({ place: text }), 400)
  }, [setState])
  // colorizeMapBorders <-> colorizeMapBordersAtom (an in-memory atom seeded
  // from the URL, no localStorage): the URL field is the only state, the atom
  // follows it and writes back to it when a panel flips it.
  const [colorizeMapBordersStored, setColorizeMapBordersStored] = useAtom(colorizeMapBordersAtom)
  useEffect(() => {
    if (state.colorizeMapBorders !== colorizeMapBordersStored) setColorizeMapBordersStored(state.colorizeMapBorders)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.colorizeMapBorders])
  useEffect(() => {
    if (state.colorizeMapBorders !== colorizeMapBordersStored) setState({ colorizeMapBorders: colorizeMapBordersStored })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colorizeMapBordersStored])
  // coverageVisible <-> coverageVisibleAtom, the same way: Sources Coverage's
  // master switch.
  const [coverageVisibleStored, setCoverageVisibleStored] = useAtom(coverageVisibleAtom)
  useEffect(() => {
    if (state.coverageVisible !== coverageVisibleStored) setCoverageVisibleStored(state.coverageVisible)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.coverageVisible])
  useEffect(() => {
    if (state.coverageVisible !== coverageVisibleStored) setState({ coverageVisible: coverageVisibleStored })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coverageVisibleStored])
  // A link that uses a beta feature switches its flag on, once, on arrival:
  // showTellsDetector=true (mound candidates), georefImage= (the Image
  // Georeferencer), appMode=historical. The flag stays on afterwards, as if
  // set in Settings; the reader is told. A link with a frozen detector gets
  // a word too: the candidates it carries are a snapshot, Live recomputes.
  const betaLinkChecked = useRef(false)
  useEffect(() => {
    if (betaLinkChecked.current) return
    betaLinkChecked.current = true
    const q = queryState
    if (q.showTellsDetector && !betaRef.current.tellsBeta) {
      setTellsBeta(true)
      pushToast({ key: "beta-link-tells", title: "Mound candidates switched on", body: "This link uses the mound detector, a beta mode. It is now on for this browser (Settings → Beta to turn it off).", duration: 9000, action: { label: "Turn it off", onClick: () => { setTellsBeta(false); void setQueryState({ showTellsDetector: null }) } } })
    }
    if (q.georefImage && !betaRef.current.georefBeta) {
      setGeorefBeta(true)
      pushToast({ key: "beta-link-georef", title: "Image Georeferencer switched on", body: "This link places an image, a beta tool. It is now on for this browser (Settings → Beta to turn it off).", duration: 9000, action: { label: "Open Beta Settings", onClick: () => openSettingsAt(isSettingsBetaOpenAtom) } })
    }
    if (q.showTellsDetector && q.tellsFrozen) {
      pushToast({ key: "tells-frozen-link", title: "Mound candidates are frozen", body: "This link carries a snapshot of the candidates: the detector does not recompute when the view moves. Switch it to Live in the Mound candidates section to search the current view.", duration: 12000, action: { label: "Switch to Live", onClick: () => { void setQueryState({ tellsFrozen: null }) } } })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Mirror the primary camera centre for the viz sources' coverage probe (see
  // viewportCenterAtom). Rounded to ~11 km so a live pan does not churn it.
  const setViewportCenter = useSetAtom(viewportCenterAtom)
  const centerLat = Math.round(state.lat * 10) / 10
  const centerLng = Math.round(state.lng * 10) / 10
  // Integer zoom: the probe only runs once the view is deep enough for a
  // missing high-zoom tile to matter (lib/tile-max-zoom.ts probeWorthwhile).
  const centerZoom = Math.floor(state.zoom)
  useEffect(() => {
    setViewportCenter({ lat: centerLat, lng: centerLng, zoom: centerZoom })
  }, [centerLat, centerLng, centerZoom, setViewportCenter])
  // Dynamic per-view field lookups (viewFieldName/sourceFieldName return a
  // plain `string`, not a key of the huge literal QUERY_STATE_PARSERS type)
  // need an escape hatch from that type's strict indexing — same pragmatic
  // `any` every section component's own `state: any` prop already uses.
  const stateAny = state as unknown as Record<string, any>

  // Derived split/grid shape — the single source of truth every per-view
  // effect/render below loops over instead of re-deriving its own "is this
  // A or B" check. "overlay" forces "2x1" regardless of state.gridLayout
  // (clip-path/blend only ever compares exactly 2 panes); terrain mode (as
  // opposed to historical) forces "2x1" too — its own General Settings row
  // only ever exposes Split Mode (off/overlay/side), never a grid-layout
  // picker (that only lives in the historical-mode Compare and Blend
  // section), so state.gridLayout could still hold a stale non-2x1 value
  // from a previous historical-mode session. Every other split style in
  // historical mode honors the user's chosen gridLayout.
  const isHistoricalMode = state.appMode === "historical"
  const isHistoricalModeRef = useRef(isHistoricalMode)
  isHistoricalModeRef.current = isHistoricalMode
  // nuqs ⇄ atom bridge for the split gutter (see the splitRatio parser's
  // comment): a URL that explicitly carries ?splitRatio seeds the live atom
  // once at load (an explicit link wins over the localStorage-remembered
  // position)...
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("splitRatio")) {
      setSplitRatio(clamp(state.splitRatio, state.splitStyle === "overlay" ? SPLIT_RATIO_OVERLAY_MIN : SPLIT_RATIO_MIN, SPLIT_RATIO_MAX))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // ...and the atom mirrors back into the URL on a 500ms debounce (same
  // cadence as commitViewState's camera writes), rounded to 3 decimals so
  // the param stays readable; the tolerance guard breaks the write-back
  // loop once URL and atom agree.
  useEffect(() => {
    // A drag that lands a pixel off the middle snaps to the default, so the
    // param leaves the URL instead of staying as splitRatio=0.499.
    const raw = Math.round(splitRatio * 1000) / 1000
    const rounded = Math.abs(raw - 0.5) <= 0.006 ? 0.5 : raw
    if (Math.abs(rounded - state.splitRatio) < 0.002) return
    const timer = setTimeout(() => setState({ splitRatio: rounded }), 500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitRatio, state.splitRatio])
  // Keeps the tab favicon's SHAPE (mountain vs clock) in sync with the live
  // app mode — index.html's own inline script only gets one best-effort
  // guess in before this component ever mounts (stored appMode if any, else
  // isHistoricalHostname), so a mode switch mid-session (or a first guess
  // that turns out wrong, e.g. a stored "historical" preference on a domain
  // that isn't historical-satellite.iconem.com) needs this to actually
  // follow it. isProdHostname decides blue vs purple exactly like that
  // inline script — this only ever changes the shape half, never the color.
  useEffect(() => {
    const href = isHistoricalMode
      ? (isProdHostname(window.location.hostname) ? "/favicon-historical.svg" : "/favicon-historical-dev.svg")
      : (isProdHostname(window.location.hostname) ? "/favicon.svg" : "/favicon-dev.svg")
    const link = document.querySelector('link[rel="icon"]')
    if (link) link.setAttribute("href", href)
    // Tab TITLE follows the live app mode too, same reasoning as the favicon
    // shape — index.html ships the static "Terrain Viewer" default, which is
    // wrong the moment historical mode is active (by hostname default or a
    // mid-session switch).
    // The full titles (what index.html ships, and what the historical host
    // rewrites itself to): a bare "Historical Satellite" was what Google
    // indexed the historical host under.
    document.title = isHistoricalMode
      ? "Historical Satellite Imagery: Esri Wayback, Google Earth and open archives by date"
      : state.appMode === "rem"
        ? "River REM: height above the river, live in the browser"
        : "Terrain Viewer: hillshade, LiDAR DEMs and historical imagery"
  }, [isHistoricalMode, state.appMode])
  // Snapshot taken the instant tellsFrozen flips to true — the currently
  // rendered candidates, querySourceFeatures'd off the live "tellsSource"
  // vector tiles into a plain geojson FeatureCollection. TellsSource swaps
  // to rendering THIS (a static geojson source) instead of the live vector
  // source while frozen, so panning/zooming stops triggering new tells://
  // tile fetches — cleared back to null on unfreeze so the next freeze
  // always re-captures fresh rather than reusing a stale set.
  const [tellsFrozenSnapshot, setTellsFrozenSnapshot] = useState<GeoJSON.FeatureCollection | null>(null)
  useEffect(() => {
    if (!state.tellsFrozen) {
      setTellsFrozenSnapshot(null)
      // The live "tellsSource" vector source stays mounted the whole time
      // (see MapSources.tsx's TellsSource), including while frozen — but
      // since no visible layer references it while frozen, MapLibre never
      // fetches its tiles for whatever the viewport panned to in the
      // meantime. Tile loading is move/zoom-event-driven, not triggered by a
      // layer re-attaching, so without this the just-unfrozen view can sit on
      // stale/empty tiles until the next actual pan. Re-setting the same
      // tiles array is MapLibre's supported way to force a full reload.
      // Every view carries the source (the candidates show on all of them).
      for (const v of VIEW_IDS) {
        const map = mapRefs[v].current?.getMap()
        const liveSource = map?.getSource("tellsSource") as maplibregl.VectorTileSource | undefined
        const tiles = (liveSource as unknown as { _options?: { tiles?: string[] } })?._options?.tiles
        if (liveSource && tiles) liveSource.setTiles(tiles)
      }
      return
    }
    const map = mapRefs.A.current?.getMap()
    if (!map || !map.getSource("tellsSource")) return
    const features = map.querySourceFeatures("tellsSource", { sourceLayer: "tells" })
    // querySourceFeatures returns maplibre's internal MapGeoJSONFeature
    // instances, not plain objects — handing those straight to a new
    // <Source type="geojson"> fails maplibre's worker-side structured-clone
    // step ("can't serialize object of unregistered class nf"). Round-trip
    // through JSON to get plain, serializable Feature objects instead.
    const plainFeatures = JSON.parse(JSON.stringify(features)) as GeoJSON.Feature[]
    setTellsFrozenSnapshot({ type: "FeatureCollection", features: plainFeatures })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.tellsFrozen])
  const isSplit = state.splitStyle !== "off"
  const isOverlaySplit = state.splitStyle === "overlay"
  // Overlay always compares exactly two views, so it is pinned to 2x1; every
  // other split honours the picked grid in both app modes. (Terrain mode used
  // to be forced to 2x1 as well, with only a Split Mode toggle in General
  // Settings — it now gets the same Compare and Blend section as historical.)
  const effectiveGridLayout: GridLayoutId = isOverlaySplit ? "2x1" : state.gridLayout
  const gridConfig = GRID_LAYOUTS[effectiveGridLayout]
  const activeViewIds: ViewId[] = useMemo(() => visibleViews({ splitStyle: state.splitStyle, gridLayout: effectiveGridLayout }), [state.splitStyle, effectiveGridLayout])
  // The effects below key on this string, not the array: a layout change that
  // keeps the same views (2x1 / 1x2) must not re-run them.
  const activeViewsKey = activeViewIds.join(",")
  const bottomRightViewId: ViewId = isSplit ? bottomRightView(effectiveGridLayout) : "A"
  // The maps on screen, for the one attribution line (it credits every view).
  const activeViewIdsRef = useRef(activeViewIds)
  activeViewIdsRef.current = activeViewIds
  const visibleMaps = useCallback(() => activeViewIdsRef.current.map((v) => mapRefs[v].current?.getMap()), [mapRefs])
  // Which panes have the floating sidebar overlapping their own right edge,
  // and so need the matching camera-padding correction. The sidebar overlaps
  // the full height of the viewport, so that's the rightmost pane of EVERY
  // row — including when "every row" is just one row, and including the
  // single non-split view, which is its own row's rightmost pane.
  //
  // (This was briefly gated on `gridConfig.cols > 1` / `rows > 1` below, on
  // the theory that padding only matters for aligning vanishing points BETWEEN
  // side-by-side panes. It doesn't: the padding's real job is to keep the
  // camera's focus point centred in the pane's VISIBLE area rather than in its
  // full, partly-covered rect, which applies just as much to a lone pane with
  // a panel sitting on top of it.)
  const rightmostPerRow: ViewId[] = isSplit ? rightmostViewsPerRow(effectiveGridLayout) : ["A"]
  // Same, bottom edge: the historical timeline panel docks along the true
  // bottom of the viewport, covering the last row's panes — which in a
  // single-row grid (or non-split) is every pane.
  const bottomRowViews: ViewId[] = isSplit ? gridConfig.grid[gridConfig.grid.length - 1] : ["A"]
  const rightmostPerRowKey = rightmostPerRow.join(",")
  const bottomRowViewsKey = bottomRowViews.join(",")

  // Session-only (never persisted) live ramp tweaks — see rampSessionOverridesAtom's
  // own header. Read once here and threaded into every computeColorReliefPaint call
  // below via each mode's own `sessionOverride: rampOverrides[state.xColorRamp]`, so
  // editing one ramp only invalidates the useMemo(s) actually keyed to it.
  const [rampOverrides] = useAtom(rampSessionOverridesAtom)

  // Compute hillshade paint with useMemo to prevent recalculation
  // These paint memos list the state fields each paint reads rather than
  // `state` itself, so an unrelated URL change does not rebuild every paint.
  const hillshadePaint = useMemo(
    () => computeHillshadePaint(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.hillshadeMethod, state.illuminationDir, state.illuminationAlt, state.hillshadeOpacity, state.shadowColor, state.highlightColor, state.hillshadeExag, state.accentColor ]
  )
  // A link naming a catalog source this browser never saw (an Allmaps map, a
  // Rumsey sheet, a Map Warper map on another machine's list): rebuilt from
  // its id, once, so the shared view shows it.
  const resolvedCatalogIds = useRef(new Set<string>())
  const linkedSourceIds = [state.basemapSource, ...VIEW_IDS.map((s) => stateField(state, `basemapSource${s}`)), ...(state.overlayBasemapIds ?? []), ...VIEW_IDS.filter((s) => s !== "A").flatMap((s) => stateField<string[]>(state, `overlayBasemapIds${s}`) ?? [])].filter((x): x is string => typeof x === "string" && /^custom-basemap-(cat-|allmaps-)/.test(x))
  const linkedSourceKey = linkedSourceIds.join(",")
  useEffect(() => {
    for (const id of linkedSourceIds) {
      if (resolvedCatalogIds.current.has(id) || customBasemapSources.some((s) => s.id === id)) continue
      resolvedCatalogIds.current.add(id)
      resolveCatalogSourceId(id).then((src) => { if (src) setCustomBasemapSources((prev) => (prev.some((s) => s.id === id) ? prev : [...prev, src])) }).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedSourceKey, customBasemapSources.length])

  const colorReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...state, sessionOverride: rampOverrides[state.colorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.colorRamp, state.customStops, state.customStopsDiscrete, state.customHypsoMinMax, state.minElevation, state.maxElevation, state.colorReliefOpacity, state.invertColorRamp, rampOverrides[state.colorRamp] ]
  )

  // Slope reuses the exact same paint-computation as the hypsometric tint above — a
  // color-relief layer doesn't care whether "elevation" means meters or slope degrees —
  // just fed its own (differently-named) state fields, always remapped to its own min/max
  // range since a 0-8000m elevation ramp's stops would be meaningless applied verbatim to
  // a 0-55° slope domain. Opacity composites (multiplies) with the "Terrain Analysis"
  // master opacity rather than replacing it — see VisualizationModesSection.
  const slopeReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.slope(state), sessionOverride: rampOverrides[state.slopeColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.slopeColorRamp, state.slopeCustomStops, state.slopeCustomStopsDiscrete, state.slopeMinDegrees, state.slopeMaxDegrees, state.slopeOpacity, state.terrainAnalysisOpacity, state.slopeInvertColorRamp, rampOverrides[state.slopeColorRamp] ]
  )

  // Aspect/TRI/curvature: same trick as slope above, just with their own state fields.
  const aspectReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.aspect(state), sessionOverride: rampOverrides[state.aspectColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.aspectColorRamp, state.aspectCustomStops, state.aspectCustomStopsDiscrete, state.aspectMinDegrees, state.aspectMaxDegrees, state.aspectOpacity, state.terrainAnalysisOpacity, state.aspectInvertColorRamp, state.aspectShiftDegrees, rampOverrides[state.aspectColorRamp] ]
  )

  const triReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.tri(state), sessionOverride: rampOverrides[state.triColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.triColorRamp, state.triCustomStops, state.triCustomStopsDiscrete, state.triMin, state.triMax, state.triOpacity, state.terrainAnalysisOpacity, state.triInvertColorRamp, rampOverrides[state.triColorRamp] ]
  )

  const curvatureReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.curvature(state), sessionOverride: rampOverrides[state.curvatureColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.curvatureColorRamp, state.curvatureCustomStops, state.curvatureCustomStopsDiscrete, state.curvatureMin, state.curvatureMax, state.curvatureOpacity, state.terrainAnalysisOpacity, state.curvatureInvertColorRamp, rampOverrides[state.curvatureColorRamp] ]
  )

  const tpiReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.tpi(state), sessionOverride: rampOverrides[state.tpiColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.tpiColorRamp, state.tpiCustomStops, state.tpiCustomStopsDiscrete, state.tpiMin, state.tpiMax, state.tpiOpacity, state.terrainAnalysisOpacity, state.tpiInvertColorRamp, rampOverrides[state.tpiColorRamp] ]
  )

  const lrmReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.lrm(state), sessionOverride: rampOverrides[state.lrmColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.lrmColorRamp, state.lrmCustomStops, state.lrmCustomStopsDiscrete, state.lrmMin, state.lrmMax, state.lrmOpacity, state.reliefVisualizationOpacity, state.lrmInvertColorRamp, rampOverrides[state.lrmColorRamp] ]
  )

  const ndsmReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.ndsm(state), sessionOverride: rampOverrides[state.ndsmColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.ndsmColorRamp, state.ndsmCustomStops, state.ndsmCustomStopsDiscrete, state.ndsmMin, state.ndsmMax, state.ndsmOpacity, state.reliefVisualizationOpacity, state.ndsmInvertColorRamp, rampOverrides[state.ndsmColorRamp] ]
  )

  const planeSlicerPaint = useMemo(
    () => computePlaneSlicerPaint({
      value: state.planeSlicerReferenceMode === "lrm" ? state.planeSlicerValueLrm : state.planeSlicerValue,
      side: state.planeSlicerSide,
      color: state.planeSlicerColor,
      opacity: state.planeSlicerOpacity,
    }),
    [ state.planeSlicerReferenceMode, state.planeSlicerValue, state.planeSlicerValueLrm, state.planeSlicerSide, state.planeSlicerColor, state.planeSlicerOpacity ]
  )

  const roughnessReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.roughness(state), sessionOverride: rampOverrides[state.roughnessColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.roughnessColorRamp, state.roughnessCustomStops, state.roughnessCustomStopsDiscrete, state.roughnessMin, state.roughnessMax, state.roughnessOpacity, state.terrainAnalysisOpacity, state.roughnessInvertColorRamp, rampOverrides[state.roughnessColorRamp] ]
  )

  const shapeIndexReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.shapeIndex(state), sessionOverride: rampOverrides[state.shapeIndexColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.shapeIndexColorRamp, state.shapeIndexCustomStops, state.shapeIndexCustomStopsDiscrete, state.shapeIndexMin, state.shapeIndexMax, state.shapeIndexOpacity, state.terrainAnalysisOpacity, state.shapeIndexInvertColorRamp, rampOverrides[state.shapeIndexColorRamp] ]
  )

  const blobnessReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.blobness(state), sessionOverride: rampOverrides[state.blobnessColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.blobnessColorRamp, state.blobnessCustomStops, state.blobnessCustomStopsDiscrete, state.blobnessMin, state.blobnessMax, state.blobnessOpacity, state.terrainAnalysisOpacity, state.blobnessInvertColorRamp, rampOverrides[state.blobnessColorRamp] ]
  )

  const eigenRatioReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.eigenRatio(state), sessionOverride: rampOverrides[state.eigenRatioColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.eigenRatioColorRamp, state.eigenRatioCustomStops, state.eigenRatioCustomStopsDiscrete, state.eigenRatioMin, state.eigenRatioMax, state.eigenRatioOpacity, state.terrainAnalysisOpacity, state.eigenRatioInvertColorRamp, rampOverrides[state.eigenRatioColorRamp] ]
  )

  const orientationReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.orientation(state), sessionOverride: rampOverrides[state.orientationColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.orientationColorRamp, state.orientationCustomStops, state.orientationCustomStopsDiscrete, state.orientationMin, state.orientationMax, state.orientationOpacity, state.terrainAnalysisOpacity, state.orientationInvertColorRamp, rampOverrides[state.orientationColorRamp] ]
  )

  const svfReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.svf(state), sessionOverride: rampOverrides[state.svfColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.svfColorRamp, state.svfCustomStops, state.svfCustomStopsDiscrete, state.svfMin, state.svfMax, state.svfOpacity, state.reliefVisualizationOpacity, state.svfInvertColorRamp, rampOverrides[state.svfColorRamp] ]
  )

  const opennessReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.openness(state), sessionOverride: rampOverrides[state.opennessColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.opennessColorRamp, state.opennessCustomStops, state.opennessCustomStopsDiscrete, state.opennessMin, state.opennessMax, state.opennessOpacity, state.reliefVisualizationOpacity, state.opennessInvertColorRamp, rampOverrides[state.opennessColorRamp] ]
  )

  const localDominanceReliefPaint = useMemo(
    () => computeColorReliefPaint({ ...MODE_RELIEF.localDominance(state), sessionOverride: rampOverrides[state.localDominanceColorRamp] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields this paint reads, not all of state
    [ state.localDominanceColorRamp, state.localDominanceCustomStops, state.localDominanceCustomStopsDiscrete, state.localDominanceMin, state.localDominanceMax, state.localDominanceOpacity, state.reliefVisualizationOpacity, state.localDominanceInvertColorRamp, rampOverrides[state.localDominanceColorRamp] ]
  )

  // A link in datetime light mode (lightUseDatetime with lightDayOfYear and
  // lightTimeOfDay) used to load with the default light: the sun direction
  // is only written when the Date/Time sliders move. Compute it once on
  // load, for the map centre, with the sliders' own conversion (local civil
  // time including DST, or UTC, to true solar time).
  const datetimeLightApplied = useRef(false)
  useEffect(() => {
    if (datetimeLightApplied.current) return
    datetimeLightApplied.current = true
    if (!state.lightUseDatetime) return
    const day = state.lightDayOfYear, uiHour = state.lightTimeOfDay
    const wrap24 = (h: number) => ((h % 24) + 24) % 24
    const solarHour = state.lightTimeMode === "utc"
      ? wrap24(uiHour + state.lng / 15)
      : wrap24(uiHour - utcOffsetHoursAt(state.lat, state.lng, utcInstantForDayOfYear(day)) + state.lng / 15)
    const sun = solarPosition(state.lat, state.lng, day, solarHour)
    setState({
      illuminationDir: Math.round((((sun.azimuth % 360) + 360) % 360) * 10) / 10,
      illuminationAlt: Math.round(Math.max(0, Math.min(90, sun.altitude)) * 10) / 10,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Publish every mode's ramp for the export dialog, which colours modes
  // whose layer is not on the map (their section switched off).
  const setModeColorRamps = useSetAtom(modeColorRampsAtom)
  useEffect(() => {
    const pick = (p: unknown) => (p as Record<string, unknown> | undefined)?.["color-relief-color"]
    setModeColorRamps({
      "slope-relief": pick(slopeReliefPaint), "aspect-relief": pick(aspectReliefPaint), "tri-relief": pick(triReliefPaint),
      "curvature-relief": pick(curvatureReliefPaint), "tpi-relief": pick(tpiReliefPaint), "lrm-relief": pick(lrmReliefPaint), "ndsm-relief": pick(ndsmReliefPaint),
      "roughness-relief": pick(roughnessReliefPaint), "shape-index-relief": pick(shapeIndexReliefPaint), "blobness-relief": pick(blobnessReliefPaint),
      "eigen-ratio-relief": pick(eigenRatioReliefPaint), "orientation-relief": pick(orientationReliefPaint), "svf-relief": pick(svfReliefPaint),
      "openness-relief": pick(opennessReliefPaint), "local-dominance-relief": pick(localDominanceReliefPaint),
    })
  }, [setModeColorRamps, slopeReliefPaint, aspectReliefPaint, triReliefPaint, curvatureReliefPaint, tpiReliefPaint, lrmReliefPaint, ndsmReliefPaint, roughnessReliefPaint, shapeIndexReliefPaint, blobnessReliefPaint, eigenRatioReliefPaint, orientationReliefPaint, svfReliefPaint, opennessReliefPaint, localDominanceReliefPaint])

  // circle-color expressions for the tells color-by marker styles, built from
  // the SAME ramp/range/invert state as the corresponding Slope-and-More layer
  // (byPlan and byDetHessian both follow the Curvature controls, byLrm follows
  // LRM, byBlobness follows Blobness) so tuning a mode's ramp re-colors the
  // markers identically instead of drifting against a hardcoded palette.
  const tellsColorByPaints = useMemo(
    () => ({
      byBlobness: computePropertyRampExpression(state.blobnessColorRamp, state.blobnessMin, state.blobnessMax, state.blobnessInvertColorRamp, "blobness"),
      // byPlan runs the curvature ramp INVERTED relative to the layer's own
      // setting: the tells "plan" tag is positive outward convexity, while the
      // curvature layer's convention is negative=convex — without the flip, the
      // most mound-like candidates land on the ramp's valley-colored end.
      byPlan: computePropertyRampExpression(state.curvatureColorRamp, state.curvatureMin, state.curvatureMax, !state.curvatureInvertColorRamp, "plan"),
      byDetHessian: computePropertyRampExpression(state.curvatureColorRamp, state.curvatureMin, state.curvatureMax, state.curvatureInvertColorRamp, "detHessian"),
      byLrm: computePropertyRampExpression(state.lrmColorRamp, state.lrmMin, state.lrmMax, state.lrmInvertColorRamp, "a"),
    }),
    [
      state.blobnessColorRamp, state.blobnessMin, state.blobnessMax, state.blobnessInvertColorRamp,
      state.curvatureColorRamp, state.curvatureMin, state.curvatureMax, state.curvatureInvertColorRamp,
      state.lrmColorRamp, state.lrmMin, state.lrmMax, state.lrmInvertColorRamp,
    ]
  )

  const tellsOptions = useMemo(
    () => ({
      tellSizeMeters: state.tellSize,
      radiusPx: state.tellRadius,
      minReliefMeters: state.tellMinRelief,
      blobnessMin: state.tellBlobnessMin,
      planMin: state.tellPlanMin,
      detHessianMin: state.tellDetHessianMin,
      measureScale: state.tellMeasureScale,
      vetoResolution: state.tellVetoResolution,
      polarity: state.tellsPolarity,
      method: state.tellsMethod,
      dogMinDiameterM: state.tellDogMinDiameter,
      dogMaxDiameterM: state.tellDogMaxDiameter,
      dogThresholdM: state.tellDogThreshold,
      dogEdgeRatio: state.tellDogEdgeRatio,
    }),
    [ state.tellSize, state.tellRadius, state.tellMinRelief, state.tellBlobnessMin, state.tellPlanMin, state.tellDetHessianMin, state.tellMeasureScale, state.tellVetoResolution, state.tellsPolarity,
      state.tellsMethod, state.tellDogMinDiameter, state.tellDogMaxDiameter, state.tellDogThreshold, state.tellDogEdgeRatio ]
  )

  useEffect(() => {
    if (state.showTellsDetector) setTellsEverActivated(true)
  }, [state.showTellsDetector]
  )

  // Check MapLibre availability
  useEffect(() => {
    setMapLibreReady(true)
  }, [])

  // ─── Feature-usage analytics (umami custom events) ─────────────────────────
  // Discrete, intentional-action events — a viz mode switched on, the view mode
  // or Phong renderer changed, a terrain source picked — so the dashboard shows
  // what people actually USE, distinct from the (query-param-driven) pageview
  // stream. A ref snapshot fires events only on real transitions and skips the
  // initial mount, so defaults / URL-restored state aren't miscounted as usage.
  const analyticsPrev = useRef<Record<string, unknown> | null>(null)
  // One error-map-source event per (view, source) per session — tile errors
  // repeat per tile and would otherwise flood the event stream.
  const trackedSourceErrors = useRef(new Set<string>())
  useEffect(() => {
    // Master viz-mode toggles (the "Visualization Modes" checkboxes) vs the
    // sub-modes housed inside them — tracked as separate event names so the
    // dashboard can tell "opened Relief Visualization" from "used SVF".
    const VIZ_MASTERS = [
      "showHillshade", "showColorRelief", "showRasterBasemap", "showContoursAndGraticules", "showBackground",
      "showLightingEffects", "showReliefVisualization", "showTerrainAnalysis",
    ] as const
    const VIZ_SUBMODES = [
      "showMatcap", "showPhong", "showShadows", "showBuildingShadows",
      "showLrm", "showNdsm", "showSvf", "showOpenness", "showLocalDominance",
      "showSlope", "showAspect", "showTri", "showCurvature", "showTpi", "showRoughness", "showShapeIndex",
      "showBlobness", "showEigenRatio", "showOrientation",
      "showContours", "showGraticules",
    ] as const
    const activeBasemap = state.basemapPerView ? state.basemapSourceA : state.basemapSource
    const prev = analyticsPrev.current
    const snapshot: Record<string, unknown> = {
      viewMode: state.viewMode, phongRenderer: state.phongRenderer, matcapRenderer: state.matcapRenderer,
      sourceA: state.sourceA, basemap: activeBasemap, splitStyle: state.splitStyle, gridLayout: state.gridLayout,
      appMode: state.appMode, splitBlendMode: state.splitBlendMode, splitBlendModeEnabled: state.splitBlendModeEnabled,
      // A few discrete sub-mode settings worth knowing which values people pick
      // (not every slider — just the categorical choices; color ramps aren't
      // tracked, just the algorithm/mode selections).
      hillshadeMethod: state.hillshadeMethod,
      curvatureMode: state.curvatureMode,
      opennessMode: state.opennessMode,
      lightUseDatetime: state.lightUseDatetime,
      contourReferenceMode: state.contourReferenceMode, planeSlicerReferenceMode: state.planeSlicerReferenceMode,
      elevationPickerReferenceMode: state.elevationPickerReferenceMode,
    }
    for (const k of [...VIZ_MASTERS, ...VIZ_SUBMODES]) snapshot[k] = state[k]
    snapshot.showPlaneSlicer = state.showPlaneSlicer
    snapshot.showTellsDetector = state.showTellsDetector

    if (prev) {
      // Only the false→true edge — "turned it on" is the usage signal; off is noise.
      for (const k of VIZ_MASTERS) if (state[k] && !prev[k]) track("viz-mode", { mode: k.replace(/^show/, "") })
      for (const k of VIZ_SUBMODES) if (state[k] && !prev[k]) track("viz-sub-mode", { mode: k.replace(/^show/, "") })
      if (state.showPlaneSlicer && !prev.showPlaneSlicer) track("tools-elevation-picker", { mode: "plane-slicer" })
      if (state.showTellsDetector && !prev.showTellsDetector) track("tools-tells", {})
      if (state.viewMode !== prev.viewMode) track("actions-view-mode", { mode: state.viewMode })
      if (state.phongRenderer !== prev.phongRenderer) track("options-light-phong", { renderer: state.phongRenderer })
      if (state.matcapRenderer !== prev.matcapRenderer) track("options-light-matcap", { renderer: state.matcapRenderer })
      if (state.splitStyle !== prev.splitStyle) track("tools-split-screen", { style: state.splitStyle })
      // "load" (one-per-visit resolution, embed-config effect below) vs
      // "switch" (explicit Mode Picker change) share one event name so the
      // dashboard shows both the landing distribution and the churn.
      if (state.appMode !== prev.appMode) track("app-mode", { mode: state.appMode, trigger: "switch" })
      if (state.gridLayout !== prev.gridLayout) track("tools-split-layout", { layout: state.gridLayout })
      if (state.splitBlendMode !== prev.splitBlendMode || state.splitBlendModeEnabled !== prev.splitBlendModeEnabled)
        track("tools-split-blend", { mode: state.splitBlendMode, enabled: state.splitBlendModeEnabled })
      if (state.sourceA !== prev.sourceA) {
        const custom = customTerrainSources.find((s) => s.id === state.sourceA)
        track("source-terrain", { source: state.sourceA, custom: !!custom })
      }
      if (activeBasemap !== prev.basemap) {
        const custom = customBasemapSources.find((s) => s.id === activeBasemap)
        track("source-basemap", { source: activeBasemap, custom: !!custom })
      }
      if (state.hillshadeMethod !== prev.hillshadeMethod) track("options-hillshade", { method: state.hillshadeMethod })
      if (state.curvatureMode !== prev.curvatureMode) track("options-terrain-analysis", { setting: "curvatureMode", value: state.curvatureMode })
      // svfPrecision/opennessPrecision used to be tracked here too, but the
      // snapshot below never stored either field — prev.svfPrecision/
      // opennessPrecision were permanently undefined, so the !== check was
      // true on every render this effect ran (virtually every state change),
      // not just on a real Precise/Fast toggle. That false signal dominated
      // the event volume without being useful, so it's dropped rather than
      // fixed — opennessMode above is the setting worth tracking here.
      if (state.opennessMode !== prev.opennessMode) track("options-relief-visualization", { setting: "opennessMode", value: state.opennessMode })
      // Free vs Datetime-derived light direction — shared by Hillshade and
      // Phong (see light-direction-control.tsx), so tracked under its own
      // event rather than folded into options-light-phong.
      if (state.lightUseDatetime !== prev.lightUseDatetime) track("options-light-direction", { mode: state.lightUseDatetime ? "datetime" : "free" })
      // Absolute vs LRM reference — same toggle (see elevation-reference-
      // toggle.tsx) reused by Contours, Plane Slicer, and the Elevation
      // Picker; `feature` distinguishes which one changed.
      if (state.contourReferenceMode !== prev.contourReferenceMode) track("options-elevation-reference", { feature: "contours", mode: state.contourReferenceMode })
      if (state.planeSlicerReferenceMode !== prev.planeSlicerReferenceMode) track("options-elevation-reference", { feature: "plane-slicer", mode: state.planeSlicerReferenceMode })
      if (state.elevationPickerReferenceMode !== prev.elevationPickerReferenceMode) track("options-elevation-reference", { feature: "elevation-picker", mode: state.elevationPickerReferenceMode })
    }
    analyticsPrev.current = snapshot
  }, [state, customTerrainSources, customBasemapSources])

  const sourceOrigin = (id?: string) => (id && /^custom-d+$/.test(id) ? "url" : "library")
  // "User added a new source" — a growth in the persisted custom-source lists.
  // The baseline is captured on the first run (jotai atomWithStorage hydrates
  // synchronously, so mount-time restores aren't miscounted as fresh adds).
  const prevTerrainCount = useRef<number | null>(null)
  const prevBasemapCount = useRef<number | null>(null)
  useEffect(() => {
    if (prevTerrainCount.current !== null && customTerrainSources.length > prevTerrainCount.current) {
      const added = customTerrainSources[customTerrainSources.length - 1]
      // The BYOD url itself is only meaningful to log once, right here at
      // creation — source-terrain (above) fires again every time the user
      // just re-selects an already-added source, which would otherwise
      // re-log the same url repeatedly.
      // origin: a library pick keeps the library id (custom-<slug>, lib/custom-sources.json); a pasted URL gets custom-<timestamp>.
      // A pasted address is the user's own (it may be private or hold a key): only a library pick's public address is sent (docs: privacy.mdx).
      track("source-add", { kind: "terrain", type: added?.type, url: sourceOrigin(added?.id) === "library" ? added?.url : undefined, origin: sourceOrigin(added?.id) })
    }
    prevTerrainCount.current = customTerrainSources.length
  }, [customTerrainSources])
  useEffect(() => {
    if (prevBasemapCount.current !== null && customBasemapSources.length > prevBasemapCount.current) {
      const added = customBasemapSources[customBasemapSources.length - 1]
      track("source-add", { kind: "basemap", type: added?.type, url: sourceOrigin(added?.id) === "library" ? added?.url : undefined, origin: sourceOrigin(added?.id) })
    }
    prevBasemapCount.current = customBasemapSources.length
  }, [customBasemapSources])

  // Register the COG protocol. All in-house derived protocols go through
  // withTileResultCache so hiding/re-showing a mode (which makes maplibre drop
  // and re-request its tiles) replays finished bytes instead of recomputing —
  // cog is the external geomatico handler with its own fetch semantics, left bare.
  useEffect(() => {
    registerProtocol('cog', cogProtocol)
    // Fonts of the styles laid over the map, each from its own server (lib/style-overlay.ts).
    registerProtocol(GLYPH_SCHEME, glyphProtocol)
    // Own fetch semantics (delegates to a dedicated Worker) same as 'cog' — see
    // lib/cog-contour-protocol.ts for why this can't be maplibre-contour's own
    // DemSource/worker path.
    registerProtocol('cog-contour', cogContourProtocol)
    // maplibre queues ALL raster and raster-dem tile loads through one global
    // budget (MAX_PARALLEL_IMAGE_REQUESTS, default 16), and a custom protocol's
    // tile holds its slot for as long as the handler takes. This app's handlers
    // are slow on purpose - a VRT tile Range-reads several COGs, an SVF tile
    // ray-marches - so sixteen of them in flight starved the basemap of every
    // slot and left the map grey while the terrain resolved. Raising the budget
    // lets requests to OTHER hosts through; the browser's own ~6-per-host cap
    // still does the real throttling.
    maplibregl.config.MAX_PARALLEL_IMAGE_REQUESTS = 48
    registerProtocol('float32dem', withTileResultCache(float32demProtocol))
    // vrt://<encoded .vrt url>/{z}/{x}/{y} - a GDAL VRT mosaic read in the
    // browser: its XML index says which COGs a tile touches, geotiff.js
    // Range-reads them, proj4 warps. Used to be titiler-only.
    registerProtocol('vrt', withTileResultCache(vrtProtocol))
    registerProtocol('slope', withTileResultCache(slopeProtocol))
    registerProtocol('demdiff', withTileResultCache(demDiffProtocol))
    // lerc://<arcgis tiled elevation service>/tile/{z}/{y}/{x} - Esri's own
    // float raster codec, decoded to Terrarium in the browser.
    registerProtocol('lerc', withTileResultCache(lercProtocol))
    // quantized-mesh://ion/<asset>/<token>/{z}/{x}/{y} - Cesium terrain TINs
    // rasterised to Terrarium; see lib/quantized-mesh-protocol.ts.
    registerProtocol('quantized-mesh', withTileResultCache(quantizedMeshProtocol))
    // pmtiles://<archive url>/{z}/{x}/{y} - tile pyramids in one range-read
    // archive (e.g. the Smart Maps GEL Terrain-RGB library entry).
    registerProtocol('pmtiles', pmtilesTile)
    registerProtocol('aspect', withTileResultCache(aspectProtocol))
    registerProtocol('tri', withTileResultCache(triProtocol))
    registerProtocol('curvature', withTileResultCache(curvatureProtocol))
    registerProtocol('tpi', withTileResultCache(tpiProtocol))
    registerProtocol('lrm', withTileResultCache(lrmProtocol))
    registerProtocol('riverrem', withTileResultCache(riverRemProtocol))
    registerProtocol('luma', withTileResultCache(lumaProtocol))
    registerProtocol('isoband', withTileResultCache(isobandProtocol))
    registerProtocol('unpaper', withTileResultCache(unpaperProtocol))
    // deshadow://... - terrain shading and cast shadows divided out of an
    // imagery basemap's tiles (lib/deshadow-protocol.ts).
    registerProtocol('deshadow', withTileResultCache(deshadowProtocol))
    // tiletx://<template>/{z}/{x}/{y}?o=..&mz=..&uz=.. - a source's alphaMode
    // and underzoom fixes (lib/tile-transform-protocol.ts).
    registerProtocol('tiletx', withTileResultCache(tileTransformProtocol))
    registerProtocol('epsg3395', withTileResultCache(epsg3395Protocol))
    registerProtocol('epsg4326', withTileResultCache(epsg4326Protocol))
    registerProtocol('gtimelapse', withTileResultCache(googleTimelapseProtocol))
    registerProtocol('pcmosaic', withTileResultCache(pcMosaicProtocol))
    // NASA G-LiHT DTM KMZs read in place (lib/gliht-protocol.ts): the grey
    // elevation picture, or heights with a campaign's measured stretch.
    registerProtocol('gliht', withTileResultCache(glihtProtocol))
    // No result cache: a tile can gain COGs when a later search reports.
    registerProtocol('capture', captureProtocol)
    // Has its own cache, one that outlives the session.
    registerProtocol('planettile', planetTileProtocol)
    registerProtocol('roughness', withTileResultCache(roughnessProtocol))
    registerProtocol('blobness', withTileResultCache(blobnessProtocol))
    // withSlowTileStats composes INSIDE withTileResultCache so it measures the
    // real ray-marching cost, not a cache hit — see tile-timing-stats.ts.
    registerProtocol('svf', withTileResultCache(withSlowTileStats('svf', svfProtocol)))
    registerProtocol('openness', withTileResultCache(withSlowTileStats('openness', opennessProtocol)))
    registerProtocol('local-dominance', withTileResultCache(withSlowTileStats('local-dominance', localDominanceProtocol)))
    registerProtocol('tells', withTileResultCache(tellsProtocol))
    // Not wrapped in withTileResultCache — this is a debug-only registration,
    // not consumed by any mounted Source (see its own header comment):
    // pointing a plain raster Source at `normals://...` visually sanity-
    // checks a normal map's output independent of matcap:// / phong://'s own
    // further per-pixel transform of that same normal data.
    registerProtocol('normals', normalsProtocol)
    // Plain raster protocols, like every derived mode above — see
    // lib/matcap-protocol.ts / lib/phong-protocol.ts's headers for why these
    // are CPU-computed raster tiles (draped over 3D terrain AND globe
    // automatically, like the raster basemap) rather than a custom WebGL
    // layer with its own mesh/projection matrix.
    registerProtocol('matcap', withTileResultCache(matcapProtocol))
    registerProtocol('phong', withTileResultCache(phongProtocol))
    registerProtocol('shadow', withTileResultCache(shadowProtocolLatestLight))
  }, [])

  // Keep the module-level cache flag in sync with the persisted Settings switch
  // (protocol handlers run outside React, so they can't read the atom directly).
  // The Cesium ion account token is handed to the protocol module rather than
  // templated into tile URLs: a protocol URL is also the tile cache's key, and
  // shows up in devtools and error messages. See lib/quantized-mesh-protocol.ts.
  const [cesiumIonKey] = useAtom(cesiumIonKeyAtom)
  useEffect(() => { setCesiumIonToken(cesiumIonKey) }, [cesiumIonKey])
  const hypsoRangeRef = useRef({ min: state.minElevation, max: state.maxElevation })
  hypsoRangeRef.current = { min: state.minElevation, max: state.maxElevation }
  const [cesiumDetailOffset] = useAtom(cesiumDetailOffsetAtom)
  useEffect(() => { setQuantizedMeshDetailOffset(cesiumDetailOffset) }, [cesiumDetailOffset])

  const [cacheVizTiles] = useAtom(cacheVizTilesAtom)
  useEffect(() => {
    setTileResultCacheEnabled(cacheVizTiles)
  }, [cacheVizTiles])

  const [appModeEnabled, setAppModeEnabled] = useAtom(appModeAtom)
  useEffect(() => {
    setAppModeEnabled(state.appMode as AppMode)
  }, [state.appMode, setAppModeEnabled])

  // Applies a `?project=` preset (lib/projects.json) and/or terrainUrl/basemapUrl
  // convenience params on first load only — guarded by the ref so it never fights
  // the user's own subsequent state changes or section toggles.
  useEffect(() => {
    if (hasAppliedEmbedConfig.current) return
    hasAppliedEmbedConfig.current = true

    const projectConfig = getProjectConfig(state.project)
    setActiveProjectConfig(projectConfig)

    const searchParams = new URLSearchParams(window.location.search)
    const stateOverrides: Record<string, unknown> = {}

    if (projectConfig?.initialState) {
      for (const [key, value] of Object.entries(projectConfig.initialState)) {
        if (!searchParams.has(key)) stateOverrides[key] = value
      }
    }
    if (projectConfig?.initialViewMode && !searchParams.has("viewMode")) {
      stateOverrides.viewMode = projectConfig.initialViewMode
    }

    if (!searchParams.has("appMode")) {
      if (appModeEnabled !== "terrain") {
        stateOverrides.appMode = appModeEnabled
      } else {
        // No explicit `?appMode=` and the stored mode is the "terrain"
        // default (a brand-new visitor included) — let the hostname itself
        // pick a default.
        // A domain unrelated to either deploy (a fork, localhost, a preview
        // URL) matches neither branch and just keeps the normal "terrain"
        // default, so this never breaks serving from another domain.
        // On a historical-satellite deploy, always default to historical mode
        // regardless of any stale "terrain" value in localStorage (which could
        // come from the user having visited the main terrain-viewer deploy).
        // A visitor who genuinely wants terrain mode on this hostname can use
        // `?appMode=terrain` — that case is already handled by the
        // `!searchParams.has("appMode")` guard above.
        if (isHistoricalHostname(window.location.hostname)) {
          stateOverrides.appMode = "historical"
        } else if (isRemHostname(window.location.hostname)) {
          // river-rem.* hosts: the same rule for the River REM mode.
          stateOverrides.appMode = "rem"
        }
      }
    }

    // Historical-satellite default camera/layout/basemap — applied whenever
    // this resolves to historical mode on that hostname with no explicit URL
    // override for a given field, NOT just a visitor's first-ever load.
    // Previously this block lived nested inside the "fresh visitor" branch
    // above (gated on `appModeEnabled !== "terrain"` being false), so ANY
    // returning visitor — meaning anyone with literally any appMode value
    // already in this origin's localStorage, which is everyone after their
    // very first visit, since the mirroring effect a few lines up persists
    // whatever appMode ends up active — silently skipped the entire default
    // forever: not just lat/lng, but zoom/pitch/splitStyle/basemap dates too.
    // Gated on the RESOLVED appMode (computed below, after the restore-from-
    // storage logic above) rather than on "is this a fresh visit", so a
    // visitor who explicitly parked this origin in terrain mode (via
    // `?appMode=terrain`) still doesn't get yanked into a historical camera.
    const effectiveAppMode = (stateOverrides.appMode as AppMode | undefined) ?? state.appMode
    // One-per-visit load signals (the diff effect above deliberately skips
    // the initial mount): which app mode this visit resolved to, and which
    // project preset (if any) it landed on.
    track("app-mode", { mode: effectiveAppMode, trigger: "load" })
    if (projectConfig) track("app-project", { id: projectConfig.id })
    if (effectiveAppMode === "historical" && isHistoricalHostname(window.location.hostname)) {
      const HISTORICAL_HOSTNAME_DEFAULTS: Record<string, unknown> = {
        viewMode: "2d",
        splitStyle: "overlay",
        showRasterBasemap: true,
        basemapSourceA: "historical",
        dateA: 1514678400000,
        // View B opens on Bing rather than a dated Wayback layer: Wayback
        // first resolves which release covers the date, which shows as a
        // basemap flash while the page settles; Bing renders straight away.
        basemapSourceB: "bing",
        dateB: 1295049600000,
        historicalActiveSourceA: "ge-historical",
      }
      for (const [key, value] of Object.entries(HISTORICAL_HOSTNAME_DEFAULTS)) {
        if (!searchParams.has(key)) stateOverrides[key] = value
      }
      // The whole-earth default camera CANNOT go through stateOverrides/
      // setState like the fields above: the <Map>'s `initialViewState` has
      // already consumed the plain nuqs defaults (Mont Blanc) by the time
      // this effect runs, and it's uncontrolled after mount — a setState
      // would only rewrite the URL, then get stomped right back by the next
      // debounced commitViewState carrying the (unmoved) actual camera.
      // Same trap and same cure as TerrainControlPanel.tsx's handleGoHome
      // and lib/bookmarks.ts's applyBookmark: command the map directly.
      // Per-key URL overrides still win — a shared link with e.g. lat/lng
      // but no zoom keeps its own values for what it does carry.
      const HISTORICAL_CAMERA_DEFAULTS = { lat: 28.2176, lng: 11.5101, zoom: 1.46, pitch: 0 } as const
      if (Object.keys(HISTORICAL_CAMERA_DEFAULTS).some((key) => !searchParams.has(key))) {
        const jumpToHistoricalHome = () => mapRefs.A.current?.getMap()?.jumpTo({
          center: [
            searchParams.has("lng") ? state.lng : HISTORICAL_CAMERA_DEFAULTS.lng,
            searchParams.has("lat") ? state.lat : HISTORICAL_CAMERA_DEFAULTS.lat,
          ],
          zoom: searchParams.has("zoom") ? state.zoom : HISTORICAL_CAMERA_DEFAULTS.zoom,
          pitch: searchParams.has("pitch") ? state.pitch : HISTORICAL_CAMERA_DEFAULTS.pitch,
        })
        // A camera command needs no style — jump the moment a map exists.
        // But this effect runs before mapLibreReady flips (the entire tree
        // is still `return null`), so normally NO map exists yet: stash the
        // jump for the mapLoaded.A effect instead. (The earlier
        // isStyleLoaded()/once("load") version chained off a null map and
        // never fired — the shipped whole-earth-default bug.)
        if (mapRefs.A.current?.getMap()) jumpToHistoricalHome()
        else pendingCameraJumpRef.current = jumpToHistoricalHome
      }
      // Open Compare-and-Blend + Basemaps panels on first-ever visit (no
      // stored sectionOpen). Returning visitors who closed them keep their
      // preference.
      if (!hadStoredSectionAtMount.current) {
        setSectionOpen(prev => ({ ...prev, comparisonMix: true, rasterBasemap: true }))
      }
    }

    // Historical mode only ever shows the raster basemap (its Options/
    // Visualization Modes/Detectors/Elevation Picker sections are hidden
    // entirely — see TerrainControlPanel.tsx) — but most of those toggles'
    // OWN defaults don't reflect that (showHillshade defaults true; an
    // explicit `?showColorRelief=true&appMode=historical`-style link could
    // set any of the rest), so a direct historical-mode deep link with no
    // explicit override for a given field forces it off. Handled here for a
    // fresh load; the ModePicker's handleSelectMode (TerrainControlPanel.tsx)
    // covers the same nudge for an in-session mode switch (there every one of
    // these is forced off unconditionally, since a visitor could have turned
    // any of them on while still in Terrain mode — no default to rely on).
    if (effectiveAppMode === "historical") {
      const HISTORICAL_MODE_OFF_FIELDS = [
        "showHillshade", "showLightingEffects", "showShadows", "showColorRelief",
        "showTerrainAnalysis", "showReliefVisualization", "showPlaneSlicer",
        "showTellsDetector", "showContoursAndGraticules", "showContours",
        "showGraticules", "showBackground",
      ] as const
      for (const field of HISTORICAL_MODE_OFF_FIELDS) {
        if (!searchParams.has(field)) stateOverrides[field] = false
      }
    }

    // terrainUrl/basemapUrl can carry either an id of a source the visitor's browser
    // (or the sample library) already knows about, or a raw tile/COG URL to
    // register on the fly — check for an id match first so e.g.
    // `?terrainUrl=mapterhorn` or `?terrainUrl=dura-w-05mm` just selects the
    // existing source instead of wastefully re-registering it as a new "embedded"
    // one keyed off its own id-as-a-string (which isn't a valid URL anyway).
    if (state.terrainUrl) {
      const value = state.terrainUrl
      const isKnownId = isWorldwideDefault(value)
        || customTerrainSources.some((s) => s.id === value)
        || SAMPLE_TERRAIN_SOURCES.some((s) => s.id === value)
      if (isKnownId) {
        const sample = SAMPLE_TERRAIN_SOURCES.find((s) => s.id === value)
        if (sample && !isWorldwideDefault(value) && !customTerrainSources.some((s) => s.id === value)) {
          setCustomTerrainSources((prev) => [...prev.filter((s) => s.id !== value), sample])
        }
        if (getUrlParam(searchParams, "sourceA") === null) stateOverrides.sourceA = value
      } else {
        const embedId = "__embed_terrain__"
        const type = (state.terrainType || (value.includes("{z}") ? "terrarium" : "cog")) as CustomTerrainSource["type"]
        setCustomTerrainSources((prev) => [
          ...prev.filter((s) => s.id !== embedId),
          { id: embedId, name: "Embedded Terrain", url: value, type },
        ])
        if (getUrlParam(searchParams, "sourceA") === null) stateOverrides.sourceA = embedId
      }
    }
    if (state.basemapUrl) {
      const value = state.basemapUrl
      const isKnownId = BUILTIN_BASEMAP_OPTIONS.some((o) => o.value === value)
        || customBasemapSources.some((s) => s.id === value)
        || SAMPLE_BASEMAP_SOURCES.some((s) => s.id === value)
      if (isKnownId) {
        const sample = SAMPLE_BASEMAP_SOURCES.find((s) => s.id === value)
        if (sample && !customBasemapSources.some((s) => s.id === value)) {
          setCustomBasemapSources((prev) => [...prev.filter((s) => s.id !== value), sample])
        }
        if (!searchParams.has("basemapSource")) stateOverrides.basemapSource = value
      } else {
        const embedId = "__embed_basemap__"
        const type = (state.basemapType || (value.includes("{z}") ? "tms" : "cog")) as CustomBasemapSource["type"]
        setCustomBasemapSources((prev) => [
          ...prev.filter((s) => s.id !== embedId),
          { id: embedId, name: "Embedded Basemap", url: value, type },
        ])
        if (!searchParams.has("basemapSource")) stateOverrides.basemapSource = embedId
      }
    }

    // Seed any custom sources this project depends on (merge by id — same
    // semantics as the "Load Sample" buttons) so referencing them in initialState
    // (e.g. sourceA: "dura-w-05mm") works even for a visitor whose browser has
    // never seen them before.
    if (projectConfig?.customTerrainSources?.length) {
      const ids = new Set(projectConfig.customTerrainSources.map((s) => s.id))
      setCustomTerrainSources((prev) => [...prev.filter((s) => !ids.has(s.id)), ...projectConfig.customTerrainSources!])
    }
    if (projectConfig?.customBasemapSources?.length) {
      const ids = new Set(projectConfig.customBasemapSources.map((s) => s.id))
      setCustomBasemapSources((prev) => [...prev.filter((s) => !ids.has(s.id)), ...projectConfig.customBasemapSources!])
    }

    // Per-view source ids referenced directly by the URL (a shared link like
    // ?terrainSourceB=custom-ign-lidarhd-dtm-wms-raw) that this browser doesn't
    // know: built-ins and localStorage custom sources cover the SENDER, but
    // a fresh visitor opening that link would just get a silently-empty
    // pane. If the unknown id exists in the sample library, seed it — merge
    // by id, same semantics as the Load Sample buttons and the project
    // seeding above. Checked off searchParams (only ids the link explicitly
    // carries), never the resolved defaults (those are always built-ins).
    // (Plain arrays + Set — `Map` is shadowed by react-map-gl's component
    // import in this file.)
    {
      // `?addSources=id1,id2` — prepopulate the BYOD lists with several
      // sample-library sources at once WITHOUT selecting any of them as a
      // view's active source (a shared link can hand a colleague e.g. both
      // the IGN DSM and DTM ready to toggle between). One-shot at load,
      // deliberately NOT a nuqs field: nothing re-reads it after this
      // effect, and it stays in the URL so the link remains shareable. Ids
      // are matched against both sample libraries (terrain and basemap).
      const addSourceIds = (searchParams.get("addSources") ?? "").split(",").map((s) => s.trim()).filter(Boolean)

      const missingTerrainIds = new Set<string>()
      const missingTerrain: CustomTerrainSource[] = []
      const considerTerrain = (value: string | null) => {
        if (!value || missingTerrainIds.has(value)) return
        // A Worldwide Default (GEM-15 among them) needs no loading.
        if (isWorldwideDefault(value)) return
        // A derived (dem-diff) entry needs its operands loaded too - and
        // that holds when the entry itself is already in this browser's
        // list but an operand is not (deleted from BYOD, or added by a
        // build that did not seed operands yet). Only the entry's own
        // presence used to short-circuit here, which left such a link with
        // a silently-empty pane.
        const known = customTerrainSources.find((s) => s.id === value)
        const sample = known ?? SAMPLE_TERRAIN_SOURCES.find((s) => s.id === value)
        if (!sample) return
        for (const op of [sample.diffMinuendId, sample.diffSubtrahendId]) if (op) considerTerrain(op)
        if (!known) { missingTerrainIds.add(sample.id); missingTerrain.push(sample) }
      }
      for (const side of VIEW_IDS) considerTerrain(getUrlParam(searchParams, `source${side}`))
      for (const id of addSourceIds) considerTerrain(id)
      if (missingTerrain.length) {
        setCustomTerrainSources((prev) => [...prev.filter((s) => !missingTerrainIds.has(s.id)), ...missingTerrain])
      }
      // Same for the basemap side of a shared link — identical failure class.
      const missingBasemapIds = new Set<string>()
      const missingBasemap: CustomBasemapSource[] = []
      const considerBasemap = (value: string | null) => {
        if (!value || missingBasemapIds.has(value)) return
        if (BUILTIN_BASEMAP_OPTIONS.some((o) => o.value === value) || customBasemapSources.some((s) => s.id === value)) return
        const sample = SAMPLE_BASEMAP_SOURCES.find((s) => s.id === value)
        if (sample) { missingBasemapIds.add(sample.id); missingBasemap.push(sample) }
      }
      for (const field of ["basemapSource", ...VIEW_IDS.map((side) => `basemapSource${side}`)]) considerBasemap(searchParams.get(field))
      for (const id of addSourceIds) considerBasemap(id)
      // Overlays a link or a project switches on (overlayBasemapIds,
      // overlayBasemapIdsB...): drawn only when they are in this browser's
      // list, and stacked in its order (first on top), so seeded in the
      // order given.
      for (const field of ["overlayBasemapIds", ...VIEW_IDS.filter((side) => side !== "A").map((side) => `overlayBasemapIds${side}`)]) {
        const fromProject = projectConfig?.initialState?.[field]
        const ids = searchParams.has(field) ? (searchParams.get(field) ?? "").split(",") : Array.isArray(fromProject) ? fromProject.map(String) : []
        for (const id of ids) considerBasemap(id.trim())
      }
      if (missingBasemap.length) {
        setCustomBasemapSources((prev) => [...prev.filter((s) => !missingBasemapIds.has(s.id)), ...missingBasemap])
      }
    }

    // `?hypsoRange=view`: Elevation Color's range read from the terrain the
    // link opens on, once, when its tiles are there (a docs gallery's link
    // cannot know the depths). Taken off the address before the read range is
    // written to it, so a link shared from there carries the range itself.
    // While tiles come in, a first range from the ones already there, refined
    // as the others arrive; a range changed by hand meanwhile is left alone.
    if (searchParams.get("hypsoRange") === "view") {
      let tries = 0
      let written: [number, number] | null = null
      const dropParam = () => {
        const url = new URL(window.location.href)
        url.searchParams.delete("hypsoRange")
        window.history.replaceState(window.history.state, "", url)
      }
      const read = () => {
        const now = hypsoRangeRef.current
        if (written && (Math.abs(now.min - written[0]) > 0.05 || Math.abs(now.max - written[1]) > 0.05)) { dropParam(); return }
        const map = mapRefs.A.current?.getMap()
        const usable = map && styleLoaded(map) && !map.isMoving()
        const ready = usable && map.areTilesLoaded()
        const range = usable ? viewElevationRange(map, ARRIVAL_QUANTILES, ready ? 256 : 64, !ready) : null
        if (!ready || !range) { if (++tries < 150) setTimeout(read, 400); else dropParam() }
        if (!range) return
        if (ready) dropParam()
        // A flat place still gets a metre of range.
        const pad = Math.max(0, (1 - (range.max - range.min)) / 2)
        const min = Math.round((range.min - pad) * 10) / 10, max = Math.round((range.max + pad) * 10) / 10
        if (!ready && written && Math.abs(min - written[0]) + Math.abs(max - written[1]) < 0.05 * (max - min)) return
        written = [min, max]
        setState({ customHypsoMinMax: true, hypsoAutoRange: false, minElevation: min, maxElevation: max, hypsoSliderMinBound: Math.floor(min - (max - min) * 0.2), hypsoSliderMaxBound: Math.ceil(max + (max - min) * 0.2) })
      }
      setTimeout(read, 1000)
    }

    // One-shot sidebar-fold overrides from the URL: `?openSections=a,b` /
    // `?closeSections=c,d` (keys = sectionOpenAtom's own keys, e.g.
    // hillshade, lightingEffects, bookmarks; unknown keys ignored). The
    // fold state itself deliberately STAYS jotai atomWithStorage, not nuqs
    // — panels open/close constantly in a session and URL-tracking that
    // would churn the address bar/history on every click. These params are
    // for hand-crafted links (docs, demos, walkthroughs) that want a panel
    // pre-opened on arrival; applied after the historical-hostname section
    // defaults above, so an explicit link wins over those.
    {
      const parseSectionKeys = (name: string) => (searchParams.get(name) ?? "").split(",").map((s) => s.trim()).filter(Boolean)
      // savedViews (and its aliases) named the saved views before they
      // joined Bookmarks as its Remote group: open Bookmarks (the group
      // unfolds itself, bookmarks-section.tsx's REMOTE_BOOKMARKS_ALIASES).
      const sectionsToOpen = parseSectionKeys("openSections").map((k) => (["savedViews", "remoteBookmarks", "cloudStorage"].includes(k) ? "bookmarks" : k))
      const sectionsToClose = parseSectionKeys("closeSections")
      if (sectionsToOpen.length || sectionsToClose.length) {
        setSectionOpen((prev) => {
          const next: Record<string, boolean> = { ...prev }
          for (const key of sectionsToOpen) if (key in next) next[key] = true
          for (const key of sectionsToClose) if (key in next) next[key] = false
          return next as typeof prev
        })
      }
    }

    // ?bookmarksUrl=<url>: a bookmarks JSON (the Bookmarks section's own
    // export format, an array) fetched and merged by id into the visitor's
    // bookmarks - a curated selection handed out by link, the bookmarks
    // twin of ?project=. Pair with openSections=bookmarks to land on it.
    const bookmarksUrl = searchParams.get("bookmarksUrl")
    if (bookmarksUrl && /^https?:\/\//i.test(bookmarksUrl)) {
      fetch(bookmarksUrl).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then((imported) => {
        if (!Array.isArray(imported)) throw new Error("not a bookmarks array")
        setBookmarks((prev) => mergeImportedBookmarks(prev, imported as Bookmark[]))
      }).catch((e) => console.error(`[bookmarks] bookmarksUrl ${bookmarksUrl}:`, e))
    }

    // ?openLibrary=terrain|basemap|vector - opens that Library modal (the curated
    // list of national and global datasets) on arrival. Deliberately one or
    // the other: they are both dialogs, and two stacked leaves the one
    // underneath unreachable behind the other's backdrop.
    const openLibrary = searchParams.get("openLibrary")
    if (openLibrary === "terrain") setTerrainLibraryOpen(true)
    else if (openLibrary === "basemap") setBasemapLibraryOpen(true)
    else if (openLibrary === "vector") setVectorLibraryOpen(true)

    // ?openDialog=addTerrain|dataLayers - the terrain Add dataset dialog
    // (bring your own data) or the Data layers gallery of every visualization
    // mode, opened on arrival. For docs buttons; one dialog, same reason as
    // openLibrary. One-shot like the params above, not a nuqs field.
    const openDialog = searchParams.get("openDialog")
    if (!openLibrary && openDialog === "addTerrain") setAddTerrainSourceOpen(true)
    else if (!openLibrary && openDialog === "dataLayers") setDataLayersModalOpen(true)

    // ?timelineWindow=1984,2026 (years, or ISO dates) - the historical
    // timeline opens zoomed to that window, so a link to a Timelapse year
    // shows the whole series and its pill. Same request Export Multi uses.
    const timelineWindow = (searchParams.get("timelineWindow") ?? "").split(",").map((s) => s.trim())
    if (timelineWindow.length === 2) {
      const toMs = (s: string, end: boolean) => /^\d{4}$/.test(s) ? Date.UTC(Number(s) + (end ? 1 : 0), 0, 1) : Date.parse(s)
      const min = toMs(timelineWindow[0], false), max = toMs(timelineWindow[1], true)
      if (Number.isFinite(min) && Number.isFinite(max) && max > min) requestTimelineWindow({ min, max, nonce: Date.now() })
    }

    // parseAsCoverageOverlays has already expanded the build-time groups
    // (library, basemapLibrary) by the time this runs; what is left for here
    // is the three groups whose membership only exists at runtime - eli,
    // yourTerrain, yourBasemaps - and opening Source Info, since the picker
    // lives there and footprints with no visible origin are a puzzle.
    const coverageTokens = (searchParams.get("coverageOverlays") ?? "").split(",").map((t) => t.trim()).filter(Boolean)
    if (coverageTokens.length) {
      const groups = coverageGroups({ terrains: customTerrainSources, basemaps: customBasemapSources, eliInView: [] })
      const ids = new Set<string>()
      for (const token of coverageTokens) {
        const group = groups.find((g) => g.key === token)
        // A group key stands for its own leaves and those of the groups
        // nested in it, at any depth (OpenTopography inside 3D and LiDAR
        // coverage, the 3DTiled formats inside 3DTiled aggregates); a former
        // leaf id kept for old links stands for what replaced it.
        const addGroup = (k: string): void => { for (const g of groups) if (g.key === k) g.leaves.forEach((l) => ids.add(l.id)); else if (g.parent === k) addGroup(g.key) }
        if (group) addGroup(group.key)
        else for (const id of COVERAGE_ID_ALIASES[token] ?? [token]) ids.add(id)
      }
      // The section's fold is the visitor's own (sectionOpenAtom): a link
      // that wants Source Info open says so with ?openSections=sourceInfo.
      if (ids.size) stateOverrides.coverageOverlays = [...ids]
    }

    // Ids the link names that nothing knows (a Library entry removed or
    // renamed since, a typo, another browser's own source, a ?project= that
    // is no preset, a catalog, a coverage overlay, a matcap): dropped, so
    // the view falls back to its default and the parameter leaves the
    // address, with one warning per id (lib/unknown-source-ids.ts). Read
    // here, where this browser's lists and the project's are at hand; an
    // address used as an id or a catalog item's id is never unknown.
    {
      const openedWith = window.location.href
      const { unknown, overrides } = findUnknownSourceIds(searchParams, {
        terrain: [...customTerrainSources, ...(projectConfig?.customTerrainSources ?? [])],
        raster: [...customBasemapSources, ...(projectConfig?.customBasemapSources ?? [])],
        vector: customVectorSourcesForLinks,
      })
      for (const [key, value] of Object.entries(overrides)) {
        if (key === "coverageOverlays") {
          // The block above expanded the group keys and kept every other
          // token as an id: the unknown ones leave that list.
          const bad = new Set(unknown.filter((u) => u.stateKey === key).map((u) => u.id))
          const kept = ((stateOverrides.coverageOverlays as string[] | undefined) ?? []).filter((id) => !bad.has(id))
          stateOverrides.coverageOverlays = kept.length ? kept : null
        } else if (key === "addSources") {
          // Not a nuqs field (read once, above): rewritten in the address by hand.
          const url = new URL(window.location.href)
          if (value) url.searchParams.set(key, value.join(","))
          else url.searchParams.delete(key)
          window.history.replaceState(window.history.state, "", url.toString())
        } else stateOverrides[key] = value ?? projectConfig?.initialState?.[key] ?? null
      }
      // Unknown to this build, maybe not to the one online: then the link
      // opens again in that one. Said only when this is the latest.
      if (unknown.length) void reloadIntoNewerBuild(openedWith).then((reloading) => {
        if (reloading) return
        for (const { key, message, body } of unknownSourceMessages(unknown)) pushToast({ key, tone: "warn", title: message, body, duration: 15000 })
      })
    }

    // A link (or a project, or basemapUrl) that names `basemapSource` alone:
    // view A reads basemapSourceA, per-view basemaps being on by default.
    const sharedBasemap = sharedBasemapForViewA(searchParams, stateOverrides)
    if (sharedBasemap) stateOverrides.basemapSourceA = sharedBasemap

    if (Object.keys(stateOverrides).length > 0) {
      // The usage-diff effect above already took its baseline from the
      // pre-override state, so applying these defaults read as the user
      // "switching" mode, view, split style and basemap: five events on
      // every historical-satellite load. Drop the baseline; the next diff
      // run starts fresh from the resolved state.
      analyticsPrev.current = null
      setState(stateOverrides)
    }

    if (projectConfig?.initialSections) {
      setSectionOpen((prev) => ({ ...prev, ...projectConfig.initialSections }))
    }

    // An explicit sidebarCollapsed= in the link wins over the preset (the
    // sync effect near isSidebarOpenAtom applies it).
    if (typeof projectConfig?.initialSidebarOpen === "boolean" && !searchParams.has("sidebarCollapsed")) {
      setIsSidebarOpen(projectConfig.initialSidebarOpen)
    }

    if (projectConfig?.initialBounds) {
      const [west, south, east, north] = projectConfig.initialBounds
      const flyToBounds = () => mapRefs.A.current?.fitBounds([[west, south], [east, north]], { padding: 50, duration: 0 })
      const map = mapRefs.A.current?.getMap()
      if (map?.isStyleLoaded()) flyToBounds()
      else map?.once("load", flyToBounds)
    }

    // Reads the actual bbox out of the COG rather than a hardcoded literal — needed
    // for "fakegeo" COGs (see project-config.ts) whose embedded bounds are an
    // arbitrary synthetic anchor, not real-world coordinates, so no hardcoded
    // initialBounds could be correct ahead of time.
    if (projectConfig?.autoZoomToSource) {
      const key = projectConfig.autoZoomToSource
      const sourceId = (stateOverrides[key] as string | undefined) ?? state[key]
      const pool = key === "sourceA" ? projectConfig.customTerrainSources : projectConfig.customBasemapSources
      const source = pool?.find((s) => s.id === sourceId)
      if (source?.type === "cog") {
        getCogMetadata(source.url).then((metadata) => {
          const bbox = metadata.bbox
          if (bbox && mapRefs.A.current) {
            const [west, south, east, north] = bbox
            mapRefs.A.current.fitBounds([[west, south], [east, north]], { padding: 50, duration: 0 })
          }
        }).catch((err: unknown) => console.error("Failed to auto-zoom to project source bounds:", err))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Applies whatever camera command the once-only effect above stashed (see
  // pendingCameraJumpRef) as soon as view A's map reports loaded — the
  // earliest moment a jump is guaranteed to land on a real map instance.
  useEffect(() => {
    if (mapLoaded.A && pendingCameraJumpRef.current) {
      pendingCameraJumpRef.current()
      pendingCameraJumpRef.current = null
    }
  }, [mapLoaded.A])

  // A terrain-aware MapLibre camera has a SIXTH parameter beyond
  // center/zoom/bearing/pitch/roll: `transform.elevation`, the altitude of the
  // point the camera is looking at (public readers: Map#getCameraTargetElevation,
  // writer: Map#transform.setElevation). Two views can agree exactly on all the
  // others and still draw the same ground at different screen heights if their
  // camera-target elevations differ — at any nonzero pitch that difference is
  // a straight vertical offset between the panes.
  //
  // Re-anchoring it uses MapLibre's own end-of-gesture routine,
  // transform.recalculateZoomAndCenter(terrain), which holds the CAMERA
  // POSITION fixed and solves for the center/zoom that put the target back on
  // the ground along the same view ray (maplibre-gl 5.24,
  // TransformHelper#recalculateZoomAndCenter). Nothing moves on screen; only
  // the reported center/zoom change, to stay honest about where the camera
  // actually is. The obvious alternative — transform.setElevation(ground) —
  // preserves the requested center instead, but pays for it with a visible
  // lurch every time it fires, since it swings the camera's target up or down
  // by however wrong the elevation was (a valley-to-summit pan is a ~2900m
  // correction). That lurch is the worse of the two, so the small center/zoom
  // drift is the accepted trade.
  //
  // Two things keep that drift from becoming a problem:
  //
  // 1. ELEVATION_SETTLE_EPSILON_M. Elevation is re-anchored only when it is
  //    genuinely stale — i.e. after the user has actually panned across
  //    terrain, which is the one case where MapLibre freezes elevation for the
  //    duration of the gesture and so leaves it behind. It deliberately does
  //    NOT fire for a padding change, a resize, or a split-mode switch: none
  //    of those move the center, so the elevation is already right and there
  //    is nothing to correct. Without this guard those settles re-derived
  //    center/zoom for no reason and walked the focus point off the Matterhorn
  //    on every Off/Overlay/Side switch.
  //
  // 2. ONE reference view owns the result, and it is whichever view the user
  //    last touched (lastInteractedViewRef, set on pointerdown so it is right
  //    even for a click that never became a drag). That view is re-anchored
  //    against its own terrain and every other view is then jumped to match it
  //    exactly. Letting each view re-derive independently is what lets them
  //    drift apart, since the answer depends on that view's own DEM — so the
  //    view being driven is made authoritative and the rest follow it,
  //    whichever one it happens to be (the single view, or any of A..H in
  //    side/overlay/grid).

  // Whether a pointer is currently held down anywhere. Programmatic camera
  // commands are forbidden while it is: MapLibre's jumpTo/easeTo both begin
  // with Map#stop(), which ends up calling HandlerManager#stop() ->
  // handler.reset() on EVERY input handler (maplibre-gl 5.24). Doing that to a
  // map the user is mid-gesture on silently kills the gesture — the button is
  // still down but every handler has forgotten the press, so the map just
  // stops responding until the next mousedown. That was the "cursor looks
  // right but click-and-drag does nothing, seemingly at random" bug: a pointer
  // pressed but not yet MOVED leaves Map#isMoving() false, so an 'idle' could
  // still slip through and issue one out from under the press.
  //
  // Tracked on window in the capture phase rather than per-canvas so a release
  // outside the map (dragged past the edge) still clears it.
  const pointerDownRef = useRef(false)
  // Which view the user last put a pointer on — the reference the settle below
  // re-anchors against, and which every other view is then matched to. Set on
  // pointerdown (see the pane's onPointerDownCapture in the JSX) rather than on
  // the first move, so a press that hasn't turned into a drag yet already
  // counts. Defaults to the primary view for the very first settle after load,
  // when nothing has been touched.
  const lastInteractedViewRef = useRef<ViewId>("A")
  const [timelineActiveSide, setTimelineActiveSide] = useAtom(timelineActiveSideAtom)
  const [timelineActiveOverlay, setTimelineActiveOverlay] = useAtom(timelineActiveOverlayAtom)
  const [activeView, setActiveView] = useAtom(activeViewAtom)
  // A view that leaves the layout cannot stay selected; Escape deselects.
  useEffect(() => { if (activeView && !activeViewIds.includes(activeView)) setActiveView(null) }, [activeView, activeViewIds, setActiveView])
  useEffect(() => {
    if (!activeView) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return
      setActiveView(null)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [activeView, setActiveView])
  // Dev-only handle for poking the live maps and state from the console or
  // an automated browser (window.__tv): the agent preview cannot render a
  // style, but map instances and state exist, so constraints can be checked.
  // `gpu()`: the tiles each GPU path of the relief modes has answered since
  // the page loaded (what "auto" really picked) and the levels kept there.
  if (import.meta.env.DEV) window.__tv = { mapRefs, state, setState, gpu: () => ({ stats: { ...gpuStats }, levels: gpuLevelCache() }), moundGpuPolicy: MOUND_GPU_POLICY }
  const setBookmarks = useSetAtom(bookmarksAtom)
  const setTerrainLibraryOpen = useSetAtom(terrainLibraryOpenAtom)
  const setBasemapLibraryOpen = useSetAtom(basemapLibraryOpenAtom)
  const setVectorLibraryOpen = useSetAtom(vectorLibraryOpenAtom)
  const setAddTerrainSourceOpen = useSetAtom(addTerrainSourceOpenAtom)
  const setDataLayersModalOpen = useSetAtom(dataLayersModalOpenAtom)
  const requestTimelineWindow = useSetAtom(timelineWindowRequestAtom)


  // A view's source given as a URL rather than an id, on ANY view:
  // ?terrainSourceB=https://host/dem.cog.tif, ?basemapSourceC=https://host/ortho.tif,
  // ?basemapSource=https://tiles/{z}/{x}/{y}.png. The URL itself becomes the
  // custom source's id, so the link stays self-contained (nothing to look up
  // in the sender's localStorage) and every resolver that finds a custom
  // source by id keeps working untouched. Reactive rather than part of the
  // once-only effect above: an embedding page may rewrite the iframe's
  // parameters later. terrainUrl / basemapUrl (view A only, fixed embed id)
  // predate this and are left as they are.
  //   type        a tile template ({z}) is terrarium / tms, anything else a
  //               COG; ?terrainType= / ?basemapType= override, as for terrainUrl.
  //   viaTitiler  ?viaTitiler=1 routes URL COGs through titiler, for files
  //               that are not in Web Mercator.
  //   camera      a link with no lat/lng of its own is framed on view A's
  //               COG bounds, once.
  const urlSourceKey = [...VIEW_IDS.map((side) => stateAny[sourceFieldName(side)]), state.basemapSource, ...VIEW_IDS.map((side) => stateAny[`basemapSource${side}`]), ...(state.overlayBasemapIds ?? []), ...VIEW_IDS.flatMap((side) => (side === "A" ? [] : (stateAny[`overlayBasemapIds${side}`] ?? [])))]
    .filter((v) => typeof v === "string" && /^https?:\/\//i.test(v)).join("\n")
  // ?addTerrainUrl= / ?addBasemapUrl= / ?addOverlayUrl= (repeatable): COGs
  // or tile templates registered in the BYOD lists without being selected
  // anywhere - the URL twin of ?addSources= (library ids). Same
  // id-is-the-URL rule as above, one-shot on load. To ACTIVATE an overlay,
  // name it in the overlayBasemapIds state field instead.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const isUrl = (v: string) => /^https?:\/\//i.test(v)
    const cogViaTitiler = ["1", "true"].includes(params.get("viaTitiler") ?? "") ? true : undefined
    const linkNames = parseSourceNames(params.get("sourceNames"))
    const nameOf = (url: string) => linkNames.get(url) ?? (() => { try { return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "") || new URL(url).hostname } catch { return url } })()
    const terrain = params.getAll("addTerrainUrl").filter(isUrl)
    const basemap = params.getAll("addBasemapUrl").filter(isUrl)
    const overlay = params.getAll("addOverlayUrl").filter(isUrl)
    if (terrain.length) setCustomTerrainSources((prev) => [...prev, ...terrain.filter((url) => !prev.some((s) => s.id === url)).map((url): CustomTerrainSource => {
      const type = (params.get("terrainType") || (url.includes("{z}") ? "terrarium" : "cog")) as CustomTerrainSource["type"]
      return { id: url, name: nameOf(url), url, type, description: "Loaded from a link", ...(type === "cog" && cogViaTitiler ? { cogViaTitiler } : {}) }
    })])
    const makeBasemap = (url: string, role: "basemap" | "overlay"): CustomBasemapSource => {
      const type = (params.get("basemapType") || (url.includes("{z}") ? "tms" : "cog")) as CustomBasemapSource["type"]
      return { id: url, name: nameOf(url), url, type, role, description: "Loaded from a link", ...(type === "cog" && cogViaTitiler ? { cogViaTitiler } : {}) }
    }
    if (basemap.length || overlay.length) setCustomBasemapSources((prev) => [...prev,
      ...basemap.filter((url) => !prev.some((s) => s.id === url)).map((url) => makeBasemap(url, "basemap")),
      ...overlay.filter((url) => !prev.some((s) => s.id === url)).map((url) => makeBasemap(url, "overlay")),
    ])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The capture date of a COG that came without one, whatever added it.
  useCogCaptureDates()
  // A library entry, once added, is a copy in localStorage: fixes shipped
  // later in lib/custom-sources.json (a nodata sentinel, a titiler pin, a
  // zoom floor) never reached it, so e.g. GEDTM30 stayed broken for anyone
  // who had added it before its fix. Library-managed entries (same id as a
  // library entry) are refreshed from the library once per load; the pairing
  // fields, which the user sets, are kept, and the capture date (read from
  // the file or set in its dialog; until 2026-12-15 each load dropped it).
  useEffect(() => {
    const refresh = <T extends { id: string }>(list: T[], library: T[], keep: (keyof T)[]): T[] | null => {
      let changed = false
      const next = list.map((s) => {
        const lib = library.find((l) => l.id === s.id)
        if (!lib) return s
        const merged = { ...lib } as T
        for (const k of keep) if (s[k] !== undefined) merged[k] = s[k]
        if (JSON.stringify(merged) === JSON.stringify(s)) return s
        changed = true
        return merged
      })
      return changed ? next : null
    }
    const t = refresh(customTerrainSources, SAMPLE_TERRAIN_SOURCES, ["linkedBasemapId"])
    if (t) setCustomTerrainSources(t)
    const b = refresh(customBasemapSources, SAMPLE_BASEMAP_SOURCES, ["linkedTerrainId", "opacity", "captureDate", "captureDateRead"])
    if (b) setCustomBasemapSources(b)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const hasFramedUrlSourceRef = useRef(false)
  useEffect(() => {
    if (!urlSourceKey) return
    const isUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\//i.test(v)
    const params = new URLSearchParams(window.location.search)
    const cogViaTitiler = ["1", "true"].includes(params.get("viaTitiler") ?? "") ? true : undefined
    const linkNames = parseSourceNames(params.get("sourceNames"))
    const linkMeta = parseSourceMeta(params.get("sourceMeta"))
    const nameOf = (url: string) => linkNames.get(url) ?? (() => { try { return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "") || new URL(url).hostname } catch { return url } })()
    const terrainUrls = Array.from(new Set(VIEW_IDS.map((side) => stateAny[sourceFieldName(side)]).filter(isUrl)))
    const basemapUrls = Array.from(new Set([state.basemapSource, ...VIEW_IDS.map((side) => stateAny[`basemapSource${side}`])].filter(isUrl)))
    // ?overlayBasemapIds=https://... (the active-overlays state field) can
    // name a URL too: registered with the overlay role.
    const overlayUrls = Array.from(new Set((state.overlayBasemapIds ?? []).filter(isUrl))).filter((u) => !basemapUrls.includes(u))
    if (terrainUrls.length) {
      setCustomTerrainSources((prev) => {
        const missing = terrainUrls.filter((url) => !prev.some((s) => s.id === url))
        if (!missing.length) return prev
        return [...prev, ...missing.map((url): CustomTerrainSource => {
          const type = (state.terrainType || (url.includes("{z}") ? "terrarium" : "cog")) as CustomTerrainSource["type"]
          return { id: url, name: nameOf(url), url, type, description: "Loaded from a link", ...(type === "cog" && cogViaTitiler ? { cogViaTitiler } : {}) }
        })]
      })
    }
    if (basemapUrls.length || overlayUrls.length) {
      setCustomBasemapSources((prev) => {
        const make = (url: string, role: "basemap" | "overlay"): CustomBasemapSource => {
          const meta = linkMeta.get(url) ?? {}
          const type = (meta.type || state.basemapType || (url.includes("{z}") ? "tms" : "cog")) as CustomBasemapSource["type"]
          return { id: url, name: nameOf(url), url, type, role, description: "Loaded from a link", ...meta, ...(type === "iiif" ? { provider: "allmaps" as const } : {}), ...(type === "cog" && cogViaTitiler ? { cogViaTitiler } : {}) }
        }
        const missing = [
          ...basemapUrls.filter((url) => !prev.some((s) => s.id === url)).map((url) => make(url, "basemap")),
          ...overlayUrls.filter((url) => !prev.some((s) => s.id === url)).map((url) => make(url, "overlay")),
        ]
        return missing.length ? [...prev, ...missing] : prev
      })
    }
    if (!hasFramedUrlSourceRef.current && !params.has("lat") && !params.has("lng")) {
      hasFramedUrlSourceRef.current = true
      const viewA = [stateAny.sourceA, state.basemapPerView ? state.basemapSourceA : state.basemapSource].find((v) => isUrl(v) && !v.includes("{z}"))
      if (viewA) {
        // A titiler-pinned file is not in Web Mercator: ask titiler for the
        // WGS84 footprint instead of the in-browser reader.
        const bounds: Promise<number[] | undefined> = cogViaTitiler
          ? fetch(`${titilerEndpoint}/cog/info.geojson?${TITILER_CACHE_KEY}&url=${encodeURIComponent(viewA)}`).then((r) => r.json()).then((g: { bbox?: number[]; properties?: { bounds?: number[] } } | null) => g?.bbox ?? g?.properties?.bounds)
          : getCogMetadata(viewA).then((metadata) => metadata?.bbox)
        bounds.then((bbox) => {
          if (!bbox) return
          const [west, south, east, north] = bbox
          const fit = () => mapRefs.A.current?.fitBounds([[west, south], [east, north]], { padding: 50, duration: 0 })
          const map = mapRefs.A.current?.getMap()
          if (map && !map.loaded()) map.once("load", fit); else fit()
        }).catch((err: unknown) => console.error("Failed to frame the URL source:", err))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSourceKey])
  useEffect(() => {
    const down = () => { pointerDownRef.current = true }
    const up = () => { pointerDownRef.current = false }
    window.addEventListener("pointerdown", down, true)
    window.addEventListener("pointerup", up, true)
    window.addEventListener("pointercancel", up, true)
    return () => {
      window.removeEventListener("pointerdown", down, true)
      window.removeEventListener("pointerup", up, true)
      window.removeEventListener("pointercancel", up, true)
    }
  }, [])

  const resettleTerrainElevation = useCallback(() => {
    if (pointerDownRef.current) return
    // A keyframe flight holds the target elevation on purpose; re-anchoring
    // it here would walk the camera back onto the ground every idle.
    if (isPosePlaybackActive()) return

    const preferred = lastInteractedViewRef.current
    const order = activeViewIds.includes(preferred)
      ? [preferred, ...activeViewIds.filter((s) => s !== preferred)]
      : activeViewIds
    const referenceSide = order.find((s) => mapRefs[s].current?.getMap()?.getTerrain())
    if (!referenceSide) return
    const reference = mapRefs[referenceSide].current!.getMap()
    const tr = getTransform(reference)

    // Is the camera height actually stale? Only a pan across terrain leaves it
    // behind (MapLibre freezes elevation for the duration of a gesture); a
    // padding change, a resize or a split-mode switch move the viewport, not
    // the center, so there is nothing to re-anchor and re-deriving center/zoom
    // would just walk the focus point off its coordinates for no reason.
    // The epsilon also guarantees termination: recalculateZoomAndCenter picks a
    // new center, whose ground height differs from the old one's by a hair, so
    // an exact-equality test would let it creep from idle to idle forever —
    // and every one of those iterations would fire the jumpTo loop below.
    // While MapLibre's own clamp is on it re-derives the elevation every
    // rendered frame (Map#_render in both 5 and 6) and, in 6, the camera
    // re-solves zoom and center itself when a gesture ends. Re-anchoring here
    // as well can run in the one frame between a padding ease finishing and
    // that clamp writing the first real height: the elevation still reads 0,
    // the ground is thousands of metres up, and recalculateZoomAndCenter
    // walks the center along the view ray - the view lands at a different
    // zoom and center than the link asked for (seen on MapLibre 6). So this
    // settle only owns the elevation once the clamp has been handed off.
    const camera = (reference as unknown as { _camera?: { elevationFreeze?: boolean } })._camera
    if (reference.getCenterClampedToGround?.() || camera?.elevationFreeze) return
    // At 90 degrees of pitch or more (Settings → Camera → Max pitch) the
    // ray through the centre never comes down to the ground in front of the
    // camera: there is nothing to re-anchor onto, and MapLibre skips its own
    // gesture re-solve there too (Camera, tr.pitch >= 90).
    if (tr.pitch >= 90) return

    // Sample the ground the way MapLibre writes tr.elevation (6: the rendered
    // surface via getElevationForLngLat; 5: the tile at tileZoom), or the two
    // disagree by tens of metres on steep ground and the epsilon never holds.
    const terrain = reference.terrain as unknown as { getElevationForLngLat?: (c: unknown, t: unknown) => number; getElevationForLngLatZoom: (c: unknown, z: number) => number }
    const groundElevation = terrain.getElevationForLngLat ? terrain.getElevationForLngLat(tr.center, tr) : terrain.getElevationForLngLatZoom(tr.center, tr.tileZoom)
    if (!Number.isFinite(groundElevation)) return
    if (Math.abs(groundElevation - tr.elevation) < ELEVATION_SETTLE_EPSILON_M) return

    tr.recalculateZoomAndCenter(reference.terrain)
    reference.triggerRepaint()

    if (!isSplit) return
    // Same re-entrancy guard the sync handler uses — these jumps would
    // otherwise bounce back through handleViewMove and re-sync in the opposite
    // direction, undoing the reference view's correction.
    isSyncing.current = true
    try {
      for (const side of activeViewIds) {
        if (side === referenceSide) continue
        const map = mapRefs[side].current?.getMap()
        if (!map) continue
        // Copied wholesale from the reference, elevation included — NOT
        // re-derived per view. This is the "never drifts from the view you
        // clicked" guarantee: the others are told where the reference ended up,
        // they don't get a vote.
        map.jumpTo({
          center: tr.center,
          zoom: tr.zoom,
          bearing: tr.bearing,
          pitch: tr.pitch,
          ...(map.getTerrain() ? { elevation: tr.elevation } : {}),
        })
      }
    } finally {
      isSyncing.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, isSplit])

  // The 'idle' variant, plus the gate that only belongs there: don't re-resolve
  // while any view still has a gesture in flight. MapLibre freezes the dragged
  // view's elevation for the duration of a drag (Map#_elevationFreeze) exactly
  // so the camera doesn't bob as the ground rises under it; re-resolving
  // between drag frames would undo that, and would also overwrite the
  // elevation handleViewMove has just mirrored onto the other views.
  // Self-heal for synced views that have drifted apart. handleViewMove keeps
  // them together frame by frame, but a few paths can still leave one view at
  // a different zoom or centre with nothing to pull it back: a jumpTo clamped
  // by that view's own constraints (maxBounds / underzoom / a zoom range that
  // was applied to one map before the other had loaded), a move that fired
  // while isSyncing was set, or a view mounted mid-gesture. Until now the only
  // way out was a reload. Runs on idle, copies every other view wholesale from
  // the last-touched one, and only when something actually differs — so it
  // never fights a live gesture and never fires on an already-synced pair.
  // Unlike resettleTerrainElevation it does not need terrain, so it also
  // covers 2D historical mode.
  const reconcileSyncedViews = useCallback(() => {
    if (!isSplit || pointerDownRef.current || isSyncing.current || isPosePlaybackActive()) return
    const preferred = lastInteractedViewRef.current
    // Tolerances in screen pixels, not degrees. A fixed 1e-6 degree let a
    // centre offset of about 3 pixels through at zoom 22 (and twice that in
    // device pixels on a dense screen), which the overlay composites show
    // plainly: the difference of edges doubles every outline. The zoom
    // tolerance is a scale error of 0.05 px at the edge of a 2000 px view.
    const PX_EPS = 0.05, ZOOM_EPS = 5e-5, ANGLE_EPS = 1e-2, ELEVATION_EPS_M = 0.05
    const differs = (a: ReturnType<typeof getTransform>, b: ReturnType<typeof getTransform>, compareElevation: boolean) => {
      if (Math.abs(a.zoom - b.zoom) > ZOOM_EPS || Math.abs(a.bearing - b.bearing) > ANGLE_EPS || Math.abs(a.pitch - b.pitch) > ANGLE_EPS) return true
      const pxPerDegree = (512 * Math.pow(2, a.zoom)) / 360
      const dLng = Math.abs(((a.center.lng - b.center.lng + 540) % 360) - 180)
      const dLat = Math.abs(a.center.lat - b.center.lat) / Math.max(0.01, Math.cos((a.center.lat * Math.PI) / 180))
      if (dLng * pxPerDegree > PX_EPS || dLat * pxPerDegree > PX_EPS) return true
      // Same centre and zoom but another camera height is another picture
      // under terrain (the ground's scale differs). Only compared when both
      // maps leave the height alone: a map still clamping to its own DEM
      // rewrites it every frame, and pulling it would never settle.
      return compareElevation && Math.abs(a.elevation - b.elevation) > ELEVATION_EPS_M
    }
    const pull = (referenceSide: ViewId): ViewId | null => {
      const reference = mapRefs[referenceSide]?.current?.getMap()
      if (!reference) return null
      const tr = getTransform(reference)
      let clamped: ViewId | null = null
      for (const side of activeViewIds) {
        if (side === referenceSide) continue
        const map = mapRefs[side].current?.getMap()
        if (!map) continue
        const bothTerrain = !!(map.getTerrain() && reference.getTerrain())
        const compareElevation = bothTerrain && !map.getCenterClampedToGround?.() && !reference.getCenterClampedToGround?.()
        const fov = reference.getVerticalFieldOfView()
        if (Math.abs(map.getVerticalFieldOfView() - fov) > 1e-6) map.setVerticalFieldOfView(fov)
        if (!differs(getTransform(map), tr, compareElevation)) continue
        map.jumpTo({
          center: tr.center,
          zoom: tr.zoom,
          bearing: tr.bearing,
          pitch: tr.pitch,
          ...(bothTerrain ? { elevation: tr.elevation } : {}),
        })
        // A view that could not land on the reference camera was clamped by
        // its own constrain (a narrower pane under the same fence, say): the
        // reference cannot be right for it, so it becomes the reference.
        if (differs(getTransform(map), tr, false) && !clamped) clamped = side
      }
      return clamped
    }
    let referenceSide: ViewId = activeViewIds.includes(preferred) ? preferred : activeViewIds[0]
    isSyncing.current = true
    try {
      // Two passes at most: pull everyone to the last-touched view; if one
      // was clamped, pull everyone (the first reference included) to it.
      const clamped = pull(referenceSide)
      if (clamped) { referenceSide = clamped; pull(referenceSide) }
    } finally {
      isSyncing.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, isSplit])

  const resettleTerrainElevationOnIdle = useCallback(() => {
    for (const side of activeViewIds) {
      if (mapRefs[side].current?.getMap()?.isMoving()) return
    }
    reconcileSyncedViews()
    resettleTerrainElevation()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, reconcileSyncedViews, resettleTerrainElevation])

  // Each view's 'idle' listener is registered once, in its onLoad, so its
  // closure would otherwise pin whichever activeViewIds happened to be current
  // at mount — and go stale the moment split mode changes the view set. Read
  // it through a ref instead so the listener always calls the latest one.
  const reconcileOnIdle = useCallback(() => {
    for (const side of activeViewIds) {
      if (mapRefs[side].current?.getMap()?.isMoving()) return
    }
    reconcileSyncedViews()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, reconcileSyncedViews])
  const reconcileOnIdleRef = useRef(reconcileOnIdle)
  useEffect(() => { reconcileOnIdleRef.current = reconcileOnIdle }, [reconcileOnIdle])

  const resettleTerrainElevationOnIdleRef = useRef(resettleTerrainElevationOnIdle)
  useEffect(() => {
    resettleTerrainElevationOnIdleRef.current = resettleTerrainElevationOnIdle
  }, [resettleTerrainElevationOnIdle])

  // Every active view is fully interactive too (drag/scroll/rotate), so sync
  // has to run both/all ways — otherwise panning or zooming any non-primary
  // view directly desyncs it with nothing to bring it back, since only one
  // view's own moves used to propagate to the other. Generalizes the old
  // onMoveA/onMoveB pair: whichever view moved jumps every OTHER active view
  // to match, instead of a hardcoded "the one other map".
  const handleViewMove = useCallback((side: ViewId, evt: ViewStateChangeEvent) => {
    if (isSyncing.current || !isSplit) return
    isSyncing.current = true
    try {
      // evt.viewState carries only the five "classic" camera parameters, so
      // the sixth (camera-target elevation, see resettleTerrainElevation) has
      // to be read off the moved view's own transform and forwarded
      // explicitly. Without it the panes visibly drift apart vertically for
      // the whole duration of a drag, then snap back together the instant it
      // ends, because MapLibre updates the two views' elevations by different
      // rules while a drag is in flight:
      //   - the DRAGGED view is elevation-frozen for the whole gesture
      //     (HandlerManager sets Map#_elevationFreeze on the first drag frame
      //     and only clears it once the gesture finishes), so its camera stays
      //     anchored at the altitude it had when the drag started;
      //   - every OTHER view is driven by jumpTo() below, and jumpTo
      //     unconditionally re-resolves elevation against its own terrain
      //     first thing (`if (this.terrain) tr.setElevation(...)`), i.e. it
      //     tracks the live ground altitude under the moving center.
      // Passing `elevation` explicitly wins: jumpTo applies an explicit
      // `elevation` option AFTER that automatic re-resolve, so every view ends
      // up anchored exactly where the dragged one is.
      const source = mapRefs[side].current?.getMap()
      const sourceElevation = source?.getTerrain() ? source.getCameraTargetElevation() : undefined
      const syncElevation = Number.isFinite(sourceElevation) ? sourceElevation : undefined
      // The field of view rides along: a keyframe animation or the Camera
      // Utilities' VFOV buttons change it on the lead map only
      // (setVerticalFieldOfView fires move, which lands here).
      const sourceFov = source?.getVerticalFieldOfView()
      for (const other of activeViewIds) {
        if (other === side) continue
        const otherMap = mapRefs[other].current?.getMap()
        if (!otherMap) continue
        if (sourceFov != null && Math.abs(otherMap.getVerticalFieldOfView() - sourceFov) > 1e-6) otherMap.setVerticalFieldOfView(sourceFov)
        otherMap.jumpTo({
          center: [evt.viewState.longitude, evt.viewState.latitude],
          zoom: evt.viewState.zoom,
          bearing: evt.viewState.bearing,
          pitch: evt.viewState.pitch,
          // Only meaningful when this view has terrain of its own; a flat view
          // belongs at elevation 0, which is what jumpTo already leaves it at.
          ...(syncElevation !== undefined && otherMap.getTerrain() ? { elevation: syncElevation } : {}),
        })
      }
    } finally {
      // jumpTo() fires 'move'/'moveend' synchronously (see padding effect
      // comment above), so any re-entrant call from the other views' own
      // handlers has already run and bailed out (isSyncing was still true)
      // by the time this loop returns — safe to clear the guard immediately
      // instead of on a timer. A timed reset (the old approach) blocked
      // legitimate subsequent drag frames too (they fire every ~16ms, far
      // more often than a 50ms window), leaving the other view a few frames
      // behind and requiring a manual pan on it to resync.
      isSyncing.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSplit, activeViewsKey])

  const commitViewState = useCallback((evt: ViewStateChangeEvent) => {
    if (viewStateUpdateTimer.current) clearTimeout(viewStateUpdateTimer.current)
    // Debounce URL update
    viewStateUpdateTimer.current = setTimeout(() => {
      const newState = {
        lat: Number.parseFloat(evt.viewState.latitude.toFixed(4)),
        lng: Number.parseFloat(evt.viewState.longitude.toFixed(4)),
        zoom: Number.parseFloat(evt.viewState.zoom.toFixed(2)),
        pitch: Number.parseFloat(evt.viewState.pitch.toFixed(1)),
        bearing: Number.parseFloat(evt.viewState.bearing.toFixed(1)),
      }
      setState(newState, { shallow: true })
    }, 500)
  }, [setState])

  // Identical regardless of which view moved (unlike handleViewMove, no
  // "jump every other view" side-effect here) — one shared handler for every
  // active view, replacing the old onMoveEndA/onMoveEndB pair.
  const handleViewMoveEnd = useCallback((evt: ViewStateChangeEvent) => {
    if (!isSyncing.current) commitViewState(evt)
  }, [commitViewState])

  const getMapBounds = useCallback(() => {
    const primary = mapRefs.A.current
    if (!primary) return { west: -180, south: -90, east: 180, north: 90 }
    const bounds = primary.getMap().getBounds()
    return {
      west: bounds.getWest(),
      south: bounds.getSouth(),
      east: bounds.getEast(),
      north: bounds.getNorth(),
    }
  // mapRefs holds the same ref objects for the component's lifetime.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 2D is a strict nadir, north-up top-down view. maxPitch:0 (Map prop) locks
  // pitch, but bearing can still be changed by right-drag / two-finger rotate
  // even with the dragRotate prop off (react-map-gl doesn't reliably re-apply
  // that handler option after construction — same caveat as pitchWithRotate), so
  // disable the rotation handlers imperatively here and snap bearing+pitch to 0
  // on entry. Re-enabled for 3D/globe. Runs on map load too, so a map first
  // constructed in 2D still gets locked.
  const tiltHintShownRef = useRef(0)
  // Split off: the one visible view's checkboxes take over what the masks
  // said about view A (a mode on only for B goes off), so the sidebar reads
  // as the map; the masks stay for the next split.
  const prevSplitRef = useRef(state.splitStyle)
  useEffect(() => {
    const was = prevSplitRef.current
    prevSplitRef.current = state.splitStyle
    if (state.splitStyle !== "off" || was === "off" || state.vizSync !== false || !state.vizViews) return
    const mask = parseVizViews(state.vizViews)
    const patch: Record<string, boolean> = {}
    for (const key of Object.keys(mask)) if (stateField(state, key) === true && !viewDrawsMode(mask, key, "A")) patch[key] = false
    if (Object.keys(patch).length) setState(patch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.splitStyle])
  // titiler.xyz, the default COG server, is a demo that throttles: say so
  // once when it does, instead of blank tiles.
  const titilerToastRef = useRef(0)
  const meteoFranceToastRef = useRef(0)
  const onMapError = useCallback((e: { error?: { url?: string; message?: string; status?: number } }) => {
    const url: string = e?.error?.url ?? e?.error?.message ?? ""
    const status = e?.error?.status
    if (status === 429 && /titiler/i.test(String(url)) && Date.now() - titilerToastRef.current > 60000) {
      titilerToastRef.current = Date.now()
      pushToast({ key: "titiler-429", tone: "warn", title: "The COG server is rate-limited", body: "titiler.xyz, the default, is Development Seed's public demo and answers 429 when busy. Set your own TiTiler endpoint in Settings → Streaming to draw these tiles.", duration: 12000, action: { label: "Open Streaming Settings", onClick: () => openSettingsAt(isSettingsStreamingOpenAtom) } })
    }
    if (status === 429 && /^meteofrance:/.test(String(url)) && Date.now() - meteoFranceToastRef.current > 60000) {
      meteoFranceToastRef.current = Date.now()
      pushToast({ key: "meteofrance-429", tone: "warn", title: "Météo-France quota reached", body: "The free key allows 50 requests a minute per API (AROME, AROME-PI, ARPEGE, BERA), and the same key is in use elsewhere too. The missing tiles come back when the map next asks for them, from the next minute on.", duration: 12000 })
    }
  }, [])
  /** The view mode the effect below last applied (null before the maps load). */
  const prevViewModeRef = useRef<string | null>(null)
  useEffect(() => {
    const is2d = state.viewMode === "2d"
    const tiltHintOff: (() => void)[] = []
    const apply = (side: ViewId) => {
      const map = mapRefs[side].current?.getMap()
      if (!map) return
      if (is2d) {
        map.dragRotate.disable()
        map.touchZoomRotate.disableRotation()
        ;map.keyboard?.disableRotation?.()
        // Only when there is something to level: an ease that changes
        // nothing still pins the centre to its starting screen point, and on
        // load the canvas is resized under it (see the padding effect).
        // The bearing is kept when the page opens in 2D (a link's `bearing`,
        // e.g. a REM framed like a rotated print) and reset to north only on
        // a switch from 3D or globe, as before; the compass button levels a
        // rotated 2D view too.
        const fromOther = prevViewModeRef.current !== null && prevViewModeRef.current !== "2d"
        const bearing = fromOther ? 0 : map.getBearing()
        // A roll (a saved pose can hold one) is levelled with the pitch.
        if (map.getBearing() !== bearing || map.getPitch() !== 0 || map.getRoll() !== 0) map.easeTo({ bearing, pitch: 0, roll: 0, duration: 500 })
        // A right-drag (or ctrl-drag) is how one tilts a 3D map: in 2D it
        // does nothing, so say why, once per session, with the way out.
        const onDown = (e: maplibregl.MapMouseEvent) => {
          if (!(e.originalEvent.button === 2 || e.originalEvent.ctrlKey) || Date.now() - tiltHintShownRef.current < 8000) return
          tiltHintShownRef.current = Date.now()
          // Historical is held in 2D: the way out is the Terrain mode in 3D (lib/tilt-hint.ts).
          const hint = tiltHint(isHistoricalModeRef.current)
          pushToast({ key: "2d-tilt", title: hint.title, body: hint.body, duration: 8000,
            action: { label: hint.label, onClick: () => setState(hint.updates) } })
        }
        map.on("mousedown", onDown)
        tiltHintOff.push(() => map.off("mousedown", onDown))
      } else {
        map.dragRotate.enable()
        map.touchZoomRotate.enableRotation()
        ;map.keyboard?.enableRotation?.()
      }
    }
    activeViewIds.forEach(apply)
    if (mapLoaded.A) prevViewModeRef.current = state.viewMode
    return () => { for (const off of tiltHintOff) off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.viewMode, activeViewsKey, mapLoaded])

  // Settings → Camera → Vertical field of view, on every view. A map that
  // loads (or a view that appears) takes it at once; a change of the
  // setting eases there (as the Camera Utilities' VFOV buttons do). The
  // field of view lives on the transform, so a style or terrain change keeps
  // it. Not during a keyframe animation: the poses' own field of view plays
  // then, and CameraUtilities eases back to this one when it stops.
  const appliedFovRef = useRef<number | null>(null)
  useEffect(() => {
    if (isPosePlaybackActive()) return
    const animate = appliedFovRef.current !== null && appliedFovRef.current !== verticalFov
    appliedFovRef.current = verticalFov
    const maps = activeViewIds.map((side) => (mapLoaded[side] ? mapRefs[side].current?.getMap() : undefined))
      .filter((m): m is NonNullable<typeof m> => !!m && Math.abs(m.getVerticalFieldOfView() - verticalFov) > 1e-6)
    if (!maps.length) return
    if (!animate) {
      for (const m of maps) m.setVerticalFieldOfView(verticalFov)
      return
    }
    const starts = maps.map((m) => m.getVerticalFieldOfView())
    const t0 = performance.now(), DURATION_MS = 400
    let raf = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / DURATION_MS), k = t * t * (3 - 2 * t)
      maps.forEach((m, i) => m.setVerticalFieldOfView(starts[i] + (verticalFov - starts[i]) * k))
      if (t < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(raf)
      // A map removed meanwhile (split off) has no transform left to set.
      for (const m of maps) { try { m.setVerticalFieldOfView(verticalFov) } catch { /* removed */ } }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verticalFov, activeViewsKey, mapLoaded])

  // Settings → Camera → Allow the camera under the terrain, on every view
  // (lib/camera-under-terrain.ts: replaces MapLibre's keep-above-terrain check
  // on each map's own camera). No camera command: switching it off leaves the
  // camera where it is until the next move lifts it out, so this is safe
  // while a pointer is held.
  useEffect(() => {
    for (const side of activeViewIds) {
      const m = mapLoaded[side] ? mapRefs[side].current?.getMap() : undefined
      if (m) setCameraUnderTerrain(m, cameraUnderTerrain)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraUnderTerrain, activeViewsKey, mapLoaded])

  // Settings → Camera → Sharper terrain when looking along the ground, on every view
  // (lib/narrow-lens-tiles.ts). Chooses the tiles again, moves no camera.
  useEffect(() => {
    setNarrowLensTiles(activeViewIds.map((side) => (mapLoaded[side] ? mapRefs[side].current?.getMap() : undefined))
      .filter((m): m is NonNullable<typeof m> => !!m), narrowLensTiles)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrowLensTiles, activeViewsKey, mapLoaded])

  const { theme, setTheme } = useTheme()
  // Embedded in the meta-app wrapper: its theme toggle posts the new theme
  // (lib/embed-bridge.ts onEmbedTheme) instead of reloading the iframe.
  useEffect(() => onEmbedTheme((t) => { void setTheme(t) }), [setTheme])
  // const theme = state.theme
  // const themeColor = theme === 'light' ? '#fff' : '#000'
  // const themeAntiColor = theme === 'light' ? '#000' : '#fff'

  const themeColor = useMemo(
    () => theme === 'light' ? '#fff' : '#000',
    [theme]
  )

  const themeAntiColor = useMemo(
    () => theme === 'light' ? '#000' : '#fff',
    [theme]
  )

  // const effectiveGraticuleColor = state.graticuleColor ?? themeColor

  // matchThemeColors only overrides the *applied* color here — state's own
  // skyColor/horizonColor/fogColor always keep the user's last custom picks, so
  // toggling this off restores them instead of losing them (see
  // background-options-section.tsx's handleMatchThemeToggle).
  const getSkyConfig = () => ({
    'sky-color': state.matchThemeColors ? themeColor : state.skyColor,
    'sky-horizon-blend': state.skyHorizonBlend,
    'horizon-color': state.matchThemeColors ? themeColor : state.horizonColor,
    'horizon-fog-blend': state.horizonFogBlend,
    'fog-color': state.matchThemeColors ? themeColor : state.fogColor,
    'fog-ground-blend': state.fogGroundBlend,
  })

  const getNoSkyConfig = () => ({
    'sky-color': themeColor,
    'sky-horizon-blend': 0,
    'horizon-fog-blend': 1,
    'fog-ground-blend': 1,
  })

  const graticuleLabelColor = themeAntiColor
  const graticuleLabelTextShadow = [
    '-1px -1px 0', '1px -1px 0',
    '-1px 1px 0', '1px 1px 0',
    '-2px 0 0', '2px 0 0',
    '0 -2px 0', '0 2px 0',
  ].map((shadow) => shadow + themeColor).join(', ')

  // For graticule color - only update URL when graticules are shown
  // useEffect(() => {
  //   if (state.showContoursAndGraticules && state.showGraticules) {
  //     setState({ graticuleColor: themeColor })
  //   }
  // }, [themeColor, state.showContoursAndGraticules, state.showGraticules, state.graticuleColor])
  // useEffect(() => {
  //   // If graticules are shown and no custom color is set, use theme color
  //   if (state.showContoursAndGraticules && state.showGraticules && !state.graticuleColor) {
  //     setState({ graticuleColor: themeColor })
  //   }

  //   // When theme changes, update color ONLY if it matches the old theme color
  //   // (meaning user hasn't customized it)
  //   if (state.graticuleColor === (themeColor === '#fff' ? '#000' : '#fff')) {
  //     setState({ graticuleColor: themeColor })
  //   }
  // }, [themeColor, state.showContoursAndGraticules, state.showGraticules, state.graticuleColor, setState])

  // useEffect(() => {
  //   // Force update on mount if no color is set
  //     setState({ graticuleColor: themeAntiColor })
  // }, []) // Run once on mount

  // useEffect(() => {
  //   // Then sync on theme changes
  //     setState({ graticuleColor: themeAntiColor })
  // }, [themeAntiColor, setState])


  // ----------------------------------------
  // Handle terrain source changes and sync terrain with view mode changes
  // ----------------------------------------
  // Per-map pending "apply terrain once its source shows up" listener, so a
  // re-run of the effect below can take the previous one off first. Without
  // this the listener stacked: the effect re-runs on every mapLoaded change
  // (and on each source/exaggeration change), and each run that found no
  // terrainSource yet added ANOTHER 'sourcedata' handler, all of which then
  // fired setTerrain in the same tick once the source finally appeared. Each
  // of those calls builds a fresh Terrain + RenderToTexture and discards the
  // render-to-texture tile cache, so the map visibly re-renders from scratch
  // once per stacked listener — a good part of the "terrain blinks through a
  // few states as it loads" flicker.
  const pendingTerrainApply = useMemo(() => new WeakMap<maplibregl.Map, () => void>(), [])

  const applyTerrain = useCallback((map: maplibregl.Map, viewMode: string) => {
    const pending = pendingTerrainApply.get(map)
    if (pending) {
      map.off('sourcedata', pending)
      pendingTerrainApply.delete(map)
    }

    // Remove terrain in 2D mode
    if (viewMode === '2d') {
      if (map.getTerrain()) map.setTerrain(null)
      return
    }

    const exaggeration = state.exaggeration || 1
    const setTerrainIfNeeded = () => {
      const source = map.getSource('terrainSource')
      if (!source) return false
      // setTerrain() is expensive and destructive (new Terrain, new
      // RenderToTexture, RTT tile cache dropped), so only call it when it
      // would actually change something. Comparing the bound source OBJECT —
      // not just the id — matters because <Source id="terrainSource"> is
      // remounted (removed and re-added under the same id) whenever the
      // terrain provider, hi-res toggle, local file or probed maxzoom change,
      // see MapSources.tsx; a terrain still bound to the old, torn-down source
      // has the right id but the wrong tiles.
      const current = map.getTerrain()
      const boundSource = map.terrain?.tileManager?.getSource()
      if (current?.exaggeration === exaggeration && boundSource === source) return true
      map.setTerrain({ source: 'terrainSource', exaggeration })
      return true
    }

    if (setTerrainIfNeeded()) return
    // Source isn't in the style yet — retry as sources arrive, then stop.
    const apply = () => {
      if (!setTerrainIfNeeded()) return
      map.off('sourcedata', apply)
      pendingTerrainApply.delete(map)
    }
    pendingTerrainApply.set(map, apply)
    map.on('sourcedata', apply)
  }, [state.exaggeration, pendingTerrainApply])
  // const applyTerrain = useCallback((map: maplibregl.Map, viewMode: string) => {
  //   if (viewMode === '2d') {
  //     map.setTerrain(null)
  //     return
  //   }

  //   const apply = () => {
  //     if (map.getSource('terrainSource')) {
  //       map.setTerrain({
  //         source: 'terrainSource',
  //         exaggeration: state.exaggeration || 1,
  //       })
  //       map.off('sourcedata', apply)
  //     }
  //   }

  //   if (map.getSource('terrainSource')) {
  //     map.setTerrain({ source: 'terrainSource', exaggeration: state.exaggeration || 1 })
  //   } else {
  //     map.off('sourcedata', apply) // Clean up any existing listener first
  //     map.on('sourcedata', apply)
  //   }

  //   return () => {
  //     map.off('sourcedata', apply)
  //   }
  // }, [state.exaggeration])

  // Sync terrain for every active view — generalizes the old "Map A"/"Map B"
  // pair of near-identical effects into one loop.
  useEffect(() => {
    for (const side of activeViewIds) {
      const map = mapRefs[side].current?.getMap()
      if (!map || !mapLoaded[side]) continue
      applyTerrain(map, state.viewMode)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.exaggeration, state.sourceA, state.sourceB, state.sourceC, state.sourceD, state.sourceE, state.sourceF, state.sourceG, state.sourceH,
    state.viewMode, highResTerrain, mapLoaded, activeViewsKey, applyTerrain,
  ])

  // Reset a view's loaded flag once it's no longer active (split turned off,
  // or gridLayout shrank) — generalizes "reset mapBLoaded when split screen
  // is toggled off". A view that drops out of activeViewIds unmounts its
  // <Map>, so its stale `true` would otherwise never get cleared.
  useEffect(() => {
    setMapLoaded((prev) => {
      let changed = false
      const next = { ...prev }
      for (const side of VIEW_IDS) {
        if (!activeViewIds.includes(side) && next[side]) { next[side] = false; changed = true }
      }
      return changed ? next : prev
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey])

  // ----------------------------------------
  // Terrain-transition tile-texture desync workaround (upstream MapLibre GL
  // JS limitation, not something wrong on our end — a community-shared fix,
  // no tracked issue/PR number to cite; see this function's own detailed
  // walkthrough plus the memory note "maplibre-terrain-transition-rtt-desync"
  // for the full original write-up if this ever needs revisiting). With 3D
  // terrain on, each terrain tile's rendered-to-texture
  // (RTT) result is cached and only freed on a style 'data' event (see this
  // package's own Map#setTerrain, which wires exactly that). A maplibre paint-
  // property TRANSITION — e.g. this app's color-relief opacity/min/max easing
  // after a React/nuqs state change — does NOT fire a 'data' event per frame,
  // so the terrain-draped layer keeps painting from whatever was cached at
  // the transition's first frame until something else (a camera move, or the
  // tile pool evicting an entry) happens to free it — which is exactly why
  // interactions seem to "magically" fix a stuck-looking layer. Community
  // workaround (not an official fix): force-free the RTT cache on every frame
  // a transition is in progress, plus one extra frame after it ends (a
  // transition's `hasTransition()` already reads false by the next tick, so
  // the LAST real frame needs its own repaint triggered explicitly or it'd
  // never get one). `.terrain` isn't in the public Map type (undocumented
  // internal), hence the `any` — `getLayersOrder`/`getLayer`/`hasTransition`
  // all are public.
  useEffect(() => {
    const cleanups: (() => void)[] = []
    for (const side of activeViewIds) {
      const map = mapRefs[side].current?.getMap()
      if (!map || !mapLoaded[side]) continue
      let wasTransitioning = false
      const onRender = () => {
        const transitioning = !!map.terrain && map.getLayersOrder().some((id) => map.getLayer(id)?.hasTransition())
        // MapLibre 6 renamed freeRtt to releaseAllRTT.
        if (transitioning || wasTransitioning) {
          const tm = terrainTileCache(map)
          ;(tm?.releaseAllRTT ?? tm?.freeRtt)?.call(tm)
        }
        if (!transitioning && wasTransitioning) map.triggerRepaint()
        wasTransitioning = transitioning
      }
      map.on('render', onRender)
      cleanups.push(() => map.off('render', onRender))
    }
    return () => { cleanups.forEach((fn) => fn()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapLoaded, activeViewsKey])
  // ----------------------------------------

  // Every view's terrain and basemap report their zoom range; the views are
  // synced, so they share ONE range: the tightest across the active views
  // (below). Resolving it from view A alone, as before, left a view whose own
  // source stopped at z14 clamped by MapLibre while the others went on, and
  // the cameras apart. The setters are stable per side, and only store a
  // range that changed, since MapSources re-fires its report on every change
  // of the callback.
  const [zoomRanges, setZoomRanges] = useState<Partial<Record<ViewId, ZoomRange>>>({})
  const [basemapZoomRanges, setBasemapZoomRanges] = useState<Partial<Record<ViewId, ZoomRange>>>({})
  // (ZoomRange and sameRange: module scope, above the component.)
  const zoomRangeSetters = useMemo(() => Object.fromEntries(VIEW_IDS.map((side) => [side, (r: ZoomRange) =>
    setZoomRanges((prev) => (sameRange(prev[side], r) ? prev : { ...prev, [side]: r }))])) as Record<ViewId, (r: ZoomRange) => void>, [])
  const basemapZoomRangeSetters = useMemo(() => Object.fromEntries(VIEW_IDS.map((side) => [side, (r: ZoomRange) =>
    setBasemapZoomRanges((prev) => (sameRange(prev[side], r) ? prev : { ...prev, [side]: r }))])) as Record<ViewId, (r: ZoomRange) => void>, [])

  // Only include a range in the computation if it came from a custom source — checked
  // directly against the id (a builtin source reporting a coincidental maxzoom of 20
  // shouldn't be mistaken for "no custom range" the way a fallback-value heuristic would).
  // A source the camera follows: any entry but the built-in pyramids, which
  // are left unlimited (see lib/map-zoom-limits.ts). GEM-15, a Worldwide Default
  // from the library, keeps its range and its extent like any library entry.
  const followsSourceRange = (id: string | undefined) => !!id && !BUILTIN_TERRAIN_IDS.has(id) && !!findTerrainSource(id, customTerrainSources)
  // Per-view resolution of basemap id + scrubbed date — generalizes the old
  // activeBasemapSourceA/B + activeDateA/B pairs to every letter (A-F). Cheap
  // (plain field lookups, no fetch), so recomputed every render rather than
  // memoized. rawBasemapSource is either a normal basemap id or the single
  // combined "historical" entry — resolved down to whichever concrete source
  // (wayback/hls/ge-historical/planet) is actually active for that side
  // before it reaches RasterBasemapSource, which never needs to know
  // "historical" exists as a sidebar-level concept.
  // Live "ESRI World Imagery" (basemapSource "esri", as opposed to the
  // scrubbable "wayback" historical source) has no stored per-view date of
  // its own — it's always showing whichever Wayback release is currently
  // newest at this location. One location-keyed lookup here, not per-view
  // (same "not per-side" reasoning as Bing's own capture date, which the
  // historical timeline panel already only ever calls once), applied to
  // any/every view whose resolved basemapSource comes out "esri" below.
  // Bing is one live mosaic: its date is the tile under the view's centre,
  // the same read the timeline's Bing tick and the sidebar make (lib/bing.ts).
  // The per-view stored date was the one picked earlier, at another place
  // or zoom, so the pill said 2011 where the timeline said 2021.
  const perViewResolved = {} as Record<ViewId, { basemapSource: string; date: number }>
  for (const side of VIEW_IDS) {
    const rawBasemapSource = stateAny[viewFieldName(side, "basemapSource", state.basemapPerView)]
    const historicalActiveSourceForSide = stateAny[viewFieldName(side, "historicalActiveSource", state.basemapPerView)]
    perViewResolved[side] = {
      basemapSource: resolveActiveHistoricalSource(rawBasemapSource, historicalActiveSourceForSide),
      date: stateAny[viewFieldName(side, "date", state.basemapPerView)],
    }
  }
  // Only looked up while a shown view draws that basemap: each lookup costs
  // requests on every move (Esri: a Wayback walk; Bing: one tile for its
  // date header), and they ran whatever basemap was picked or hidden.
  const basemapShown = isHistoricalMode || state.showRasterBasemap
  const shownSources = basemapShown ? new Set(activeViewIds.map((side) => perViewResolved[side].basemapSource)) : new Set<string>()
  // The live Esri basemap's date comes from a Wayback walk (the release list,
  // then dozens of tilemap and metadata requests per place): with the
  // timeline's Wayback pill off, none of it runs and the pill names the
  // source without a date.
  const timelineSyncEnabled = useAtomValue(historicalTimelineSyncAtom)
  const waybackTimelineOn = timelineSourceOn(state as Record<string, unknown>, "wayback", activeViewIds, !!state.basemapPerView && isSplit && !timelineSyncEnabled)
  const { dateMs: esriLiveDateMs } = useEsriLiveCaptureDate(state.lat, state.lng, state.zoom, shownSources.has("esri") && waybackTimelineOn)
  const { dateMs: bingLiveDateMs } = useBingCaptureDate(state.lat, state.lng, state.zoom, shownSources.has("bing"))
  const activeBasemapSourceA = perViewResolved.A.basemapSource
  // Drives the minimap's bottom offset below — the timeline panel docks to
  // the same bottom-left area the minimap (a MapLibre IControl, only ever
  // mounted on the primary/map-a pane) would otherwise occupy.
  // In TERRAIN mode the timeline additionally requires the Raster Basemap
  // viz mode to actually be on — with it off, no historical imagery is
  // rendered at all, so a timeline scrubbing an invisible layer is noise.
  // (Historical mode always shows the basemap; see the opacity forcing in
  // the per-view render below.) The panel mirrors this same gate itself.
  // In historical mode the timeline is always reachable (the panel, or the
  // collapsed toggle): with every source pill off and the view moved to a
  // plain basemap, nothing was left on screen to bring it back, and only a
  // Bing capture date could (Jonathan, 2026-10-21). A view not on a
  // historical source shows no handle; a tick click puts it on one.
  // Any item of Sources Coverage's Basemaps · Historical on (a dated catalog
  // of any of its groups, or a footprint row: Allmaps, Rumsey, QMS) shows it
  // too, whatever the views and the Raster Basemap mode, and keeps it while
  // one is left on (lib/timeline-catalogs.ts historicalTimelineGroupOn).
  const historicalTimelineActive = isHistoricalMode
    || (isHistoricalSourceActive(state, (id) => customBasemapSources.some((s) => s.id === id && !!s.captureDate)) && state.showRasterBasemap)
    || historicalTimelineGroupOn(state.timelineCatalogs, state.coverageOverlays)
  const historicalTimelineVisible = historicalTimelineActive && !state.historicalTimelineCollapsed

  // Linked terrain/basemap pairs (e.g. a fresco's DTM + its own albedo photo
  // COG, see CustomTerrainSource.linkedBasemapId / CustomBasemapSource.
  // linkedTerrainId) used to be applied via a pair of reactive useEffects
  // here (one watching sourceA, one watching the active basemap, each
  // re-asserting the link). That was fragile in a way ref-guards on "did the
  // effect's OWN trigger change" couldn't fully fix: both effects still
  // shared the same dependency surface (each reads the OTHER's target field
  // to decide whether to write it), so a manual pick of an unrelated
  // basemap could still race against the terrain-side effect re-confirming
  // its own link on the same render pass, silently reverting the user's
  // click. Resolving the link imperatively, once, at the exact moment of
  // each user selection (see resolveLinkedTerrainSelect/
  // resolveLinkedBasemapSelect below, used by terrain-source-section.tsx and
  // basemap-byod-section.tsx/raster-basemap-section.tsx) has no such race:
  // there's only ever one setState call per click, containing exactly the
  // fields that one action should touch.

  // Shift the vanishing point left so it stays centered in the visible
  // (non-obscured) portion of the map when the floating sidebar covers the
  // right edge — but the sidebar only ever overlaps the RIGHTMOST pane IN
  // EACH ROW of the grid (it's a full-height floating overlay pinned to the
  // viewport's right edge, so every row's last column sits under it):
  // - not split: the lone view fills the whole viewport, so the sidebar sits
  //   within its own right edge → it needs the padding (it's trivially "the
  //   rightmost of its row").
  // - split: every view except each row's last one ends well left of the
  //   sidebar → no padding. Each row's last view extends to the true
  //   viewport right edge, which DOES include the sidebar-covered region →
  //   it needs the padding instead.
  // Applying the same padding to every view regardless of column (as this
  // used to, for the 2-map case) shifts a left pane's vanishing point for an
  // obstruction that isn't actually over it, while the rightmost pane's own
  // shift would be sized against a wider box than its own visible portion —
  // so the same lat/lng/zoom would look centered at visibly different points
  // across panes. Per-row-rightmost-only padding fixes that.
  const sidebarPaddingPx = getSidebarFootprintPx(isSidebarOpen, isMobile, isBottomSheet)
  // Same reasoning, bottom edge: the historical timeline panel docks along
  // the true bottom of the viewport (only ever clearing the LAST row's own
  // panes, see bottomRowViews above) — computed here (rather than reusing
  // measuredPanelClearance below, which feeds the CSS-var minimap/scale
  // offsets instead) since this needs a plain number for `padding`, not a
  // CSS length string, and needs to exist before mapPaddingFor is defined.
  // The bottom sheet's collapsed bar lifts the whole stack like the profile.
  const profileDockLift = profileDockLiftPx(profileDockHeightPx, isMobile, bottomSheetBarPx)
  // The timeline panel's own margin above what it sits on: bottom-4, or a
  // small gap over the sheet's bar (historical-timeline-panel.tsx). Full-
  // bleed on a phone without the sheet it is 0, but the clearances below
  // have always counted 16 there.
  const timelineDockGapPx = bottomSheetBarPx > 0 ? BOTTOM_SHEET_STACK_GAP_PX : MAP_CTRL_EDGE_MARGIN_PX
  const timelineBottomPaddingPx = historicalTimelineVisible
    ? Math.round(historicalTimelinePanelHeightPx + timelineDockGapPx + profileDockLift)
    // Profile alone: its own top edge (and the sheet bar's, under it).
    : profileDockHeightPx > 0
      ? Math.round((bottomSheetBarPx > 0 ? BOTTOM_SHEET_STACK_GAP_PX : isMobile ? 0 : MAP_CTRL_EDGE_MARGIN_PX) + profileDockHeightPx) + bottomSheetBarPx
      : bottomSheetBarPx
  // An open bottom sheet covers the lower half (more at full, but then the
  // map is a strip anyway): the camera centres in the half above it. Only
  // the camera: the panes, the timeline and the controls stay where they are,
  // under the sheet.
  const bottomSheetCoverPx = isBottomSheet && isSidebarOpen ? Math.round(splitContainerHeight * BOTTOM_SHEET_HALF_FRACTION) : 0

  // Opening or closing the sidebar / timeline changes the space the grid has
  // to divide up, so every pane rect and the gutter between them jump to new
  // positions in a single frame. Arm a short window around that change during
  // which the panes CSS-transition to their new geometry instead, matching the
  // panel's own slide and the map-padding ease below (same duration).
  //
  // Deliberately keyed on the two PANEL FOOTPRINTS and nothing else. Dragging
  // the split pill changes splitRatio, not these, so it stays pinned 1:1 to
  // the pointer with no transition lag — which is the whole reason this isn't
  // just an always-on CSS transition on the pane divs. Window resizes don't
  // touch them either, so those stay immediate too.
  const [panelGeometryEasing, setPanelGeometryEasing] = useState(false)
  const panelFootprintKey = `${sidebarPaddingPx}:${timelineBottomPaddingPx}`
  const lastPanelFootprintKey = useRef(panelFootprintKey)
  useEffect(() => {
    if (lastPanelFootprintKey.current === panelFootprintKey) return
    lastPanelFootprintKey.current = panelFootprintKey
    setPanelGeometryEasing(true)
    const timer = setTimeout(() => setPanelGeometryEasing(false), PADDING_EASE_MS + 50)
    return () => clearTimeout(timer)
  }, [panelFootprintKey])
  // Applied to the pane rects and their border overlays below.
  const panelGeometryTransition = panelGeometryEasing
    ? `top ${PADDING_EASE_MS}ms ease-out, left ${PADDING_EASE_MS}ms ease-out, width ${PADDING_EASE_MS}ms ease-out, height ${PADDING_EASE_MS}ms ease-out, right ${PADDING_EASE_MS}ms ease-out, bottom ${PADDING_EASE_MS}ms ease-out`
    : undefined

  // The padding the panels ask for, before the poster's slide (below).
  const basePaddingFor = useCallback(
    (side: ViewId) => ({
      top: 0,
      bottom: bottomRowViews.includes(side) ? Math.max(timelineBottomPaddingPx, bottomSheetCoverPx) : 0,
      left: 0,
      // Overlay: both panes MUST share identical horizontal padding — they're
      // full-bleed stacked over the exact same viewport, so any difference
      // shifts one camera's center relative to the other's, visibly
      // misaligning the underlying imagery under the shared clip-path
      // boundary (confirmed live at partial opacity). rightmostPerRow would
      // give it to overlay's "B" only (its forced 2x1 shape), hence the
      // explicit override — but the shared value is the sidebar-avoidance one,
      // NOT zero. Every overlay pane is full-bleed and so runs under the
      // sidebar exactly like a real last column does (the border inset below
      // already treats it that way), and giving it zero here meant the camera
      // visibly jumped sideways on every Off/Side <-> Overlay switch.
      right: (isOverlaySplit || rightmostPerRow.includes(side)) ? sidebarPaddingPx : 0,
    }),
    // Keyed on the row strings: the arrays are new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isOverlaySplit, bottomRowViewsKey, rightmostPerRowKey, sidebarPaddingPx, timelineBottomPaddingPx, bottomSheetCoverPx],
  )
  // While the poster panel is open, view A's padding is grown so that the
  // camera's centre lies at the middle of the poster's frame, which sits in
  // the room beside the panel (lib/poster.ts: the slide under the frame). A
  // padding change moves the centre of perspective, so the picture slides as
  // one piece and the camera's centre, zoom and height stay what they are:
  // the other views of a split have nothing to follow, and the URL keeps the
  // same centre. Overlay panes share one padding (see above), so they all
  // take it. Eased by the effect below, as any other padding change.
  const posterSlide = useAtomValue(posterSlideAtom)
  const posterSlideX = posterSlide?.x ?? null, posterSlideY = posterSlide?.y ?? null
  const mapPaddingFor = useCallback(
    (side: ViewId) => {
      const base = basePaddingFor(side)
      return posterSlideX != null && posterSlideY != null && (side === "A" || isOverlaySplit) ? slidePadding(base, { x: posterSlideX, y: posterSlideY }) : base
    },
    [basePaddingFor, posterSlideX, posterSlideY, isOverlaySplit],
  )

  // Eased, to match the side/bottom panels' own open/close transition instead
  // of snapping the camera the instant they start moving.
  //
  // Animating this used to be impossible: with any nonzero duration, every
  // 'move' event the easing fired while animating got picked up by the OTHER
  // views' sync handler, which called their own jumpTo — and MapLibre's
  // jumpTo() unconditionally calls this.stop() first (it has to, to jump
  // instantly), aborting whichever view's padding easeTo was still mid-flight.
  // Confirmed live at the time: with duration 300 the effect fired with the
  // correct target value but getPadding() read back {0,0,0,0} seconds later.
  // The fix is holding the isSyncing guard for the WHOLE animation rather than
  // just the synchronous call, which the timer below does — every view is
  // eased to its own target in the same tick with the same duration, so they
  // stay in lockstep and there is nothing legitimate to cross-sync anyway.
  const paddingEaseRef = useRef(0)
  useEffect(() => {
    const generation = ++paddingEaseRef.current
    isSyncing.current = true
    for (const side of activeViewIds) {
      if (!mapLoaded[side]) continue
      const map = mapRefs[side].current?.getMap()
      if (!map) continue
      // Nothing to ease: no ease at all. An ease that changes nothing still
      // runs its frames, and each frame puts the centre back at the screen
      // point it had when the ease started. On load this effect runs while
      // the canvas is still MapLibre's default 400 x 300 (the container is
      // measured a moment later): the resize then landed mid-ease and the
      // view ended half the size difference away from the link's centre
      // (seen with the side panel closed, where the padding is all zero).
      if (getTransform(map).isPaddingEqual(mapPaddingFor(side))) continue
      map.easeTo({
        padding: mapPaddingFor(side),
        duration: PADDING_EASE_MS,
        // freezeElevation is what makes MapLibre run _finalizeElevation() when
        // the ease ends, and _finalizeElevation is the ONLY thing that clears
        // Map#_elevationFreeze afterwards. Without it, every easeTo leaves that
        // flag stuck true forever (maplibre-gl 5.24: _prepareElevation sets it
        // unconditionally, _finalizeElevation only runs when this option is
        // set), and the only other thing that ever clears it is completing an
        // interactive drag ON THAT MAP. That left the two views in different
        // internal states depending on which one you'd last dragged — the
        // second half of the "pan B and A follows the terrain" asymmetry.
        // It also keeps the camera's height steady across the ease instead of
        // re-deriving it per frame; resettleTerrainElevation below re-anchors
        // it once at the end, without moving the camera.
        //
        // MapLibre 6 (Map composes a Camera, `_camera` exists) clears its
        // freeze at the end of every ease by itself, and its _finalizeElevation
        // - the only thing freezeElevation adds there - re-solves zoom and
        // center from whatever elevation the transform holds. On first load
        // that is 0 while the DEM tiles have already landed during the ease,
        // and the view jumps to another zoom and center than the link asked
        // for (a race: it depends on the tiles beating the 200 ms ease). Left
        // unfrozen, 6 eases the elevation itself and adjusts mid-flight when
        // tiles land, with no jump.
        freezeElevation: !(map as unknown as { _camera?: unknown })._camera,
      })
    }
    const timer = setTimeout(() => {
      // A later padding change already superseded this one (the timeline
      // panel's measured height, say, arriving frame by frame as it slides) —
      // that newer run owns the guard and its own settle now.
      if (paddingEaseRef.current !== generation) return
      isSyncing.current = false
      // Assert the final padding outright, rather than trusting the ease above
      // to have landed on it. Switching Off/Overlay -> Side changes each pane's
      // pixel width in the same commit as its padding, so the ease runs through
      // a burst of resize() calls (and, with the pane geometry now animating
      // too, one per frame of it) — and a pane that MOUNTED in this same commit
      // never got the ease at all, since the loop above skips views that aren't
      // loaded yet. Either way the rightmost pane could end up with the
      // sidebar-avoidance padding only partly applied, or not at all.
      //
      // transform.setPadding, deliberately, not another easeTo: it early-returns
      // when the padding already matches (maplibre-gl 5.24,
      // TransformHelper#setPadding), so this is a no-op in the normal case, and
      // unlike easeTo/jumpTo it never calls Map#stop() — so it cannot reset a
      // view's input handlers or eat a gesture (see pointerDownRef).
      for (const side of activeViewIds) {
        const map = mapRefs[side].current?.getMap()
        if (!mapLoaded[side] || !map) continue
        const target = mapPaddingFor(side)
        if (getTransform(map).isPaddingEqual(target)) continue
        getTransform(map).setPadding(target)
        map.triggerRepaint()
      }
      // A pane's pixel dimensions usually change in the same commit as its
      // padding (Overlay's full width vs Side's half), and both that resize
      // and this ease leave the camera-target elevation resolved against the
      // old viewport.
      resettleTerrainElevation()
      // handleViewMove ignores every move while the guard is held, so a pan
      // or a wheel zoom made during the ease (the timeline panel resizing as
      // it fills, the sidebar sliding) moved one view alone. The idle that
      // followed it bailed on the same guard, and in 2D nothing else renders
      // after this point to fire another: the views stayed apart, by a few
      // pixels or a whole pan, until the next gesture. Overlay shows it as
      // misaligned composites. Pull them together now.
      reconcileSyncedViews()
    }, PADDING_EASE_MS + 50)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapPaddingFor, mapLoaded, activeViewsKey, resettleTerrainElevation, reconcileSyncedViews])

  // What each active view draws, for the lowest zoom and the fence below:
  // its terrain only where some terrain visualization is drawn (the 3D
  // mesh, hillshade, any relief mode: lib/viz-views.ts viewDrawsTerrain),
  // its raster basemap only where it is shown, and the overlays switched on
  // in it (raster and vector overlays: view A's lists for every view
  // without per-view basemaps), plus the drawings when they are shown.
  const effectiveVizViews = isSplit && !state.vizSync ? (state.vizViews ?? "") : ""
  const viewDrawsTerrainSide = (side: ViewId) => viewDrawsTerrain(stateAny, side, effectiveVizViews)
  const viewDrawsBasemapSide = (side: ViewId) => isHistoricalMode || (!!state.showRasterBasemap && viewDrawsMode(parseVizViews(effectiveVizViews), "showRasterBasemap", side))
  const drawnKey = activeViewIds.map((side) => `${side}${viewDrawsTerrainSide(side) ? "t" : ""}${viewDrawsBasemapSide(side) ? "b" : ""}`).join(",")
  const rasterOverlayKey = Array.from(new Set(activeViewIds.flatMap((side) =>
    (state.basemapPerView && side !== "A" ? ((stateAny[`overlayBasemapIds${side}`] as string[] | undefined) ?? []) : (state.overlayBasemapIds ?? []))))).join(",")
  const fenceOverlayKey = Array.from(new Set(activeViewIds.flatMap((side) =>
    (state.basemapPerView && side !== "A" ? ((stateAny[`vectorOverlayIds${side}`] as string[] | undefined) ?? []) : (state.vectorOverlayIds ?? []))))).join(",")
  // Which view draws which overlay (the intersection fence groups by view).
  const overlayViewsKey = activeViewIds.map((side) => state.basemapPerView && side !== "A"
    ? `${side}:${((stateAny[`overlayBasemapIds${side}`] as string[] | undefined) ?? []).join("+")}/${((stateAny[`vectorOverlayIds${side}`] as string[] | undefined) ?? []).join("+")}`
    : `${side}:${(state.overlayBasemapIds ?? []).join("+")}/${(state.vectorOverlayIds ?? []).join("+")}`).join(",")
  const drawingFeatures = useAtomValue(drawingFeaturesAtom)
  const drawingsVisible = useAtomValue(drawingsVisibleAtom)
  // The drawings' box, rounded so a feature edited inside it re-resolves nothing.
  const drawingsBoxKey = useMemo(() => {
    if (!drawingsVisible || !drawingFeatures.length) return ""
    const b = geometriesBounds(drawingFeatures.map((f) => f.geometry))
    return b ? b.map((v) => v.toFixed(3)).join(",") : ""
  }, [drawingFeatures, drawingsVisible])

  // The camera's zoom limits (lib/map-zoom-limits.ts): the highest maxzoom
  // among every active view's terrain and every raster basemap a view
  // actually draws, plus one level of overzoom; the lowest zoom is the
  // minimum over everything visible (overlays and drawings included, a
  // terrain no view draws excluded), never the maximum. Overlays never
  // limit the highest zoom, a hidden basemap neither, and a coarse source
  // in one view (GEM-15, z13) no longer caps the views that can still refine.
  const { minZoom: effectiveMinZoom, maxZoom: effectiveMaxZoom } = useMemo(() => {
      const customVector = customVectorSourcesForLinks
      const overlayMinZooms = [
          ...(rasterOverlayKey ? rasterOverlayKey.split(",") : []).flatMap((id) => {
              const entry = customBasemapSources.find((s) => s.id === id)
              return entry ? [entry.minzoom ?? 0] : []
          }),
          ...(fenceOverlayKey ? fenceOverlayKey.split(",") : []).flatMap((id) => {
              const entry = findVectorSource(id, customVector)
              return entry ? [entry.minzoom ?? 0] : []
          }),
          ...(drawingsBoxKey ? [0] : []),
      ]
      return mapZoomLimits(activeViewIds.map((side) => {
          const terrainCustom = followsSourceRange(stateAny[sourceFieldName(side)])
          const basemapCustom = customBasemapSources.some((s) => s.id === perViewResolved[side].basemapSource)
          return {
              terrain: terrainCustom ? zoomRanges[side] : undefined,
              terrainCounts: !isHistoricalMode,
              terrainVisible: viewDrawsTerrainSide(side),
              basemap: basemapCustom ? basemapZoomRanges[side] : undefined,
              basemapVisible: viewDrawsBasemapSide(side),
          }
      }), overlayMinZooms)
      // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, zoomRanges, basemapZoomRanges, customTerrainSources, customBasemapSources, customVectorSourcesForLinks, isHistoricalMode, drawnKey, rasterOverlayKey, fenceOverlayKey, drawingsBoxKey, ...VIEW_IDS.map((side) => stateAny[sourceFieldName(side)]), ...VIEW_IDS.map((side) => perViewResolved[side].basemapSource)])

  // <Map minZoom/maxZoom> are left as fixed constants (see the JSX below) rather
  // than driven declaratively from effectiveMinZoom/effectiveMaxZoom: react-map-
  // gl's _updateSettings applies a changed (min, max) pair as two separate calls
  // — map.setMinZoom(newMin) before map.setMaxZoom(newMax) — each validated
  // against the map's CURRENT (not-yet-updated) other bound. Switching from one
  // narrow custom-source zoom range to another whose minzoom exceeds the
  // previous maxzoom (e.g. a BYOD source capped at z14 to a local COG whose
  // native resolution starts at z15) throws "minZoom must be between -2 and the
  // current maxZoom" — the new minZoom is valid against the new maxZoom, just
  // not yet against the old one. A two-phase "widen then narrow on next tick"
  // React-state workaround was tried here and still raced under rapid source
  // switching (zoomRangeA/zoomRangeBasemap can each retrigger independently).
  // Applying both bounds imperatively — querying the map's actual live current
  // maxZoom right before choosing which setter to call first — sidesteps the
  // ordering assumption entirely instead of trying to out-time it.
  const applySafeZoomBounds = useCallback((map: maplibregl.Map, minZoom: number, maxZoom: number) => {
    // Normalise before touching the map. A custom source whose metadata has not
    // resolved yet can momentarily report a degenerate or inverted range (a COG
    // with no cached metadata reports maxzoom 0 while minzoom is also 0), and
    // maplibre then throws "maxZoom must be greater than the current minZoom"
    // out of a passive effect, which takes the whole component down.
    const lo = Math.min(Math.max(minZoom, -2), 23)
    const hi = Math.min(Math.max(maxZoom, lo + 0.5), 24)
    // Widen to the extremes first so neither setter is ever validated against a
    // stale opposite bound, then narrow. That removes the ordering problem
    // entirely rather than trying to pick the right order for each transition.
    map.setMinZoom(-2)
    map.setMaxZoom(24)
    map.setMinZoom(lo)
    map.setMaxZoom(hi)
  }, [])

  useEffect(() => {
    for (const side of activeViewIds) {
      // Defensive `?.` (not `!`) — mapLoaded[side] can still read stale
      // `true` for one render right after a remount (e.g. a gridLayout
      // change that drops/re-adds this exact side), while the fresh
      // instance's ref hasn't attached yet. Was a real crash before this
      // guard existed (null.getMap()); the pane-geometry rewrite above
      // avoids the remount for a plain split-style switch, but a
      // gridLayout/view-count change still remounts the views that enter
      // or leave the active set, so this stays defensive either way.
      const map = mapRefs[side].current?.getMap()
      // Never pull the camera in (lib/max-bounds.ts keepZoomAllowed): a view
      // already zoomed out past the new lowest zoom keeps its zoom, and the
      // limit follows it down; setMinZoom would otherwise call setZoom, a
      // camera command, possibly under a held pointer.
      if (mapLoaded[side] && map) applySafeZoomBounds(map, keepZoomAllowed(effectiveMinZoom, map.getZoom()), effectiveMaxZoom)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveMinZoom, effectiveMaxZoom, mapLoaded, activeViewsKey, applySafeZoomBounds])

  // Resolves the "Map Bounds" setting into an actual LngLatBoundsLike, async since
  // "terrain"/"raster"/"union" need a COG/tilejson metadata fetch (see
  // lib/max-bounds.ts) — same fallback chain as the Terrain Source panel's own
  // "Fit to bounds" button, just constraining pan/zoom instead of one-shot flying
  // the camera. Re-resolves whenever the active source or mode/buffer changes;
  // stale in-flight resolutions are dropped via the `cancelled` flag.
  const [resolvedMaxBounds, setResolvedMaxBoundsRaw] = useState<LngLatBoundsTuple | null>(null)
  // Every max-bounds value goes through sanitizeBounds here, not only in
  // applyBoundedView: react-map-gl also feeds this to the <Map maxBounds>
  // prop, and a box spanning the full 360 degrees of longitude (GEDTM30's
  // footprint) makes MapLibre's constrain throw inside setMaxBounds - verified
  // on the served bundle: 360 throws, 359.9 does not, and the raw footprint
  // silently corrupts the zoom instead.
  const setResolvedMaxBounds = useCallback((b: LngLatBoundsTuple | null) => setResolvedMaxBoundsRaw(sanitizeBounds(b)), [])
  // Dev only: the computed fence and lowest zoom, for an automated browser
  // that cannot render the map (window.__tv, see above).
  if (import.meta.env.DEV && window.__tv) Object.assign(window.__tv as object, { fence: resolvedMaxBounds, minZoom: effectiveMinZoom })

  // maxBounds on its own is unusably strict for a country-shaped extent: maplibre
  // refuses to zoom out past the point where the bounds fill the viewport, so a
  // tall country on a wide screen (or vice-versa) can never be seen whole, and you
  // cannot nudge the camera an inch past the edge. maplibre-xy's Underzoom relaxes
  // exactly that — extendScale allows zooming out beyond the fit, extendPan allows
  // panning a little past the edge.
  //
  // Applied imperatively rather than as a <Map> prop: `transformConstrain` is a
  // maplibre constructor option and react-map-gl doesn't forward it (verified —
  // zero occurrences in its dist). maplibre-gl 5.24 exposes the same hook as
  // map.transform.setConstrainOverride(), which can be set at any time.
  const pendingEscapeFly = useRef<LngLatBoundsTuple | null>(null)
  useEffect(() => {
    for (const side of activeViewIds) {
      const map = mapRefs[side].current?.getMap()
      if (!mapLoaded[side] || !map) continue
      // Shared helper (lib/underzoom.ts) so the terrain picker can apply exactly
      // the same thing a beat earlier, before its fitBounds — otherwise the fit
      // is evaluated against stock maplibre constrain, which refuses to let the
      // bounds shrink inside the viewport and so never shows a whole country.
      applyBoundedView(map, resolvedMaxBounds)
    }
    // A geocoder result the fence refused, whose "go there anyway" swapped
    // the fencing sources: fly once the fence has actually moved (this
    // effect runs again when the new sources resolve), not against the old
    // one. The lead view flies; camera sync carries the others.
    const target = pendingEscapeFly.current
    const lead = mapRefs[activeViewIds[0]]?.current?.getMap()
    if (target && lead && !outsideFence(lead, target)) {
      pendingEscapeFly.current = null
      const isPoint = target[0] === target[2] && target[1] === target[3]
      if (isPoint) lead.flyTo({ center: [target[0], target[1]], zoom: 14, duration: 1200 })
      else lead.fitBounds([[target[0], target[1]], [target[2], target[3]]], { padding: 60, duration: 1200 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedMaxBounds, mapLoaded, activeViewsKey])

  // The geocoder's "outside the map bounds" toast button (lib/underzoom.ts
  // registerFenceEscape): which custom sources fence depends on the bounds
  // mode - "terrain" fences on the terrain source (never in historical
  // mode, see the fence effect below), "raster" on the basemap, "union" on
  // both; a custom box or none offers nothing. The swap is to the global
  // defaults, Mapterhorn and Google imagery, on every active view that has
  // a custom source in the fencing role.
  useEffect(() => {
    registerFenceEscape((target, run) => {
      const mode = mapBounds.mode
      const terrainRole = !isHistoricalMode && (mode === "terrain" || mode === "union" || mode === "intersection")
      const basemapRole = mode === "raster" || mode === "union" || mode === "intersection"
      const terrainSides = terrainRole ? activeViewIds.filter((side) => followsSourceRange(stateAny[sourceFieldName(side)])) : []
      const basemapSides = basemapRole ? activeViewIds.filter((side) => customBasemapSources.some((s) => s.id === perViewResolved[side].basemapSource)) : []
      if (!terrainSides.length && !basemapSides.length) return null
      const label = terrainSides.length && basemapSides.length
        ? "Switch to Mapterhorn and Google imagery, and go there"
        : terrainSides.length ? "Switch to Mapterhorn and go there" : "Switch to Google imagery and go there"
      if (run) {
        const updates: Record<string, unknown> = {}
        for (const side of terrainSides) updates[sourceFieldName(side)] = "mapterhorn"
        for (const side of basemapSides) updates[viewFieldName(side, "basemapSource", state.basemapPerView)] = "google"
        pendingEscapeFly.current = target
        setState(updates as Partial<typeof state>)
      }
      return label
    })
    return () => registerFenceEscape(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapBounds.mode, state.basemapPerView, isHistoricalMode, activeViewsKey, customTerrainSources, customBasemapSources, perViewResolved])

  // The "elevation server not answering" notice (lib/host-health.ts) offers
  // another terrain for the views that read from that server: AWS Terrain
  // Tiles when the source is a seabed one, as they hold the sea floor, else
  // Mapterhorn.
  useEffect(() => {
    registerHostDownFix((host) => {
      const sides = activeViewIds.filter((side) => findTerrainSource(stateAny[sourceFieldName(side)], customTerrainSources)?.url?.includes(host))
      if (!sides.length) return undefined
      const entry = findTerrainSource(stateAny[sourceFieldName(sides[0])], customTerrainSources)
      const sea = /bathy|seabed|sea floor|shipwreck/i.test(`${entry?.name} ${entry?.keywords ?? ""}`)
      return {
        label: sea ? "Switch to AWS terrain (with the sea floor)" : "Switch to Mapterhorn",
        onClick: () => setState(Object.fromEntries(sides.map((side) => [sourceFieldName(side), sea ? "aws" : "mapterhorn"])) as Partial<typeof state>),
      }
    })
    return () => registerHostDownFix(null)
    // One entry per possible view (VIEW_IDS), not per active one: a dependency
    // list must keep its length, and the list of active views grows and
    // shrinks with the split (React logged "The final argument passed to
    // useEffect changed size between renders" on every split on and off).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, customTerrainSources, ...VIEW_IDS.map((side) => stateAny[sourceFieldName(side)])])

  // The terrain picker's pre-flight fence reaches every active map through
  // this (lib/underzoom.ts's applyBoundedViewAll).
  useEffect(() => {
    registerFenceAllViews((bounds) => {
      for (const side of activeViewIds) {
        const map = mapRefs[side].current?.getMap()
        if (map) applyBoundedView(map, bounds)
      }
    })
    return () => registerFenceAllViews(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey])



  // The box the views show now (top-down, lib/max-bounds.ts viewBox), for
  // keepViewInside: from each loaded map, else from the URL camera.
  const currentViewsBox = useCallback((): LngLatBoundsTuple | null => {
    let box: LngLatBoundsTuple | null = null
    for (const side of activeViewIds) {
      const map = mapRefs[side].current?.getMap()
      if (!map) continue
      const c = map.getCenter(), el = map.getContainer()
      const b = viewBox([c.lng, c.lat], map.getZoom(), el.clientWidth || 1, el.clientHeight || 1)
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b
    }
    if (box) return box
    if (typeof window === "undefined") return null
    return viewBox([state.lng, state.lat], state.zoom, window.innerWidth, window.innerHeight)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewsKey, state.lng, state.lat, state.zoom])
  const currentViewsBoxRef = useRef(currentViewsBox)
  currentViewsBoxRef.current = currentViewsBox

  useEffect(() => {
    if (mapBounds.mode === "none") {
      setResolvedMaxBounds(null)
      return
    }
    if (mapBounds.mode === "custom") {
      setResolvedMaxBounds([mapBounds.west, mapBounds.south, mapBounds.east, mapBounds.north])
      return
    }
    const mode = mapBounds.mode

    let cancelled = false
    const resolveOpts = { useCogProtocolVsTitiler, titilerEndpoint }
    // One lookup per source per run: a source shown in several views (the
    // intersection mode tags each layer with its view) is read once.
    const footprintCache = new globalThis.Map<string, Promise<FenceFootprint>>()
    const footprintOf = (source: NonNullable<Parameters<typeof resolveCustomSourceBounds>[0]>): Promise<FenceFootprint> => {
      let p = footprintCache.get(source.id)
      if (!p) {
        p = resolveCustomSourceBounds(source, resolveOpts).catch(() => null).then((b) => b ?? "world")
        footprintCache.set(source.id, p)
      }
      return p
    }
    // One fence for every view: the union over everything any active view
    // draws (lib/max-bounds.ts autoFence), never the overlap of the views
    // (that tighter box trapped the Historic Cairo side by side). A layer
    // that is worldwide, built in (Mapterhorn, Google imagery) or whose
    // extent cannot be read counts as the world: no fence.
    const layerJobs: Promise<FenceLayer | null>[] = []
    const overlaySides = (field: "overlayBasemapIds" | "vectorOverlayIds", side: ViewId): string[] =>
      (state.basemapPerView && side !== "A" ? (stateAny[`${field}${side}`] as string[] | undefined) : (stateAny[field] as string[] | undefined)) ?? []
    for (const side of activeViewIds) {
      // Historical mode draws no terrain; a 2D view with no terrain
      // visualization neither: its terrain fences nothing.
      if (viewDrawsTerrainSide(side)) {
        // No stated bounds = worldwide, built in or not: a built-in terrain
        // (Mapterhorn) is read from its entry only (statedFootprint, none
        // states bounds today); a library or user entry also from its
        // metadata (COG header, TileJSON); one not (yet) in this browser's
        // list still has its shipped bounds (staticBoundsFor by id).
        const id = stateAny[sourceFieldName(side)] as string | undefined
        const entry = id ? findTerrainSource(id, customTerrainSources) : undefined
        layerJobs.push(id && BUILTIN_TERRAIN_IDS.has(id)
          ? Promise.resolve({ role: "terrain" as const, footprint: statedFootprint(entry), view: side })
          : id
            ? footprintOf(entry ?? ({ id } as NonNullable<Parameters<typeof resolveCustomSourceBounds>[0]>)).then((footprint) => ({ role: "terrain" as const, footprint, view: side }))
            : Promise.resolve({ role: "terrain" as const, footprint: "world" as const, view: side }))
      }
      // A raster basemap that is not shown contributes nothing. A built-in
      // one (lib/basemap-sources.ts) is worldwide unless its entry states
      // bounds; a dated, vector or "none" basemap is worldwide.
      if (viewDrawsBasemapSide(side)) {
        const id = perViewResolved[side].basemapSource
        const basemap = customBasemapSources.find((s) => s.id === id)
        layerJobs.push(basemap
          ? footprintOf(basemap).then((footprint) => ({ role: "basemap" as const, footprint, view: side }))
          : Promise.resolve({ role: "basemap" as const, footprint: statedFootprint(builtinBasemap(id)), view: side }))
      }
      // Raster overlays, vector overlays (their extent from the entry, the
      // PMTiles header, the TileJSON or the GeoJSON, cached per address by
      // lib/dataset-extent.ts): an overlay not found is not drawn and counts
      // for nothing. Tagged with the view that draws it.
      for (const oid of overlaySides("overlayBasemapIds", side)) {
        const entry = customBasemapSources.find((s) => s.id === oid)
        if (entry) layerJobs.push(footprintOf(entry).then((footprint) => ({ role: "overlay" as const, footprint, view: side })))
      }
      for (const vid of overlaySides("vectorOverlayIds", side)) {
        const entry = findVectorSource(vid, customVectorSourcesForLinks)
        if (!entry) continue
        const key = `vector:${vid}`
        let p = footprintCache.get(key)
        if (!p) {
          p = (async (): Promise<FenceFootprint> => {
            try {
              const resolved = await resolveVectorUrl(entry)
              const b = await vectorDatasetExtent(entry, { url: resolved ? appFileUrl(resolved, import.meta.env.BASE_URL) : null })
              return b ? [b[0], b[1], b[2], b[3]] as LngLatBoundsTuple : "world"
            } catch { return "world" }
          })()
          footprintCache.set(key, p)
        }
        layerJobs.push(p.then((footprint) => ({ role: "overlay" as const, footprint, view: side })))
      }
    }
    // The drawings are drawn in every view.
    if (drawingsBoxKey) {
      const [w, so, e, n] = drawingsBoxKey.split(",").map(Number)
      layerJobs.push(Promise.resolve({ role: "overlay" as const, footprint: [w, so, e, n] as LngLatBoundsTuple }))
    }
    ;(async () => {
      const layers = (await Promise.all(layerJobs)).filter((l): l is FenceLayer => !!l)
      const bounds = autoFence(mode, layers)
      // An automatic fence is never tighter than MIN_FENCE_SPAN_DEG across.
      // The size of a single survey (the Bhotekoshi reaches are 8 km) is
      // unusable: measured on a 0.24 deg box, zooming out stopped at z10.9
      // and panning was pinned to the site, so the valley around it could
      // never be seen. A degree (~110 km) still fences the camera to the
      // region while leaving the subject in context. "custom" bounds are the
      // user's own numbers and are never widened.
      const MIN_FENCE_SPAN_DEG = 1
      const padded = (b: LngLatBoundsTuple): LngLatBoundsTuple => {
        const span = Math.max(b[2] - b[0], b[3] - b[1])
        return span < MIN_FENCE_SPAN_DEG ? bufferBounds(b, (MIN_FENCE_SPAN_DEG - span) / 2) : b
      }
      if (cancelled) return
      // Never trap the camera: a view outside the new fence (or zoomed out
      // past it) widens the fence to take it in rather than being snapped
      // back; the next fence computed with the camera inside is exact, and
      // a source's own Fit (the terrain picker) applies its exact box.
      const fence = bounds ? bufferBounds(padded(bounds), mapBounds.buffer) : null
      setResolvedMaxBounds(keepViewInside(fence, currentViewsBoxRef.current()))
    })()

    return () => { cancelled = true }
    // VIEW_IDS is fixed, so the spread keeps the array's length constant;
    // activeViewIds is keyed by activeViewsKey, the setter is stable, and
    // followsSourceRange / perViewResolved / stateAny are read through the
    // per-view fields listed; what each view draws is drawnKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mapBounds.mode, mapBounds.buffer, mapBounds.west, mapBounds.south, mapBounds.east, mapBounds.north,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    ...VIEW_IDS.map((side) => stateAny[sourceFieldName(side)]), ...VIEW_IDS.map((side) => perViewResolved[side].basemapSource), activeViewsKey,
    customTerrainSources, customBasemapSources, useCogProtocolVsTitiler, titilerEndpoint, isHistoricalMode,
    drawnKey, rasterOverlayKey, fenceOverlayKey, overlayViewsKey, drawingsBoxKey, customVectorSourcesForLinks,
  ])

  // A source that is not already Web Mercator has its tiles reprojected by
  // titiler, inside a plain tile URL template. When the endpoint is down or
  // mistyped the layer simply renders nothing and the console fills with failed
  // tile requests — the source itself is usually fine, and nothing in the UI
  // ever says so. Probe /healthz once per endpoint when such a source becomes
  // active. See lib/titiler-health.ts.
  useEffect(() => {
    const active = [
      findTerrainSource(state.sourceA, customTerrainSources),
      customBasemapSources.find((s) => s.id === activeBasemapSourceA),
    ]
    if (active.some((s) => needsTitiler(s, useCogProtocolVsTitiler))) {
      void ensureTitilerReachable(titilerEndpoint)
    }
  }, [state.sourceA, activeBasemapSourceA, customTerrainSources, customBasemapSources, useCogProtocolVsTitiler, titilerEndpoint])

  // Phong's raster ("3D Slow") tile source is expensive to refetch, so its
  // consumed light direction is decoupled from the raw illuminationDir/
  // illuminationAlt nuqs state via a read-side debounce (see
  // useDebouncedValue's own header for why this has to live on the READ
  // side): the shared state can be written at very different cadences —
  // Hillshade's own XY pad/sliders write it undebounced (native hillshade
  // paint is a cheap GPU uniform, see hillshadePaint above, which still reads
  // state.illuminationDir/Alt directly) — so debouncing only Phong's own
  // pad/sliders isn't enough to stop a Hillshade drag from re-fetching every
  // phong:// tile on every pointer-move frame. "live" (2D Fast) is itself a
  // cheap GPU uniform update, so it gets debounceMs 0 — a same-render
  // passthrough of the raw state, per useDebouncedValue.
  // Since 2026-12-03 it is a throttle (LIGHT_TILE_THROTTLE_MS, leading and
  // trailing), not a debounce: the tiles follow a drag at one light per 50 ms
  // instead of waiting for it to pause.
  const phongRasterLightThrottleMs = state.phongRenderer === "raster" ? LIGHT_TILE_THROTTLE_MS : 0
  const phongLightDir = useThrottledValue(state.illuminationDir, phongRasterLightThrottleMs)
  const phongLightAlt = useThrottledValue(state.illuminationAlt, phongRasterLightThrottleMs)
  // The shadow:// tiles (and the Iso-line) read the light throttled
  // LIGHT_TILE_THROTTLE_MS (50 ms), as Phong's raster path; the live GPU
  // shadow layer and the building shadows read state.illuminationDir/Alt raw
  // (uniform writes per slider frame).
  const shadowLightDir = useThrottledValue(state.illuminationDir, LIGHT_TILE_THROTTLE_MS)
  const shadowLightAlt = useThrottledValue(state.illuminationAlt, LIGHT_TILE_THROTTLE_MS)
  // Shadow removal's settings as the basemap sources read them: settled for
  // a quarter second, so a slider drag makes one set of tiles, not thirty.
  const deshadowLive = useMemo<DeshadowSettings | null>(
    () => (state.deshadow || state.sharpen ? {
      azimuthDeg: state.deshadowAz, altitudeDeg: state.deshadowAlt, sky: state.deshadowSky, strength: state.deshadowStrength,
      method: state.deshadow ? state.deshadowMethod : "off", show: state.deshadowShow,
      sharpen: state.sharpen ? state.sharpenAmount : 0, sharpenRadius: state.sharpenRadius, detail: state.deshadowDetail, buildings: state.deshadowBuildings,
    } : null),
    [state.deshadowBuildings, state.deshadowDetail, state.deshadow, state.deshadowAz, state.deshadowAlt, state.deshadowSky, state.deshadowStrength, state.deshadowMethod, state.deshadowShow, state.sharpen, state.sharpenAmount, state.sharpenRadius],
  )
  const deshadowSettings = useDebouncedValue(deshadowLive, 250)
  const shadowLiveUnsupported = useAtomValue(shadowLiveUnsupportedAtom)
  // River REM: the hillshade stands in while the first REM is computed (the
  // rivers fetched, the trend built), even when the link turns it off, so a
  // REM link opens on shaded relief rather than on the blank background; the
  // link's showHillshade applies once the REM is drawn (riverRemShownAtom).
  const remShown = useAtomValue(riverRemShownAtom)
  // The River REM viz mode (Visualization Modes, under Hillshade): the REM
  // is drawn when it is on; the engine also runs in rem mode while it is
  // off, so ticking it back shows the REM at once.
  const remVisible = riverRemOn(state)
  const remEngine = remVisible || state.appMode === "rem"
  const remLoadingHillshade = state.appMode === "rem" && remVisible && !remShown
  const shadowLive = state.shadowRenderer === "live" && !shadowLiveUnsupported
  // The Iso-line's measure tiles take the same settings as the mounted
  // derived and lighting sources (lib/isoline-measures.ts).
  const lrmMetric = useMemo(() => lrmMetricOf({ lrmMethod: state.lrmMethod, lrmScalesM: state.lrmScalesM, lrmScaleWeights: state.lrmScaleWeights }), [state.lrmMethod, state.lrmScalesM, state.lrmScaleWeights])
  const isolineDerivedParams = useMemo(() => ({
    curvatureMode: state.curvatureMode, lrmRadius: state.lrmRadius, lrmMetric,
    svfRadius: state.svfRadius, svfPrecision: state.svfPrecision,
    opennessRadius: state.opennessRadius, opennessMode: state.opennessMode, opennessPrecision: state.opennessPrecision,
    localDominanceMinRadius: state.localDominanceMinRadius, localDominanceMaxRadius: state.localDominanceMaxRadius,
  }), [state.curvatureMode, state.lrmRadius, lrmMetric, state.svfRadius, state.svfPrecision, state.opennessRadius, state.opennessMode, state.opennessPrecision, state.localDominanceMinRadius, state.localDominanceMaxRadius])
  const isolineLightingParams = useMemo(() => ({
    matcapUrl: (MATCAP_TEXTURES.find((t) => t.id === state.matcapTextureId) ?? MATCAP_TEXTURES.find((t) => t.id === DEFAULT_MATCAP_ID)!).url,
    matcapRotationDeg: state.matcapRotationDeg,
    phongDiffuse: state.phongDiffuseStrength, phongSpecular: state.phongSpecularStrength,
    phongFresnelStrength: state.phongFresnelStrength, phongFresnelPower: state.phongFresnelPower, phongFresnelDark: theme === "light",
    lightDir: shadowLightDir, lightAlt: shadowLightAlt,
    exaggeration: state.exaggeration, shadowRadiusPx: state.shadowRadiusPx,
  }), [state.matcapTextureId, state.matcapRotationDeg, state.phongDiffuseStrength, state.phongSpecularStrength, state.phongFresnelStrength, state.phongFresnelPower, theme, shadowLightDir, shadowLightAlt, state.exaggeration, state.shadowRadiusPx])

  // Same read-side debounce, for the global "Terrain Exaggeration" slider —
  // also baked directly into the matcap:// / phong:// tile URL (see
  // use-debounced-state.ts's header, which already named this field), but
  // was never actually routed through a debounce: dragging that slider —
  // unrelated to Lighting Effects entirely — was re-fetching every Matcap/
  // Phong raster tile on every pointer-move frame. The Live (2D Fast) GL
  // layers push exaggeration straight to their shader via updateOptions(),
  // not a tile URL, so they keep reading state.exaggeration directly and are
  // unaffected either way.
  const matcapRasterExaggerationDebounceMs = state.matcapRenderer === "raster" ? 150 : 0
  const matcapRasterExaggeration = useDebouncedValue(state.exaggeration, matcapRasterExaggerationDebounceMs)
  const phongRasterExaggerationDebounceMs = state.phongRenderer === "raster" ? 150 : 0
  const phongRasterExaggeration = useDebouncedValue(state.exaggeration, phongRasterExaggerationDebounceMs)

  // matcapRotationDeg/phongDiffuseStrength/phongSpecularStrength are also
  // baked into the matcap://phong:// tile URL, and each already gets a
  // write-side debounce from its own slider (lighting-effects-options-
  // section.tsx's useDebouncedState) — safe today only because each
  // currently has exactly one writer. That's the same fragile assumption
  // that caused the exaggeration bug above (a write-side debounce only
  // protects against ITS OWN control, not a second writer of the same
  // field), so these get the identical read-side treatment for parity/
  // future-proofing rather than waiting for a second writer to appear.
  const matcapRasterRotationDeg = useDebouncedValue(state.matcapRotationDeg, matcapRasterExaggerationDebounceMs)
  const phongRasterDiffuseStrength = useDebouncedValue(state.phongDiffuseStrength, phongRasterExaggerationDebounceMs)
  const phongRasterSpecularStrength = useDebouncedValue(state.phongSpecularStrength, phongRasterExaggerationDebounceMs)

  // A "color-relief" layer's color ramp is a GPU-side lookup texture, not a
  // per-pixel uniform — some maplibre-gl versions don't mark the map dirty
  // on a bare setPaintProperty("color-relief-color", ...) the way they do
  // for plain fill/line paint props, so a ramp edit with no OTHER map
  // interaction (no pan/zoom to incidentally repaint) can silently sit one
  // frame stale until something else nudges the renderer — same class of
  // issue the CustomLayerInterface live layers (matcap/phong-live-gl-layer.ts)
  // already work around with their own triggerRepaint() calls. Session ramp
  // overrides (the pencil editor's live stops/transparent-B&W edits) are
  // exactly this "isolated click, no other map interaction" case, so force
  // a repaint on both maps whenever they change.
  useEffect(() => {
    for (const side of activeViewIds) mapRefs[side].current?.getMap()?.triggerRepaint()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rampOverrides, activeViewsKey])

  const renderMap = useCallback(
    (source: TerrainSource | string, side: ViewId) => {
      const isPrimary = side === "A"
      // vm(key): does this view draw the mode (lib/viz-views.ts)? Always when
      // modes are synced; otherwise per vizViews.
      const vizMask = parseVizViews(state.vizSync ? "" : state.vizViews)
      // Split off: the one visible view draws every switched-on mode, whatever
      // vizViews kept from an earlier split (A could stay masked out, so a
      // checkbox then changed nothing on screen).
      const vm = (key: string) => !isSplit || state.vizSync || viewDrawsMode(vizMask, key, side)
      // Overlays per view: with per-view basemaps on, views B-H read their own
      // overlayBasemapIds<side>; view A and the single-basemap mode read the
      // plain overlayBasemapIds (basemap-byod-section.tsx's grid toggle writes them).
      const overlayIdsForView = (s: ViewId): string[] => (state.basemapPerView && s !== "A" ? ((stateAny[`overlayBasemapIds${s}`] as string[] | undefined) ?? []) : (state.overlayBasemapIds ?? []))
      const vectorOverlayIdsForView = (s: ViewId): string[] => (state.basemapPerView && s !== "A" ? ((stateAny[`vectorOverlayIds${s}`] as string[] | undefined) ?? []) : (state.vectorOverlayIds ?? []))
      const isBottomRight = side === bottomRightViewId
      // "live" (lib/phong-live-gl-layer.ts) now projects through MapLibre's own
      // per-frame shaderData prelude, so it renders correctly under BOTH
      // mercator and globe — no globe fallback needed anymore — and is
      // draped on 3D terrain through renderToTerrainTile.
      const effectivePhongRenderer = state.phongRenderer

      // What each map sets up once it is ready: listeners, and the mapLoaded
      // flag every terrain and camera effect waits on. MapLibre's "load" only
      // fires once every tile of every source has arrived, which a slow source
      // (the IGN WMS behind the nDSM, 20-150 s a tile) can hold off for good:
      // 3D terrain then never came on. So it also runs on "style.load".
        const onMapReady = () => {
          const mapInstance = mapRefs[side].current?.getMap()
          if (!mapInstance) return
          setViewLoaded(side, true)
          // Once per map: this runs on MapLibre's "load" or earlier on
          // "style.load" (see the ready hook near watchForStalledTiles).
          if (readyMaps.has(mapInstance)) return
          readyMaps.add(mapInstance)
          ensureLegacyTransform(mapInstance)

          // A new viewport needs a fresh "how many tiles are pending" count
          // for the slow ray-marched modes (SVF/Openness/Local Dominance) —
          // see tile-timing-stats.ts. Reset at the START of a move/zoom
          // (not continuously during it) so the counts actually accumulate
          // while the map is settled instead of being wiped every frame.
          mapInstance.on('movestart', () => resetSlowTileProgress())
          mapInstance.on('zoomstart', () => resetSlowTileProgress())

          // Source/tile load failures, deduped per (view, source) via
          // trackedSourceErrors — only events carrying a sourceId (a
          // failing source/tile, e.g. a CORS-blocked or 404ing BYOD COG),
          // not MapLibre's generic error chatter.
          mapInstance.on('error', (e) => {
            const sourceId = (e as { sourceId?: string }).sourceId
            if (!sourceId) return
            const key = `${side}:${sourceId}`
            if (trackedSourceErrors.current.has(key)) return
            trackedSourceErrors.current.add(key)
            track("error-map-source", { source: sourceId, message: String(e?.error?.message ?? "").slice(0, 120) })
          })

          // Once terrain is on, several routine operations leave the
          // camera-target elevation stale — DEM tiles arriving AFTER
          // setTerrain() already resolved elevation against nothing,
          // resize() when a pane's pixel dimensions change between
          // Overlay/Side/grid shapes, the padding easeTo below — and
          // MapLibre will not re-resolve it on its own here, because
          // `centerClampedToGround` is deliberately off (see just below)
          // and the render loop's own re-resolve is gated on it
          // (maplibre-gl 5.24, Map#_render). Left alone, a high-elevation
          // focal point (the default viewport's Matterhorn summit, ~4478m)
          // renders visibly off true screen-centre.
          //
          // 'idle' fires after every one of those settles, whatever caused
          // it, so it's the one uniform place to re-resolve — but the work
          // done there has to be cheap, since it can fire many times a
          // second while DEM tiles stream in. resettleTerrainElevation is
          // one DEM lookup plus a float assignment that MapLibre itself
          // no-ops when unchanged; it is NOT a setTerrain() call, which
          // would rebuild the Terrain + RenderToTexture pair and throw away
          // the render-to-texture tile cache on every single idle (the
          // "terrain blinks through several states while loading" flicker).
          // "Everything asked for is drawn", for whoever takes a picture of
          // the page (the MCP server's headless render, mcp/tools.mjs): the
          // maps with data on its way, and whether one has settled yet. Two
          // assignments per event, nothing reads them in the app.
          const busyMaps: Set<unknown> = (window.__tvBusy ??= new Set())
          mapInstance.on('dataloading', () => { busyMaps.add(mapInstance) })
          mapInstance.on('idle', () => { busyMaps.delete(mapInstance); window.__tvIdleSeen = true })
          mapInstance.on('remove', () => { busyMaps.delete(mapInstance) })
          // terrainSource is removed and added again under the same id when its
          // probed max zoom lands (its key in MapSources.tsx), and nothing the
          // applyTerrain effect depends on changes then. MapLibre lets the
          // terrain keep the removed source: wrong max zoom, and no event from
          // its tiles, so the height index clicks are cast against stayed at
          // sea level (2.6 km off over Zermatt). Bound again here, once per
          // replaced source. docs/dev/maplibre-terrain-findings.
          // A restored WebGL context (the graphics process restarted): MapLibre keeps the
          // terrain of the dead context, which draws nothing right. lib/webgl-context-loss.ts.
          rebuildTerrainOnContextRestore(mapInstance)
          mapInstance.on('sourcedata', (e) => {
            if (e.sourceId !== 'terrainSource') return
            const terrain = mapInstance.getTerrain()
            const source = mapInstance.getSource('terrainSource')
            if (!terrain || !source || mapInstance.terrain?.tileManager?.getSource() === source) return
            mapInstance.setTerrain({ source: 'terrainSource', exaggeration: terrain.exaggeration })
          })
          mapInstance.on('idle', () => {
            // No terrain (2D historical mode): nothing to re-resolve, but the
            // views still have to be pulled back together. Returning early
            // here used to skip that too, so a pane mounted by a layout
            // change (2x1 to 4x2) from the URL's camera - which trails the
            // live one - stayed wherever it was born until the next gesture.
            if (!mapInstance.getTerrain()) { reconcileOnIdleRef.current(); return }
            // Live ground-clamping (centerClampedToGround, default true)
            // re-resolves the camera's height from the DEM on EVERY rendered
            // frame (maplibre-gl 5.24, Map#_render), which is the
            // "follow-terrain" bob/climb while panning. Turn it off once
            // terrain has settled — same knob this file's keyframe-recording
            // animation already disables for its own one map instance (see
            // setCenterClampedToGround(false) in CameraUtilities.tsx), just
            // applied to every split view too. From here on elevation is
            // resolved explicitly instead, by resettleTerrainElevation.
            //
            // Gated on the map's OWN live state, not on a per-view-id "have
            // we done this yet" flag. A view id outlives the map instance
            // behind it: turning split mode off unmounts view B and turning
            // it back on builds a brand new <Map>, and an id-keyed flag then
            // reads "already done" for a map that has never had it done —
            // leaving that one pane permanently ground-clamped. That is
            // exactly the "pan one view and the OTHER one follows the
            // terrain" asymmetry: whichever pane still has clamping on only
            // misbehaves when it ISN'T the pane being dragged, because being
            // dragged is itself what suppresses the per-frame reclamp
            // (MapLibre freezes elevation for the duration of a gesture).
            if (mapInstance.getCenterClampedToGround()) {
              // Hand off only once the clamp has written a real height. The
              // first idle with terrain can land before it does (the padding
              // ease froze elevation while the DEM tiles arrived, and
              // MapLibre 6 writes the height on the next rendered frame):
              // the elevation still reads 0 there, and re-anchoring from it
              // would re-solve zoom and center along the view ray - a
              // different view than the link asked for. Leave the clamp on
              // for another idle instead; it costs one frame.
              const tr = getTransform(mapInstance)
              const terrain = mapInstance.terrain as unknown as { getElevationForLngLat?: (c: unknown, t: unknown) => number; getElevationForLngLatZoom: (c: unknown, z: number) => number }
              const ground = terrain.getElevationForLngLat ? terrain.getElevationForLngLat(tr.center, tr) : terrain.getElevationForLngLatZoom(tr.center, tr.tileZoom)
              if (Number.isFinite(ground) && Math.abs(ground - tr.elevation) >= ELEVATION_SETTLE_EPSILON_M) { reconcileOnIdleRef.current(); return }
              mapInstance.setCenterClampedToGround(false)
            }
            resettleTerrainElevationOnIdleRef.current()
          })

          // const applyTerrain = () => {
          //   if (mapInstance.getSource("terrainSource")) {
          //     mapInstance.setTerrain({
          //       source: "terrainSource",
          //       exaggeration: state.exaggeration || 1,
          //     })
          //     mapInstance.off('sourcedata', applyTerrain)
          //   }
          // }
          // mapInstance.on('sourcedata', applyTerrain)
          // applyTerrain()




          // // Override all texture bindings to use LINEAR
          // const gl = (mapInstance.painter as any).context.gl
          // const originalBindTexture = gl.bindTexture
          // gl.bindTexture = function(target: number, texture: WebGLTexture) {
          //   originalBindTexture.call(this, target, texture)
          //   if (target === gl.TEXTURE_2D) {
          //     gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
          //     gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
          //     console.log('🔥 Forced LINEAR filtering')
          //   }
          // }

        }
        readyHandlers.current[side] = onMapReady
      return (
        <Map
          ref={mapRefs[side]}
          mapLib={maplibregl}
          // Disabled here (added explicitly below, after ScaleControl) so we
          // control its stacking order in the bottom-right corner instead of
          // MapLibre's own default (added internally during Map construction,
          // i.e. always before — visually above — anything React adds later).
          attributionControl={false}
          initialViewState={{
            latitude: state.lat,
            longitude: state.lng,
            zoom: state.zoom,
            pitch: state.viewMode === "2d" ? 0 : state.pitch,
            bearing: state.bearing,
            // Seeded here as well as applied by the padding effect above, so
            // this view is built with its vanishing point ALREADY shifted clear
            // of the sidebar/timeline rather than rendering a frame or two
            // centred on the full canvas and then sliding across to its real
            // framing. That slide was visible on first load (and again on each
            // newly-mounted pane when split mode turns on) as the focus point
            // drifting sideways just after the map appeared. Only the initial
            // value — every later change still goes through the eased effect.
            padding: mapPaddingFor(side),
          }}
          onMove={(evt) => handleViewMove(side, evt)}
          onMoveEnd={handleViewMoveEnd}
          onLoad={onMapReady}
          sky={state.showBackground && !isHistoricalMode ? getSkyConfig() : getNoSkyConfig()}
          minPitch={0}
          // 2D is a locked nadir top-down view: no pitch (maxPitch 0) and no
          // rotation (dragRotate off). 3D/globe stay free.
          maxPitch={state.viewMode === "2d" ? 0 : maxPitchSetting}
          // Off in every mode: MapLibre rolls the horizon on Ctrl + right-drag,
          // a gesture kept free for the fly controls to come (its vertical part
          // still tilts: MapLibre's pitch handler takes any right-drag). Roll set by code
          // (a keyframe animation, a saved pose: jumpTo) does not need it, and
          // the compass button levels a view that has some.
          rollEnabled={false}
          // pitchWithRotate is a maplibre-gl-js *construction-time-only* option — there's no
          // imperative setter, so gating it on viewMode meant a map first created in "2d" mode
          // (pitchWithRotate baked in as false) stayed locked out of right-click-drag pitch
          // forever after switching to 3d/globe. maxPitch=0 already fully enforces the 2d
          // pitch lock, so this can just stay true and let maxPitch do the gating.
          pitchWithRotate={true}
          dragRotate={state.viewMode !== "2d"}
          // touchZoomRotate={state.viewMode !== "2d"}
          touchZoomRotate={true}
          // terrain={{
          //   source: "terrainSource",
          //   exaggeration: state.exaggeration || 1,
          // }}
          projection={state.viewMode === "globe" ? "globe" : "mercator"}
          canvasContextAttributes={{ preserveDrawingBuffer: true }}
          // pixelRatio={window.devicePixelRatio * 1.5}  // supersample (default is 1×)
          // pixelRatio={1.}  // supersample (default is 1×)
          pixelRatio={window.devicePixelRatio}  // supersample (default is 1×)
          onError={onMapError}
          // maxZoom={22}
          // Fixed constants — see applySafeZoomBounds above for why the real
          // effectiveMinZoom/effectiveMaxZoom are applied imperatively instead.
          minZoom={-2}
          maxZoom={22}
          // Default (true) cancels a tile's in-flight request the moment you
          // zoom past its level — fine for a normal, fast raster tile (a
          // fresh request at that zoom next time is cheap), but for the
          // ray-marched SVF/Openness/Local Dominance modes it means an
          // expensive compute gets torn down before finishing almost every
          // time, so there's rarely any real data anywhere nearby in the
          // pyramid for MapLibre's own (already-generous, up to 10 levels)
          // overzoom-placeholder mechanism to reuse.
          //
          // Tried setting this to false, but it didn't fix the placeholder-
          // tile gap: this flag only stops MapLibre from ABORTING a tile it's
          // already tracking (source_cache.ts's _updateRetainedTiles). It does
          // nothing about tiles that haven't started yet, and those are the
          // real bottleneck — maplibre-gl routes every tile/image fetch
          // (basemap, hillshade, terrain elevation, AND every custom-protocol
          // analysis tile) through one global FIFO queue whose concurrency cap
          // drops from 16 to 8 (MAX_PARALLEL_IMAGE_REQUESTS_PER_FRAME) while
          // the map is moving/zooming — a multi-second ray-marched tile either
          // occupies one of those 8 slots for its whole duration once
          // dispatched, or sits queued behind faster requests and never gets
          // a turn to start. Re-enabling this (leaving it commented out,
          // i.e. back to the true default) avoids the "wasted compute for
          // tiles you've zoomed past" tradeoff it introduces for no real
          // benefit as-is. Worth revisiting if that queue throttle is instead
          // addressed directly, e.g. `maplibregl.config.MAX_PARALLEL_IMAGE_REQUESTS_PER_FRAME`.
          // cancelPendingTileRequestsWhileZooming={false}
          maxBounds={resolvedMaxBounds ?? undefined}

        >
          {/* Sources */}
          <TerrainSources
            source={source}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            customTerrainSources={customTerrainSources}
            titilerEndpoint={titilerEndpoint}
            onZoomRangeChange={zoomRangeSetters[side]}
            lat={state.lat}
            lng={state.lng}
            zoom={isPrimary ? state.zoom : undefined}
          />
          <RasterBasemapSource
            basemapSource={perViewResolved[side].basemapSource}
            // Hidden (no tile requests) where this view does not draw the
            // basemap, and at opacity 0, as RasterLayer does for raster tiles.
            vectorVisible={(isHistoricalMode || (state.showRasterBasemap && vm("showRasterBasemap"))) && (isHistoricalMode ? 1 : state.rasterBasemapOpacity) * state.basemapSourceOpacity > 0}
            vectorOpacity={(isHistoricalMode ? 1 : state.rasterBasemapOpacity) * state.basemapSourceOpacity}
            mapboxKey={mapboxKey}
            hereKey={hereKey}
            maptilerKey={maptilerKey}
            date={perViewResolved[side].date}
            // Wayback resolves a release per place (the release list, a walk,
            // imagery dates): only for a shown view that draws the basemap. All
            // eight maps stay mounted, so a hidden view still on Wayback walked.
            datedInUse={activeViewIds.includes(side) && (isHistoricalMode || (state.showRasterBasemap && vm("showRasterBasemap")))}
            latitude={state.lat}
            longitude={state.lng}
            zoom={state.zoom}
            planetKey={planetKey}
            customBasemapSources={customBasemapSources}
            titilerEndpoint={titilerEndpoint}
            onZoomRangeChange={basemapZoomRangeSetters[side]}
            viewId={side}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            deshadow={deshadowSettings}
          />
          {/* Overlays draw in both basemap modes: "Simple" (basemapPerView
              off) reads the one overlayBasemapIds list for every view
              (overlayIdsForView). They used to mount only with basemapPerView
              on, so in Simple mode a checked overlay drew nothing. */}
          {/* And only in a view that draws the basemap: a georeferenced image
              overlay downloads its whole picture once added, layer or not. */}
          {state.showRasterBasemap && vm("showRasterBasemap") && (
            <OverlayBasemapSources
              overlayIds={overlayIdsForView(side)}
              customBasemapSources={customBasemapSources}
              titilerEndpoint={titilerEndpoint}
            />
          )}
          {/* Mounted whenever their group's master is on — regardless of which
              specific sub-mode checkbox is checked — so toggling an individual
              sub-mode off and back on doesn't tear down maplibre's tile cache for it.
              SlopeReliefLayer etc (below) control per-mode visibility via
              layout.visibility instead of unmounting, for the same reason. Slope/
              Aspect/TRI/Curvature/Det Hessian/TPI/Roughness/Blobness gate on
              showTerrainAnalysis; LRM/SVF/Openness gate on showReliefVisualization. */}
          <SlopeSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <AspectSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <TriSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <CurvatureSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            mode={state.curvatureMode}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <TpiSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <LrmSource
            // Also mounted for Plane Slicer's LRM reference mode, independent of
            // Relief Visualization's own master toggle — otherwise a
            // `source="lrmSource"` on PlaneSlicerLayer could point at a source
            // id that was never actually added to the map.
            enabled={!isHistoricalMode && ((state.showReliefVisualization && vm("showReliefVisualization")) || (state.showPlaneSlicer && state.planeSlicerReferenceMode === "lrm"))}
            radius={state.lrmRadius}
            metric={lrmMetric}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
            lat={state.lat}
            lng={state.lng}
          />
          <NdsmSource
            // Unlike its neighbors, mounted only while the mode itself is on
            // for this view: its tiles read a second terrain source, which
            // must not be requested for a mode that is switched off.
            enabled={!isHistoricalMode && state.showReliefVisualization && vm("showReliefVisualization") && state.showNdsm && vm("showNdsm")}
            subtrahend={state.ndsmSubtrahend}
            invert={state.ndsmInvert}
            offsetM={state.ndsmOffset}
            deadbandM={state.ndsmDeadband}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <RoughnessSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <ShapeIndexSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <BlobnessSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <EigenRatioSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <OrientationSource
            enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <SvfSource
            enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")}
            radius={state.svfRadius}
            precision={state.svfPrecision}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <OpennessSource
            enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")}
            radius={state.opennessRadius}
            mode={state.opennessMode}
            precision={state.opennessPrecision}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <LocalDominanceSource
            enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")}
            minRadius={state.localDominanceMinRadius}
            maxRadius={state.localDominanceMaxRadius}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <MatcapSource
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showMatcap && vm("showMatcap") && state.matcapRenderer === "raster" && !isHistoricalMode}
            matcapUrl={matcapUrlFor(state.matcapTextureId)}
            rotationDeg={matcapRasterRotationDeg}
            // Reapplied live to the cached (unexaggerated) normal map inside
            // matcapProtocol regardless of view mode — even flat 2D shading
            // should get correspondingly stronger contrast at higher
            // exaggeration, same reasoning as MatcapGlLayer's own historical
            // drapeEnabled/exaggeration split.
            exaggeration={matcapRasterExaggeration}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <MatcapLiveGlLayer
            mapRef={mapRefs[side]}
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showMatcap && vm("showMatcap") && state.matcapRenderer === "live" && !isHistoricalMode}
            matcapUrl={matcapUrlFor(state.matcapTextureId)}
            rotationDeg={state.matcapRotationDeg}
            exaggeration={state.exaggeration}
            opacity={state.matcapOpacity * state.lightingEffectsOpacity}
            lightRelativeToCamera={state.matcapLightRelativeToCamera}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <PhongSource
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showPhong && vm("showPhong") && effectivePhongRenderer === "raster" && !isHistoricalMode}
            diffuseStrength={phongRasterDiffuseStrength}
            specularStrength={phongRasterSpecularStrength}
            fresnelStrength={state.phongFresnelStrength}
            fresnelPower={state.phongFresnelPower}
            fresnelDark={theme === "light"}
            // 3D Slow (raster) is always ABSOLUTE — a per-frame camera headlamp
            // isn't possible here (it would bake the settled bearing into every
            // tile URL and re-fetch on each rotate, not a real headlamp), so the
            // Light Anchor toggle is disabled + forced to Absolute in this mode
            // (see lighting-effects-options-section.tsx). Only the live 2D Fast
            // layer honours phongLightRelativeToCamera.
            lightDir={phongLightDir}
            lightAlt={phongLightAlt}
            exaggeration={phongRasterExaggeration}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <PhongLiveGlLayer
            mapRef={mapRefs[side]}
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showPhong && vm("showPhong") && effectivePhongRenderer === "live" && !isHistoricalMode}
            diffuseStrength={state.phongDiffuseStrength}
            specularStrength={state.phongSpecularStrength}
            fresnelStrength={state.phongFresnelStrength}
            fresnelPower={state.phongFresnelPower}
            // The rim is the opposite of the theme's background: dark on the
            // light theme, white on the dark one.
            fresnelDark={theme === "light"}
            // Raw compass azimuth + a relative flag: the live layer adds the
            // CURRENT map bearing itself every frame (headlamp that tracks
            // through the whole rotate gesture), instead of us baking in the
            // settled bearing here the way the raster layer must.
            lightDir={phongLightDir}
            lightAlt={phongLightAlt}
            lightRelativeToCamera={state.phongLightRelativeToCamera}
            lightColor={state.phongLight1Color}
            extraLights={[{ dir: state.phongLight2Dir, alt: state.phongLight2Alt, color: state.phongLight2Color }, { dir: state.phongLight3Dir, alt: state.phongLight3Alt, color: state.phongLight3Color }].slice(0, Math.max(0, Math.min(3, state.phongLightCount) - 1))}
            exaggeration={state.exaggeration}
            opacity={state.phongOpacity * state.lightingEffectsOpacity}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <ShadowSource
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showShadows && vm("showShadows") && !shadowLive && !isHistoricalMode}
            lightDir={shadowLightDir}
            lightAlt={shadowLightAlt}
            radiusPx={state.shadowRadiusPx}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          {/* On every view: the detector's tiles are cached and shared
              (withTileResultCache), so views on the same terrain source
              compute each tile once. The frozen snapshot is view A's. */}
          <TellsSource
            enabled={state.tellsBeta && tellsEverActivated}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
            tellsOptions={tellsOptions}
            frozen={state.tellsFrozen}
            frozenSnapshot={tellsFrozenSnapshot}
          />
          {isPrimary && (
            <TellsSource
              enabled={state.tellsBeta && tellsEverActivated}
              terrainSource={source}
              customTerrainSources={customTerrainSources}
              mapboxKey={mapboxKey}
              maptilerKey={maptilerKey}
              titilerEndpoint={titilerEndpoint}
              tellsOptions={tellsOptions}
              variant="unfiltered"
            />
          )}

          {/* Layers */}
          <LayerOrderSlots />

          {/* Rendered once per map instance (not primary-only) — each map's
              own react-map-gl <Layer> tree needs its own background fill;
              the mapRef prop itself is currently dead code inside
              BackgroundLayer (getBeforeId defined but unused). */}
          {state.backgroundLayerActive && vm("backgroundLayerActive") && !isHistoricalMode && (
            <BackgroundLayer theme={theme} mapRef={mapRefs[side]} />
          )}
          {/* Historical mode forces the basemap viz-layer opacity to 100% —
              the imagery IS the content there, and a leftover sub-100%
              terrain-mode slider value would just dim every pane against
              the blank background. Compare/blend cross-fading has its own
              overlayOpacity; the per-source basemapSourceOpacity is a
              source-calibration knob and stays honored. */}
          <RasterLayer
            showRasterBasemap={state.showRasterBasemap && vm("showRasterBasemap")}
            rasterBasemapOpacity={(isHistoricalMode ? 1 : state.rasterBasemapOpacity) * state.basemapSourceOpacity}
          />
          {state.showRasterBasemap && vm("showRasterBasemap") && (
            <OverlayBasemapLayers overlayIds={overlayIdsForView(side)} stack={state.overlaysStack} opacity={(isHistoricalMode ? 1 : state.rasterBasemapOpacity) * state.overlaysOpacity} customBasemapSources={customBasemapSources} />
          )}
          {/* Not tied to the Basemap switch: footprints read well over a
              hillshade alone. */}
          <VectorOverlayLayers ids={vectorOverlayIdsForView(side)} />
          <CatalogFootprintsLayer />
          {/* The catalog items in the timeline's window, outlined (hovered: bolder). */}
          <TimelineItemOutlinesLayer />
          <ColorReliefLayer
            showColorRelief={state.showColorRelief && !isHistoricalMode && vm("showColorRelief")}
            colorReliefPaint={colorReliefPaint}
          />
          <SlopeReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showSlope={state.showSlope && vm("showSlope")} slopeReliefPaint={slopeReliefPaint} />
          <AspectReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showAspect={state.showAspect && vm("showAspect")} aspectReliefPaint={aspectReliefPaint} />
          <TriReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showTri={state.showTri && vm("showTri")} triReliefPaint={triReliefPaint} />
          <CurvatureReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showCurvature={state.showCurvature && vm("showCurvature")} curvatureReliefPaint={curvatureReliefPaint} />
          <TpiReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showTpi={state.showTpi && vm("showTpi")} tpiReliefPaint={tpiReliefPaint} />
          <LrmReliefLayer enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")} showLrm={state.showLrm && vm("showLrm")} lrmReliefPaint={lrmReliefPaint} />
          <NdsmReliefLayer enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization") && state.showNdsm && vm("showNdsm") && !!state.ndsmSubtrahend} ndsmReliefPaint={ndsmReliefPaint} nearest={state.ndsmDeadband > 0} />
          {/* River REM: view A's engine, and its tiles on every view (from view A's terrain source); drawn while the River REM viz mode is on. */}
          <RiverRemLayers enabled={remEngine} visible={remVisible} primary={isPrimary} state={state} setState={setState} terrainSource={state.sourceA} mapLoaded={!!mapLoaded[side]} theme={theme} />
          <RoughnessReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showRoughness={state.showRoughness && vm("showRoughness")} roughnessReliefPaint={roughnessReliefPaint} />
          <ShapeIndexReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showShapeIndex={state.showShapeIndex && vm("showShapeIndex")} shapeIndexReliefPaint={shapeIndexReliefPaint} />
          <BlobnessReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showBlobness={state.showBlobness && vm("showBlobness")} blobnessReliefPaint={blobnessReliefPaint} />
          <EigenRatioReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showEigenRatio={state.showEigenRatio && vm("showEigenRatio")} eigenRatioReliefPaint={eigenRatioReliefPaint} />
          <OrientationReliefLayer enabled={state.showTerrainAnalysis && !isHistoricalMode && vm("showTerrainAnalysis")} showOrientation={state.showOrientation && vm("showOrientation")} orientationReliefPaint={orientationReliefPaint} />
          <SvfReliefLayer enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")} showSvf={state.showSvf && vm("showSvf")} svfReliefPaint={svfReliefPaint} />
          <OpennessReliefLayer enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")} showOpenness={state.showOpenness && vm("showOpenness")} opennessReliefPaint={opennessReliefPaint} />
          <LocalDominanceReliefLayer enabled={state.showReliefVisualization && !isHistoricalMode && vm("showReliefVisualization")} showLocalDominance={state.showLocalDominance && vm("showLocalDominance")} localDominanceReliefPaint={localDominanceReliefPaint} />
          <PlaneSlicerLayer enabled={state.showPlaneSlicer && !isHistoricalMode} referenceMode={state.planeSlicerReferenceMode} planeSlicerPaint={planeSlicerPaint} />
          {/* The georeferenced image, every view: it is content, like a
              basemap overlay, not a tool marker. */}
          <GeorefImageLayer imageUrl={state.georefImage} gcpsParam={state.georefGcps} type={state.georefType} opacity={state.georefOpacity} visible={state.showGeoref} />
          <TellsMarkersLayer
            enabled={state.tellsBeta}
            visible={state.showTellsDetector && state.tellsMarkersVisible && !isHistoricalMode}
            // The DoG method tags no veto measures: only Outline and the
            // relief ramp apply to it.
            style={state.tellsMethod === "dog" && state.tellsStyle !== "byLrm" ? "outline" : state.tellsStyle}
            outlineColor={state.tellsOutlineColor}
            pitColor={state.tellsPitColor}
            // The DoG method always measures its candidates (σ is part of
            // the detection) and draws them at their true size: the circle
            // is the mound's footprint, not a marker scaled up to be seen.
            sizeByMeasuredScale={(state.tellsMethod === "dog" || state.tellMeasureScale) && state.tellsScaleMarkers}
            scaleMultiplier={state.tellsMethod === "dog" ? state.tellDogMarkerScale : state.tellsScaleMultiplier}
            latDeg={state.lat}
            colorByPaints={tellsColorByPaints}
            frozen={state.tellsFrozen}
          />
          {isPrimary && <TellsUnfilteredLoaderLayer enabled={state.tellsBeta && tellsEverActivated} />}
          <TellsInspectPopup
            mapRef={mapRefs[side]}
            active={!!(mapLoaded[side] && state.tellsBeta)}
          />
          <MatcapRasterLayer
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showMatcap && vm("showMatcap") && state.matcapRenderer === "raster" && !isHistoricalMode}
            opacity={state.lightingEffectsOpacity * state.matcapOpacity}
          />
          <PhongRasterLayer
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showPhong && vm("showPhong") && state.phongRenderer === "raster" && !isHistoricalMode}
            opacity={state.lightingEffectsOpacity * state.phongOpacity}
          />
          <ShadowRasterLayer
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showShadows && vm("showShadows") && !shadowLive && !isHistoricalMode}
            opacity={state.lightingEffectsOpacity * state.shadowOpacity}
          />
          <ShadowLiveGlLayer
            mapRef={mapRefs[side]}
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showShadows && vm("showShadows") && shadowLive && !isHistoricalMode}
            lightDir={state.illuminationDir}
            lightAlt={state.illuminationAlt}
            soft={state.shadowSoft}
            opacity={state.lightingEffectsOpacity * state.shadowOpacity}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
          />
          <BuildingShadowLayer
            enabled={state.showLightingEffects && vm("showLightingEffects") && state.showBuildingShadows && vm("showBuildingShadows") && !isHistoricalMode}
            opacity={state.lightingEffectsOpacity * state.buildingShadowOpacity}
            sunAzimuth={state.illuminationDir}
            sunAltitude={state.illuminationAlt}
            sourceId={state.buildingShadowSource}
          />
          <LandmarksLayers
            enabled={state.showLandmarks}
            models={state.landmarksModels}
            sources={state.landmarksSources}
            roofs={state.landmarksRoofs}
            roofStyle={state.landmarksRoofStyle}
            facades={state.landmarksFacades}
            trees={state.landmarksTrees}
            season={state.landmarksSeason}
            dayOfYear={state.lightDayOfYear}
            treeDensity={state.landmarksTreeDensity}
            theme={state.landmarksTheme}
          />
          <HillshadeLayer
            showHillshade={(state.showHillshade || remLoadingHillshade) && !isHistoricalMode && vm("showHillshade")}
            hillshadePaint={hillshadePaint}
          />

          {/* The iso-line: a second contour engine over any measure's tiles. */}
          <IsolineLayers
            enabled={state.showContoursAndGraticules && vm("showContoursAndGraticules") && state.showIsoline && !isHistoricalMode}
            mode={state.isolineMode}
            measure={state.isolineMeasure}
            value={state.isolineValue}
            cliff={state.isolineCliff}
            smooth={state.isolineSmooth}
            interval={state.isolineInterval}
            fill={state.isolineFill}
            fillOpacity={state.isolineFillOpacity}
            color={state.isolineColor || "#ef4444"}
            weight={state.isolineWeight}
            terrainSource={source}
            customTerrainSources={customTerrainSources}
            mapboxKey={mapboxKey}
            maptilerKey={maptilerKey}
            titilerEndpoint={titilerEndpoint}
            derived={isolineDerivedParams}
            lighting={isolineLightingParams}
            mapLoaded={!!mapLoaded[side]}
            theme={theme}
          />

          {/* Contours — self-contained, primary map only */}
          {(
            <ContoursLayer
              showContours={state.showContoursAndGraticules && vm("showContoursAndGraticules") && state.showContours && !isHistoricalMode}
              showContourLabels={state.showContourLabels}
              sourceId={source}
              referenceMode={state.contourReferenceMode}
              lrmRadius={state.lrmRadius}
              lrmMetric={lrmMetric}
              contourMinor={state.contourReferenceMode === "lrm" ? state.contourMinorLrm : state.contourMinor}
              contourMajor={state.contourReferenceMode === "lrm" ? state.contourMajorLrm : state.contourMajor}
              contourWeight={state.contourWeight}
              contourColor={state.contourColor || undefined}
              mapboxKey={mapboxKey}
              maptilerKey={maptilerKey}
              customTerrainSources={customTerrainSources}
              titilerEndpoint={titilerEndpoint}
              mapLoaded={!!mapLoaded[side]}
              theme={theme}
            />
          )}

          {/* Coverage footprints picked in Source Info — every view */}
          <CoverageOverlayLayer publishInView={isPrimary} />

          {/* Terra Draw puts its own td-* layers on every view
              (lib/terra-draw-multi-map-adapter.ts); this is only the ring. */}
          <IteratorHighlightLayer />
          {/* The text of the features that carry a label, every view */}
          <DrawingLabelsLayer theme={theme === "dark" ? "dark" : "light"} />

          {/* Graticules, every view */}
          {state.showGraticules && !isHistoricalMode && vm("showContoursAndGraticules") && (
            <GraticuleLayer
              showGraticules={state.showContoursAndGraticules && state.showGraticules && !isHistoricalMode}
              graticuleColor={state.graticuleColor || themeAntiColor}
              graticuleWidth={state.graticuleWidth}
              // Labels are screen-space text placed where each line crosses
              // the screen edge. Tested 2026-09-26 in 2D, 3D and globe: they
              // sit on their lines in any mode while the view is not tilted.
              // From ~30 degrees of pitch the longitude labels pile up and
              // drift off their lines, and with the horizon in view they float
              // in the sky. A rotated map gets no labels at all (geogrid does
              // not handle bearing; asked upstream). state.pitch follows the
              // camera on moveend.
              showLabels={state.showGraticuleLabels && state.pitch <= 5}
              labelColor={graticuleLabelColor}
              labelTextShadow={graticuleLabelTextShadow}
              gridDensity={state.graticuleDensity || undefined}
              beforeLayerId={LAYER_SLOTS.CONTOURS}
            />
          )}

          {isPrimary && (
            <>
              {!activeProjectConfig?.hideMapControls?.includes("geocoder") && (
                <GeocoderControl
                  position="top-left"
                  placeholder="Search and press Enter"
                  initialText={state.place}
                  onSearch={setSearchedPlace}
                  // A small dot instead of maplibre-gl-geocoder's default big pin,
                  // matching the Elevation Picker's point markers for visual consistency.
                  marker={{
                    children: (
                      <div
                        style={{
                          width: 14, height: 14, borderRadius: "50%",
                          border: "2px solid white", boxShadow: "0 0 4px rgba(0,0,0,0.6)",
                          background: "#3b82f6",
                        }}
                      />
                    ),
                  }}
                  showResultsWhileTyping={true}
                  zoom={14}
                  // No flyTo prop: the wrapper decides whether to move at all
                  // (a result outside the Map Bounds fence only warns) and
                  // flies itself; a prop here re-armed the library's own
                  // flight, which ran before that check.
                  showResultMarkers={false}
                  limit={10}
                  minLength={3}
                />
              )}
              {!activeProjectConfig?.hideMapControls?.includes("zoom") && (
                <NavigationControlThemed position="top-left" />
              )}
              {!activeProjectConfig?.hideMapControls?.includes("geolocate") && (
                <GeolocateControlThemed position="top-left" />
              )}
              {!activeProjectConfig?.hideMapControls?.includes("fullscreen") && (
                <FullscreenControlThemed position="top-left" />
              )}
              {/* Embeds only: the app's current state in a new tab. */}
              {isInIframe && <OpenInNewTabControl position="top-left" />}

            </>
          )}
          {/* Scale bar + attribution mounted on whichever view currently
              occupies the bottom-right corner (bottomRightViewId), matching
              today's "map B when split, map A otherwise" for the 2-map
              case. Exactly one view ever satisfies this per render, by
              construction, so this always mounts exactly one ScaleControl
              across the whole grid. */}
          {!activeProjectConfig?.hideMapControls?.includes("scale") && isBottomRight && (
            <ScaleControl position="bottom-right" unit="metric" maxWidth={250} />
          )}
          {/* Mounted after ScaleControl so it's the later-added of the two —
              stacking order matters for MapLibre's own corner container. */}
          {isBottomRight && (
            // Never opens by itself (MapControls/AttributionControlCollapsed.tsx).
            <AttributionControlCollapsed position="bottom-right" views={visibleMaps} />
          )}
        </Map>
      )
    },
    // Hand-picked on purpose (not `state`: a camera-only URL write must not
    // rebuild every view). getSkyConfig / getNoSkyConfig and the graticule
    // label color / shadow are rebuilt each render from fields listed here
    // (sky fields, themeColor, theme).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      isHistoricalMode,
      state.lat, state.lng, state.zoom, state.pitch, state.bearing, state.viewMode, state.exaggeration,
      state.basemapSource, state.basemapPerView, state.basemapSourceA, state.basemapSourceB, state.overlayBasemapIds,
      state.showRasterBasemap, state.rasterBasemapOpacity, state.basemapSourceOpacity,
      state.phongLightCount, state.phongLight1Color, state.phongLight2Dir, state.phongLight2Alt, state.phongLight2Color, state.phongLight3Dir, state.phongLight3Alt, state.phongLight3Color,
      state.vizSync, state.vizViews,
      state.showHillshade, state.hillshadeMethod, state.shadowColor, state.highlightColor, state.hillshadeExag, state.accentColor,
      state.showLightingEffects, state.lightingEffectsOpacity,
      // Same "toggle it on but nothing shows until I pan or edit a slider"
      // desync as the tellsBeta comment below — these plain raster Sources/
      // Layers only ever refreshed on a map move because none of their own
      // state was actually in this dependency list.
      state.showMatcap, state.matcapOpacity, state.matcapTextureId, state.matcapRotationDeg, state.matcapRenderer, state.matcapLightRelativeToCamera,
      state.showPhong, state.phongOpacity, state.phongDiffuseStrength, state.phongSpecularStrength, state.phongLightRelativeToCamera, state.phongRenderer,
      phongLightDir, phongLightAlt,
      state.showShadows, state.shadowOpacity, state.shadowRadiusPx, shadowLightDir, shadowLightAlt,
      shadowLive, state.illuminationDir, state.illuminationAlt, remLoadingHillshade,
      remVisible, remEngine, state.appMode, state.remShowLine, state.remLineAuto,
      state.showColorRelief, state.showTerrainAnalysis, state.showReliefVisualization, state.showSlope, state.showContours, state.showContoursAndGraticules, state.showContourLabels,
      state.showAspect, state.showTri, state.showCurvature, state.curvatureMode, state.showTpi, state.showLrm, state.lrmRadius, state.showRoughness,
      state.showNdsm, state.ndsmSubtrahend, state.ndsmInvert, state.ndsmOffset, state.ndsmDeadband, ndsmReliefPaint,
      state.showShapeIndex, state.showBlobness, state.showEigenRatio, state.showOrientation,
      state.showSvf, state.svfRadius, state.svfPrecision, state.showOpenness, state.opennessRadius, state.opennessMode, state.opennessPrecision,
      state.showLocalDominance, state.localDominanceMinRadius, state.localDominanceMaxRadius,
      state.showPlaneSlicer, state.planeSlicerReferenceMode, planeSlicerPaint,
      // tellsBeta/tellsEverActivated gate the tells layer+source mounts: leaving
      // them out of these deps was the "toggle it on but nothing shows until I
      // pan or edit a slider" desync — the memoized JSX simply never re-rendered.
      state.tellsStyle, state.showTellsDetector, state.tellsMarkersVisible, tellsOptions, state.tellsBeta, tellsEverActivated,
      state.tellsFrozen, tellsFrozenSnapshot,
      tellsColorByPaints, state.tellsOutlineColor, state.tellsScaleMarkers, state.tellsScaleMultiplier, state.tellMeasureScale, state.tellsMethod, state.tellDogMarkerScale,
      state.showBackground, state.showGraticules, state.graticuleWidth, state.minimapMinimized,
      state.graticuleDensity, state.showGraticuleLabels, state.sourceB, state.sourceC, state.sourceD, state.sourceE, state.sourceF, state.sourceG, state.sourceH, isSplit,
      state.sourceA, state.contourMinor, state.contourMajor, state.contourMinorLrm, state.contourMajorLrm, state.contourReferenceMode, state.contourWeight,
      state.contourColor, state.graticuleColor,
      perViewResolved, planetKey,
      hillshadePaint, colorReliefPaint, slopeReliefPaint, aspectReliefPaint, triReliefPaint, curvatureReliefPaint,
      tpiReliefPaint, lrmReliefPaint, roughnessReliefPaint, shapeIndexReliefPaint, blobnessReliefPaint, eigenRatioReliefPaint, orientationReliefPaint,
      svfReliefPaint, opennessReliefPaint, localDominanceReliefPaint,
      mapboxKey, maptilerKey, customTerrainSources, customBasemapSources, titilerEndpoint,
      mapLoaded, mapRefs, handleViewMove, handleViewMoveEnd, mapPaddingFor, bottomRightViewId,
      state.skyColor, state.skyHorizonBlend, state.horizonColor, state.horizonFogBlend,
      state.fogColor, state.fogGroundBlend, state.matchThemeColors, state.backgroundLayerActive,
      activeProjectConfig,
      themeColor,
      zoomRangeSetters, basemapZoomRangeSetters, resolvedMaxBounds,
      // The debounced raster values: listing only state.exaggeration etc.
      // rebuilt this before the debounce settled, so the raster phong / matcap
      // layers kept the previous value until some other dependency changed.
      matcapRasterExaggeration, matcapRasterRotationDeg, phongRasterExaggeration, phongRasterDiffuseStrength, phongRasterSpecularStrength,
      isolineDerivedParams, isolineLightingParams, theme, themeAntiColor, hereKey,
      onMapError, setState, setViewLoaded, visibleMaps, readyMaps, activeViewIds,
    ],
  )

  // Bottom-left corner (minimap, always map A) needs headroom for: the full
  // timeline panel, just the small collapsed-timeline toggle button sitting
  // below it, or neither (the unified 16px control margin) when historical
  // imagery isn't even active. Derived from the panel's own MEASURED height
  // (historicalTimelinePanelHeightAtom, written by a ResizeObserver in
  // historical-timeline-panel.tsx) plus a 16px gap, rather than a guessed
  // static rem value — expanded (title bar + pills) and minimal (no header
  // row) modes render at genuinely different heights, so any single
  // hardcoded constant was always wrong for one of the two, leaving either a
  // gap or an overlap. (An earlier attempt at this dynamic approach was
  // wrongly rolled back after appearing not to reach the rendered corner
  // element — that was a background-tab rAF-throttling test artifact, not a
  // real mechanism failure; the CSS-var + Tailwind wiring below does work.)
  // Two DISTINCT additions, not one: the panel itself is anchored
  // `sm:bottom-4` (MAP_CTRL_EDGE_MARGIN_PX, 16px) off the viewport's own
  // bottom edge, and a clearance consumer sitting above it additionally
  // wants its own PANEL_CLEARANCE_GAP_PX (16px) of breathing room above
  // THAT. Adding only one of the two (as this used to) puts the clearance
  // value exactly at the panel's own top edge — i.e. flush against it, zero
  // visible gap — confirmed live: the minimap sat glued to the timeline
  // panel whenever it was expanded, while the collapsed-timeline case
  // (below) correctly accounts for both its own 56px footprint AND a
  // separate 16px gap on top of that.
  const measuredPanelClearance = historicalTimelinePanelHeightPx > 0
    // On the phone sheet the gap above the timeline is the sheet's 8 px too
    // (every gap there equals the 8 px side margin, Jonathan 2026-10-12).
    ? `${Math.round(historicalTimelinePanelHeightPx + timelineDockGapPx + (bottomSheetBarPx > 0 ? timelineDockGapPx : PANEL_CLEARANCE_GAP_PX) + profileDockLift)}px`
    : `calc(13rem + ${profileDockLift}px)` // panel hasn't reported a real height yet (first paint) — reasonable fallback
  // On the phone sheet the gap above the collapsed bar is the sheet's 8 px
  // (timelineDockGapPx), as between the stacked controls; 16 elsewhere.
  const minimapBottomOffset = !historicalTimelineActive
    ? `${timelineDockGapPx + profileDockLift}px`
    : state.historicalTimelineCollapsed
      // HistoricalTimelineToggle sits at bottom-4 (16px) with h-10 (40px) —
      // its own top edge is already 56px up from the viewport bottom, so the
      // minimap needs 56px + the same 16px gap every other clearance here
      // uses, not just 56px (which put the minimap flush against the toggle
      // button with zero gap between them).
      // On the sheet both gaps are 8: 8 + 40 + 8 = 56 px.
      ? `${timelineDockGapPx * 2 + 40 + profileDockLift}px`
      : measuredPanelClearance
  // Bottom-right corner (attribution+scale) needs the same historical-panel
  // clearance reasoning as the minimap above, since it also docks off the
  // bottom edge.
  const scaleBottomOffset = historicalTimelineVisible ? measuredPanelClearance : `${timelineDockGapPx + profileDockLift}px`
  const sidebarFootprintPx = getSidebarFootprintPx(isSidebarOpen, isMobile, isBottomSheet)
  // The side margin of the floating edge controls: 4 px on the phone-portrait
  // sheet layout (src/index.css drops the corner controls' own 16 px side
  // margins there, so the scale bar and the info button are 4 px from the
  // edge, not 16 + 16), 16 px elsewhere.
  const ctrlSideMarginPx = isBottomSheet ? BOTTOM_SHEET_EDGE_MARGIN_PX : MAP_CTRL_EDGE_MARGIN_PX
  const scaleRightOffset = sidebarFootprintPx > 0 ? `${sidebarFootprintPx}px` : `${ctrlSideMarginPx}px`

  const availableSplitWidth = Math.max(0, splitContainerWidth - (isSidebarOpen && !isMobile ? sidebarFootprintPx : 0))
  // Pixel x-position of the overlay drag pill/gutter, in the same coordinate
  // space as pane.left/width (0 = container's own left edge) — used both for
  // the clip-path percentage below (overlay imagery blend) and for sizing
  // each side's own border rect directly (see the border render below).
  const overlayGutterPx = availableSplitWidth * clamp(splitRatio, SPLIT_RATIO_OVERLAY_MIN, SPLIT_RATIO_MAX)
  // "overlay" clip-path's own coordinate space is a % of the FULL container
  // (not availableSplitWidth) — same derivation as the 2x1 side-by-side
  // boundary below, just expressed as a percentage instead of a pixel width.
  const overlayBoundaryPct = splitContainerWidth > 0 ? (overlayGutterPx / splitContainerWidth) * 100 : 0
  const grid: ViewId[][] = isSplit ? gridConfig.grid : [["A"]]
  const rows = grid.length
  // Under a tinted change composite B shows the complement of A's color
  // (border, tint); its stored color is untouched and returns with the mode.
  const borderColorFor = (side: ViewId) => effectiveSideColor(side, sideColorOverrides, tintedCompositeOn(state))

  // Every pane is ALWAYS absolutely positioned relative to splitContainerRef
  // — never a flex child, never nested inside a per-row wrapper — so
  // switching between split styles/grid layouts only ever changes an
  // existing pane's inline geometry (top/left/width/height/clip-path), never
  // its position in the JSX tree. React can then reuse the very same <Map>
  // instance (and its whole WebGL context/tile cache) across a mode switch
  // instead of unmounting and remounting every pane — which is what a
  // structurally-different-per-branch tree (a dedicated overlay branch vs. a
  // grid-of-rows branch) used to force. That remount was also the root cause
  // of a real crash: right after such a remount, this component's own
  // mapLoaded[side] could still read stale `true` from the just-unmounted
  // instance for one render, while the brand new instance's ref hadn't
  // attached yet — a bare `!` non-null assertion on that ref (elsewhere in
  // this file) then threw on `null.getMap()`.
  //
  // "overlay" panes both get the full container (0/0/100%/100%) — see the
  // per-pane clip-path/blend/opacity applied to B below — regardless of
  // gridConfig, which for "overlay" is always the forced "2x1" shape from
  // effectiveGridLayout above.
  interface PaneLayout { side: ViewId; rowIdx: number; colIdx: number; isLastCol: boolean; top: number; height: number; left: number; width: number }
  const paneLayouts: PaneLayout[] = []
  // Same "fixed rows + one that absorbs the remainder" pattern as columns
  // (below) — the LAST row (the one the historical timeline panel actually
  // docks along) gets whatever height is left over after every other row
  // takes an equal share of the height genuinely available (excluding the
  // timeline's own footprint), so its own VISIBLE (non-covered) portion ends
  // up the same height as every other row, instead of the timeline eating
  // visibly into a naively-equal 50/50 split.
  const availableSplitHeight = Math.max(0, splitContainerHeight - timelineBottomPaddingPx)
  const rowHeightPx = rows > 0 ? Math.round(availableSplitHeight / rows) : 0
  let rowCursorPx = 0
  for (let rowIdx = 0; rowIdx < rows; rowIdx++) {
    const row = grid[rowIdx]
    const cols = row.length
    const isLastRow = rowIdx === rows - 1
    const rowTop = rowCursorPx
    const rowHeight = isLastRow ? Math.max(0, splitContainerHeight - rowCursorPx) : rowHeightPx
    rowCursorPx += rowHeightPx
    let cursorPx = 0
    for (let colIdx = 0; colIdx < cols; colIdx++) {
      const isLastCol = colIdx === cols - 1
      let left: number, width: number
      if (isOverlaySplit) {
        left = 0
        width = splitContainerWidth
      } else {
        const colWidthPx = effectiveGridLayout === "2x1"
          ? Math.round(availableSplitWidth * clamp(splitRatio, SPLIT_RATIO_MIN, SPLIT_RATIO_MAX))
          : Math.round(availableSplitWidth / cols)
        left = cursorPx
        width = isLastCol ? Math.max(0, splitContainerWidth - cursorPx) : colWidthPx
        cursorPx += colWidthPx
      }
      paneLayouts.push({ side: row[colIdx], rowIdx, colIdx, isLastCol, top: rowTop, height: rowHeight, left, width })
    }
  }
  // Boundary between column 0 and 1 as a % of the full container — same
  // coordinate space overlayBoundaryPct uses, needed for the 2x1 side-by-side
  // SplitPill now that it's absolutely positioned too (see below) rather
  // than just landing in a flex gap between two siblings.
  const sideBySideBoundaryPct = splitContainerWidth > 0 && paneLayouts.length > 0
    ? (paneLayouts[0].width / splitContainerWidth) * 100
    : 0

  // "Show Capture Date" pill (Compare and Blend) — rendered as a SIBLING of
  // the pane divs (not nested inside one), positioned via that pane's own
  // geometry, specifically so it's never subject to an overlay pane's own
  // clip-path/opacity/blend (a UI label, unlike the border below, has no
  // reason to fade out or get clipped along with the underlying imagery).
  // "auto" resolves here, not in the nuqs default — split/blend views get the
  // full source + date pill out of the box, the single-map view stays clean.
  const effectiveCaptureDatePill = state.showCaptureDatePill === "auto"
    ? (isSplit ? "source-date" : "off")
    : state.showCaptureDatePill
  // With modes per view (vizSync off), the pill names the modes this view
  // draws that not every view draws, so the panes can be told apart.
  const distinctModesSuffix = (side: ViewId, leading = true): React.ReactNode => {
    if (state.vizSync !== false || !isSplit || state.pillModes === "never") return null
    // "always": every mode the view draws; "auto": the ones not every view draws.
    const names = state.pillModes === "always" ? allModeLabels(stateAny, side) : distinctModeLabels(stateAny, side, activeViewIds)
    // Kept in snapshots: the mode names are what tells the panes apart.
    return names.length ? <span className="text-muted-foreground">{leading ? " · " : ""}{names.join(", ")}</span> : null
  }
  // In a split, a pill names only what sets its view apart: the terrain
  // source when the views draw different terrains, the basemap (and date)
  // when they draw different basemaps. Same source everywhere: the letter
  // and the distinct modes carry the pill.
  const terrainIdOf = (side: ViewId): string => stateAny[`source${side}`] ?? state.sourceA
  // Historical imagery mode never names the terrain: the pill is about the
  // imagery there, whatever DEM sits under it (and the Pills setting is a
  // terrain-mode control).
  const terrainDiffers = !isHistoricalMode && isSplit && (state.pillTerrain === "always" || (state.pillTerrain === "auto" && new Set(activeViewIds.map(terrainIdOf)).size > 1))
  const basemapKeyOf = (side: ViewId): string => { const r = perViewResolved[side]; return r ? `${r.basemapSource}|${r.date ?? ""}` : "" }
  const basemapDiffers = isSplit && (state.pillBasemap === "always" || (state.pillBasemap === "auto" && new Set(activeViewIds.map(basemapKeyOf)).size > 1))
  // The basemap part of a view's pill: its name and its date.
  const basemapPillPartsFor = (side: ViewId): { name: string; dateLabel: string | null; hasKnownDate: boolean } | null => {
    const resolved = perViewResolved[side]
    if (!resolved?.basemapSource) return null
    // A view set by the raw address of a catalog item's file (basemapSourceB=
    // https://…/scene.tif, or a source of the user's reading it) is that item
    // once its catalog has loaded (lib/catalog-item-ref.ts itemRefOf): it
    // reads as the item does, "Planet Eyes on Heritage 2026 · 2026-01-03",
    // with the item's own date, not as the file name. Before that, the file
    // name. (Until 2026-12-14 only a view on the item's id got its label.)
    const itemRef = itemRefOf(resolved.basemapSource)
    const itemTick = itemRef !== resolved.basemapSource && isCatalogBasemapId(itemRef) ? catalogTick(itemRef) : undefined
    const itemBasemap = itemTick ? catalogBasemap(itemRef) : undefined
    if (itemTick && itemBasemap) {
      const dateLabel = new Date(itemTick.dateMs).toISOString().slice(0, 10)
      return { name: itemBasemap.name, dateLabel, hasKnownDate: true }
    }
    // A source of the user's with a capture date (read from its COG's header
    // or set in its dialog): its name and that date.
    const ownDated = customBasemapSources.find((s) => s.id === resolved.basemapSource && s.captureDate)
    if (ownDated?.captureDate) return { name: ownDated.name, dateLabel: ownDated.captureDate, hasKnownDate: true }
    // A non-historical basemap (Mapbox/HERE/Google Sat/OSM/plain Bing) has no
    // real per-tile capture date to show — rather than hiding the pill
    // entirely (which used to make it look like the feature just stopped
    // working the moment you switched off Historical Imagery), show it with
    // just the source name (no fabricated "Unknown" date to pad it out),
    // same as switching sources on a historical tick before any pill has
    // actually been chosen. Plain "esri" is the one exception: it's always
    // showing whichever Wayback release is currently newest, so
    // esriLiveDateMs (resolved once, above) stands in for a real per-view
    // date the same way TIMELINE_SOURCE_IDS ones already have.
    const isHistoricalDate = !!resolved.date && (TIMELINE_SOURCE_IDS.has(resolved.basemapSource) || isEliBasemapId(resolved.basemapSource) || isCatalogBasemapId(resolved.basemapSource))
    const isEsriLive = resolved.basemapSource === "esri" && !!esriLiveDateMs
    const isBingLive = resolved.basemapSource === "bing" && !!bingLiveDateMs
    const hasKnownDate = isHistoricalDate || isEsriLive || isBingLive
    const dateLabel = isBingLive ? new Date(bingLiveDateMs).toISOString().slice(0, 10)
      : isHistoricalDate ? new Date(resolved.date).toISOString().slice(0, 10)
      : isEsriLive ? new Date(esriLiveDateMs).toISOString().slice(0, 10)
      : null
    const sourceShortLabel = SOURCE_CONFIG[resolved.basemapSource]?.shortLabel
      ?? BASEMAP_SHORT_LABELS[resolved.basemapSource]
      // A custom/BYOD basemap has no entry in either table — show its
      // human-facing name, not its raw id slug.
      ?? customBasemapSources.find((s) => s.id === resolved.basemapSource)?.name
      // A catalog item not kept among the user's sources: its catalog's name.
      ?? (isCatalogBasemapId(resolved.basemapSource) ? catalogBasemap(resolved.basemapSource)?.name : undefined)
      ?? resolved.basemapSource
    return { name: sourceShortLabel, dateLabel, hasKnownDate }
  }
  // The poster's "Imagery date": view A's imagery and the day its pill shows,
  // when that imagery is drawn and has a known date.
  const posterImageryParts = (isHistoricalMode || state.showRasterBasemap) ? basemapPillPartsFor("A") : null
  const posterImageryDate = posterImageryParts?.hasKnownDate ? posterImageryParts.dateLabel : null
  const posterImageryName = posterImageryParts?.name ?? ""
  const posterImagery = useMemo(() => (posterImageryDate ? { date: posterImageryDate, name: posterImageryName } : null), [posterImageryDate, posterImageryName])
  // Every shown view's basemap label together: an item id stays only where
  // two views would read the same (lib/view-source-label.ts).
  const basemapLabelBySide = viewSourceLabels(Object.fromEntries(activeViewIds.map((side) => {
    const b = basemapPillPartsFor(side)
    return [side, b ? sourceLabelParts(b.name, b.hasKnownDate ? b.dateLabel : null) : null]
  })) as Partial<Record<ViewId, SourceLabelParts | null>>)
  const datePillFor = (pane: PaneLayout): React.ReactNode => {
    if (effectiveCaptureDatePill === "off") return null
    // The pill describes the BASEMAP source/date — in terrain mode that layer
    // only renders while the Raster Basemap viz mode is on, so labelling it
    // there would name imagery that isn't on screen.
    //
    // But the case that puts you there is a terrain split comparing two DEMs,
    // and that is exactly when you most want to know which pane is which. So
    // rather than nothing, fall back to naming the TERRAIN source: basemap
    // label whenever the basemap is actually drawn, terrain label otherwise.
    // Never a date — a DEM has no capture date to show.
    let baseLabel: string | null = null
    // The hover title: the full name (with the item id) when shortened.
    let fullLabel: string | null = null
    const basemapDrawn = isHistoricalMode || state.showRasterBasemap
    // Terrain is always per-view (sourceA..H, unconditionally), unlike a
    // basemap, which is only per-view behind basemapPerView — so this is a
    // plain lookup rather than a viewFieldName() call.
    const terrainId = terrainIdOf(pane.side)
    const terrainLabel = terrainId && terrainId !== "none" ? terrainShortLabel(terrainId, withWorldwideDefaults(customTerrainSources)) : null
    const resolved = perViewResolved[pane.side]
    if (!isSplit) {
      // Single view: the basemap when drawn, the terrain otherwise.
      if (!basemapDrawn) { if (!terrainLabel) return null; baseLabel = terrainLabel }
      else if (!resolved || !resolved.basemapSource) return null
    } else if (!basemapDrawn || !basemapDiffers || !resolved?.basemapSource) {
      // Only what differs; the basemap part below is skipped.
      baseLabel = terrainDiffers ? terrainLabel : null
      if (!baseLabel && !distinctModesSuffix(pane.side) && state.vizSync !== false) return null
    }
    if (baseLabel === null && (!isSplit || basemapDiffers) && resolved?.basemapSource) {
      // The rule of lib/view-source-label.ts: title · date, the date once,
      // an item id only when two views need it; the full name on hover.
      const own = basemapLabelBySide[pane.side]
      const pillDate = basemapPillPartsFor(pane.side)
      baseLabel = !pillDate?.hasKnownDate || effectiveCaptureDatePill === "source-date" ? own?.label ?? null : pillDate.dateLabel
      fullLabel = own && own.full !== own.label ? own.full : null
      if (isSplit && terrainDiffers && terrainLabel) {
        baseLabel = `${terrainLabel} · ${baseLabel}`
        if (fullLabel) fullLabel = `${terrainLabel} · ${fullLabel}`
      }
    }
    if (!baseLabel && !isSplit) return null
    baseLabel = baseLabel ?? ""
    // Split views name their pane in the pill itself ("B: Bing · 1999-01-15",
    // the letter being on-screen only: a snapshot shows "Bing · 1999-01-15"),
    // uncoloured. The pill doubles as the view selector for the timeline
    // (timelineActiveSideAtom: the selected view's label is bold, its handle
    // gets a second circle, the arrow keys act on it), and B-H carry a small
    // swap-with-A button after the label - drawing and most tools only work
    // on view A. Bold and the button are interface state, not content: they
    // are stripped from snapshots (data-snapshot-plain / data-snapshot-ignore,
    // see captureMapScreenshot).
    const label = baseLabel
    // The letter is followed by ": " whenever anything follows it: the
    // modes alone used to read "AHillshade", "BBasemap".
    const modesSuffix = distinctModesSuffix(pane.side, !!label)
    // Any split: a pill click selects the view (bold, a touch larger), a
    // second click deselects. With a view selected, per-view mode toggles
    // in the sidebar collapse to that view's single button. In historical
    // mode the click also arms the timeline's arrow keys for the view.
    const timelineSelectable = isSplit && historicalTimelineVisible && !!state.basemapPerView
    const selectable = isSplit
    const selected = (timelineSelectable && timelineActiveSide === pane.side && !timelineActiveOverlay) || activeView === pane.side
    const onPillClick = () => {
      // The pane's pill selects the view's basemap handle on the timeline.
      if (timelineSelectable) { setTimelineActiveSide(pane.side); setTimelineActiveOverlay(null) }
      setActiveView((cur) => (cur === pane.side ? null : pane.side))
    }
    const bottomClearance = historicalTimelineVisible ? measuredPanelClearance : timelineBottomPaddingPx > 0 ? `${timelineBottomPaddingPx + 8}px` : "0.5rem"
    // The rightmost column's own pane DOM box intentionally extends under the
    // floating sidebar (see paneLayouts/mapPaddingFor above) so its VISIBLE
    // portion matches every other pane's — centering on the full (partly
    // hidden) pane width would drift the pill rightward under the sidebar as
    // it opens, so center on the actually-visible width instead.
    const visiblePaneWidth = (!isOverlaySplit && pane.isLastCol && isSidebarOpen && !isMobile)
      ? Math.max(0, pane.width - sidebarFootprintPx)
      : pane.width
    let positionStyle: React.CSSProperties
    if (isOverlaySplit) {
      // Center each pane's pill in ITS OWN visible half, same boundary
      // (overlayGutterPx) and same sidebar-aware right edge
      // (availableSplitWidth) the colored borders already split on — A's and
      // B's panes share the exact same full-bleed rect, so `pane.left` is
      // identical for both, which used to mean their pills always landed
      // stacked at the shared left edge (worked around with a 28px vertical
      // offset, but read as an arbitrary stack rather than "which half of
      // the screen is A vs B" the way the border split already does).
      // Deliberately plain arithmetic on the same pixel values the borders
      // use, NOT tied to the clip-path polygon itself — the clip-path lives
      // on the pane's imagery; this pill is a sibling that was never
      // subject to it and doesn't need to reason about it either.
      const centerPx = pane.side === "A" ? overlayGutterPx / 2 : (overlayGutterPx + availableSplitWidth) / 2
      positionStyle = { left: `${centerPx}px`, bottom: bottomClearance, transform: "translateX(-50%)" }
    } else if (rows === 1) {
      positionStyle = { left: `${pane.left + visiblePaneWidth / 2}px`, bottom: bottomClearance, transform: "translateX(-50%)" }
    } else if (pane.rowIdx === rows - 1) {
      // Last row: anchored to ITS OWN true bottom (clearing the timeline),
      // not the seam with the row above — now that the border/timeline
      // clamping this pill's positioning shares (paneLayouts/mapPaddingFor
      // above) is correct, the last row's own visible area has real room at
      // its bottom for this, and it reads better as a normal per-row
      // caption than crowding both rows' pills onto the same middle seam.
      positionStyle = { left: `${pane.left + visiblePaneWidth / 2}px`, bottom: bottomClearance, transform: "translateX(-50%)" }
    } else {
      // Non-last row: anchored to THIS row's own bottom edge (the seam with
      // the row below), not the shared container's — "bottom: 0.5rem" used
      // to mean 0.5rem above the whole grid's bottom edge (i.e. under the
      // timeline/last row), landing this row's pill deep inside the bottom
      // row instead of near its own seam.
      positionStyle = { left: `${pane.left + visiblePaneWidth / 2}px`, top: `${pane.top + pane.height - 8}px`, transform: "translate(-50%, -100%)" }
    }
    return (
      <div
        key={`date-${pane.side}`}
        className={cn(
          "absolute z-10 rounded-full bg-background/90 backdrop-blur-sm border border-border px-2 py-0.5 text-[11px] font-medium tabular-nums shadow-sm flex items-center gap-1.5 max-w-[85%] min-w-0",
          !isSplit && "pointer-events-none",
        )}
        style={positionStyle}
      >
        {selectable ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span data-snapshot-plain data-timeline-side-select="" onClick={onPillClick} title={fullLabel ?? label ?? undefined} className={cn("cursor-pointer block min-w-0 truncate", activeView === pane.side ? "font-bold text-[1.08em]" : selected && "font-bold")}>
                  {isSplit && <span data-snapshot-ignore>{label || modesSuffix ? `${pane.side}: ` : pane.side}</span>}
                  {label}{modesSuffix}
                </span>
              }
            />
            <TooltipContent><p>{activeView === pane.side ? "Selected: per-view mode toggles act on this view. Click again to deselect." : timelineSelectable ? "Click to select this view: per-view mode toggles and the timeline's arrow keys act on it" : "Click to select this view: per-view mode toggles act on it alone"}</p></TooltipContent>
          </Tooltip>
        ) : (
          <span data-snapshot-plain title={fullLabel ?? label ?? undefined} className={cn("block min-w-0 truncate", selected && "font-bold")}>
            {isSplit && <span data-snapshot-ignore>{label || modesSuffix ? `${pane.side}: ` : pane.side}</span>}
            {label}{modesSuffix}
          </span>
        )}
        {activeView === pane.side && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button type="button" data-snapshot-ignore onClick={() => setActiveView(null)} className="cursor-pointer text-muted-foreground hover:text-foreground" aria-label="Deselect this view">
                  <X className="h-3 w-3" />
                </button>
              }
            />
            <TooltipContent><p>Deselect this view (Esc): per-view toggles go back to the view grid</p></TooltipContent>
          </Tooltip>
        )}
        {isSplit && (pane.side !== "A" || activeViewIds.length === 2) && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-snapshot-ignore
                  // On B-H: swap with A. On A, only with exactly two views (overlay,
                  // 2x1), where "the other one" is unambiguous.
                  onClick={() => { const other = pane.side === "A" ? activeViewIds.find((v) => v !== "A")! : pane.side; setState(permuteViewsUpdates(stateAny, [other, "A"], ["A", other])) }}
                  className="cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                </button>
              }
            />
            <TooltipContent><p>{pane.side === "A" ? `Swap views A and ${activeViewIds.find((v) => v !== "A")}` : `Swap view ${pane.side} with view A (view A is the reference: the minimap follows it)`}</p></TooltipContent>
          </Tooltip>
        )}
      </div>
    )
  }

  if (!mapLibreReady) return null

  return (
    // `fixed` + viewport insets instead of `relative`/`w-full` with a raw
    // `100vh` height — 100vh measures the FULL window height regardless of
    // any scrollbar reservation, so in normal document flow (this div's own
    // content contributing to body's scrollable height) it's always >= the
    // true available client height the moment any scrollbar exists at all,
    // which then never lets that scrollbar go away — a self-sustaining
    // feedback loop (confirmed live: both scroll axes short by exactly the
    // scrollbar's own width, only in single-view/split-off layouts where
    // nothing else happened to be forcing a similar overflow already).
    // `fixed` removes this div from document flow entirely, so it can never
    // contribute to body's own scroll size no matter how its height is
    // computed.
    //
    // `inset-0` on EVERY platform (mobile included) — this div is the single
    // "bottom edge" reference for the whole app. The old mobile branch sized
    // it to `--vh * 100` (a JS copy of window.innerHeight) while the timeline
    // panel/minimap stayed `fixed bottom-0` against the layout viewport —
    // two different bottoms that drift apart whenever mobile browser chrome
    // animates or the resize event lags, which is what made panel/minimap/
    // scalebar alignment unreliable on phones. `bottom: 0` on a fixed element
    // already tracks the browser's dynamic toolbars natively (same edge the
    // overlays used), so anchoring the root to it too — and hanging every
    // bottom overlay off this root with `absolute` — keeps them all glued to
    // one shared edge with no JS resize plumbing at all.
    <div className="fixed inset-0 overflow-hidden">
      {/* data-snapshot-root: what the Snapshot tool captures (see
          captureMapScreenshot) - every pane plus the pills/borders below. */}
      <div ref={splitContainerRef} data-snapshot-root className="absolute inset-0">
        {paneLayouts.map((pane) => {
          const isBlendedOverlayPane = isOverlaySplit && pane.side === "B"
          // The composites (grid-layouts' COMPOSITE_BLEND_MODES):
          // this view's boxes, over the part of the view the wipe shows
          // blended (all of B's clipped pane; A right of the boundary, so A
          // alone stays in its own colors left of it).
          const composite = isOverlaySplit && state.splitBlendModeEnabled ? compositeSteps(state.splitBlendMode, pane.side, borderColorFor("A")) : null
          // The edges composite: the filter goes on the pane's canvas
          // container (index.css, [data-composite-edges]), not on the pane,
          // whose controls it would redraw too.
          const edges = composite && compositeUsesEdges(state.splitBlendMode) ? (pane.side === "A" ? EDGE_FILTER_A_ID : EDGE_FILTER_ID) : undefined
          return (
            <div
              key={pane.side}
              data-composite-edges={edges}
              className={cn(
                "absolute",
                // No bottom-left targeting here anymore — the minimap is a
                // plain floating div now (see the fixed-position render
                // below), not a per-pane maplibre control corner.
                pane.side === bottomRightViewId && "[&_.maplibregl-ctrl-bottom-right]:!bottom-[var(--scale-offset)] [&_.maplibregl-ctrl-bottom-right]:!right-[var(--scale-right-offset)] [&_.maplibregl-ctrl-bottom-right]:transition-[bottom,right] [&_.maplibregl-ctrl-bottom-right]:duration-200",
              )}
              style={{
                top: pane.top,
                height: pane.height,
                left: pane.left,
                width: pane.width,
                // Only set while a side/bottom panel is actually opening or
                // closing — see panelGeometryTransition. Never during a split-
                // pill drag or a window resize, which must track 1:1.
                transition: panelGeometryTransition,
                clipPath: isBlendedOverlayPane ? `polygon(${overlayBoundaryPct}% 0%, ${overlayBoundaryPct}% 100%, 100% 100%, 100% 0%)` : undefined,
                mixBlendMode: isBlendedOverlayPane ? ((state.splitBlendModeEnabled ? splitBlendCss(state.splitBlendMode) : "normal") as React.CSSProperties["mixBlendMode"]) : undefined,
                opacity: isBlendedOverlayPane ? state.overlayOpacity : undefined,
                // B on a compositor layer of its own, always. Without it,
                // switching a composite on while the map is idle
                // (blending was off, the boxes and B's blend mode arrive in
                // one frame) left Chrome blending B against a stale backdrop:
                // A's boxes were ignored until something else invalidated B
                // (checked in Chrome, 2026-11-26).
                willChange: isBlendedOverlayPane ? "opacity" : undefined,
                ...({ "--scale-offset": scaleBottomOffset, "--scale-right-offset": scaleRightOffset } as React.CSSProperties),
              }}
              // Records which view the terrain settle should treat as
              // authoritative (see lastInteractedViewRef). Capture phase, and on
              // the PANE rather than the canvas, so it registers before any
              // handler inside can stop propagation, and so a press on a pane's
              // controls counts as "this is the view I'm working in" too. In
              // overlay the top pane's clip-path also clips hit-testing, so a
              // press left of the wipe boundary correctly attributes to A and
              // one right of it to B.
              onPointerDownCapture={() => { lastInteractedViewRef.current = pane.side }}
            >
              {renderMap(stateAny[sourceFieldName(pane.side)], pane.side)}
              {/* The composite's fills, each a box with its own
                  mix-blend-mode (desaturate: grey as "saturation"; invert:
                  white as "difference"; tint or halve: "multiply"). Plain
                  blended boxes, so it works wherever the blend modes do; the
                  wrapper must not be a stacking context, or the boxes would
                  blend with nothing. Left out of the snapshot's DOM pass:
                  compositeViews repeats the fills on the canvases, read
                  from data-composite-steps. */}
              {composite && (
                <div data-snapshot-ignore data-composite-steps={JSON.stringify(composite)} data-composite-filter={edges ? EDGE_FILTER_ID : undefined}
                  className="absolute inset-y-0 right-0 pointer-events-none" style={{ left: pane.side === "A" ? `${overlayBoundaryPct}%` : 0 }}>
                  {composite.map((step, i) => <div key={i} className="absolute inset-0" style={{ background: step.color, mixBlendMode: step.blend }} />)}
                </div>
              )}
            </div>
          )
        })}
        {/* Colored borders render as their own sibling layer, NOT nested
            inside the pane div above — that pane div is exactly the element
            mix-blend-mode gets applied to for the overlay's blended pane, and
            mix-blend-mode on a parent blends its entire rendered subtree
            (children included) as one group against whatever's behind it.
            Nesting the border there made it pick up the blend mode too
            (e.g. a colorful "difference" border), which was never the intent
            — blend modes are for comparing imagery, not for the frame
            around it. Rendered as a flat map here instead, at the same
            level as the date pills below, so borders always draw in their
            own true color regardless of the pane's blend mode. */}
        {/* Both app modes: the per-side colors match the swatches in Compare
            and Blend's Advanced block, and (in historical mode) the pill
            colors on the timeline. */}
        {colorizeMapBorders && isSplit && paneLayouts.map((pane) => {
          // Inset (not flush with the pane edge, unless
          // colorizeMapBordersInsetAtom is off — see insetPx below) so it
          // reads as a frame rather than colliding with maplibre's own
          // corner controls. Two adjustments beyond a plain inset:
          // - Overlay: each pane's border rect is sized to end/start
          //   exactly at the drag pill's own x position (overlayGutterPx)
          //   instead of the pane's real edge — a plain inset would trace
          //   A's FULL shared rect (both overlay panes span the whole
          //   container) while B's is already visually cropped by its own
          //   clip-path, reading as inconsistent. This sizes each side's
          //   border independently instead of clipping a single
          //   shared-rect border down to size.
          // - Side-by-side/grid: the last column/row's own pane DOM box
          //   intentionally extends past the visible area (under the
          //   floating sidebar / historical timeline panel — see the
          //   paneLayouts and mapPaddingFor comments above) so its VISIBLE
          //   portion matches every other pane's. A plain inset would then
          //   draw the border partway under the sidebar/timeline instead of
          //   right at the edge actually visible — pull the right/bottom
          //   edge in by exactly that hidden extension instead.
          // - Overlay ALSO needs that same sidebar/timeline pull-in on top
          //   of its own gutter clamp above — both of its panes are
          //   full-bleed to the container's real edges (paneLayouts gives
          //   overlay panes the full splitContainerWidth/Height regardless
          //   of column/row), so B's right edge and both panes' bottom
          //   edges extend under the sidebar/timeline exactly like
          //   side-by-side's last column/row does. Every pane in overlay is
          //   effectively "the last column of the last row" at once, so the
          //   clamp applies unconditionally rather than checking
          //   isLastCol/bottomRowViews (which only mean something for a
          //   real multi-column/row grid).
          // Every pane always draws its own FULL-width border on all 4
          // sides, inset or not — a shared seam between two adjacent panes
          // (any inner grid line, or overlay's own gutter) therefore reads
          // as visibly thicker than an outer edge, which only ever has ONE
          // pane's border: intentional, per request — the doubled seam
          // reads as "this is a real boundary between two views," not a
          // rendering glitch. insetPx/fullWidth are kept even numbers
          // specifically so this and the seam math both land on whole
          // pixels, no half-pixel blur either mode.
          const insetPx = colorizeMapBordersInset ? 3 : 0
          const fullWidth = colorizeMapBordersInset ? 2 : 4
          return (
            <div
              key={`border-${pane.side}`}
              className="absolute pointer-events-none"
              style={{ top: pane.top, left: pane.left, width: pane.width, height: pane.height, transition: panelGeometryTransition }}
            >
              <div
                className={cn("pointer-events-none absolute", colorizeMapBordersInset ? "rounded-sm" : "rounded-none")}
                style={{
                  borderColor: borderColorFor(pane.side),
                  borderStyle: "solid",
                  borderWidth: fullWidth,
                  // The right/bottom edges are pulled in by the sidebar and
                  // timeline footprints directly, so they need the same
                  // transition as the pane rect or the border would arrive at
                  // its new edge before the pane it outlines does.
                  transition: panelGeometryTransition,
                  top: insetPx,
                  left: isOverlaySplit && pane.side === "B" ? overlayGutterPx + insetPx : insetPx,
                  right: isOverlaySplit && pane.side === "A"
                    ? (splitContainerWidth - overlayGutterPx) + insetPx
                    : insetPx + (((isOverlaySplit || pane.isLastCol) && isSidebarOpen && !isMobile) ? sidebarFootprintPx : 0),
                  bottom: insetPx + ((isOverlaySplit || bottomRowViews.includes(pane.side)) ? timelineBottomPaddingPx : 0),
                }}
              />
            </div>
          )
        })}
        {paneLayouts.map(datePillFor)}
        {/* The elevation profile, when docked: across the bottom of the map
            area, clear of the left map controls, the sidebar and the timeline. */}
        <ProfileDock isMobile={isMobile} rightOffset={isSidebarOpen && !isMobile ? "26rem" : "1rem"} />
        {/* Static (non-interactive) seams between fixed columns/rows — every
            grid layout except 2x1 (which gets the draggable SplitPill
            instead, just below) and overlay (no seam at all, panes fully
            overlap). */}
        {!isOverlaySplit && effectiveGridLayout !== "2x1" && paneLayouts.filter((p) => !p.isLastCol).map((p) => (
          <div key={`vdiv-${p.side}`} className="absolute w-px bg-border" style={{ top: p.top, height: p.height, left: p.left + p.width, transition: panelGeometryTransition }} />
        ))}
        {/* Positioned from the next row's own (possibly taller, see
            availableSplitHeight above) top — NOT an even 1/rows percentage —
            so the seam lines up with the real row boundary. */}
        {!isOverlaySplit && rows > 1 && Array.from({ length: rows - 1 }, (_, i) => {
          const nextRowTop = paneLayouts.find((p) => p.rowIdx === i + 1)?.top ?? 0
          return <div key={`hdiv-${i}`} className="absolute left-0 right-0 h-px bg-border" style={{ top: nextRowTop, transition: panelGeometryTransition }} />
        })}
        {effectiveGridLayout === "2x1" && (
          isOverlaySplit ? (
            <SplitPill
              ratio={splitRatio}
              onRatioChange={setSplitRatio}
              availableWidthPx={availableSplitWidth}
              min={SPLIT_RATIO_OVERLAY_MIN}
              max={SPLIT_RATIO_MAX}
              leftPercent={overlayBoundaryPct}
              leftTransition={panelGeometryTransition}
              opacity={state.overlayOpacity}
              onOpacityChange={(v) => setState({ overlayOpacity: v })}
            />
          ) : (
            <SplitPill
              ratio={splitRatio}
              onRatioChange={setSplitRatio}
              availableWidthPx={availableSplitWidth}
              min={SPLIT_RATIO_MIN}
              max={SPLIT_RATIO_MAX}
              leftPercent={sideBySideBoundaryPct}
              leftTransition={panelGeometryTransition}
            />
          )
        )}
      </div>
      <IteratorChevrons
        leftPx={ctrlSideMarginPx}
        rightPx={sidebarFootprintPx > 0 ? sidebarFootprintPx + ctrlSideMarginPx : ctrlSideMarginPx}
        bottomPx={timelineBottomPaddingPx}
      />
      <LightControlOverlay state={state} setState={setState} mapRef={mapRefs.A} />
      {/* The edges composite's two filters (grid-layouts' edgeFilterPrimitives):
          the whole picture for B, and for A the edges right of the wipe
          only, merged over the untouched picture, so A alone keeps its
          colors left of it. Units are CSS pixels of the filtered element
          (A's canvas container fills the split container), which is why the
          wipe's position is given in pixels. */}
      {isOverlaySplit && state.splitBlendModeEnabled && compositeUsesEdges(state.splitBlendMode) && (
        <svg aria-hidden width="0" height="0" className="absolute pointer-events-none">
          <filter id={EDGE_FILTER_ID} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB"
            dangerouslySetInnerHTML={{ __html: edgeFilterPrimitives() }} />
          <filter id={EDGE_FILTER_A_ID} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB"
            dangerouslySetInnerHTML={{ __html: edgeFilterPrimitives()
              + `<feOffset in="edges" x="${overlayGutterPx.toFixed(1)}" width="${Math.max(0, splitContainerWidth - overlayGutterPx).toFixed(1)}" result="right"/>`
              + `<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="right"/></feMerge>` }} />
        </svg>
      )}
      {/* One instance per non-A active view — overlay only ever has B, but
          grid/side-by-side can have up to G (B..H), each independently
          matched onto A. */}
      {isSplit && activeViewIds.filter((side) => side !== "A").map((side) => (
        <HistogramMatchFilter
          key={side}
          id={side}
          enabled={state.matchColorsToA}
          colorSpace={state.matchColorsColorSpace}
          referenceMapRef={mapRefs.A}
          targetMapRef={mapRefs[side]}
          referenceLoaded={!!mapLoaded.A}
          targetLoaded={!!mapLoaded[side]}
        />
      ))}
      {/* A plain floating div (not a per-map maplibre IControl) — positioned
          via the SAME minimapBottomOffset already used for the old
          in-map-corner version, so it correctly clears the historical
          timeline panel's own height regardless of grid shape, instead of
          always sitting at view A's own bottom-left (the row 0/row 1 seam in
          a 2-row grid, nowhere near the timeline). `absolute` (against the
          root app surface), not `fixed` (against the layout viewport) — so
          its bottom edge is the exact same edge the panes/scalebar and the
          timeline panel anchor to, which is what keeps all three aligned on
          mobile where the two frames can differ. */}
      {!activeProjectConfig?.hideMapControls?.includes("minimap") && (
        <div className="absolute z-10" style={{ bottom: minimapBottomOffset, left: `${ctrlSideMarginPx}px` }}>
          <MinimapInternal
            parentMap={mapRefs.A.current?.getMap()}
            position="bottom-left"
            mode="dynamic"
            initBounds={[[-150, -30], [150, 50]]}
            zoomLevelOffset={-6}
            interactive={true}
            interactions={{
              dragPan: true,
              scrollZoom: true,
              boxZoom: true,
            }}
            width={260}
            height={180}
            showFrustum={false}
            minimized={state.minimapMinimized}
            onMinimizedChange={(v) => setState({ minimapMinimized: v })}
            footprintFillPaint={{
              "fill-color": "#3b82f6",
              "fill-opacity": 0.15,
            }}
            footprintLinePaint={{
              "line-color": "#2563eb",
              "line-width": 2.5,
            }}
            frustumFillPaint={{
              "fill-color": "#f59e0b",
              "fill-opacity": 0.2,
            }}
            frustumLinePaint={{
              "line-color": "#ea580c",
              "line-width": 2,
              "line-dasharray": [3, 2],
            }}
            style={{
              version: 8,
              sources: {
                basemap: {
                  type: "raster",
                  tiles: [
                    "https://server.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false"
                  ],
                  tileSize: 256,
                },
              },
              layers: [
                {
                  id: "basemap",
                  type: "raster",
                  source: "basemap",
                },
              ],
            }}
          />
        </div>
      )}
      <HistoricalTimelinePanel state={state} setState={setState} mapRef={mapRefs.A} viewMapRefs={mapRefs} />
      {historicalTimelineActive && state.historicalTimelineCollapsed && (
        <HistoricalTimelineToggle onExpand={() => setState({ historicalTimelineCollapsed: false })} widthPx={state.minimapMinimized ? 40 : undefined} bottomPx={timelineDockGapPx + profileDockLift} leftPx={ctrlSideMarginPx} />
      )}
      <TerrainControlPanel
        state={state}
        setState={setState}
        getMapBounds={getMapBounds}
        mapRef={mapRefs.A}
        viewMapRefs={viewMapRefList}
      />
      <PosterExport
        mapRef={mapRefs.A} place={state.place} terrainSourceId={isHistoricalMode ? null : state.sourceA}
        tilted={state.viewMode !== "2d" || (state.pitch ?? 0) > 0.5 || Math.abs(state.bearing ?? 0) > 0.01}
        imagery={posterImagery} split={isSplit} rem={state.appMode === "rem"} padding={basePaddingFor("A")}
      />
      <ToastHost />
    </div>
  )
}