import { setHoverCursor, releaseHoverCursor } from "@/lib/map-cursor"
import type React from "react"
import { useEffect, useState, useMemo, useRef } from "react"
import { Source, Layer, useMap } from "react-map-gl/maplibre"
import type { MapLayerMouseEvent, ExpressionSpecification, MapSourceDataEvent } from "maplibre-gl"
import type * as maplibregl from "maplibre-gl"
import type { FeatureCollection, Geometry, GeoJsonProperties, Position } from "geojson"
import { getDefaultStore, useAtomValue, useSetAtom } from "jotai"
import { coverageOverlaysAtom, coverageLoadingAtom, coverageCountsAtom, loadCoverageFeatures, VIEW_COVERAGE_LEAVES, getMapterhornSourceMeta, coverageGsd, coverageGsdMeters, MAPTERHORN_COVERAGE_LAYER, TILE_COVERAGES, isTileCoverage, type TileCoverage, OVERLAY_COLORS, type MapterhornSourceMeta } from "@/lib/coverage-overlays"
import { customBasemapSourcesAtom, customTerrainSourcesAtom, elevationPickerActiveAtom, sunShadowActiveAtom, georefActiveAtom, hypsoRangePickAtom, coverageVisibleAtom, coverageFootprintsDrawnAtom, coverageOutlineOnlyAtom, coverageLineWidthAtom, COVERAGE_LINE_WIDTH_DEFAULT, tickPicksKeepAtom } from "@/lib/settings-atoms"
import { activeDrawModeAtom } from "@/components/TerrainControlPanel/TerraDrawSystem"
import { anyClickToolActive } from "@/lib/map-click-tools"
import { coverageUseRequestAtom, coverageUseKind } from "@/lib/use-coverage-use-request"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogClose } from "@/components/ui/dialog"
import { Tip } from "@/components/ui/tooltip"
import { Maximize, Minimize, X } from "lucide-react"
import { CoverageResults } from "./CoverageResults"
import { coverageInViewAtom, overlapStats, itemOverlapStats, overlapLabel, byOverlap, coverageSourcePrefix, coverageGroupOfLeaf, type CoverageInViewItem, type ViewBbox } from "@/lib/coverage-in-view"
import { coverageMostlyPictured, coverageResultsKind, hitDate, type CoverageHit } from "@/lib/coverage-results"
import { activeExtentIdsAtom } from "@/lib/settings-atoms"
import { useCoverageResultsLayout } from "./use-coverage-results-layout"
import { cn } from "@/lib/utils"
import { catalogFootprintsAtom } from "@/lib/timeline-catalogs"
import { CATALOG_FOOTPRINTS_FILL_ID } from "./CatalogFootprintsLayer"
import { itemPictures, itemPictureNow } from "@/lib/item-picture"
import { COVERAGE_MAX_ZOOM, COVERAGE_TOLERANCE_PX, footprintDots } from "@/lib/coverage-dots"

const SOURCE_ID = "coverage-overlays"
/** Coordinates at any depth (a ring, a polygon, a multipolygon). */
type NestedPositions = Position | NestedPositions[]

const FILL_ID = "coverage-overlays-fill"
const LINE_ID = "coverage-overlays-line"
// The footprints geojson-vt cuts away at this zoom, as dots (lib/coverage-dots.ts).
const DOT_SOURCE_ID = "coverage-overlays-dots"
const DOT_ID = "coverage-overlays-dot"
// One source and two layers per coverage drawn from vector tiles (TILE_COVERAGES):
// "mapterhorn-coverage", "blib:mapterhorn-imagery-coverage".
const tcSource = (c: TileCoverage) => `${c.id}-coverage`
const tcFill = (c: TileCoverage) => `${c.id}-coverage-fill`
const tcLine = (c: TileCoverage) => `${c.id}-coverage-line`
const TC_BY_FILL = new Map(TILE_COVERAGES.map((c) => [tcFill(c), c]))

type Hit = CoverageHit

/** The source filter's group of an overlay hit: the overlay tree's groups,
 *  the 3D and LiDAR indexes one by one (FLAI, Bing 3D…). */
const overlayGroup = (overlay: string | undefined, label: string): CoverageHit["group"] => {
  const g = coverageGroupOfLeaf(overlay ?? "")
  if (g.key !== "sources3d") return { key: g.key, label: g.label }
  const name = coverageSourcePrefix(overlay, "").replace(/ · $/, "")
  return name ? { key: `3d:${name}`, label: name } : { key: `3d:${label}`, label: g.label }
}

/** The ELI layer behind a click-list hit, for its thumbnail. */
const eliIdOf = new WeakMap<CoverageHit, string>()

/** The catalog footprints by item ref, made once per set: a click over a city
 *  can hit thousands of them, each looking its own outline up. */
const catalogGeometries = new WeakMap<FeatureCollection, Map<string, Geometry>>()
const catalogGeometry = (fc: FeatureCollection | null, ref: string): Geometry | undefined => {
  if (!fc) return undefined
  let index = catalogGeometries.get(fc)
  if (!index) { index = new Map(fc.features.map((f) => [String(f.properties?.ref), f.geometry])); catalogGeometries.set(fc, index) }
  return index.get(ref)
}

const viewOf = (m: maplibregl.Map): { bbox: ViewBbox; centre: [number, number] } => {
  const b = m.getBounds(), c = m.getCenter()
  return { bbox: [Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())], centre: [c.lng, c.lat] }
}
/** A feature may carry `urlTemplate` instead of a fixed `url`: {lat}/{lng}/{zoom}
 *  are filled from the click, so "open this elsewhere" lands on the place you
 *  clicked rather than on a provider home page. Used by the Bing Maps 3D
 *  overlay, whose whole point is "go and look at the mesh here". */
/**
 * Substitutes a destination's viewport placeholders. Two different camera
 * heights, because the two hosts mean different things by the number:
 * `{eh}` is Bing's, calibrated against its own 3D view (a z16 view over
 * Amiens sits near 150 m), and `{gealt}` is Google Earth's `…d` distance,
 * which runs about ten times larger for the same framing - the same formula
 * open-in-links.tsx uses for its Google Earth destinations.
 */
type CamCtx = { viewportW: number; viewportH: number; groundM: number }
/**
 * Esri's Scene Viewer `viewpoint=cam:x,y,z;heading,tilt` is the CAMERA, not
 * the point being looked at - and z is metres above sea level, not above
 * ground. Passing the clicked point with the Google Earth altitude put the
 * camera on the target with a made-up height: fine for a nadir view over
 * lowlands, badly off once tilted or in the Alps. So back the camera off:
 *
 *   D  distance camera -> target, sized so the target's screen extent
 *      matches this map's: half the visible diagonal over tan(fov/2), with
 *      Esri's fov being DIAGONAL and 55 by default
 *   h  height above target = D cos(tilt);  s = D sin(tilt) back along the
 *      reverse heading, so the camera sits behind the target looking at it
 *   z  h + ground elevation at the target
 */
const esriCamera = (lng: number, lat: number, zoom: number, bearing: number, pitch: number, cam: CamCtx) => {
  const rad = Math.PI / 180
  // 2^(zoom+1): maplibre zooms are on 512 px tiles, so a screen pixel is HALF
  // the classic 256-tile 156543/2^z figure. Using 2^zoom here put the camera
  // twice too far out and Scene Viewer framed four times the area.
  const gsd = (156543.03392 * Math.cos(lat * rad)) / Math.pow(2, zoom + 1)
  const D = (gsd * Math.hypot(cam.viewportW, cam.viewportH)) / 2 / Math.tan((55 / 2) * rad)
  const h = D * Math.cos(pitch * rad), sBack = D * Math.sin(pitch * rad)
  const camLat = lat - (sBack * Math.cos(bearing * rad)) / 111320
  const camLng = lng - (sBack * Math.sin(bearing * rad)) / (111320 * Math.cos(lat * rad))
  return { x: camLng.toFixed(6), y: camLat.toFixed(6), z: String(Math.round(h + cam.groundM)) }
}

// Past 90 degrees (Settings → Camera → Max pitch) the camera looks up from
// below the point it orbits; none of these viewers takes that (Google Earth
// and Bing tilt stop at the horizon) and the Esri camera above would land
// underground (cos(tilt) < 0). They get the horizon view instead.
const fillViewport = (tpl: string, lng: number, lat: number, zoom: number, bearing: number, rawPitch: number, cam?: CamCtx, pitch = Math.min(90, rawPitch)) =>
  tpl.replace(/\{esri(X|Y|Z)\}/g, (_, k: string) => {
      const c = esriCamera(lng, lat, zoom, bearing, pitch, cam ?? { viewportW: 1280, viewportH: 800, groundM: 0 })
      return k === "X" ? c.x : k === "Y" ? c.y : c.z
    })
    .replace(/\{lat\}/g, lat.toFixed(6)).replace(/\{lng\}/g, lng.toFixed(6))
    .replace(/\{zoom\}/g, zoom.toFixed(1))
    .replace(/\{bearing\}/g, (((bearing % 360) + 360) % 360).toFixed(2))
    .replace(/\{pitch\}/g, pitch.toFixed(2))
    .replace(/\{eh\}/g, String(Math.round((156543.034 * Math.cos((lat * Math.PI) / 180) / Math.pow(2, zoom)) * 100)))
    .replace(/\{gealt\}/g, String(Math.round(((38000 * 4096) / Math.pow(2, zoom)) * Math.cos((lat * Math.PI) / 180))))
    // Web Mercator metres - what hub.flai.ai's ?c=x,y is in.
    .replace(/\{mercX\}/g, String(Math.round((lng / 180) * 20037508.34)))
    .replace(/\{mercY\}/g, String(Math.round((Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * 20037508.34)))

/**
 * Draws the coverage overlays picked in Source Info (see
 * lib/coverage-overlays.ts) on this map: Mapterhorn's coverage vector tiles
 * plus GeoJSON footprints for everything else. Hovering lists every overlay
 * under the cursor in a small floating box; clicking opens the same list as
 * a modal with the dataset links.
 */
export const CoverageOverlayLayer: React.FC<{ publishInView?: boolean }> = ({ publishInView = false }) => {
  const allIds = useAtomValue(coverageOverlaysAtom)
  const coverageVisible = useAtomValue(coverageVisibleAtom)
  const outlineOnly = useAtomValue(coverageOutlineOnlyAtom)
  // The Footprints switch off: every footprint at zero opacity (the sources
  // stay, so the lists, counts and in-view shares keep reading them) and no
  // hover box or click list on the map.
  const drawn = useAtomValue(coverageFootprintsDrawnAtom)
  const drawnRef = useRef(drawn)
  useEffect(() => { drawnRef.current = drawn }, [drawn])
  // The user's outline width as a factor on every footprint's own width.
  const lineWidth = useAtomValue(coverageLineWidthAtom)
  const widthScale = (Number.isFinite(lineWidth) && lineWidth > 0 ? lineWidth : COVERAGE_LINE_WIDTH_DEFAULT) / COVERAGE_LINE_WIDTH_DEFAULT
  // The master switch hides every overlay, the selection kept.
  const ids = useMemo(() => (coverageVisible ? allIds : []), [allIds, coverageVisible])
  const terrains = useAtomValue(customTerrainSourcesAtom)
  const basemaps = useAtomValue(customBasemapSourcesAtom)
  const { current: map } = useMap()
  const [collections, setCollections] = useState<Record<string, FeatureCollection>>({})
  const [hover, setHover] = useState<{ x: number; y: number; hits: Hit[] } | null>(null)
  const [clicked, setClicked] = useState<Hit[] | null>(null)
  // One per click: the list's filters start over on a new click, not when
  // the ELI thumbnails land in the same list.
  const [clickKey, setClickKey] = useState(0)
  const clickSeq = useRef(0)
  // A list where most items have a picture opens large AND as a grid of
  // cards, whatever it holds; otherwise compact AND as rows (a hand pick
  // lasts the session for lists of the same majority only). Old maps open
  // oldest first, terrain sources finest first (all unless picked otherwise
  // this session). Decided at the click, the ELI layers counted as pictured
  // while their tile's address is looked up, and once more when it is known.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const resultsKind = useMemo(() => coverageResultsKind(clicked ?? []), [clickKey])
  const [mostlyPictured, setMostlyPictured] = useState(false)
  const layout = useCoverageResultsLayout(resultsKind, mostlyPictured)
  const { large, setLarge } = layout
  const [shownCount, setShownCount] = useState(0)
  // The historical catalogs' item footprints (CatalogFootprintsLayer) are
  // listed and clicked like the overlays: a click puts the item on the view.
  const catalogFc = useAtomValue(catalogFootprintsAtom)
  const activeExtentIds = useAtomValue(activeExtentIdsAtom)
  const catalogOn = coverageVisible && !!catalogFc?.features.length
  const tileCoverageKey = TILE_COVERAGES.filter((c) => ids.includes(c.id)).map((c) => c.id).join("|")
  const tileCoverages = useMemo(() => TILE_COVERAGES.filter((c) => tileCoverageKey.split("|").includes(c.id)), [tileCoverageKey])
  // Each one's source catalog, by coverage id.
  const [mhMeta, setMhMeta] = useState<Record<string, Record<string, MapterhornSourceMeta>>>({})
  useEffect(() => {
    let cancelled = false
    for (const c of tileCoverages) {
      if (mhMeta[c.id]) continue
      getMapterhornSourceMeta(c.meta).then((m) => { if (!cancelled) setMhMeta((prev) => ({ ...prev, [c.id]: m })) }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [tileCoverages, mhMeta])
  const geoIds = useMemo(() => ids.filter((id) => !isTileCoverage(id)), [ids])
  // Leaves drawn from a per-view query (Allmaps, QMS): refetched on moveend.
  const viewIds = useMemo(() => geoIds.filter((id) => id in VIEW_COVERAGE_LEAVES), [geoIds])
  const viewKey = viewIds.join(",")
  // Which leaves are fetching, for the trees' spinners.
  const setCoverageLoading = useSetAtom(coverageLoadingAtom)
  // Counted per leaf: a fetch the view or the source list restarted ends after
  // its successor started, and must not clear the successor's spinner.
  const loadingCount = useRef(new Map<string, number>())
  const markLoading = (id: string, on: boolean) => {
    const n = Math.max(0, (loadingCount.current.get(id) ?? 0) + (on ? 1 : -1))
    loadingCount.current.set(id, n)
    setCoverageLoading((prev) => (!!prev[id] === n > 0 ? prev : n > 0 ? { ...prev, [id]: true } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== id))))
  }
  useEffect(() => {
    const m = map?.getMap()
    if (!m || !viewIds.length) return
    let ctrl: AbortController | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const refresh = () => {
      ctrl?.abort()
      ctrl = new AbortController()
      const signal = ctrl.signal
      const bounds = m.getBounds()
      for (const id of viewIds) {
        markLoading(id, true)
        VIEW_COVERAGE_LEAVES[id](bounds, signal)
          .then((fc) => { if (!signal.aborted) setCollections((prev) => ({ ...prev, [id]: fc })) })
          .catch(() => {})
          .finally(() => markLoading(id, false))
      }
    }
    const onMoveEnd = () => { if (timer) clearTimeout(timer); timer = setTimeout(refresh, 400) }
    refresh()
    m.on("moveend", onMoveEnd)
    return () => { m.off("moveend", onMoveEnd); if (timer) clearTimeout(timer); ctrl?.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, viewKey])
  // A deleted custom source takes its overlay with it.
  const setIds = useSetAtom(coverageOverlaysAtom)
  const requestUse = useSetAtom(coverageUseRequestAtom)
  const pickerActive = useAtomValue(elevationPickerActiveAtom)
  const sunActive = useAtomValue(sunShadowActiveAtom)
  const georefActive = useAtomValue(georefActiveAtom)
  const rangePick = useAtomValue(hypsoRangePickAtom)
  const drawMode = useAtomValue(activeDrawModeAtom)
  const toolActiveRef = useRef(false)
  toolActiveRef.current = anyClickToolActive({ elevationPicker: pickerActive, sunShadow: sunActive, georef: georefActive, hypsoRange: rangePick !== null }, drawMode)
  // "Picks join my sources": an undated catalog map goes on as an overlay.
  const picksKeepRef = useRef(true)
  picksKeepRef.current = useAtomValue(tickPicksKeepAtom)
  useEffect(() => {
    const live = new Set([...terrains.map((t) => `terrain:${t.id}`), ...basemaps.map((b) => `basemap:${b.id}`)])
    const stale = ids.filter((id) => (id.startsWith("terrain:") || id.startsWith("basemap:")) && !live.has(id))
    if (stale.length) setIds((prev) => prev.filter((id) => !stale.includes(id)))
  }, [ids, terrains, basemaps, setIds])

  useEffect(() => {
    let cancelled = false
    for (const id of geoIds) {
      if (collections[id] || id in VIEW_COVERAGE_LEAVES) continue
      markLoading(id, true)
      loadCoverageFeatures(id, { terrains, basemaps }).then((fc) => { if (!cancelled) setCollections((prev) => (prev[id] ? prev : { ...prev, [id]: fc })) }).catch(() => {}).finally(() => markLoading(id, false))
    }
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geoIds, terrains, basemaps])

  // The counts the Sources Coverage headers sum (only leaves that are on),
  // from the primary view only (every view holds the same collections).
  const setCoverageCounts = useSetAtom(coverageCountsAtom)
  useEffect(() => {
    if (!publishInView) return
    const next: Record<string, number> = {}
    for (const id of geoIds) if (collections[id]) next[id] = collections[id].features.length
    setCoverageCounts((prev) => {
      const keys = Object.keys(next)
      return keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === next[k]) ? prev : next
    })
  }, [publishInView, geoIds, collections, setCoverageCounts])
  const data = useMemo<FeatureCollection>(() => ({
    type: "FeatureCollection",
    features: geoIds.flatMap((id) => collections[id]?.features ?? []),
  }), [geoIds, collections])

  // A part turns into a dot at the zooms where geojson-vt drops its ring or
  // simplifies it under 4 points (lib/coverage-dots.ts), from the source's
  // tolerance and maxzoom, both set explicitly on the source below.
  const strokeFactor = outlineOnly ? 2 * widthScale : widthScale
  const dots = useMemo(() => footprintDots(data, COVERAGE_TOLERANCE_PX, COVERAGE_MAX_ZOOM), [data])

  // The whole footprint behind a rendered (tile-cut) feature, for the overlap.
  const geometryByKey = useMemo(() => {
    const index = new Map<string, Geometry>()
    for (const f of data.features) { const p = f.properties; index.set(`${p?.label}|${p?.detail}`, f.geometry) }
    return index
  }, [data])
  // Mapterhorn's coverage is vector tiles: its pieces in the loaded tiles,
  // per national source, stand in for the footprint.
  const mapterhornPieces = (m: maplibregl.Map, c: TileCoverage) => {
    // Polygon rings per national source (a MultiPolygon's coordinates).
    const bySource = new Map<string, Position[][][]>()
    if (!m.getSource(tcSource(c))) return bySource
    for (const f of m.querySourceFeatures(tcSource(c), { sourceLayer: MAPTERHORN_COVERAGE_LAYER })) {
      const src = String(f.properties?.source ?? "")
      if (!src) continue
      if (!bySource.has(src)) bySource.set(src, [])
      const g = f.geometry
      if (g.type === "Polygon") bySource.get(src)!.push(g.coordinates)
      else if (g.type === "MultiPolygon") bySource.get(src)!.push(...g.coordinates)
    }
    return bySource
  }
  const mapterhornHit = (c: TileCoverage, src: string, _lat: number): Hit => {
    const meta = mhMeta[c.id]?.[src]
    const mhRes = Number(meta?.resolution ?? (src === "glo30" ? 30 : NaN))
    return { gsdM: Number.isFinite(mhRes) ? mhRes : Infinity, useAs: c.useAs, label: c.label, group: c.group,
      detail: src === c.fallback ? c.fallbackDetail
        : meta ? `${meta.resolution} m · ${meta.name} (${meta.producer}) · "${src}"`
        : `source "${src}"`,
      url: c.url(src), overlay: c.id }
  }

  useEffect(() => {
    const m = map?.getMap()
    if (!m || (ids.length === 0 && !catalogOn)) return
    const hitsAt = (e: MapLayerMouseEvent, withStats = false): Hit[] => {
      const layers = [FILL_ID, DOT_ID, ...TC_BY_FILL.keys(), CATALOG_FOOTPRINTS_FILL_ID].filter((l) => m.getLayer(l))
      if (!layers.length) return []
      const seen = new Set<string>()
      const out: Hit[] = []
      for (const f of m.queryRenderedFeatures(e.point, { layers })) {
        const p = f.properties
        const gsd = coverageGsd(p, e.lngLat.lat)
        const tc = TC_BY_FILL.get(f.layer.id)
        const hit: Hit = tc
          ? mapterhornHit(tc, String(p.source), e.lngLat.lat)
          : f.layer.id === CATALOG_FOOTPRINTS_FILL_ID
          // An undated map (Map Warper) has no tick for the timeline to pick:
          // it goes on the view as the text search's undated hits do.
          ? { gsdM: Number.isFinite(Number(p.gsd)) && Number(p.gsd) > 0 ? Number(p.gsd) : Infinity, label: p.label, detail: p.detail ?? "", url: p.url || undefined,
              // No image published: listed with its link, nothing to use.
              ...(p.noImage ? {} : p.undated ? (picksKeepRef.current ? { overlay: `catalog-overlay:${p.ref}`, useAs: "overlay" as const } : { overlay: `catalog-basemap:${p.ref}`, useAs: "basemap" as const }) : { overlay: `catalog:${p.ref}`, useAs: "basemap" as const }),
              bounds: [Number(p.b0), Number(p.b1), Number(p.b2), Number(p.b3)], thumb: p.thumb || undefined, preview: p.preview || undefined,
              group: { key: `catalog:${p.source}`, label: String(p.catalogLabel || p.source || "Catalog") }, ...(p.undated ? {} : hitDate(p, String(p.label ?? ""))) }
          : { gsdM: coverageGsdMeters(p, e.lngLat.lat) ?? Infinity, label: `${coverageSourcePrefix(p.overlay, String(p.label ?? ""))}${p.label}`, detail: gsd ? `${gsd} · ${p.detail}` : p.detail,
              url: p.urlTemplate
                ? fillViewport(p.urlTemplate, e.lngLat.lng, e.lngLat.lat, m.getZoom(), m.getBearing(), m.getPitch(), {
                    viewportW: m.getContainer().clientWidth, viewportH: m.getContainer().clientHeight,
                    // queryTerrainElevation reports the EXAGGERATED height; Esri wants the real one.
                    groundM: (m.queryTerrainElevation(e.lngLat) ?? 0) / (m.getTerrain()?.exaggeration || 1),
                  })
                : p.url || undefined, overlay: p.overlay,
              useAs: p.role === "overlay" ? "overlay" : coverageUseKind(p.overlay) ?? undefined, needsKey: p.needsKey === true || p.needsKey === "true", thumb: p.thumb || undefined, preview: p.preview || undefined,
              group: overlayGroup(p.overlay, String(p.label ?? "")), ...hitDate(p, String(p.label ?? "")) }
        const k = `${hit.label}|${hit.detail}`
        if (seen.has(k)) continue
        seen.add(k)
        // An ELI layer: a coverage leaf's footprint (eliId), or a dated layer
        // of the timeline's OSM ELI catalog, whose tick's ref is the layer id.
        const eliId = p.eliId ?? (f.layer.id === CATALOG_FOOTPRINTS_FILL_ID && p.source === "eli" ? p.ref : undefined)
        if (eliId && !hit.thumb) eliIdOf.set(hit, String(eliId))
        if (f.layer.id === CATALOG_FOOTPRINTS_FILL_ID && p.ref && !hit.thumb) {
          // A tile-template item's picture is known at once (the same rule as the timeline's tick card).
          const pic = itemPictureNow({ ref: String(p.ref) }, { lng: e.lngLat.lng, lat: e.lngLat.lat, zoom: m.getZoom() })
          if (pic) { hit.thumb = pic.thumb; hit.preview = pic.preview }
        }
        if (withStats) {
          const { bbox, centre } = viewOf(m)
          if (tc) {
            const pieces = mapterhornPieces(m, tc).get(String(p.source))
            hit.stats = pieces?.length ? overlapStats({ type: "MultiPolygon", coordinates: pieces }, bbox, centre) : null
          } else if (f.layer.id === CATALOG_FOOTPRINTS_FILL_ID) {
            // The item's own outline, as drawn (the rendered feature's is cut at its tile).
            const own = catalogGeometry(getDefaultStore().get(catalogFootprintsAtom), String(p.ref))
            hit.stats = itemOverlapStats(hit.bounds!, own?.type === "Polygon" || own?.type === "MultiPolygon" ? own : null, bbox, centre)
          } else {
            const geom = geometryByKey.get(`${p.label}|${p.detail}`)
            hit.stats = overlapStats(geom, bbox, centre)
            if (geom && "coordinates" in geom) { const pts: [number, number][] = []; const walk = (c: NestedPositions) => { if (typeof c[0] === "number") pts.push(c as [number, number]); else (c as NestedPositions[]).forEach(walk) }; walk(geom.coordinates); if (pts.length) hit.bounds = [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))] }
          }
          if (hit.stats) hit.detail = `${hit.detail} · ${overlapLabel(hit.stats)}`
        }
        out.push(hit)
      }
      // The click list: the footprint matching the view best first (a
      // city plan over a world map when zoomed on the city), then the finest.
      // The hover box: finest first, no geometry work per mouse move.
      return withStats ? out.sort(byOverlap) : out.sort((a, b) => (a.gsdM === b.gsdM ? 0 : a.gsdM - b.gsdM))
    }
    let wasHit = false
    const onMove = (e: MapLayerMouseEvent) => {
      const hits = drawnRef.current ? hitsAt(e) : []
      const hit = hits.length > 0
      // The pointer cursor, through the canvas's one owner (lib/map-cursor.ts):
      // a drawing tool's own cursor stands over it.
      if (hit !== wasHit) { wasHit = hit; setHoverCursor(m.getCanvas(), "coverage", hit) }
      setHover(hits.length ? { x: e.point.x, y: e.point.y, hits } : null)
    }
    const onLeave = () => { setHover(null); if (wasHit) { wasHit = false; releaseHoverCursor(m.getCanvas(), "coverage") } }
    // A map click belongs to the elevation picker, the sun calculator or a
    // drawing tool while one is active: no coverage modal then.
    const onClick = (e: MapLayerMouseEvent) => {
      if (toolActiveRef.current || !drawnRef.current) return
      const hits = hitsAt(e, true)
      if (!hits.length) return
      const key = ++clickSeq.current
      setClicked(hits)
      setClickKey(key)
      setMostlyPictured(coverageMostlyPictured(hits, (h) => eliIdOf.has(h) && !h.needsKey))
      // ELI has no pictures: the layer's own tile under the click stands in,
      // through the one picture rule the tick card uses too (lib/item-picture.ts).
      const eli = hits.filter((h) => eliIdOf.has(h) && !h.thumb)
      if (eli.length) {
        itemPictures(eli, (h) => ({ eliId: eliIdOf.get(h) }), { lng: e.lngLat.lng, lat: e.lngLat.lat, zoom: m.getZoom() }).then((pics) => {
          for (const [h, pic] of pics) { h.thumb = pic.thumb; h.preview = pic.preview }
          if (clickSeq.current !== key) return
          if (pics.size) setClicked((prev) => (prev ? [...prev] : prev))
          setMostlyPictured(coverageMostlyPictured(hits))
        }).catch(() => { if (clickSeq.current === key) setMostlyPictured(coverageMostlyPictured(hits)) })
      }
    }
    m.on("mousemove", onMove)
    m.on("mouseout", onLeave)
    m.on("click", onClick)
    return () => { m.off("mousemove", onMove); m.off("mouseout", onLeave); m.off("click", onClick); releaseHoverCursor(m.getCanvas(), "coverage") }
    // mapterhornHit is a new function each render but reads only mhMeta, listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, ids.length, catalogOn, mhMeta, geometryByKey])

  // View A lists everything the drawn overlays hold for the view, for the
  // Sources Coverage section; refreshed as the map settles.
  const setInView = useSetAtom(coverageInViewAtom)
  useEffect(() => {
    const m = map?.getMap()
    if (!publishInView || !m) return
    if (!ids.length) { setInView(null); return }
    let timer: ReturnType<typeof setTimeout> | null = null
    const publish = () => {
      const { bbox, centre } = viewOf(m)
      const lat = centre[1]
      const items: CoverageInViewItem[] = []
      const seen = new Set<string>()
      for (const id of geoIds) {
        for (const f of collections[id]?.features ?? []) {
          const p: NonNullable<GeoJsonProperties> = f.properties ?? {}
          const stats = overlapStats(f.geometry, bbox, centre)
          if (!stats || stats.cover <= 0) continue
          const key = `${p.label}|${p.detail}`
          if (seen.has(key)) continue
          seen.add(key)
          const gsd = coverageGsd(p, lat)
          items.push({ leaf: id, label: `${coverageSourcePrefix(p.overlay, String(p.label ?? ""))}${p.label}`, detail: gsd ? `${gsd} · ${p.detail}` : p.detail, url: p.urlTemplate ? undefined : p.url || undefined,
            overlay: p.overlay, useAs: p.role === "overlay" ? "overlay" : coverageUseKind(p.overlay) ?? undefined,
            needsKey: p.needsKey === true || p.needsKey === "true", gsdM: coverageGsdMeters(p, lat) ?? Infinity, stats, thumb: p.thumb || undefined })
        }
      }
      for (const c of tileCoverages) {
        for (const [src, pieces] of mapterhornPieces(m, c)) {
          const stats = overlapStats({ type: "MultiPolygon", coordinates: pieces }, bbox, centre)
          if (!stats || stats.cover <= 0) continue
          items.push({ leaf: c.id, ...mapterhornHit(c, src, lat), stats })
        }
      }
      setInView({ items: items.sort(byOverlap), at: Date.now() })
    }
    const schedule = () => { if (timer) clearTimeout(timer); timer = setTimeout(publish, 300) }
    const onData = (e: MapSourceDataEvent) => { if (e.isSourceLoaded && tileCoverages.some((c) => tcSource(c) === e.sourceId)) schedule() }
    schedule()
    m.on("moveend", schedule)
    m.on("sourcedata", onData)
    return () => { m.off("moveend", schedule); m.off("sourcedata", onData); if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, publishInView, ids.length, geoIds, collections, tileCoverages, mhMeta])
  useEffect(() => () => { if (publishInView) setInView(null) }, [publishInView, setInView])

  if (ids.length === 0 && !catalogOn) return null
  return (
    <>
      {tileCoverages.map((c) => {
        // The source under all the others (GLO-30, Blue Marble): hollow.
        const isFallback: ExpressionSpecification = ["==", ["get", "source"], c.fallback]
        return (
          <Source key={c.id} id={tcSource(c)} type="vector" tiles={[c.tiles]} minzoom={0} maxzoom={14}>
            <Layer id={tcFill(c)} type="fill" source-layer={MAPTERHORN_COVERAGE_LAYER} paint={{
              "fill-color": c.color,
              "fill-opacity": outlineOnly || !drawn ? 0 : ["case", isFallback, 0.03, 0.22],
            }} />
            <Layer id={tcLine(c)} type="line" source-layer={MAPTERHORN_COVERAGE_LAYER} paint={{
              "line-color": c.color,
              "line-width": ["*", widthScale, outlineOnly ? ["case", isFallback, 0.8, 2.4] : ["case", isFallback, 0.4, 1.2]],
              "line-opacity": drawn ? ["case", isFallback, 0.4, 0.9] : 0,
            }} />
          </Source>
        )
      })}
      {geoIds.length > 0 && (
        <Source id={SOURCE_ID} type="geojson" data={data} tolerance={COVERAGE_TOLERANCE_PX} maxzoom={COVERAGE_MAX_ZOOM}>
          <Layer id={FILL_ID} type="fill" paint={{
            "fill-color": ["get", "color"],
            // noFill: outline-only sets (Allmaps: hundreds of overlapping maps
            // per city). The fill stays for hit-testing, at zero opacity.
            "fill-opacity": outlineOnly || !drawn ? 0 : ["case", ["boolean", ["get", "noFill"], false], 0, ["boolean", ["get", "hollow"], false], 0.04, ["coalesce", ["get", "opacity"], 0.2]],
          }} />
          <Layer id={LINE_ID} type="line" paint={{
            "line-color": ["get", "color"],
            "line-width": ["*", outlineOnly ? 2 * widthScale : widthScale, ["coalesce", ["get", "lineWidth"], 1.5]],
            "line-opacity": drawn ? ["coalesce", ["get", "lineOpacity"], 0.9] : 0,
          }} />
          {/* The active views' sources' extents, dashed and bolder, over the rest. */}
          {activeExtentIds.length > 0 && (
            <Layer id={`${LINE_ID}-active`} type="line" filter={["in", ["get", "overlay"], ["literal", activeExtentIds]]} paint={{
              "line-color": ["get", "color"], "line-width": Math.max(2.5, 1.5 * widthScale + 1), "line-dasharray": [2, 1.5], "line-opacity": drawn ? 0.95 : 0,
            }} />
          )}
        </Source>
      )}
      {geoIds.length > 0 && (
        // A dot only while geojson-vt has cut the part away (dotMaxZoom,
        // evaluated per tile at the tile's zoom, as the polygons are cut).
        // Its own source, so the overlap stats keep reading the polygons.
        <Source id={DOT_SOURCE_ID} type="geojson" data={dots} maxzoom={COVERAGE_MAX_ZOOM}>
          <Layer id={DOT_ID} type="circle" filter={["<", ["zoom"], ["get", "dotMaxZoom"]]} paint={{
            "circle-color": ["get", "color"],
            // The radius is the footprint's outline width (as the line layer
            // draws it), at least 1 px.
            "circle-radius": ["max", 1, ["*", strokeFactor, ["coalesce", ["get", "lineWidth"], 1.5]]],
            "circle-opacity": drawn ? ["coalesce", ["get", "lineOpacity"], 0.9] : 0,
          }} />
        </Source>
      )}
      {hover && (() => {
        // Beside the cursor, flipped to its left or above it near the map's
        // right or bottom edge, and never wider than the map: the box used to
        // run off the canvas when the cursor was close to an edge.
        const c = map?.getMap()?.getContainer()
        const W = c?.clientWidth ?? Infinity, H = c?.clientHeight ?? Infinity
        const flipX = hover.x > W - 340, flipY = hover.y > H - 200
        return (
          <div className="pointer-events-none absolute z-20 min-w-0 rounded-md border bg-popover/95 px-2 py-1 text-xs shadow-md"
            style={{
              maxWidth: `min(20rem, ${Math.max(160, (flipX ? hover.x : W - hover.x) - 20)}px)`,
              ...(flipX ? { right: W - hover.x + 12 } : { left: hover.x + 12 }),
              ...(flipY ? { bottom: H - hover.y + 12 } : { top: hover.y + 12 }),
            }}>
            {hover.hits.slice(0, 8).map((h, i) => <div key={i} className="truncate"><span className="font-medium">{h.label}</span> <span className="text-muted-foreground">{h.detail}</span></div>)}
            {hover.hits.length > 8 && <div className="text-muted-foreground">+{hover.hits.length - 8} more (click)</div>}
          </div>
        )
      })()}
      <Dialog open={!!clicked} onOpenChange={(o) => { if (!o) setClicked(null) }}>
        {/* Two sizes of the same modal: compact over the map, or large like
         *  the Bookmarks gallery (Enlarge); the list, its filters and its
         *  order are kept when switching. */}
        <DialogContent showCloseButton={false}
          className={cn("flex flex-col gap-3 overflow-hidden", large ? "h-[85vh] sm:max-w-5xl" : "max-h-[85vh] sm:max-w-lg")}>
          <div className="flex min-w-0 items-start gap-2">
            <DialogHeader className="min-w-0 flex-1 gap-0.5 text-left">
              <DialogTitle>Coverage under the cursor</DialogTitle>
              <DialogDescription>
                {clicked?.length ?? 0} source{clicked?.length === 1 ? "" : "s"} declare data here{clicked && shownCount !== clicked.length ? `; ${shownCount} shown` : ""}.
              </DialogDescription>
            </DialogHeader>
            {/* Hover only: the dialog focuses this first button on opening. */}
            <Tip content={large ? "Back to the compact list" : "Enlarge: the list in a large window"} hoverOnly>
              <button type="button" onClick={() => setLarge(!large)} aria-label={large ? "Shrink the list" : "Enlarge the list"} aria-pressed={large}
                className="shrink-0 cursor-pointer rounded-sm p-1 opacity-70 transition-opacity hover:bg-muted hover:opacity-100">
                {large ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
            </Tip>
            <DialogClose aria-label="Close" className="shrink-0 cursor-pointer rounded-sm p-1 opacity-70 transition-opacity hover:bg-muted hover:opacity-100">
              <X className="h-4 w-4" />
            </DialogClose>
          </div>
          {clicked && (
            <CoverageResults
              hits={clicked}
              listKey={clickKey}
              layout={layout}
              onCountChange={setShownCount}
              onZoom={(h) => { const b = h.bounds!; map?.getMap()?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 600 }); setClicked(null) }}
              onUse={(h) => { requestUse({ overlay: h.overlay!, nonce: Date.now() }); setClicked(null) }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
