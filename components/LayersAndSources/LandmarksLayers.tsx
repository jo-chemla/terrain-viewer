// Landmarks: the maplibre-landmarks library (MIT, github.com/am2222/maplibre-landmarks),
// three.js custom layers drawn in MapLibre's own WebGL context. Three of its layers:
//   - Landmark models, from four open catalogs merged in one (Open Landmarks, Barrelman
//     Landmarks, OpenCities, Codriver: lib/landmark-sources.ts), shown from zoom 15, the nearest
//     MODELS_IN_VIEW to the center of the view, each hiding the Overture walls under its outline.
//   - Buildings: Overture's buildings extruded here (two fill-extrusion layers, buildings
//     and building parts) with the library's RoofsLayer on top: gabled, hipped, dome …
//     roofs and roof colors from Overture's attributes ("real" roofs), the same plus a guessed
//     shape on untagged buildings ("inferred": the tiles rewritten in a worker, see
//     lib/landmarks-tiles.ts), or none ("flat":
//     the RoofsLayer reads its roof shape from a field no building has, so it still paints
//     the facade colors), facade colors on the walls if asked. Roof shapes are sparse in
//     Overture (OSM's roof:shape): in Paris, 4 % of OSM's 103,467 buildings and 40 % of its
//     7,102 building parts have one (QLever, 2026-12-03); Overture's tiles carry them
//     through (1 to 3 % of buildings, 25 to 60 % of parts in four central z14 tiles of the
//     2026-11-18 release), so most walls stay flat-topped in "real" (the 3DTiled demo, jo-chemla/3dtiled-to-3dtiles,
//     builds the same stated roofs and leaves the others flat too). Run offline on the z14 tile
//     of Notre-Dame, the library builds 523 roofs from that tile's stated shapes, 0 in "flat":
//     roofs work, they are few, and the landmark models (Notre-Dame, the Opéra …) hide the
//     buildings under them, roofs included.
//     A building stating neither a height nor floors gets buildingDefaultHeightAtom's
//     height (0 hides it), as in the 3D vector overlays and the building shadows.
//   - Trees: instanced trees from a Protomaps-schema tileset (mapped trees, then trees
//     scattered in parks and woods), with a season. Protomaps' tiles with an API key, else
//     Overture's base theme rewritten with Protomaps' names (keyless, lib/landmarks-tiles.ts). The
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
// roofs ask for frames only as they arrive, the trees only while rising or changing season.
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
import { ensureLandmarksProtocol, landmarksTileTemplate } from "@/lib/landmarks-protocol"
import { ROOF_SHAPE_FIELD } from "@/lib/landmarks-tiles"
import { landmarksCredit, landmarksFetch, MERGED_CATALOGUE_URL, warmLandmarks, type LandmarkSourceId } from "@/lib/landmark-sources"
import { cameraPose, modelsInSight, modelView, type WantedModel } from "@/lib/landmark-view"
import { hiddenWallIds, wallsFilter, type FadedWall } from "@/lib/landmark-hidden-walls"
import { setStatedCredit } from "@/lib/stated-credit"
import { makeLandmarksPrintable } from "@/lib/landmarks-poster"
import { isContextLost, onContextLoss } from "@/lib/webgl-context-loss"

type LandmarksLib = typeof import("maplibre-landmarks")
let libPromise: Promise<LandmarksLib> | null = null
/** The library and three.js, fetched once, on first use. */
export function loadLandmarksLib(): Promise<LandmarksLib> {
  libPromise ??= import("maplibre-landmarks").catch((err) => { libPromise = null; throw err })
  return libPromise
}

export type LandmarksSeason = "sun" | "today" | "spring" | "summer" | "autumn" | "winter"
export type LandmarksTheme = "day" | "dawn" | "dusk" | "night"
export type LandmarksRoofStyle = "real" | "inferred" | "flat"
/** A field no building has: the roofs layer then builds no roof, and still paints facades. */
const NO_ROOF_FIELD = "__terrain_viewer_flat_roofs__"

/** Below this zoom the library draws nothing (models from 15, trees from 16). */
export const LANDMARKS_MIN_ZOOM = 15

/** Models drawn at once. The library's default is 8, for a catalog of 88; city centers have dozens now. The frame rate
 *  over Midtown Manhattan was the same with 0, 8, 24 and 48: the buildings are what costs (2026-12-16). */
const MODELS_IN_VIEW = 48

const ROOF_SOURCE = "landmarks-overture"
const WALLS = "landmarks-walls"
const WALL_PARTS = "landmarks-wall-parts"
const ROOFS = "landmarks-roofs"
const MODELS = "landmarks-models"
const TREE_SOURCE = "landmarks-protomaps"
const OVERTURE_TREE_SOURCE = "landmarks-overture-trees"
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

/** Hides the walls under a model as their tile arrives. The library finds them at once, but tells the map
 *  from a 100 ms timer that every other tile restarts: while a city loaded, the walls stood inside the
 *  models for over a second. A private field, checked: without it the library's own timing is left. */
function hideWallsAtOnce(map: MlMap) {
  type Replacement = { schedule?: () => void; apply?: () => void }
  const layer = map.getLayer(MODELS) as unknown as { implementation?: { landmarks?: { replacement?: Replacement } } } | undefined
  const replacement = layer?.implementation?.landmarks?.replacement
  if (typeof replacement?.schedule !== "function" || typeof replacement.apply !== "function" || Object.hasOwn(replacement, "schedule")) return
  const later = replacement.schedule.bind(replacement)
  let queued = false
  replacement.schedule = () => {
    later()
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      try { replacement.apply!() } catch { /* the style was torn down */ }
    })
  }
}

/** How long after the library has hidden or given back buildings the wall layers are laid out again. */
const REMOVE_WALLS_MS = 150

/** Takes the walls the library has hidden out of their layers (lib/landmark-hidden-walls.ts). The library
 *  only brings a hidden building's height to zero, and MapLibre still draws it: a pale slab at the terrain's
 *  height under the building's center, which stands out of the ground under a model on a mound or a hilltop
 *  (the Bayon, Hohenzollern Castle). `own` is each wall layer's filter with nothing hidden. A filter lays
 *  the source's tiles out again, in the workers: once per change of what is hidden, not per building. Private
 *  fields, checked: without them the buildings are flattened only, as before. */
function removeHiddenWalls(map: MlMap, own: Record<string, unknown[] | null>) {
  type Replacement = { apply?: () => void; applied?: Map<string, FadedWall> }
  const layer = map.getLayer(MODELS) as unknown as { implementation?: { landmarks?: { replacement?: Replacement } } } | undefined
  const replacement = layer?.implementation?.landmarks?.replacement
  if (typeof replacement?.apply !== "function" || !(replacement.applied instanceof Map) || Object.hasOwn(replacement, "apply")) return
  const apply = replacement.apply.bind(replacement)
  const faded = replacement.applied
  let timer: ReturnType<typeof setTimeout> | undefined
  const sync = () => {
    timer = undefined
    // The models' layer was removed, with its walls or without: nothing of it is hidden any more.
    if (!map.style || (map.getLayer(MODELS) as unknown) !== layer) return
    try {
      for (const [id, filter] of Object.entries(own)) {
        const walls = map.getLayer(id)
        if (!walls) continue
        const wanted = wallsFilter(filter, hiddenWallIds(faded.values(), walls.source, walls.sourceLayer))
        if (JSON.stringify(map.getFilter(id) ?? null) !== JSON.stringify(wanted)) map.setFilter(id, wanted as never)
      }
    } catch { /* the style was torn down */ }
  }
  replacement.apply = () => {
    apply()
    timer ??= setTimeout(sync, REMOVE_WALLS_MS)
  }
  // Walls that outlived an earlier models' layer (a lost WebGL context) still leave its buildings out.
  timer = setTimeout(sync, REMOVE_WALLS_MS)
}

/** Loads only the models in sight, the far ones in their light version (lib/landmark-view.ts). Private
 *  fields, checked: without them the library's own choice stays, the 48 nearest to the center. */
function loadOnlyInSight(map: MlMap) {
  type Residency = { setWanted?: (wanted: WantedModel[]) => void; models?: () => { key: string; lod: string }[] }
  const layer = map.getLayer(MODELS) as unknown as { implementation?: { landmarks?: { residency?: Residency; opts?: { maxResident?: number } } } } | undefined
  const { residency, opts } = layer?.implementation?.landmarks ?? {}
  if (typeof residency?.setWanted !== "function" || typeof residency.models !== "function" || opts?.maxResident !== MODELS_IN_VIEW || Object.hasOwn(residency, "setWanted")) return
  const set = residency.setWanted.bind(residency)
  // All it finds around, for the choice to be made here.
  opts.maxResident = Infinity
  residency.setWanted = (wanted) => {
    const detailed = new Set(residency.models!().filter((m) => m.lod === "detail").map((m) => m.key))
    set(modelsInSight(wanted, modelView(cameraPose(map)), MODELS_IN_VIEW, detailed))
  }
}

/** The library's season for a setting: the light's day of year at the map's latitude for "sun". */
function treeSeason(lib: LandmarksLib, season: LandmarksSeason, dayOfYear: number, lat: number): import("maplibre-landmarks").TreeSeason {
  if (season === "today") return "auto"
  if (season !== "sun") return season
  const year = new Date().getUTCFullYear()
  return lib.seasonAt(new Date(Date.UTC(year, 0, Math.round(dayOfYear))), lat)
}

export const LandmarksLayers = memo(({ enabled, models, sources, roofs, roofStyle, facades, trees, season, dayOfYear, treeDensity, theme }: {
  enabled: boolean
  models: boolean
  /** The catalogs the models come from. */
  sources: readonly LandmarkSourceId[]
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
  const sourcesKey = sources.join(",")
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

  // The models' lists, asked for while the library and three.js load: four requests one after
  // the other (release, list, tiles, models) were the first second of the wait.
  useEffect(() => {
    const map = mapRef?.getMap() as MlMap | undefined
    if (!enabled || !models || !sourcesKey) return
    const c = map && map.getZoom() >= LANDMARKS_MIN_ZOOM - 1 ? map.getCenter().wrap() : null
    warmLandmarks(sourcesKey.split(",") as LandmarkSourceId[], c ? [c.lng, c.lat] : undefined)
  }, [enabled, models, sourcesKey, mapRef])

  // Protomaps' trees with a key, else Overture's (keyless). Not both: Overture's tree points are
  // OpenStreetMap's trees again, the same as Protomaps' (99 to 100 % within 1 m in three z15
  // tiles of Paris and New York, 2026-12-03), so they would only stand twice on the same spots.
  const treeSource: "protomaps" | "overture" | null = !trees ? null : protomapsKey ? "protomaps" : "overture"
  useEffect(() => {
    const map = mapRef?.getMap() as MlMap | undefined
    if (!enabled || !map || !lib) return
    let cancelled = false
    let roofUrl: string | null = null
    // Overture's base theme, same release as the buildings.
    const baseUrl = () => roofUrl?.replace(/\/buildings\.pmtiles$/, "/base.pmtiles") ?? null
    const before = () => (map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS) ? LAYER_SLOTS.VECTOR_OVERLAYS : undefined)
    const addCustom = (id: string, make: () => CustomLayerInterface) => {
      if (!map.getLayer(id)) map.addLayer(make(), before())
    }

    // A default height of 0: buildings stating neither a height nor floors are left out.
    const known = defaultHeight > 0 ? null : ["any", ["has", "height"], [">", ["to-number", ["get", "num_floors"], 0], 0]]
    // Each wall layer's filter before a model hides any of its buildings (removeHiddenWalls adds those).
    // Outlines drawn by their parts are skipped, or their box hides the parts' roofs.
    const wallFilters: Record<string, unknown[] | null> = {
      [WALLS]: known ? ["all", ["!=", ["get", "has_parts"], true], known] : ["!=", ["get", "has_parts"], true],
      [WALL_PARTS]: known,
    }

    // Everything missing is (re)added: on first run, once the Overture address is known,
    // and after a style change dropped the layers.
    const ensure = () => {
      if (cancelled || !map.style || !map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS) || isContextLost(map)) return
      try {
        if (roofs && roofUrl) {
          const entry = findVectorSource("overture-buildings")!
          if (!map.getSource(ROOF_SOURCE)) {
            const spec = vectorSourceSpec(entry, roofUrl)
            // Inferred: the same tiles with a guessed roof shape on untagged buildings, rewritten in a worker.
            if (roofStyle === "inferred") { ensureLandmarksProtocol(); spec.tiles = [landmarksTileTemplate("roofs", roofUrl)] }
            map.addSource(ROOF_SOURCE, spec as never)
          }
          const walls = {
            type: "fill-extrusion" as const,
            source: ROOF_SOURCE,
            minzoom: 14,
            // The library's heights (height, else floors × 3 m plus a tagged roof), else the
            // shared default height instead of its 10 m.
            paint: { "fill-extrusion-color": WALL_COLOR, "fill-extrusion-height": lib.buildingHeight(undefined, Math.max(0, defaultHeight)) as never, "fill-extrusion-base": lib.buildingBase() as never },
          }
          if (!map.getLayer(WALLS)) map.addLayer({ ...walls, id: WALLS, "source-layer": "building", filter: wallFilters[WALLS] as never }, before())
          if (!map.getLayer(WALL_PARTS)) map.addLayer({ ...walls, id: WALL_PARTS, "source-layer": "building_part", ...(wallFilters[WALL_PARTS] ? { filter: wallFilters[WALL_PARTS] as never } : {}) }, before())
          addCustom(ROOFS, () => new lib.RoofsLayer({
            id: ROOFS, source: ROOF_SOURCE, extrusionLayer: [WALLS, WALL_PARTS], wallColors: facades, gableColor: WALL_COLOR,
            // Flat: no building has this field, so no roof is built (the facades still are).
            ...(roofStyle === "flat" ? { fields: { roof_shape: NO_ROOF_FIELD } } : roofStyle === "inferred" ? { fields: { roof_shape: ROOF_SHAPE_FIELD } } : {}),
            farCutoff: false,
            onError: (err) => console.warn("[landmarks] roofs", err),
          }))
        }
        if (models && sourcesKey && (!roofs || roofUrl)) {
          addCustom(MODELS, () => {
            const shared = {
              id: MODELS,
              catalogueUrl: MERGED_CATALOGUE_URL,
              fetch: landmarksFetch(sourcesKey.split(",") as LandmarkSourceId[], (err, source) => console.warn(`[landmarks] ${source}`, err)),
              replaceBuildings: roofs ? [WALLS, WALL_PARTS] : [],
              showFrom: LANDMARKS_MIN_ZOOM,
              // No fades. The library fades a model in over the one it replaces (its finer version, from
              // zoom 17) or over the walls still sinking under it, both drawn at once: two versions of
              // Notre-Dame through each other for half a second. At 0 the swap takes one frame.
              fadeMs: 0,
            }
            const layer = new lib.LandmarksLayer({
              ...shared,
              maxResident: MODELS_IN_VIEW,
              maxCached: 2 * MODELS_IN_VIEW,
              maxCacheBytes: 64 * 1024 * 1024,
              onModelsChanged: (list) => {
                setModels((all) => ({ ...all, [viewKey]: list.map((m) => ({ id: m.id, name: m.name ?? m.id, lod: String(m.lod) })) }))
                setStatedCredit(map, "landmarks", landmarksCredit(list) || undefined)
              },
              onError: (err, ctx) => console.warn("[landmarks] models", ctx, err),
            })
            // The library credits every model under a link to Open Landmarks' licence page: silenced
            // (a private field, checked), the credit above names each catalog with its own.
            const module = (layer as unknown as { landmarks?: { getAttribution?: () => string } }).landmarks
            if (typeof module?.getAttribution === "function") module.getAttribution = () => ""
            // On a poster: a second layer on the print map, shown the same models (lib/landmarks-poster.ts).
            // It keeps nothing once the print map is gone (no cache past its own models).
            makeLandmarksPrintable(layer, () => new lib.LandmarksLayer({
              ...shared, maxResident: Infinity, maxCached: 0,
              onError: (err, ctx) => console.warn("[landmarks] poster models", ctx, err),
            }))
            return layer
          })
          hideWallsAtOnce(map)
          if (roofs) removeHiddenWalls(map, wallFilters)
          loadOnlyInSight(map)
        }
        const trees = treeSource === "protomaps" ? TREE_SOURCE : treeSource === "overture" && baseUrl() ? OVERTURE_TREE_SOURCE : null
        if (trees === OVERTURE_TREE_SOURCE && !map.getSource(OVERTURE_TREE_SOURCE)) {
          ensureLandmarksProtocol()
          // Overture's base theme rewritten with Protomaps' layer and kind names (the library's
          // tree filters are hard-coded to them): trees, woods and parks, water. Up to zoom 13.
          map.addSource(OVERTURE_TREE_SOURCE, {
            type: "vector", tiles: [landmarksTileTemplate("trees", baseUrl()!)], minzoom: 13, maxzoom: 13,
            attribution: '<a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener">Overture Maps</a> © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
          })
        }
        if (trees === TREE_SOURCE) {
          if (!map.getSource(TREE_SOURCE)) {
            map.addSource(TREE_SOURCE, {
              type: "vector",
              url: `https://api.protomaps.com/tiles/v4.json?key=${encodeURIComponent(protomapsKey)}`,
              attribution: '<a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
            })
          }
        }
        if (trees) {
          // MapLibre loads a source's tiles only while a layer uses it: invisible ones, one per
          // source layer the trees read. Past the source's maxzoom (15 for Protomaps, 13 for Overture), MapLibre 6 slices each
          // overzoomed tile out of the maxzoom one (zoomLevelsToOverscale, 4 by default) keeping
          // only the source layers a style layer uses: with landuse alone, the mapped trees
          // (pois) and the water were gone from zoom 16, and street trees vanished zooming in.
          if (!map.getLayer(TREE_KEEP)) map.addLayer({ id: TREE_KEEP, type: "fill", source: trees, "source-layer": "landuse", minzoom: 14, paint: { "fill-opacity": 0 } }, before())
          if (!map.getLayer(TREE_KEEP_POIS)) map.addLayer({ id: TREE_KEEP_POIS, type: "circle", source: trees, "source-layer": "pois", minzoom: 14, filter: ["==", ["get", "kind"], "tree"], paint: { "circle-opacity": 0, "circle-radius": 0 } }, before())
          if (!map.getLayer(TREE_KEEP_WATER)) map.addLayer({ id: TREE_KEEP_WATER, type: "fill", source: trees, "source-layer": "water", minzoom: 14, paint: { "fill-opacity": 0 } }, before())
          if (!map.getLayer(TREES)) {
            const { season: s, dayOfYear: d, treeDensity: density } = live.current
            const layer = new lib.TreesLayer({
              id: TREES, source: trees, density, farCutoff: false,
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

    if (roofs || treeSource === "overture") {
      resolveVectorUrl(findVectorSource("overture-buildings")!).then((url) => {
        roofUrl = url
        ensure()
      }, (err) => console.warn("[landmarks] Overture address", err))
    }
    ensure()
    map.on("styledata", ensure)
    // A lost WebGL context: the three.js layers are removed while the style is still there (the
    // library's own teardown, which also disposes the view's renderer), and ensure() makes new ones,
    // with a new renderer, once MapLibre has its style back (lib/webgl-context-loss.ts).
    const stopWatching = onContextLoss(map, {
      lost: () => {
        treesRef.current = null
        if (map.style) for (const id of [TREES, MODELS, ROOFS]) if (map.getLayer(id)) map.removeLayer(id)
      },
      restored: ensure,
    })
    return () => {
      cancelled = true
      stopWatching()
      map.off("styledata", ensure)
      treesRef.current = null
      if (map.style) {
        try {
          // Custom layers first: removing them restores the walls' paint they wrapped, and the
          // last one disposes the three.js renderer.
          for (const id of [TREES, MODELS, ROOFS, TREE_KEEP, TREE_KEEP_POIS, TREE_KEEP_WATER, WALL_PARTS, WALLS]) if (map.getLayer(id)) map.removeLayer(id)
          for (const id of [TREE_SOURCE, OVERTURE_TREE_SOURCE, ROOF_SOURCE]) if (map.getSource(id)) map.removeSource(id)
        } catch { /* the map is being torn down */ }
      }
      setStatedCredit(map, "landmarks", undefined)
      setModels((all) => { const { [viewKey]: _gone, ...rest } = all; return rest })
    }
  }, [enabled, mapRef, lib, models, sourcesKey, roofs, roofStyle, facades, defaultHeight, treeSource, protomapsKey, setModels, viewKey])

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
  }, [enabled, lib, mapRef, season, dayOfYear, treeSource])
  useEffect(() => { if (enabled) treesRef.current?.setDensity(treeDensity) }, [enabled, treeDensity, treeSource])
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
