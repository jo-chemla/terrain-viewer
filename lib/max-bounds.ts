// Resolves a LngLatBounds tuple for the "Map Bounds" settings feature — reuses the
// exact same per-source-type bounds detection as handleFitToBounds in
// terrain-source-section.tsx (static .bounds field, tilejson manifest fetch, COG
// metadata via geomatico's protocol or titiler), but for constraining maplibre's
// `maxBounds` rather than one-shot flying the camera.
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

export type MaxBoundsMode = "none" | "terrain" | "raster" | "union" | "custom"
export const MAX_BOUNDS_MODES = ["none", "terrain", "raster", "union", "custom"] as const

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

export function unionBounds(a: LngLatBoundsTuple | null, b: LngLatBoundsTuple | null): LngLatBoundsTuple | null {
  if (!a) return b
  if (!b) return a
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
}

/** The overlap of two boxes, or null when they do not overlap. */
export function intersectBounds(a: LngLatBoundsTuple | null, b: LngLatBoundsTuple | null): LngLatBoundsTuple | null {
  if (!a || !b) return null
  const out: LngLatBoundsTuple = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
  return out[0] < out[2] && out[1] < out[3] ? out : null
}

/** One fence for several views, each with its own source footprint: the
 *  overlap when the footprints overlap (every view can be fenced to it), the
 *  union when they do not (a Dutch and a Mexican survey side by side must both
 *  stay reachable), null when no view has a footprint. */
export function sharedBounds(list: (LngLatBoundsTuple | null)[]): LngLatBoundsTuple | null {
  const boxes = list.filter((b): b is LngLatBoundsTuple => !!b)
  if (!boxes.length) return null
  let inter: LngLatBoundsTuple | null = boxes[0]
  for (const b of boxes.slice(1)) inter = intersectBounds(inter, b)
  if (inter) return inter
  return boxes.reduce<LngLatBoundsTuple | null>((acc, b) => unionBounds(acc, b), null)
}

/** The automatic fence: the views' source footprints (sharedBounds), widened
 *  to take in every active vector overlay's extent. A vector overlay never
 *  creates a fence on its own (worldwide sources leave the map free, and an
 *  overlay is drawn over them, not instead of them); it only keeps itself
 *  reachable inside one, so its Zoom to is never stopped by a fence drawn
 *  around a terrain on the other side of the world (INFOMAR off Ireland with
 *  PLATEAU in Tokyo, 2026-12-14). */
export function fenceWithOverlays(
  viewBounds: (LngLatBoundsTuple | null)[],
  overlayBounds: (LngLatBoundsTuple | null)[],
): LngLatBoundsTuple | null {
  let fence = sharedBounds(viewBounds)
  if (!fence) return null
  for (const b of overlayBounds) fence = unionBounds(fence, b)
  return fence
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
      pushToast({ key: `local-cog-${source.id}`, tone: "alert", title: "This file will not draw", body: `${source.name} is in EPSG:${check.epsg}, not Web Mercator (EPSG:3857); the in-browser reader does not reproject. Re-export it: gdalwarp -t_srs EPSG:3857 -of COG in.tif out.tif`, duration: 20000 })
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
