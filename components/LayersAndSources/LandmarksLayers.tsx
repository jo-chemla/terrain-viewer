// Landmarks: the maplibre-landmarks library (MIT, github.com/am2222/maplibre-landmarks),
// three.js custom layers drawn in MapLibre's own WebGL context. Three of its layers:
//   - Open Landmarks models (open-landmarks.benmaps.fr, CC BY 4.0 + ODbL): about 90
//     hand-made 3D models of landmarks (Paris, San Francisco, London …), shown from zoom
//     15, each hiding the Overture walls under its footprint.
//   - Roofs: Overture's buildings extruded here (two fill-extrusion layers, buildings and
//     building parts) with the library's RoofsLayer on top: gabled, hipped, dome … roofs
//     and roof colors from Overture's attributes, facade colors on the walls if asked.
//   - Trees: instanced trees from a Protomaps-schema tileset (mapped trees, then trees
//     scattered in parks and woods), with a season. Needs a Protomaps API key. The
//     library's wind sway is turned off: it redraws the whole map 30 times a second
//     while trees are in view, even when nothing moves.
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
import { landmarkModelsAtom, landmarksOtherBuildingsAtom, protomapsKeyAtom } from "@/lib/settings-atoms"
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

/** Below this zoom the library draws nothing (models from 15, trees from 16). */
export const LANDMARKS_MIN_ZOOM = 15

const ROOF_SOURCE = "landmarks-overture"
const WALLS = "landmarks-walls"
const WALL_PARTS = "landmarks-wall-parts"
const ROOFS = "landmarks-roofs"
const MODELS = "landmarks-models"
const TREE_SOURCE = "landmarks-protomaps"
const TREE_KEEP = "landmarks-protomaps-keep"
const TREES = "landmarks-trees"
const WALL_COLOR = "#d9d4ce"
const OWN_LAYERS = new Set([WALLS, WALL_PARTS, ROOFS, MODELS, TREE_KEEP, TREES])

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

export const LandmarksLayers = memo(({ enabled, models, roofs, facades, trees, season, dayOfYear, treeDensity, theme }: {
  enabled: boolean
  models: boolean
  roofs: boolean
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
            paint: { "fill-extrusion-color": WALL_COLOR, "fill-extrusion-height": lib.buildingHeight() as never, "fill-extrusion-base": lib.buildingBase() as never },
          }
          // Outlines drawn by their parts are skipped, or their box hides the parts' roofs.
          if (!map.getLayer(WALLS)) map.addLayer({ ...walls, id: WALLS, "source-layer": "building", filter: ["!=", ["get", "has_parts"], true] }, before())
          if (!map.getLayer(WALL_PARTS)) map.addLayer({ ...walls, id: WALL_PARTS, "source-layer": "building_part" }, before())
          addCustom(ROOFS, () => new lib.RoofsLayer({
            id: ROOFS, source: ROOF_SOURCE, extrusionLayer: [WALLS, WALL_PARTS], wallColors: facades, gableColor: WALL_COLOR,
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
          // MapLibre loads a source's tiles only while a layer uses it: an invisible one.
          if (!map.getLayer(TREE_KEEP)) map.addLayer({ id: TREE_KEEP, type: "fill", source: TREE_SOURCE, "source-layer": "landuse", minzoom: 14, paint: { "fill-opacity": 0 } }, before())
          if (!map.getLayer(TREES)) {
            const { season: s, dayOfYear: d, treeDensity: density } = live.current
            const layer = new lib.TreesLayer({
              id: TREES, source: TREE_SOURCE, density,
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
          for (const id of [TREES, MODELS, ROOFS, TREE_KEEP, WALL_PARTS, WALLS]) if (map.getLayer(id)) map.removeLayer(id)
          for (const id of [TREE_SOURCE, ROOF_SOURCE]) if (map.getSource(id)) map.removeSource(id)
        } catch { /* the map is being torn down */ }
      }
      setModels((all) => { const { [viewKey]: _gone, ...rest } = all; return rest })
    }
  }, [enabled, mapRef, lib, models, roofs, facades, wantTrees, protomapsKey, setModels, viewKey])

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
