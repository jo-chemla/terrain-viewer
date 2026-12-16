// Resolves a LngLatBounds tuple for the "Map Bounds" settings feature — reuses the
// exact same per-source-type bounds detection as handleFitToBounds in
// terrain-source-section.tsx (static .bounds field, tilejson manifest fetch, COG
// metadata via geomatico's protocol or titiler), but for constraining maplibre's
// `maxBounds` rather than one-shot flying the camera.
import { copyFailedToast } from "@/lib/toast-actions"
import { getCogMetadata } from "@geomatico/maplibre-cog-protocol"
import { getVrtInfo } from "./vrt-protocol"
import type { CustomTerrainSource, CustomBasemapSource } from "./settings-atoms"
import { resolveLocalFileUrl, localFileId, getRegisteredLocalFile, validateLocalCogFile } from "./local-file-store"
import { pushToast } from "@/components/ui/toast"
import customSources from "./custom-sources.json"
import { TITILER_CACHE_KEY } from "@/lib/titiler-health"

// id -> shipped sample definition, across both terrain and basemap sample lists.
const SAMPLE_SOURCES_BY_ID: Record<string, { bounds?: LngLatBoundsTuple }> = Object.fromEntries(
  [...customSources.SAMPLE_TERRAIN_SOURCES, ...customSources.SAMPLE_BASEMAPS_SOURCES]
    .map((s) => [(s as { id: string }).id, s as { bounds?: LngLatBoundsTuple }]),
)

export type MaxBoundsMode = "none" | "terrain" | "raster" | "union" | "intersection" | "custom"
export const MAX_BOUNDS_MODES = ["none", "terrain", "raster", "union", "intersection", "custom"] as const
/** The modes computed from what is shown (lib/max-bounds.ts autoFence). */
export type AutoFenceMode = "terrain" | "raster" | "union" | "intersection"

export type LngLatBoundsTuple = [west: number, south: number, east: number, north: number]

/** A source's static extent: its own `bounds`, else the shipped sample with the
 *  same id. Sources are copied into localStorage on first use, so a copy saved
 *  before a sample gained `bounds` would otherwise stay boundless forever —
 *  which made "fit to bounds" do nothing while maxBounds still constrained to
 *  the right country. Both paths must agree, hence one helper. */
export function staticBoundsFor(
  source: { id?: string; bounds?: LngLatBoundsTuple } | undefined,
): LngLatBoundsTuple | null {
  if (!source) return null
  if (source.bounds) return source.bounds
  const sample = source.id ? SAMPLE_SOURCES_BY_ID[source.id] : undefined
  return sample?.bounds ?? null
}

/** The fence footprint of a source whose extent is read from its entry only
 *  (a built-in terrain or basemap): the bounds its metadata states, else the
 *  world. The rule, for every source, built in or not: no stated bounds =
 *  worldwide (since 2026-12-14; built-ins were always worldwide before). */
export function statedFootprint(
  source: { id?: string; bounds?: LngLatBoundsTuple } | undefined,
): LngLatBoundsTuple | "world" {
  return staticBoundsFor(source) ?? "world"
}

export function unionBounds(a: LngLatBoundsTuple | null, b: LngLatBoundsTuple | null): LngLatBoundsTuple | null {
  if (!a) return b
  if (!b) return a
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
}

/** A visible layer's footprint for the automatic fence: its box, or "world"
 *  when it is worldwide (Mapterhorn, a built-in basemap) or its extent cannot
 *  be found (permissive: an unknown extent never fences anything). */
export type FenceFootprint = LngLatBoundsTuple | "world"

/** One visible layer, by the role it plays for the bounds modes, and the
 *  view drawing it (absent: every view; only the intersection mode reads it). */
export type FenceLayer = { role: "terrain" | "basemap" | "overlay"; footprint: FenceFootprint; view?: string }

/** The overlap of two boxes, or null when they do not overlap. */
export function intersectBounds(a: LngLatBoundsTuple, b: LngLatBoundsTuple): LngLatBoundsTuple | null {
  const out: LngLatBoundsTuple = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
  return out[0] <= out[2] && out[1] <= out[3] ? out : null
}

/** The union of footprints: null (no fence) when there are none or when any
 *  of them is worldwide. */
export function unionFence(footprints: FenceFootprint[]): LngLatBoundsTuple | null {
  if (!footprints.length || footprints.some((f) => f === "world")) return null
  return (footprints as LngLatBoundsTuple[]).reduce<LngLatBoundsTuple | null>((acc, b) => unionBounds(acc, b), null)
}

/** The automatic fence, one for every view (since 2026-12-14):
 *  - "union": the union of every visible layer of every active view
 *    (terrain where some terrain visualization is drawn, the raster basemap
 *    where it is shown, raster and vector overlays, drawings);
 *  - "terrain" / "raster": the union of the visible layers in that role,
 *    then widened to take in the overlays, so an overlay never creates a
 *    fence in these modes but stays reachable inside one.
 *  Any worldwide layer among those counted leaves the map free (null). The
 *  views are never intersected: the overlap of two footprints was the fence
 *  that trapped the Historic Cairo side by side (two SkySat COGs, Mapterhorn
 *  under them taken for "no footprint" instead of "worldwide"). */
export function autoFence(mode: AutoFenceMode, layers: FenceLayer[]): LngLatBoundsTuple | null {
  if (mode === "union") return unionFence(layers.map((l) => l.footprint))
  if (mode === "intersection") return intersectionFence(layers)
  const role = mode === "terrain" ? "terrain" : "basemap"
  const base = unionFence(layers.filter((l) => l.role === role).map((l) => l.footprint))
  if (!base) return null
  return unionFence([base, ...layers.filter((l) => l.role === "overlay").map((l) => l.footprint)])
}

/** The "intersection" mode (opt-in, 2026-12-14): per view, the overlap of
 *  that view's visible layers (a worldwide layer overlaps everything, so it
 *  drops out: Mapterhorn under a COG fences to the COG); then the views are
 *  unioned, never intersected, so every view keeps its own subject
 *  reachable (intersecting the views is what trapped the Historic Cairo
 *  side by side). Safe by construction:
 *  - a view whose layers do not overlap falls back to its union (null, no
 *    fence, when one of them is worldwide), never to an empty fence;
 *  - a view whose layers are all worldwide is worldwide: no fence;
 *  - a layer without `view` belongs to every view.
 *  The camera is never trapped either way: keepViewInside widens the
 *  result to take in where the camera already is. */
export function intersectionFence(layers: FenceLayer[]): LngLatBoundsTuple | null {
  const views = Array.from(new Set(layers.map((l) => l.view).filter((v): v is string => !!v)))
  const groups = views.length
    ? views.map((v) => layers.filter((l) => !l.view || l.view === v))
    : [layers]
  let fence: LngLatBoundsTuple | null = null
  for (const group of groups) {
    if (!group.length) continue
    const boxes = group.map((l) => l.footprint).filter((f): f is LngLatBoundsTuple => f !== "world")
    if (!boxes.length) return null
    let inter: LngLatBoundsTuple | null = boxes[0]
    for (const b of boxes.slice(1)) inter = inter ? intersectBounds(inter, b) : null
    const viewFence = inter ?? unionFence(group.map((l) => l.footprint))
    if (!viewFence) return null
    fence = unionBounds(fence, viewFence)
  }
  return fence
}

/** How far out a fence lets the camera zoom: the fence may shrink to this
 *  share of the viewport (lib/underzoom.ts's Underzoom extendScale). */
export const FENCE_EXTEND_SCALE = 0.6

const MERC_MAX_LAT = 85.051129
const mercY = (lat: number) => {
  const l = Math.max(-MERC_MAX_LAT, Math.min(MERC_MAX_LAT, lat)) * Math.PI / 180
  return (1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2
}
const latOfMercY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

/** The box a top-down camera at `center`/`zoom` sees in a `width`x`height` px
 *  view (pitch and bearing ignored: a tilted view's horizon would otherwise
 *  read as half the world). */
export function viewBox(center: [number, number], zoom: number, width: number, height: number): LngLatBoundsTuple {
  const world = 512 * Math.pow(2, zoom)
  const halfX = width / 2 / world, halfY = height / 2 / world
  const x = (center[0] + 180) / 360, y = mercY(center[1])
  return [
    Math.max(-180, (x - halfX) * 360 - 180), latOfMercY(Math.min(1, y + halfY)),
    Math.min(180, (x + halfX) * 360 - 180), latOfMercY(Math.max(0, y - halfY)),
  ]
}

/** Never trap the camera: a new fence the current view does not fit in
 *  (its center outside, or zoomed out past what the fence allows) is widened
 *  to take in that view instead of snapping the camera back inside. The
 *  next fence computed while the camera is inside is applied as is. */
export function keepViewInside(fence: LngLatBoundsTuple | null, view: LngLatBoundsTuple | null, extendScale = FENCE_EXTEND_SCALE): LngLatBoundsTuple | null {
  if (!fence || !view) return fence
  const cx = (view[0] + view[2]) / 2, cy = (mercY(view[1]) + mercY(view[3])) / 2
  const inside = cx >= fence[0] && cx <= fence[2] && cy <= mercY(fence[1]) && cy >= mercY(fence[3])
  const fits = (view[2] - view[0]) * extendScale <= fence[2] - fence[0] + 1e-9
    && (mercY(view[1]) - mercY(view[3])) * extendScale <= mercY(fence[1]) - mercY(fence[3]) + 1e-9
  return inside && fits ? fence : unionBounds(fence, view)
}

/** The camera's lowest zoom never pulls the camera in: when it is already
 *  below the computed minimum, the minimum follows it down. */
export function keepZoomAllowed(minZoom: number, currentZoom: number | null | undefined): number {
  return typeof currentZoom === "number" && Number.isFinite(currentZoom) ? Math.min(minZoom, Math.max(0, Math.floor(currentZoom * 100) / 100)) : minZoom
}

export function bufferBounds(bounds: LngLatBoundsTuple, bufferDegrees: number): LngLatBoundsTuple {
  const [west, south, east, north] = bounds
  return [
    Math.max(-180, west - bufferDegrees),
    Math.max(-90, south - bufferDegrees),
    Math.min(180, east + bufferDegrees),
    Math.min(90, north + bufferDegrees),
  ]
}

interface ResolveOpts {
  useCogProtocolVsTitiler: boolean
  titilerEndpoint: string
}

/** Best-effort bounds lookup for a custom terrain/basemap source — returns null
 *  (no constraint) rather than throwing when a source has no known/fetchable
 *  extent (e.g. a worldwide built-in source, or a fetch failure). */
export async function resolveCustomSourceBounds(
  source: (CustomTerrainSource | CustomBasemapSource) | undefined,
  opts: ResolveOpts,
): Promise<LngLatBoundsTuple | null> {
  if (!source) return null
  const staticBounds = staticBoundsFor(source)
  if (staticBounds) return staticBounds

  if (source.type === "tilejson") {
    try {
      const res = await fetch(source.url)
      const data = await res.json()
      if (data.bounds) return data.bounds as LngLatBoundsTuple
    } catch (error) {
      console.error("Failed to fetch TileJSON bounds for max-bounds:", error)
    }
    return null
  }

  if (source.type === "cog-local") {
    const resolvedUrl = resolveLocalFileUrl(localFileId(source.url))
    if (!resolvedUrl) return null // not (re-)picked yet this session
    // A file not in EPSG:3857 has no usable bbox (the reader takes a
    // geographic file's degrees for metres); the section's fit toasts it.
    const file = getRegisteredLocalFile(localFileId(source.url))
    const check = file ? await validateLocalCogFile(file) : null
    if (check?.epsg != null && check.epsg !== 3857) {
      pushToast({ key: `local-cog-${source.id}`, tone: "alert", title: "This file will not draw", body: `${source.name} is in EPSG:${check.epsg}, not Web Mercator (EPSG:3857); the in-browser reader does not reproject. Re-export it: gdalwarp -t_srs EPSG:3857 -of COG in.tif out.tif`, duration: 20000, action: { label: "Copy the command", onClick: () => { const cmd = `gdalwarp -t_srs EPSG:3857 -of COG "${source.name}.tif" "${source.name}-3857.tif"`; navigator.clipboard.writeText(cmd).catch(() => copyFailedToast(cmd)) } } })
      return null
    }
    try {
      const metadata = await getCogMetadata(resolvedUrl)
      if (metadata?.bbox) return metadata.bbox as LngLatBoundsTuple
    } catch (error) {
      console.error("Failed to fetch local COG bounds for max-bounds:", error)
      pushToast({ key: `local-cog-${source.id}`, tone: "alert", title: "This file cannot be read", body: String((error as Error)?.message ?? error), duration: 20000 })
    }
    return null
  }

  if (source.type === "cog" || source.type === "vrt") {
    try {
      // Per-source pin wins (see terrain-source-section.tsx's handleFitToBounds).
      if (opts.useCogProtocolVsTitiler && !("cogViaTitiler" in source && source.cogViaTitiler)) {
        // A VRT is XML, not a GeoTIFF: its extent comes from its own
        // GeoTransform (lib/vrt-protocol.ts), not from a COG header.
        if (source.type === "vrt") {
          const info = await getVrtInfo(source.url)
          return info.bounds as LngLatBoundsTuple
        }
        const metadata = await getCogMetadata(source.url)
        if (metadata?.bbox) return metadata.bbox as LngLatBoundsTuple
      } else {
        const infoUrl = `${opts.titilerEndpoint}/cog/info.geojson?${TITILER_CACHE_KEY}&url=${encodeURIComponent(source.url)}`
        const res = await fetch(infoUrl)
        const data = await res.json()
        const bbox = data.bbox ?? data.properties?.bounds
        if (bbox) return bbox as LngLatBoundsTuple
      }
    } catch (error) {
      console.error("Failed to fetch COG bounds for max-bounds:", error)
    }
    return null
  }

  // Built-in (non-custom) sources and other custom types (wms/wmts/terrainrgb/
  // terrarium/stac/mosaicjson/wms-raw) have no static bounds field and no cheap
  // metadata fetch here — treated as unbounded (worldwide), same as "none".
  return null
}

/** Does `target` fall (even partly) outside the fence currently applied to
 *  `map`? Used to explain a fly-to that will visibly not arrive: maplibre
 *  clamps the camera to `maxBounds` silently, so asking to go somewhere
 *  outside it just leaves you where you were with no reason given. */
export function outsideFence(
  map: { getMaxBounds?: () => { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number } | null } | null | undefined,
  target: LngLatBoundsTuple,
): boolean {
  const fence = map?.getMaxBounds?.()
  if (!fence) return false
  const [west, south, east, north] = target
  // Any overlap at all counts as reachable — a fly-to to a partly-visible
  // extent still lands somewhere useful. Only a target with NO intersection
  // is worth interrupting for.
  return west > fence.getEast() || east < fence.getWest()
    || south > fence.getNorth() || north < fence.getSouth()
}
