import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { useState, useCallback, useRef, useEffect, useMemo } from "react"
import { useViewMaps } from "@/lib/use-view-maps"
import { VIEW_IDS, SIDE_COLORS, sourceFieldName, type ViewId } from "@/lib/grid-layouts"
import { getSidebarFootprintPx, sideColorOverridesAtom } from "@/lib/layout-constants"
import { useIsBottomSheet, useIsMobile } from "@/hooks/use-mobile"
import { PIN_LABEL_OFFSET_PX, pinElevationText, pinLabelSide } from "@/lib/pin-label"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { PanelBottomOpen, PanelBottomClose } from "lucide-react"
import * as maplibregl from "maplibre-gl"
import type { MapMouseEvent } from "maplibre-gl"
import type { MapRef } from "react-map-gl/maplibre"
import type { TerraDraw } from "terra-draw"
import { distance as turfDistance } from "@turf/turf"
import { Section } from "./controls-components"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

import { isSidebarOpenAtom } from "./TerrainControlPanel"
import { customTerrainSourcesAtom, elevationPickerPointsAtom, elevationPickerActiveAtom, elevationPickerModeAtom, mapboxKeyAtom, maptilerKeyAtom, titilerEndpointAtom, profileDockedAtom, profileChartAtom, profileHoverIndexAtom, profileColorBySlopeAtom, profileSlopeSchemeAtom } from "@/lib/settings-atoms"
import { useClientDemUpstream } from "@/components/LayersAndSources/MapSources"
import { activeDrawModeAtom } from "./TerraDrawSystem"
import { drawClaimsClicks } from "@/lib/map-click-tools"
import { getClientExportSource, type ClientExportSource } from "@/lib/client-export"
import { queryTerrainElevationAtPoint, sampleClientElevationAtPoint, sampleClientElevationPath, sampleClientElevationWindow, viewTileZoom, type ProfilePoint } from "@/lib/elevation-query"
import { computePointMetrics, type DemWindow } from "@/lib/point-metrics"
import { PointMetricsTable } from "./point-metrics-table"
import { buildLrmProtocolUrl, lrmFetchTileBlob, lrmMetricOf, type LrmMetric } from "@/lib/lrm-protocol"
import type { UpstreamEncoding } from "@/lib/normal-derived-protocol"
import { ElevationProfileChart, SlopeLegend, computeLineOfSight } from "./elevation-profile-chart"
import { PlaneSlicerFields } from "./plane-slicer-fields"
import { ElevationReferenceToggle } from "./elevation-reference-toggle"
import { track } from "@/lib/analytics"
import { fetchRoute, resamplePath, type RoutingEngine, type RoutingProfile } from "@/lib/routing"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tip } from "@/components/ui/tooltip"
import { styleOf } from "@/lib/maplibre-internals"
import { SLOPE_SCHEMES, slopeLineGradient, slopeScheme } from "@/lib/profile-slope"

const PROFILE_SAMPLES = 160

interface PickedPoint {
  lng: number
  lat: number
  elevation: number | null
  error?: string
  /** The view the point was clicked on: its elevation is read from that
   *  view's terrain source. Absent (a seeded point) means view A. */
  view?: string
}

const MARKER_COLORS = ["#3b82f6", "#ef4444"]
// The pins, in the theme's main color: the point or a profile's start full,
// its end with an open centre (the chart's two end dots are the same).
const PIN_FILLS = ["var(--primary)", "radial-gradient(circle, var(--background) 0 2px, var(--primary) 2.5px)"]

// Perceptual (magma) ramp for coloring the draped line by elevation, normalized
// to the line's own min/max so even a short line with little relief still shows a
// full gradient. line-gradient only accepts ["line-progress"] as input, so the
// color at each vertex is precomputed here rather than expressed as a data-driven
// ["get", "elevation"] ramp in the style.
const ELEV_RAMP: [number, [number, number, number]][] = [
  [0.0, [0, 0, 4]],
  [0.25, [81, 18, 124]],
  [0.5, [183, 55, 121]],
  [0.75, [252, 137, 97]],
  [1.0, [252, 253, 191]],
]
function elevationColor(t: number): string {
  const x = Math.min(1, Math.max(0, t))
  for (let i = 1; i < ELEV_RAMP.length; i++) {
    if (x <= ELEV_RAMP[i][0]) {
      const [t0, c0] = ELEV_RAMP[i - 1]
      const [t1, c1] = ELEV_RAMP[i]
      const f = (x - t0) / (t1 - t0)
      const mix = (j: number) => Math.round(c0[j] + (c1[j] - c0[j]) * f)
      return `rgb(${mix(0)},${mix(1)},${mix(2)})`
    }
  }
  const last = ELEV_RAMP[ELEV_RAMP.length - 1][1]
  return `rgb(${last[0]},${last[1]},${last[2]})`
}

// Rewrites a client DEM source into one that samples LRM (height above/below
// the local neighborhood mean) instead of raw elevation — same lib/lrm-
// protocol.ts computation Relief Visualization/Plane Slicer already use, just
// sampled client-side by point/path instead of rendered as a map layer.
// There's no 3D-mesh equivalent for this (map.queryTerrainElevation() only
// ever reflects the real terrain), so LRM mode always samples this way
// regardless of view mode — see sampleElevation/computeProfile below. Only
// terrainrgb/terrarium sources are supported (mirrors lib/lrm-protocol.ts's
// own upstream-encoding assumption); callers must exclude "cog" first.
function toLrmClientSource(source: ClientExportSource, lrmRadius: number, lrmMetric?: LrmMetric): ClientExportSource {
  const upstreamEncoding: UpstreamEncoding = source.type === "terrarium" ? "terrarium" : "mapbox"
  return {
    type: "terrarium", // lrmProtocol always re-encodes its output as Terrarium
    url: buildLrmProtocolUrl(source.url, upstreamEncoding, source.tileSize, lrmRadius, lrmMetric),
    tileSize: source.tileSize,
    maxzoom: source.maxzoom,
  }
}

export const ElevationPickerSection: React.FC<{
  state: AppState
  setState: SetAppState
  mapRef: React.RefObject<MapRef | null>
  /** Every view's map ref (A..H): clicks are taken, and the markers and the
   *  line drawn, on all the views on screen. A point's elevation is sampled
   *  from the terrain source of the view it was clicked on. */
  viewMapRefs?: React.RefObject<MapRef | null>[]
  draw: TerraDraw | null
  isOpen: boolean
  onOpenChange: (open: boolean) => void
}> = ({ state, setState, mapRef, viewMapRefs, isOpen, onOpenChange }) => {
  const maps = useViewMaps(mapRef, viewMapRefs)
  const [isActive, setIsActive] = useAtom(elevationPickerActiveAtom)
  // Two tools on the one switch atom (so the click-tool arbiter,
  // lib/map-click-tools.ts, sees one Elevation Picker): "point" reads one
  // point, each click replacing it, with the terrain's values there;
  // "profile" is the two-point profile / route below.
  const [pickerMode, setPickerMode] = useAtom(elevationPickerModeAtom)
  const pickerModeRef = useRef(pickerMode)
  pickerModeRef.current = pickerMode
  const pointOn = isActive && pickerMode === "point"
  const profileOn = isActive && pickerMode === "profile"
  // Lifted to an atom so the walkthrough can place a worked pair (see
  // product-tour.tsx's TOOLS_STEPS); the sampling effect below fills in
  // whatever elevation a seeded point is missing, so seeding and clicking take
  // the same path.
  const [points, setPoints] = useAtom(elevationPickerPointsAtom)
  // Derived from the shared activeDrawModeAtom (TerraDrawSystem.tsx) rather
  // than a local mirror kept in sync via draw's own 'change' event — that
  // event only fires on feature store mutations, never from a bare
  // draw.setMode() call, so a listener-only copy goes stale the moment the
  // user switches back to Select without the store itself changing (e.g.
  // right after drawing something), permanently disabling this toggle.
  const activeDrawMode = useAtomValue(activeDrawModeAtom)
  // Select (editing drawings) or a drawing mode picked: this tool goes off
  // (lib/map-click-tools.ts; the drawing tools wait in "static" while it is on).
  const drawModeActive = drawClaimsClicks(activeDrawMode)
  // Profile / line-of-sight sub-tool: samples the DEM along the line between the
  // two picked points and charts it, flagging terrain that blocks the direct
  // sight line (with an optional equal mast/pole height at each end).
  // The Profile tool's "Line profile / sight" switch; the profile is only
  // ever sampled in the Profile tool.
  const [profileChartOn, setProfileChartOn] = useState(true)
  const profileMode = profileChartOn && pickerMode === "profile"
  const [profilePoints, setProfilePoints] = useState<ProfilePoint[]>([])
  const [profileLoading, setProfileLoading] = useState(false)
  const [poleHeight, setPoleHeight] = useState(0)
  // The sight line between the two points, the terrain above it in red and
  // the Clear / Blocked verdict: off by default, so that the profiles of a
  // split read by their view colours.
  const [showLineOfSight, setShowLineOfSight] = useState(false)
  // Lines and area in slope bands (lib/profile-slope.ts), kept across visits.
  const [colorBySlope, setColorBySlope] = useAtom(profileColorBySlopeAtom)
  // Which bands (default, hiking, road, avalanche), chart and map line alike.
  const [slopeSchemeId, setSlopeSchemeId] = useAtom(profileSlopeSchemeAtom)
  const activeSlopeScheme = slopeScheme(slopeSchemeId)
  // Draw the sampled line on the map itself (draped over the terrain), a
  // blue→red gradient matching the two endpoint markers, so it's clear on the
  // map where the profile runs.
  const [showLineOnMap, setShowLineOnMap] = useState(true)
  // Routing: "straight" is the as-the-crow-flies segment; the other two fetch an
  // actual trail/path between the two picks from a public API (see lib/routing.ts)
  // and the profile is sampled along THAT geometry instead. routeCoords holds the
  // fetched/resampled path ([lng,lat][]) while routing is active, else null.
  const [routeMode, setRouteMode] = useState<"straight" | RoutingEngine>("straight")
  const [routeProfile, setRouteProfile] = useState<RoutingProfile>("foot")
  const [routeCoords, setRouteCoords] = useState<[number, number][] | null>(null)
  const [routeError, setRouteError] = useState<string | null>(null)
  const [customTerrainSources] = useAtom(customTerrainSourcesAtom)
  const markersRef = useRef<maplibregl.Marker[]>([])
  const isMobile = useIsMobile()
  const isBottomSheet = useIsBottomSheet()
  const sidebarPx = getSidebarFootprintPx(useAtomValue(isSidebarOpenAtom), isMobile, isBottomSheet)
  // The profile sample under the pointer, mirrored as a marker on the map
  // (straight or routed path alike: the samples are the drawn line's own).
  const [hoverIndex, setHoverIndex] = useAtom(profileHoverIndexAtom)
  const [profileDocked, setProfileDocked] = useAtom(profileDockedAtom)
  const setProfileChart = useSetAtom(profileChartAtom)
  // One per view, kept and moved rather than rebuilt on every hover.
  const hoverMarkersRef = useRef(new Map<maplibregl.Map, maplibregl.Marker>())
  useEffect(() => {
    const p = hoverIndex !== null ? profilePoints[hoverIndex] : undefined
    const markers = hoverMarkersRef.current
    for (const [m, marker] of markers) {
      if (!p || !maps.includes(m)) { marker.remove(); markers.delete(m) }
    }
    if (!p) return
    for (const map of maps) {
      const marker = markers.get(map)
      if (marker) { marker.setLngLat([p.lng, p.lat]); continue }
      const el = document.createElement("div")
      el.style.width = "10px"; el.style.height = "10px"; el.style.borderRadius = "50%"
      el.style.background = "#ffffff"; el.style.border = "2px solid #111827"; el.style.boxShadow = "0 0 4px rgba(0,0,0,0.6)"
      el.style.pointerEvents = "none"
      markers.set(map, new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(map))
    }
  }, [hoverIndex, profilePoints, maps])
  useEffect(() => () => { for (const marker of hoverMarkersRef.current.values()) marker.remove(); hoverMarkersRef.current.clear() }, [])
  // The dock (components/ProfileDock.tsx) draws the same profile from this.
  // The other views' profiles are computed further down: read through refs,
  // and chartKey changes when they do.
  const chartSeriesRef = useRef<{ label: string; color: string; points: ProfilePoint[] }[]>([])
  const chartMainRef = useRef<{ label?: string; color?: string }>({})
  const [chartKey, setChartKey] = useState("")
  // Not gated on profileLoading: a re-read of the same line (a source
  // change, the 3D mesh settling, a COG or VRT description landing) keeps
  // the profile on screen until its new samples land. Gating on it hid the
  // dock at every re-read, and the dock leaving or coming back moves the
  // camera padding, which makes the map idle again and starts the next
  // re-read: the dock blinked several times before settling. A new line
  // clears profilePoints itself (the sampling effect below).
  useEffect(() => {
    setProfileChart(isActive && profileMode && points.length === 2 && profilePoints.length >= 2 ? { points: profilePoints, poleHeightM: poleHeight, showLineOfSight, ...chartMainRef.current, series: chartSeriesRef.current } : null)
  }, [isActive, profileMode, points.length, profilePoints, poleHeight, showLineOfSight, setProfileChart, chartKey])
  useEffect(() => () => { setProfileChart(null); setHoverIndex(null) }, [setProfileChart, setHoverIndex])

  // TerraDraw's own click handling (placing vertices) would otherwise fight with
  // ours — turn the picker off the moment an actual drawing mode (not just the
  // idle "select" mode) is armed, and keep it off until drawing mode returns to
  // select, mirroring TerraDrawControls' own mode tracking (TerraDrawSystem.tsx).
  // On the switch to Select or a drawing mode only, not on mount: a tool
  // turned on as the section mounts (the walkthrough) sees "select" for the
  // one render before the drawing tools go static.
  const drawWasActiveRef = useRef(drawModeActive)
  useEffect(() => {
    if (drawModeActive && !drawWasActiveRef.current) setIsActive(false)
    drawWasActiveRef.current = drawModeActive
  }, [drawModeActive, setIsActive])

  // Click handling is registered once per toggle-on, so the handler needs live
  // access to state/customTerrainSources without re-subscribing map.on('click').
  const stateRef = useRef(state)
  stateRef.current = state
  const customTerrainSourcesRef = useRef(customTerrainSources)
  customTerrainSourcesRef.current = customTerrainSources
  // Same fallback as the GeoTIFF export (download-section.tsx): a source the
  // direct resolver cannot sample (VRT, LERC, quantized mesh, a difference,
  // WMS, TileJSON) is sampled from the client upstream the viz modes read.
  const [mapboxKey] = useAtom(mapboxKeyAtom)
  const [maptilerKey] = useAtom(maptilerKeyAtom)
  // The keys a keyed source's address takes (Mapbox, MapTiler), for the samplers.
  const exportKeysRef = useRef({ mapboxKey, maptilerKey })
  exportKeysRef.current = { mapboxKey, maptilerKey }
  const [titilerEndpoint] = useAtom(titilerEndpointAtom)
  // One upstream per view (a fixed number of hooks): a point is sampled from
  // the terrain source of the view it was clicked on.
  const sourceOfView = (st: AppState, v: ViewId) => stateField<string>(st, sourceFieldName(v)) ?? st.sourceA
  const upstreamArgs = [customTerrainSources, mapboxKey, maptilerKey, titilerEndpoint] as const
  const clientUpstreams: Record<ViewId, ReturnType<typeof useClientDemUpstream>> = {
    A: useClientDemUpstream(sourceOfView(state, "A"), ...upstreamArgs),
    B: useClientDemUpstream(sourceOfView(state, "B"), ...upstreamArgs),
    C: useClientDemUpstream(sourceOfView(state, "C"), ...upstreamArgs),
    D: useClientDemUpstream(sourceOfView(state, "D"), ...upstreamArgs),
    E: useClientDemUpstream(sourceOfView(state, "E"), ...upstreamArgs),
    F: useClientDemUpstream(sourceOfView(state, "F"), ...upstreamArgs),
    G: useClientDemUpstream(sourceOfView(state, "G"), ...upstreamArgs),
    H: useClientDemUpstream(sourceOfView(state, "H"), ...upstreamArgs),
  }
  const clientUpstreamsRef = useRef(clientUpstreams)
  clientUpstreamsRef.current = clientUpstreams
  const viewOfMap = (map: maplibregl.Map | undefined): ViewId => {
    const i = (viewMapRefs ?? []).findIndex((r) => r.current?.getMap() === map)
    return i >= 0 ? VIEW_IDS[i] : "A"
  }
  const mapOfView = (v: ViewId): maplibregl.Map | undefined =>
    (viewMapRefs?.[VIEW_IDS.indexOf(v)]?.current?.getMap() as maplibregl.Map | undefined) ?? (mapRef.current?.getMap() as maplibregl.Map | undefined)
  const viewHelpersRef = useRef({ viewOfMap, mapOfView })
  viewHelpersRef.current = { viewOfMap, mapOfView }

  const mapsRef = useRef(maps)
  mapsRef.current = maps

  const sampleElevation = useCallback(async (
    map: maplibregl.Map, lng: number, lat: number, view: ViewId = "A",
  ): Promise<{ elevation: number | null; error?: string }> => {
    const s = stateRef.current

    // LRM has no 3D-mesh equivalent — always sample client-side, regardless
    // of view mode (see toLrmClientSource above).
    if (s.elevationPickerReferenceMode === "lrm") {
      const clientSource = getClientExportSource(sourceOfView(s, view), customTerrainSourcesRef.current, exportKeysRef.current, clientUpstreamsRef.current[view])
      if (!clientSource || clientSource.type === "cog") {
        return { elevation: null, error: "LRM elevation lookup needs a tiled DEM path — switch to Absolute, or pick a different source." }
      }
      try {
        // At the view's tile zoom: the LRM radius is in pixels, so this is
        // the value of the shading on screen, and of a path over the point.
        const elevation = await sampleClientElevationAtPoint(toLrmClientSource(clientSource, s.lrmRadius, lrmMetricOf(s)), lng, lat, lrmFetchTileBlob, viewTileZoom(map, clientSource.tileSize))
        if (elevation === null) return { elevation: null, error: "No data at this point" }
        return { elevation }
      } catch (err) {
        return { elevation: null, error: err instanceof Error ? err.message : "Elevation lookup failed" }
      }
    }

    if (s.viewMode === "3d" || s.viewMode === "globe") {
      // The clicked view's terrain first; another view's when it has no
      // tile there (the views share a camera, so this is rare).
      let elevation: number | null = null
      for (const m of [map, ...mapsRef.current.filter((o) => o !== map)]) {
        elevation = queryTerrainElevationAtPoint(m, lng, lat, s.exaggeration || 1)
        if (elevation !== null) break
      }
      if (elevation === null) return { elevation: null, error: "No terrain elevation at this point" }
      return { elevation }
    }

    const clientSource = getClientExportSource(sourceOfView(s, view), customTerrainSourcesRef.current, exportKeysRef.current, clientUpstreamsRef.current[view])
    if (!clientSource) {
      return { elevation: null, error: "This source has no client-side tile path to sample in 2D — switch to 3D" }
    }
    try {
      const elevation = await sampleClientElevationAtPoint(clientSource, lng, lat)
      if (elevation === null) return { elevation: null, error: "No data at this point" }
      return { elevation }
    } catch (err) {
      return { elevation: null, error: err instanceof Error ? err.message : "Elevation lookup failed" }
    }
  }, [])

  // Samples PROFILE_SAMPLES elevations along the segment a→b. Routes exactly like
  // the single-point sampleElevation above so the profile always agrees with a
  // manual pick: in 3D/globe MapLibre's already-decoded terrain is the source of
  // truth (queryTerrainElevation per point — cheap, no fetch); in 2D there's no
  // terrain object, so one batched mosaic covers the whole line (see
  // sampleClientElevationPath).
  // Sample the elevation profile along an arbitrary polyline (a straight
  // 2-point segment resampled to PROFILE_SAMPLES, or a routed path). Distance is
  // cumulative great-circle length along the path, so a winding route reads its
  // true along-track distance rather than the straight endpoint separation.
  const profileView: ViewId = ((points[points.length - 1]?.view as ViewId | undefined) ?? "A")
  const profileViewRef = useRef(profileView)
  profileViewRef.current = profileView

  // `view`: whose terrain source is sampled; the view of the last point
  // clicked unless one is given.
  const computeProfile = useCallback(async (coords: [number, number][], view: ViewId = profileViewRef.current): Promise<ProfilePoint[]> => {
    if (coords.length < 2) return []
    const s = stateRef.current

    let elevations: (number | null)[]
    if (s.elevationPickerReferenceMode === "lrm") {
      // Same "no 3D-mesh equivalent" reasoning as sampleElevation above —
      // always client-side, regardless of view mode.
      const clientSource = getClientExportSource(sourceOfView(s, view), customTerrainSourcesRef.current, exportKeysRef.current, clientUpstreamsRef.current[view])
      const lrmMap = viewHelpersRef.current.mapOfView(view)
      elevations = (clientSource && clientSource.type !== "cog")
        ? await sampleClientElevationPath(toLrmClientSource(clientSource, s.lrmRadius, lrmMetricOf(s)), coords, lrmFetchTileBlob, lrmMap ? viewTileZoom(lrmMap, clientSource.tileSize) : undefined)
        : new Array(coords.length).fill(null)
    } else if (s.viewMode === "3d" || s.viewMode === "globe") {
      const map = viewHelpersRef.current.mapOfView(view)
      elevations = map
        ? coords.map(([lng, lat]) => queryTerrainElevationAtPoint(map, lng, lat, s.exaggeration || 1))
        : new Array(coords.length).fill(null)
    } else {
      const clientSource = getClientExportSource(sourceOfView(s, view), customTerrainSourcesRef.current, exportKeysRef.current, clientUpstreamsRef.current[view])
      elevations = clientSource
        ? await sampleClientElevationPath(clientSource, coords)
        : new Array(coords.length).fill(null)
    }

    let cumM = 0
    return coords.map(([lng, lat], i) => {
      if (i > 0) cumM += turfDistance([coords[i - 1][0], coords[i - 1][1]], [lng, lat], { units: "meters" })
      return { lng, lat, elevation: elevations[i] ?? null, distanceM: cumM }
    })
  }, [])

  // Recompute the profile only when the actual line (endpoint coords) changes —
  // NOT when the two picks' async elevation lookups later resolve (which mutate
  // `points` without moving the line), hence keying on the coords rather than
  // depending on `points` directly. pointsRef gives the effect the live coords
  // without re-subscribing on every points update.
  const pointsRef = useRef(points)
  pointsRef.current = points
  const lineKey = points.length === 2
    ? `${points[0].lng},${points[0].lat},${points[1].lng},${points[1].lat}`
    : ""
  // Fetch the routed path when a routing engine is active and both points are
  // picked (straight mode clears it). Resampled to PROFILE_SAMPLES so the
  // profile + map line stay bounded no matter how dense the router's geometry is.
  useEffect(() => {
    if (routeMode === "straight" || !profileMode || pointsRef.current.length !== 2) {
      setRouteCoords(null); setRouteError(null); return
    }
    const [pa, pb] = pointsRef.current
    const controller = new AbortController()
    let cancelled = false
    setRouteError(null); setRouteCoords(null); setProfileLoading(true)
    fetchRoute(routeMode, routeProfile, { lng: pa.lng, lat: pa.lat }, { lng: pb.lng, lat: pb.lat }, controller.signal)
      .then((r) => {
        if (cancelled) return
        // The router snaps the endpoints to the nearest routable way, so the
        // returned geometry starts/ends slightly off the actual picks. Stitch
        // the real picked points onto both ends so the drawn line + profile
        // connect to the markers (short "off-network" connector segments).
        setRouteCoords([[pa.lng, pa.lat], ...resamplePath(r.coords, PROFILE_SAMPLES), [pb.lng, pb.lat]])
      })
      .catch((err) => {
        if (cancelled || err?.name === "AbortError") return
        setRouteError(err instanceof Error ? err.message : "Routing failed"); setRouteCoords(null); setProfileLoading(false)
      })
    return () => { cancelled = true; controller.abort() }
  }, [routeMode, routeProfile, profileMode, lineKey])

  // The path the profile + map line follow: the straight segment (resampled) in
  // "straight" mode, or the fetched route otherwise. Null while a route is still
  // loading so we don't briefly chart the straight line under it.
  const profilePath: [number, number][] | null = (() => {
    if (!profileMode || points.length !== 2) return null
    if (routeMode !== "straight") return routeCoords
    const [pa, pb] = points
    return Array.from({ length: PROFILE_SAMPLES }, (_, i) => {
      const t = i / (PROFILE_SAMPLES - 1)
      return [pa.lng + (pb.lng - pa.lng) * t, pa.lat + (pb.lat - pa.lat) * t] as [number, number]
    })
  })()
  // What a view's samples are read from: its source, and the resolved
  // upstream of that source (a COG's or a VRT's description arrives after
  // the source is picked: sampling before it has landed read nothing, and
  // nothing asked again).
  const readKey = (v: ViewId) => {
    const u = clientUpstreams[v] as Record<string, unknown> | null | undefined
    // Shallow on purpose: an upstream can hold a whole VRT index.
    const up = u ? Object.entries(u).map(([k, val]) => (val === null || typeof val !== "object" ? `${k}=${typeof val === "function" ? "fn" : String(val).slice(0, 120)}` : `${k}:${Array.isArray(val) ? val.length : "o"}`)).join(",") : "-"
    return `${sourceOfView(state, v)}~${up}`
  }
  // In 3D the samples come from the terrain mesh of the view's map, which
  // is still loading just after a source change or when a view has just
  // been added: the profile is read again on the maps' next few idles.
  const [settleTick, setSettleTick] = useState(0)
  const viewsKey = maps.map((m) => `${viewOfMap(m)}=${readKey(viewOfMap(m))}`).join("|")
  useEffect(() => {
    if (!profileMode || !maps.length) return
    let left = 4, timer: ReturnType<typeof setTimeout> | undefined
    const onIdle = () => {
      if (left <= 0) return
      clearTimeout(timer)
      timer = setTimeout(() => { left--; setSettleTick((t) => t + 1) }, 250)
    }
    for (const m of maps) m.on("idle", onIdle)
    return () => { clearTimeout(timer); for (const m of maps) m.off("idle", onIdle) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileMode, viewsKey, state.viewMode, state.elevationPickerReferenceMode])
  const pathKey = profilePath ? `${profileView}:${readKey(profileView)}:${settleTick}:${state.viewMode}:${profilePath.length}:${profilePath[0]?.join(",")}:${profilePath[profilePath.length - 1]?.join(",")}` : ""

  // The line the samples on screen belong to: a new one clears them, a
  // re-read of the same one keeps them until it lands.
  const geomKey = profilePath ? `${profilePath.length}:${profilePath[0]?.join(",")}:${profilePath[profilePath.length - 1]?.join(",")}` : ""
  const shownGeomRef = useRef("")
  useEffect(() => {
    if (!profilePath) { shownGeomRef.current = ""; setProfilePoints([]); return }
    let cancelled = false
    if (shownGeomRef.current !== geomKey) { shownGeomRef.current = geomKey; setProfilePoints([]) }
    setProfileLoading(true)
    computeProfile(profilePath)
      // A re-read that found nothing (the mesh is between two sources)
      // does not blank a profile that is on screen.
      .then((pts) => { if (!cancelled) setProfilePoints((prev) => (settleTick > 0 && prev.length && !pts.some((p) => p.elevation !== null) ? prev : pts)) })
      .catch(() => { if (!cancelled) setProfilePoints([]) })
      .finally(() => { if (!cancelled) setProfileLoading(false) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileMode, pathKey, computeProfile])

  // In a split, the same line is also sampled on the other views' terrain
  // sources and drawn on the same chart, each in its view's colour (a DSM
  // against a DTM, two surveys). The main profile (line of sight, map line,
  // hover marker) stays the one of the view of the last point clicked. One
  // line per view, also when two views show the same source (their lines
  // then lie on each other, and the legend still names every view).
  const [sideColorOverrides] = useAtom(sideColorOverridesAtom)
  const colorOfView = (v: ViewId) => sideColorOverrides[v] ?? SIDE_COLORS[v]
  const activeViews = maps.map((m) => viewOfMap(m))
  const compareViews = activeViews.filter((v, i) => v !== profileView && activeViews.indexOf(v) === i)
  const compareKey = compareViews.map((v) => `${v}=${readKey(v)}`).join("|")
  const [compareProfiles, setCompareProfiles] = useState<{ view: ViewId; points: ProfilePoint[] }[]>([])
  useEffect(() => {
    if (!profilePath || !compareViews.length) { setCompareProfiles([]); return }
    let cancelled = false
    // Lines of views that are gone leave at once; the others stay until
    // their new samples land.
    setCompareProfiles((prev) => (prev.every((c) => compareViews.includes(c.view)) ? prev : prev.filter((c) => compareViews.includes(c.view))))
    for (const view of compareViews) {
      computeProfile(profilePath, view)
        .then((pts) => { if (!cancelled && pts.some((p) => p.elevation !== null)) setCompareProfiles((prev) => [...prev.filter((c) => c.view !== view), { view, points: pts }].sort((a, b) => a.view.localeCompare(b.view))) })
        .catch(() => { })
    }
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileMode, pathKey, compareKey, computeProfile])
  const chartSeries = compareProfiles.map((c) => ({ label: c.view as string, color: colorOfView(c.view), points: c.points }))
  const chartMain: { label?: string; color?: string } = maps.length > 1 ? { label: profileView, color: colorOfView(profileView) } : {}
  chartSeriesRef.current = chartSeries
  chartMainRef.current = chartMain
  const nextChartKey = `${chartMain.label ?? ""}${chartMain.color ?? ""}|${chartSeries.map((c) => c.label + c.color + c.points.length).join(",")}`
  useEffect(() => { setChartKey(nextChartKey) }, [nextChartKey])

  const handleMapClick = useCallback((e: MapMouseEvent) => {
    // The map that was clicked: its view's terrain source gives the elevation.
    const map = ((e.target as unknown as maplibregl.Map | undefined) ?? mapRef.current?.getMap()) as maplibregl.Map | undefined
    if (!map) return
    const view = viewHelpersRef.current.viewOfMap(map)
    const { lng, lat } = e.lngLat

    // Single point: each click replaces it. Profile: a pair already exists
    // (or this is the very first click) — start a fresh pair rather than
    // accumulating a growing list of points.
    if (pickerModeRef.current === "point") setPoints([{ lng, lat, elevation: null, view }])
    else setPoints((prev) => (prev.length >= 2 ? [{ lng, lat, elevation: null, view }] : [...prev, { lng, lat, elevation: null, view }]))

    // Its elevation: the sampling effect below.
  }, [mapRef, setPoints])

  // The other reference (Absolute, LRM), or LRM's other radius: the points
  // are read again, or the pins and the panel would show the old figure under
  // the new heading (as they did until 2026-12-15). Before the sampling
  // effect, which picks the emptied points up.
  const lrmReference = state.elevationPickerReferenceMode === "lrm"
  const referenceKey = lrmReference ? `lrm:${state.lrmRadius}:${state.lrmMethod}:${state.lrmScalesM}:${state.lrmScaleWeights}` : "absolute"
  const sampledReferenceRef = useRef(referenceKey)
  useEffect(() => {
    if (sampledReferenceRef.current === referenceKey) return
    sampledReferenceRef.current = referenceKey
    setPoints((prev) => (prev.length ? prev.map((p) => ({ ...p, elevation: null, error: undefined })) : prev))
  }, [referenceKey, setPoints])

  // Any point that has no elevation yet gets sampled, whoever added it: a
  // click, the walkthrough (product-tour.tsx), or the reset above. A change of
  // the points drops the reads under way and starts the missing ones again.
  useEffect(() => {
    const map = mapRef.current?.getMap()
    if (!map) return
    const pending = points.filter((p) => p.elevation === null && !p.error)
    if (!pending.length) return
    let cancelled = false
    for (const p of pending) {
      const view = (p.view as ViewId | undefined) ?? "A"
      sampleElevation(viewHelpersRef.current.mapOfView(view) ?? map, p.lng, p.lat, view).then(({ elevation, error }) => {
        if (cancelled) return
        setPoints((prev) => prev.map((q) => (q.lng === p.lng && q.lat === p.lat && q.elevation === null && !q.error
          ? { ...q, elevation, error } : q)))
      })
    }
    return () => { cancelled = true }
  }, [points, mapRef, sampleElevation, setPoints])

  useEffect(() => {
    if (!isActive) return
    // A CSS class (see src/index.css) rather than a plain inline style — maplibre's
    // drag-pan handler keeps re-setting the canvas cursor to grab/grabbing during
    // interaction, which would otherwise stomp a one-time inline assignment.
    for (const map of maps) {
      map.on("click", handleMapClick)
      map.getContainer().classList.add("elevation-picker-active")
    }
    return () => {
      for (const map of maps) {
        map.off("click", handleMapClick)
        map.getContainer().classList.remove("elevation-picker-active")
      }
    }
  }, [isActive, maps, handleMapClick])

  // Keep on-map markers in sync with picked points, each with its elevation
  // beside it (lib/pin-label.ts): the panel's figure in the theme's colors, on
  // every view that shows the pin. It takes no pointer events, so a click or
  // a drag on it reaches the map.
  useEffect(() => {
    markersRef.current.forEach((m) => m.remove())
    const labels: { map: maplibregl.Map; point: PickedPoint; other?: PickedPoint; el: HTMLElement }[] = []
    markersRef.current = maps.flatMap((map) => points.map((point, idx) => {
      const el = document.createElement("div")
      el.style.width = "14px"
      el.style.height = "14px"
      el.style.borderRadius = "50%"
      el.style.border = "2px solid var(--background)"
      el.style.boxShadow = "0 0 4px rgba(0,0,0,0.6)"
      el.style.background = PIN_FILLS[idx] ?? PIN_FILLS[0]
      const label = document.createElement("div")
      label.dataset.elevationLabel = String(idx + 1)
      label.textContent = pinElevationText(point, lrmReference)
      Object.assign(label.style, {
        position: "absolute", top: "50%", transform: "translateY(-50%)", pointerEvents: "none", whiteSpace: "nowrap",
        padding: "1px 6px", borderRadius: "var(--radius-md)", background: "var(--background)", color: "var(--foreground)",
        fontFamily: "var(--font-sans)", fontSize: "12px", lineHeight: "16px", fontWeight: "500", fontVariantNumeric: "tabular-nums",
        border: "1px solid var(--border)", boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
      })
      el.appendChild(label)
      labels.push({ map, point, other: points[1 - idx], el: label })
      return new maplibregl.Marker({ element: el }).setLngLat([point.lng, point.lat]).addTo(map)
    }))

    // The side each label sits on, followed as the camera moves: the map runs
    // under the sidebar, which covers its right edge.
    const place = () => {
      const screenRight = window.innerWidth - sidebarPx
      for (const { map, point, other, el } of labels) {
        const box = map.getContainer().getBoundingClientRect()
        const xOf = (p: PickedPoint) => box.left + map.project([p.lng, p.lat]).x
        const side = pinLabelSide(xOf(point), el.offsetWidth, { left: box.left, right: Math.min(box.right, screenRight) }, other && xOf(other))
        // From the 10 px the dot has inside its border.
        const gap = `${PIN_LABEL_OFFSET_PX + 5}px`
        el.style.left = side === "right" ? gap : ""
        el.style.right = side === "left" ? gap : ""
      }
    }
    place()
    for (const map of maps) { map.on("move", place); map.on("resize", place) }

    return () => {
      for (const map of maps) { map.off("move", place); map.off("resize", place) }
      markersRef.current.forEach((m) => m.remove())
      markersRef.current = []
    }
  }, [points, maps, lrmReference, sidebarPx])

  // Draped line between the two picked points, colored BY ELEVATION (or by
  // slope, in the chart's bands, when the profile's Color by slope is on). A `line`
  // layer is draped onto the 3D terrain by maplibre automatically (same as fill
  // layers), so the sampled polyline follows the surface. It reuses the same
  // along-line elevation samples as the profile and builds a line-gradient (needs
  // lineMetrics) whose stops are colored by each vertex's elevation, normalized to
  // the line's own min/max. Falls back to the blue→red endpoint gradient when
  // there's no elevation data along the line. Managed imperatively (this component
  // lives outside the react-map-gl <Map> context) and re-added on styledata so a
  // basemap/style swap doesn't drop it. Keyed on lineKey (not `points`) so it
  // doesn't re-sample when the two picks' own elevation lookups later resolve.
  useEffect(() => {
    if (!maps.length) return
    const SRC = "elevation-picker-line"
    const LYR = "elevation-picker-line"

    // Reuse the already-sampled profile points (which follow the route when
    // routing is on) instead of re-sampling — same coordinates, same colors,
    // one fewer round trip.
    const samples = profilePoints
    if (!(isActive && showLineOnMap && samples.length >= 2)) {
      for (const map of maps) {
        if (map.getLayer(LYR)) map.removeLayer(LYR)
        if (map.getSource(SRC)) map.removeSource(SRC)
      }
      return
    }

    const coordinates = samples.map((s) => [s.lng, s.lat])
    const data = { type: "Feature" as const, geometry: { type: "LineString" as const, coordinates }, properties: {} }

    // Elevation-colored gradient stops (line-progress ≈ i/(N−1) for the evenly
    // spaced samples), carrying the last valid color across any no-data gaps.
    const elevs = samples.map((s) => s.elevation).filter((e): e is number => e !== null)
    let gradient: maplibregl.ExpressionSpecification | undefined
    // Color by slope (the profile's switch): the chart's bands and colors per
    // segment instead of the elevation ramp (lib/profile-slope.ts).
    if (colorBySlope) gradient = (slopeLineGradient(samples, activeSlopeScheme.classes) ?? undefined) as maplibregl.ExpressionSpecification | undefined
    if (!gradient && elevs.length >= 2) {
      const minE = Math.min(...elevs)
      const span = Math.max(...elevs) - minE || 1
      const stops: (number | string)[] = []
      let lastColor: string | null = null
      for (let i = 0; i < samples.length; i++) {
        const e = samples[i].elevation
        const color: string | null = e === null ? lastColor : elevationColor((e - minE) / span)
        if (color === null) continue
        lastColor = color
        stops.push(i / (samples.length - 1), color)
      }
      if (stops.length >= 4) gradient = ["interpolate", ["linear"], ["line-progress"], ...stops] as maplibregl.ExpressionSpecification
    }
    if (!gradient) gradient = ["interpolate", ["linear"], ["line-progress"], 0, MARKER_COLORS[0], 1, MARKER_COLORS[1]]

    let disposed = false
    // The same line on every view; each map retries on its own events.
    const cleanups = maps.map((map) => {
    const redraw = () => {
      if (disposed) return
      // Not just `return` on an unloaded style. This used to rely entirely on
      // the styledata listener below to try again — but styledata only fires
      // when the style CHANGES, and the common case is that it already changed
      // (a basemap being switched on is what made isStyleLoaded() false in the
      // first place) and then settles with nothing further to report. The
      // layer was then never added at all: source and layer both absent, the
      // 2D profile chart drawing normally, and no line on the map.
      // `idle` is the event that always arrives once rendering catches up.
      if (!map.isStyleLoaded()) { map.once("idle", redraw); return }
      const existing = map.getSource(SRC) as maplibregl.GeoJSONSource | undefined
      if (existing) existing.setData(data)
      else map.addSource(SRC, { type: "geojson", lineMetrics: true, data })
      if (!map.getLayer(LYR)) {
        map.addLayer({
          id: LYR,
          type: "line",
          source: SRC,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-width": 3, "line-gradient": gradient },
        })
      } else {
        map.setPaintProperty(LYR, "line-gradient", gradient)
      }
    }
    redraw()
    map.on("styledata", redraw)
    return () => {
      map.off("styledata", redraw)
      map.off("idle", redraw)
      // A map that left the layout is already removed: its style is gone.
      if (!styleOf(map)) return
      if (map.getLayer(LYR)) map.removeLayer(LYR)
      if (map.getSource(SRC)) map.removeSource(SRC)
    }
    })

    return () => {
      // disposed guards the pending `once("idle")` above: this effect re-runs
      // on every profilePoints update, so a retry queued by a superseded run
      // must not draw stale geometry after the newer one has taken over.
      disposed = true
      cleanups.forEach((fn) => fn())
    }
  }, [isActive, showLineOnMap, profilePoints, maps, colorBySlope, activeSlopeScheme])

  // Each switch arms its own tool; switching from one to the other keeps the
  // last point (a single point becomes the profile's first, a profile's last
  // point the single one), turning either off clears.
  const handleToolToggle = useCallback((mode: "point" | "profile", checked: boolean) => {
    if (!checked) {
      if (isActive && pickerMode === mode) { setIsActive(false); setPoints([]); setProfilePoints([]) }
      return
    }
    if (mode === "point") setPoints((prev) => prev.slice(-1))
    setPickerMode(mode)
    setIsActive(true)
    track("tools-elevation-picker", { mode: mode === "point" ? "picker" : "profile" })
  }, [isActive, pickerMode, setIsActive, setPickerMode, setPoints])

  // Two points while the single-point tool is selected can only have been
  // placed by someone else (the walkthrough, or a session from before the
  // split): that is a profile.
  useEffect(() => {
    if (pickerMode === "point" && points.length >= 2) setPickerMode("profile")
  }, [pickerMode, points.length, setPickerMode])

  // ─── The single point's terrain values (lib/point-metrics.ts) ───
  // A DEM window around the point, read from the clicked view's source at
  // that view's tile zoom (the viz modes' radii are in tile pixels, so the
  // numbers match the shading on screen), wide enough for the largest
  // search radius in play. Re-read when the point, the source or a radius
  // changes; the light only recomputes.
  const single = pointOn ? points[0] : undefined
  const singleView = ((single?.view as ViewId | undefined) ?? "A")
  const svfR = Math.max(1, Math.round(state.svfRadius))
  const opennessR = Math.max(1, Math.round(state.opennessRadius))
  const shadowR = Math.max(1, Math.min(256, Math.round(state.shadowRadiusPx)))
  const windowRadius = Math.min(256, Math.max(svfR, opennessR, shadowR, 2))
  const windowKey = single ? `${single.lng},${single.lat}|${singleView}|${readKey(singleView)}|${windowRadius}` : ""
  const [pointWindow, setPointWindow] = useState<{ key: string; window: DemWindow | null; zoom: number | null; error?: string } | null>(null)
  useEffect(() => {
    if (!single) { setPointWindow(null); return }
    let cancelled = false
    const key = windowKey
    setPointWindow((prev) => (prev?.key === key ? prev : null))
    const clientSource = getClientExportSource(sourceOfView(stateRef.current, singleView), customTerrainSourcesRef.current, exportKeysRef.current, clientUpstreamsRef.current[singleView])
    if (!clientSource) {
      setPointWindow({ key, window: null, zoom: null, error: "This source has no tiles to read around the point." })
      return
    }
    const map = viewHelpersRef.current.mapOfView(singleView)
    sampleClientElevationWindow(clientSource, single.lng, single.lat, windowRadius, map ? viewTileZoom(map, clientSource.tileSize) : undefined)
      .then((r) => { if (!cancelled) setPointWindow({ key, window: r?.window ?? null, zoom: r?.zoom ?? null, error: r ? undefined : "No data around this point" }) })
      .catch((err) => { if (!cancelled) setPointWindow({ key, window: null, zoom: null, error: err instanceof Error ? err.message : "Terrain read failed" }) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowKey])
  const pointMetrics = useMemo(() => (pointWindow?.window && pointWindow.key === windowKey
    ? computePointMetrics(pointWindow.window, {
      svfRadiusPx: svfR, opennessRadiusPx: opennessR, shadowRadiusPx: shadowR,
      sun: { azimuthDeg: state.illuminationDir, altitudeDeg: state.illuminationAlt },
    })
    : null), [pointWindow, windowKey, svfR, opennessR, shadowR, state.illuminationDir, state.illuminationAlt])

  const lineOfSight = profileMode && showLineOfSight ? computeLineOfSight(profilePoints, poleHeight) : null

  const formatElevation = (p: PickedPoint) => {
    if (p.error) return p.error
    if (p.elevation === null) return "…"
    return pinElevationText(p, lrmReference)
  }

  // 6 decimal places in degrees ≈ 11cm at the equator — plenty for the "10cm
  // precision" ask; 4326 is just the lng/lat degrees this app already works in
  // (no reprojection needed).
  const formatLatLng = (p: PickedPoint) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`

  const formatDistance = (meters: number) =>
    meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters.toFixed(1)} m`

  const delta = points.length === 2 && points[0].elevation !== null && points[1].elevation !== null
    ? points[1].elevation - points[0].elevation
    : null

  // Horizontal (great-circle) distance between the two picks — independent of
  // elevation, so it's available as soon as both clicks land, unlike Δ
  // Elevation above which waits on both async elevation lookups to resolve.
  const horizontalDistanceM = points.length === 2
    ? turfDistance([points[0].lng, points[0].lat], [points[1].lng, points[1].lat], { units: "meters" })
    : null

  return (
    <Section title="Elevation Picker" isOpen={isOpen} onOpenChange={onOpenChange}>
      {/* Switch FIRST, then the label - same order as the Plane Slicer master
          row (plane-slicer-fields.tsx), so the "turn this map tool on"
          controls line up down the sidebar instead of one reading left-to-right
          and the other right-to-left. */}
      <div className="flex items-center gap-2">
        <Switch
          id="elevation-picker-toggle"
          checked={pointOn}
          onCheckedChange={(v) => handleToolToggle("point", v)}
          className="cursor-pointer"
        />
        <Label htmlFor="elevation-picker-toggle" className="text-sm font-medium">
          Pick elevation on click
        </Label>
      </div>

      {pointOn && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Click the map to read the terrain at a point. Each click replaces it.
          </p>
          {/* Absolute (real altitude) vs LRM (height above/below the local
              neighborhood mean) — same reference Plane Slicer below uses for
              its own threshold, applied here to what a click/profile actually
              samples. LRM has no 3D-mesh equivalent, so it always samples
              client-side regardless of View Mode (see sampleElevation). */}
          <ElevationReferenceToggle
            label="Sample Reference"
            value={state.elevationPickerReferenceMode}
            onChange={(v) => setState({ elevationPickerReferenceMode: v })}
          />
          {single ? (
            <PointMetricsTable
              point={single}
              view={maps.length > 1 ? singleView : undefined}
              lrm={state.elevationPickerReferenceMode === "lrm"}
              metrics={pointMetrics}
              loading={!pointWindow}
              error={pointWindow?.error}
              zoom={pointWindow?.zoom ?? null}
              resolutionM={pointWindow?.window ? (pointWindow.window.resXM + pointWindow.window.resYM) / 2 : null}
              radii={{ svf: svfR, openness: opennessR, shadow: shadowR }}
              sun={{ azimuthDeg: state.illuminationDir, altitudeDeg: state.illuminationAlt }}
            />
          ) : (
            <p className="text-xs text-muted-foreground">No point yet.</p>
          )}
          {points.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setPoints([])} className="w-full cursor-pointer">
              Clear point
            </Button>
          )}
        </div>
      )}

      <div className="flex items-center gap-2">
        <Switch
          id="elevation-profile-tool-toggle"
          checked={profileOn}
          onCheckedChange={(v) => handleToolToggle("profile", v)}
          className="cursor-pointer"
        />
        <Label htmlFor="elevation-profile-tool-toggle" className="text-sm font-medium">
          Profile / route
        </Label>
      </div>

      {profileOn && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Click the map to place two points: the second measures the difference and samples the profile between them; a third starts a new pair.
          </p>
          <ElevationReferenceToggle
            label="Sample Reference"
            value={state.elevationPickerReferenceMode}
            onChange={(v) => setState({ elevationPickerReferenceMode: v })}
          />
          {points.map((p, idx) => (
            <div key={idx} className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-muted/50 text-sm">
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: PIN_FILLS[idx] }}
                />
                Point {idx + 1}
                {maps.length > 1 && <Tip content={`Elevation read from view ${p.view ?? "A"}'s terrain source`}><span className="text-xs text-muted-foreground">view {p.view ?? "A"}</span></Tip>}
              </span>
              <span className="flex items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">{formatLatLng(p)}</span>
                <span className="font-mono text-xs text-right">{formatElevation(p)}</span>
              </span>
            </div>
          ))}
          {horizontalDistanceM !== null && (
            <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-muted text-sm font-medium">
              <span>Distance</span>
              <span className="font-mono">{formatDistance(horizontalDistanceM)}</span>
            </div>
          )}
          {delta !== null && (
            <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-muted text-sm font-medium">
              <span>Δ Elevation</span>
              <span className="font-mono">{delta >= 0 ? "+" : ""}{delta.toFixed(1)} m</span>
            </div>
          )}

          {/* ─── Profile / line of sight ─── */}
          <div className="flex items-center justify-between gap-2 pt-1">
            <Label htmlFor="elevation-line-toggle" className="text-sm font-medium">
              Show line on map
            </Label>
            <Switch
              id="elevation-line-toggle"
              checked={showLineOnMap}
              onCheckedChange={setShowLineOnMap}
              className="cursor-pointer"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="elevation-profile-toggle" className="text-sm font-medium">
              Line profile / sight
            </Label>
            <Switch
              id="elevation-profile-toggle"
              checked={profileChartOn}
              onCheckedChange={(v) => { setProfileChartOn(v); if (isActive && v) track("tools-elevation-picker", { mode: "profile" }) }}
              className="cursor-pointer"
            />
          </div>

          {profileMode && (
            <div className="space-y-2">
              {/* Path: straight great-circle vs a routed trail/path from a public
                  API — sampled along that geometry instead of the direct line. */}
              <div className="flex items-center justify-between gap-2">
                <Label className="text-sm font-medium">Path</Label>
                <Select
                  value={routeMode}
                  onValueChange={(v) => {
                    const m = v as "straight" | RoutingEngine
                    setRouteMode(m)
                    if (isActive && m !== "straight") track("tools-elevation-picker", { mode: "routing", engine: m, profile: routeProfile })
                  }}
                  items={{ straight: "Straight line", brouter: "BRouter", valhalla: "Valhalla" }}
                >
                  <SelectTrigger className="h-7 w-[130px] text-xs cursor-pointer"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="straight">Straight line</SelectItem>
                    <SelectItem value="brouter">BRouter</SelectItem>
                    <SelectItem value="valhalla">Valhalla</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {routeMode !== "straight" && (
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-sm font-medium">Routing profile</Label>
                  <Select
                    value={routeProfile}
                    onValueChange={(v) => setRouteProfile(v as RoutingProfile)}
                    items={{ foot: "Hiking / foot", bike: "Bike / trekking", car: "Vehicle / car" }}
                  >
                    <SelectTrigger className="h-7 w-[130px] text-xs cursor-pointer"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="foot">Hiking / foot</SelectItem>
                      <SelectItem value="bike">Bike / trekking</SelectItem>
                      <SelectItem value="car">Vehicle / car</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              {routeError && <p className="text-xs text-destructive">Routing failed: {routeError}</p>}
              {points.length < 2 ? (
                <p className="text-xs text-muted-foreground">
                  Pick two points to sample the terrain along the line between them.
                </p>
              ) : profileLoading && profilePoints.length < 2 ? (
                <p className="text-xs text-muted-foreground">Sampling terrain along the line…</p>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] text-muted-foreground">Hover: the point on the map. Wheel zooms, drag pans, double-click resets.</p>
                    <Tip content={profileDocked ? "Show the profile here" : "Dock the profile under the map"}><button type="button" className="cursor-pointer inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground shrink-0" onClick={() => setProfileDocked(!profileDocked)}>
                      {profileDocked ? <PanelBottomClose className="h-3 w-3" /> : <PanelBottomOpen className="h-3 w-3" />}
                      {profileDocked ? "Undock" : "Dock under the map"}
                    </button></Tip>
                  </div>
                  {profileDocked
                    ? <p className="text-xs text-muted-foreground">The profile is docked under the map.</p>
                    : <ElevationProfileChart points={profilePoints} poleHeightM={poleHeight} showLineOfSight={showLineOfSight} colorBySlope={colorBySlope} onHover={setHoverIndex} {...chartMain} series={chartSeries} />}
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <Tip content="Color each profile by its grade, up or down, in the bands of the scheme picked next to it, read over a window set by the sample spacing and the DEM's resolution"><Label htmlFor="color-by-slope" className="text-sm font-medium cursor-pointer shrink-0">Color by slope</Label></Tip>
                    <div className="flex items-center gap-2 min-w-0">
                      <Select
                        value={activeSlopeScheme.id}
                        onValueChange={(v) => setSlopeSchemeId(String(v))}
                        items={Object.fromEntries(SLOPE_SCHEMES.map((s) => [s.id, s.name]))}
                      >
                        <Tip content={activeSlopeScheme.basis}><SelectTrigger className="h-7 flex-1 min-w-0 max-w-[170px] text-xs cursor-pointer" aria-label="Slope classes"><SelectValue /></SelectTrigger></Tip>
                        <SelectContent>
                          {SLOPE_SCHEMES.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Switch id="color-by-slope" checked={colorBySlope} onCheckedChange={setColorBySlope} className="cursor-pointer shrink-0" />
                    </div>
                  </div>
                  {colorBySlope && !profileDocked && <SlopeLegend className="flex-wrap whitespace-normal" />}
                  <div className="flex items-center justify-between gap-2">
                    <Tip content="Draw the straight sight line between the two points, mark the terrain that rises above it in red, and say whether the view is clear"><Label htmlFor="line-of-sight" className="text-sm font-medium cursor-pointer">Line of sight</Label></Tip>
                    <Switch id="line-of-sight" checked={showLineOfSight} onCheckedChange={setShowLineOfSight} className="cursor-pointer" />
                  </div>
                  {showLineOfSight && <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="pole-height" className="text-sm font-medium">Mast height</Label>
                    <div className="flex items-center gap-1">
                      <Input
                        id="pole-height"
                        type="number"
                        min={0}
                        step={1}
                        value={poleHeight}
                        onChange={(e) => setPoleHeight(Math.max(0, Number(e.target.value) || 0))}
                        className="h-7 w-16 px-2 text-xs text-right"
                      />
                      <span className="text-xs text-muted-foreground">m</span>
                    </div>
                  </div>}
                  {lineOfSight && (
                    <div className={`flex items-center justify-between gap-2 px-2 py-1 rounded text-sm font-medium ${lineOfSight.clear ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-red-500/15 text-red-700 dark:text-red-400"}`}>
                      <span>{chartMain.label && chartSeries.length ? `View ${chartMain.label}` : "Sight line"}</span>
                      <span className="font-mono">
                        {lineOfSight.clear ? "Clear" : `Blocked by ${lineOfSight.maxIntrusionM.toFixed(1)} m`}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {points.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setPoints([])} className="w-full cursor-pointer">
              Clear points
            </Button>
          )}
        </div>
      )}

      <PlaneSlicerFields state={state} setState={setState} />
    </Section>
  )
}
