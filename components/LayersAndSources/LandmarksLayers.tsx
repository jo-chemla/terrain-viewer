// Landmarks: the maplibre-landmarks library (MIT, github.com/am2222/maplibre-landmarks),
// three.js custom layers drawn in MapLibre's own WebGL context. Three of its layers:
//   - Open Landmarks models (open-landmarks.benmaps.fr, CC BY 4.0 + ODbL): about 90
//     hand-made 3D models of landmarks (Paris, San Francisco, London …), shown from zoom
//     15, each hiding the Overture walls under its footprint.
//   - Buildings: Overture's buildings extruded here (two fill-extrusion layers, buildings
//     and building parts) with the library's RoofsLayer on top: gabled, hipped, dome …
//     roofs and roof colors from Overture's attributes ("real" roofs), or none ("flat":
//     the RoofsLayer reads its roof shape from a field no building has, so it still paints
//     the facade colors), facade colors on the walls if asked. Roof shapes are sparse in
//     Overture (OSM's roof:shape): in Paris, 4 % of OSM's 103,467 buildings and 40 % of its
//     7,102 building parts have one (QLever, 2026-12-03); Overture's tiles carry them
//     through (1 to 3 % of buildings, 25 to 60 % of parts in four central z14 tiles of the
//     2026-11-18 release), so most walls stay flat-topped.
//     A building stating neither a height nor floors gets buildingDefaultHeightAtom's
//     height (0 hides it), as in the 3D vector overlays and the building shadows.
//   - Trees: instanced trees from a Protomaps-schema tileset (mapped trees, then trees
//     scattered in parks and woods), with a season. Needs a Protomaps API key. The
//     library's wind sway is turned off: it redraws the whole map 30 times a second
//     while trees are in view, even when nothing moves.
// The library's far cutoff is off for trees and roofs: in a pitched view (past 45°) it
// keeps them within three screen heights of the centre, in metres, which shrinks with the
// zoom (21 m at zoom 22 and 60°: one tree of 67 drawn; 42 of 239 at zoom 20 and 80°), so
// they vanished zooming in. The trees' own budget (4000 nearest, thinned past 250 m) and
// the roofs' (2000 nearest) bound the work instead.
// Weather, fire, power lines, street furniture, fog and water are left out.
//
// The library and three.js (about 700 kB minified together) are imported on first use only:
// nothing of them is in the main bundle. Each map (view) gets its own three.js renderer on
// MapLibre's context; layers sit under the vector overlays' slot. Terrain is supported by
// the library (models, roofs and trees are placed on the terrain surface).
//
// Turned off, everything goes: removing the custom layers runs the library's onRemove
// (map listeners off, timers cleared, geometries, materials and textures disposed) and the
// last one disposes the view's three.js renderer (its canvas listeners too). MapLibre then
// draws only on its own demand again. Turned on but idle, nothing repaints: the models and
// roofs ask for frames only while fading in, the trees only while rising or changing season.
//
// Other 3D buildings drawn on the same map (a vector overlay in 3D, OSM 3D buildings) are
// listed in landmarksOtherBuildingsAtom so the sidebar can say the buildings are drawn twice.
import { memo, useEffect, useId, useRef, useState } from "react"
import { useAtomValue, useSetAtom } from "jotai"
import { useMap } from "react-map-gl/maplibre"
import type { Map as MlMap, CustomLayerInterface } from "maplibre-gl"
import type { TreesLayer as TreesLayerType } from "maplibre-landmarks"
import { LAYER_SLOTS } from "./MapLayers"
import { buildingDefaultHeightAtom, landmarkModelsAtom, landmarksOtherBuildingsAtom, protomapsKeyAtom } from "@/lib/settings-atoms"
import { findVectorSource, resolveVectorUrl, vectorSourceSpec } from "@/lib/vector-sources"

type LandmarksLib = typeof import("maplibre-landmarks")
let libPromise: Promise<LandmarksLib> | null = null
/** The library and three.js, fetched once, on first use. */
export function loadLandmarksLib(): Promise<LandmarksLib> {
  libPromise ??= import("maplibre-landmarks").catch((err) => { libPromise = null; throw err })
  return libPromise
}

export type LandmarksSeason = "sun" | "today" | "spring" | "summer" | "autumn" | "winter"
export type LandmarksTheme = "day" | "dawn" | "dusk" | "night"
export type LandmarksRoofStyle = "real" | "flat"
/** A field no building has: the roofs layer then builds no roof, and still paints facades. */
const NO_ROOF_FIELD = "__terrain_viewer_flat_roofs__"

/** Below this zoom the library draws nothing (models from 15, trees from 16). */
export const LANDMARKS_MIN_ZOOM = 15

const ROOF_SOURCE = "landmarks-overture"
const WALLS = "landmarks-walls"
const WALL_PARTS = "landmarks-wall-parts"
const ROOFS = "landmarks-roofs"
const MODELS = "landmarks-models"
const TREE_SOURCE = "landmarks-protomaps"
const TREE_KEEP = "landmarks-protomaps-keep"
const TREE_KEEP_POIS = "landmarks-protomaps-keep-pois"
const TREE_KEEP_WATER = "landmarks-protomaps-keep-water"
const TREES = "landmarks-trees"
const WALL_COLOR = "#d9d4ce"
const OWN_LAYERS = new Set([WALLS, WALL_PARTS, ROOFS, MODELS, TREE_KEEP, TREE_KEEP_POIS, TREE_KEEP_WATER, TREES])

/** The visible fill-extrusion layers of the map that are not the Landmarks' own walls. */
export function otherExtrusions(map: MlMap): { layer: string; source: string }[] {
  const out: { layer: string; source: string }[] = []
  for (const id of map.getLayersOrder()) {
    if (OWN_LAYERS.has(id)) continue
    const layer = map.getLayer(id)
    if (layer?.type !== "fill-extrusion" || layer.visibility === "none") continue
    out.push({ layer: id, source: typeof layer.source === "string" ? layer.source : "" })
  }
  return out
}

/** The library's season for a setting: the light's day of year at the map's latitude for "sun". */
function treeSeason(lib: LandmarksLib, season: LandmarksSeason, dayOfYear: number, lat: number): import("maplibre-landmarks").TreeSeason {
  if (season === "today") return "auto"
  if (season !== "sun") return season
  const year = new Date().getUTCFullYear()
  return lib.seasonAt(new Date(Date.UTC(year, 0, Math.round(dayOfYear))), lat)
}

export const LandmarksLayers = memo(({ enabled, models, roofs, roofStyle, facades, trees, season, dayOfYear, treeDensity, theme }: {
  enabled: boolean
  models: boolean
  /** Overture's buildings (the URL's landmarksRoofs, named before flat roofs existed). */
  roofs: boolean
  /** Real roof shapes, or flat tops. */
  roofStyle: LandmarksRoofStyle
  facades: boolean
  trees: boolean
  season: LandmarksSeason
  /** The light's day of year (lightDayOfYear), read when season is "sun". */
  dayOfYear: number
  treeDensity: number
  theme: LandmarksTheme
}) => {
  const { current: mapRef } = useMap()
  const protomapsKey = useAtomValue(protomapsKeyAtom)
  const setModels = useSetAtom(landmarkModelsAtom)
  const setOthers = useSetAtom(landmarksOtherBuildingsAtom)
  const viewKey = useId()
  // The walls are rebuilt with it (the roofs layer wraps their paint): read once dragging stops.
  const defaultHeight = useSettledValue(useAtomValue(buildingDefaultHeightAtom), 300)
  const [lib, setLib] = useState<LandmarksLib | null>(null)
  const treesRef = useRef<TreesLayerType | null>(null)
  // Read by the build effect without rebuilding when they change (applied live below).
  const live = useRef({ season, dayOfYear, treeDensity, theme })
  live.current = { season, dayOfYear, treeDensity, theme }

  useEffect(() => {
    if (!enabled || lib) return
    let cancelled = false
    loadLandmarksLib().then((l) => { if (!cancelled) setLib(l) }, (err) => console.warn("[landmarks] could not load the library", err))
    return () => { cancelled = true }
  }, [enabled, lib])

  const wantTrees = trees && !!protomapsKey
  useEffect(() => {
    const map = mapRef?.getMap() as MlMap | undefined
    if (!enabled || !map || !lib) return
    let cancelled = false
    let roofUrl: string | null = null
    const before = () => (map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS) ? LAYER_SLOTS.VECTOR_OVERLAYS : undefined)
    const addCustom = (id: string, make: () => CustomLayerInterface) => {
      if (!map.getLayer(id)) map.addLayer(make(), before())
    }

    // Everything missing is (re)added: on first run, once the Overture address is known,
    // and after a style change dropped the layers.
    const ensure = () => {
      if (cancelled || !map.style || !map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS)) return
      try {
        if (roofs && roofUrl) {
          const entry = findVectorSource("overture-buildings")!
          if (!map.getSource(ROOF_SOURCE)) map.addSource(ROOF_SOURCE, vectorSourceSpec(entry, roofUrl) as never)
          const walls = {
            type: "fill-extrusion" as const,
            source: ROOF_SOURCE,
            minzoom: 14,
            // The library's heights (height, else floors × 3 m plus a tagged roof), else the
            // shared default height instead of its 10 m.
            paint: { "fill-extrusion-color": WALL_COLOR, "fill-extrusion-height": lib.buildingHeight(undefined, Math.max(0, defaultHeight)) as never, "fill-extrusion-base": lib.buildingBase() as never },
          }
          // A default height of 0: buildings stating neither a height nor floors are left out.
          const known = defaultHeight > 0 ? null : ["any", ["has", "height"], [">", ["to-number", ["get", "num_floors"], 0], 0]]
          const withKnown = (f: unknown[]) => (known ? ["all", f, known] : f)
          // Outlines drawn by their parts are skipped, or their box hides the parts' roofs.
          if (!map.getLayer(WALLS)) map.addLayer({ ...walls, id: WALLS, "source-layer": "building", filter: withKnown(["!=", ["get", "has_parts"], true]) as never }, before())
          if (!map.getLayer(WALL_PARTS)) map.addLayer({ ...walls, id: WALL_PARTS, "source-layer": "building_part", ...(known ? { filter: known as never } : {}) }, before())
          addCustom(ROOFS, () => new lib.RoofsLayer({
            id: ROOFS, source: ROOF_SOURCE, extrusionLayer: [WALLS, WALL_PARTS], wallColors: facades, gableColor: WALL_COLOR,
            // Flat: no building has this field, so no roof is built (the facades still are).
            ...(roofStyle === "flat" ? { fields: { roof_shape: NO_ROOF_FIELD } } : {}),
            farCutoff: false,
            onError: (err) => console.warn("[landmarks] roofs", err),
          }))
        }
        if (models && (!roofs || roofUrl)) {
          addCustom(MODELS, () => new lib.LandmarksLayer({
            id: MODELS,
            replaceBuildings: roofs ? [WALLS, WALL_PARTS] : [],
            // Without walls there is no extrusion layer to wait for: each model's own zoom.
            showFrom: roofs ? "extrusions" : "catalogue",
            onModelsChanged: (list) => setModels((all) => ({ ...all, [viewKey]: list.map((m) => ({ id: m.id, name: m.name ?? m.id, lod: String(m.lod) })) })),
            onError: (err, ctx) => console.warn("[landmarks] models", ctx, err),
          }))
        }
        if (wantTrees) {
          if (!map.getSource(TREE_SOURCE)) {
            map.addSource(TREE_SOURCE, {
              type: "vector",
              url: `https://api.protomaps.com/tiles/v4.json?key=${encodeURIComponent(protomapsKey)}`,
              attribution: '<a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
            })
          }
          // MapLibre loads a source's tiles only while a layer uses it: invisible ones, one per
          // source layer the trees read. Past the source's maxzoom (15), MapLibre 6 slices each
          // overzoomed tile out of the z15 one (zoomLevelsToOverscale, 4 by default) keeping
          // only the source layers a style layer uses: with landuse alone, the mapped trees
          // (pois) and the water were gone from zoom 16, and street trees vanished zooming in.
          if (!map.getLayer(TREE_KEEP)) map.addLayer({ id: TREE_KEEP, type: "fill", source: TREE_SOURCE, "source-layer": "landuse", minzoom: 14, paint: { "fill-opacity": 0 } }, before())
          if (!map.getLayer(TREE_KEEP_POIS)) map.addLayer({ id: TREE_KEEP_POIS, type: "circle", source: TREE_SOURCE, "source-layer": "pois", minzoom: 14, filter: ["==", ["get", "kind"], "tree"], paint: { "circle-opacity": 0, "circle-radius": 0 } }, before())
          if (!map.getLayer(TREE_KEEP_WATER)) map.addLayer({ id: TREE_KEEP_WATER, type: "fill", source: TREE_SOURCE, "source-layer": "water", minzoom: 14, paint: { "fill-opacity": 0 } }, before())
          if (!map.getLayer(TREES)) {
            const { season: s, dayOfYear: d, treeDensity: density } = live.current
            const layer = new lib.TreesLayer({
              id: TREES, source: TREE_SOURCE, density, farCutoff: false,
              // No sway: it would redraw the whole map 30 times a second while trees are in view.
              wind: { strength: 0 },
              season: treeSeason(lib, s, d, map.getCenter().lat),
              onError: (err) => console.warn("[landmarks] trees", err),
            })
            treesRef.current = layer
            map.addLayer(layer, before())
          }
        }
      } catch (err) {
        console.warn("[landmarks]", err)
      }
    }

    if (roofs) {
      resolveVectorUrl(findVectorSource("overture-buildings")!).then((url) => {
        roofUrl = url
        ensure()
      }, (err) => console.warn("[landmarks] Overture address", err))
    }
    ensure()
    map.on("styledata", ensure)
    return () => {
      cancelled = true
      map.off("styledata", ensure)
      treesRef.current = null
      if (map.style) {
        try {
          // Custom layers first: removing them restores the walls' paint they wrapped, and the
          // last one disposes the three.js renderer.
          for (const id of [TREES, MODELS, ROOFS, TREE_KEEP, TREE_KEEP_POIS, TREE_KEEP_WATER, WALL_PARTS, WALLS]) if (map.getLayer(id)) map.removeLayer(id)
          for (const id of [TREE_SOURCE, ROOF_SOURCE]) if (map.getSource(id)) map.removeSource(id)
        } catch { /* the map is being torn down */ }
      }
      setModels((all) => { const { [viewKey]: _gone, ...rest } = all; return rest })
    }
  }, [enabled, mapRef, lib, models, roofs, roofStyle, facades, defaultHeight, wantTrees, protomapsKey, setModels, viewKey])

  // Other 3D buildings under the roofs: read after each style change and when the map settles
  // (a layer shown or hidden changes no style event); the atom is written only on a change.
  useEffect(() => {
    const map = mapRef?.getMap() as MlMap | undefined
    if (!enabled || !roofs || !map) return
    let last = ""
    const scan = () => {
      if (!map.style) return
      const found = otherExtrusions(map)
      const key = JSON.stringify(found)
      if (key === last) return
      last = key
      setOthers((all) => ({ ...all, [viewKey]: found }))
    }
    scan()
    map.on("styledata", scan)
    map.on("idle", scan)
    return () => {
      map.off("styledata", scan)
      map.off("idle", scan)
      setOthers((all) => { const { [viewKey]: _gone, ...rest } = all; return rest })
    }
  }, [enabled, roofs, mapRef, setOthers, viewKey])

  // Live: no rebuild for the season, the tree density or the theme.
  useEffect(() => {
    const map = mapRef?.getMap() as MlMap | undefined
    const layer = treesRef.current
    if (!enabled || !map || !lib || !layer) return
    layer.setSeason(treeSeason(lib, season, dayOfYear, map.getCenter().lat))
  }, [enabled, lib, mapRef, season, dayOfYear, wantTrees])
  useEffect(() => { if (enabled) treesRef.current?.setDensity(treeDensity) }, [enabled, treeDensity, wantTrees])
  useEffect(() => {
    const map = mapRef?.getMap() as MlMap | undefined
    if (enabled && map && lib) lib.setTheme(map, theme)
  }, [enabled, lib, mapRef, theme])

  return null
})
LandmarksLayers.displayName = "LandmarksLayers"

/** `value` once it has not changed for `ms`. */
function useSettledValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return settled
}
