// React wrapper for lib/matcap-live-gl-layer.ts's MatcapLiveLayer — the
// "Fast" (live-uniform, perspective-aware) alternative to MatcapSource/
// MatcapRasterLayer's raster-protocol pipeline. Mirrors PhongLiveGlLayer.tsx
// closely (see that file's header) — mounted imperatively via
// map.addLayer/removeLayer since react-map-gl's declarative <Layer> doesn't
// support `type: "custom"`: a full remount only when the upstream DEM
// changes (every cached normal texture would otherwise be for the wrong
// terrain), material/rotation/exaggeration/opacity changes go through
// updateOptions() instead.
import { useEffect, useRef } from "react"
import type { MapRef } from "react-map-gl/maplibre"
import type { CustomLayerInterface } from "maplibre-gl"
import type { TerrainSource } from "@/lib/terrain-types"
import type { CustomTerrainSource } from "@/lib/settings-atoms"
import { MatcapLiveLayer as MatcapLiveLayerImpl, type MatcapLiveOptions } from "@/lib/matcap-live-gl-layer"
// The pre-2026-11-17 hand-built drape, kept for Settings → Streaming → Native
// Terrain Draping off (renderToTerrainTile is an experimental MapLibre API).
import { MatcapLiveLayer as MatcapLiveLayerLegacy } from "@/lib/matcap-live-gl-layer-legacy"
import { useAtomValue } from "jotai"
import { nativeTerrainDrapeAtom } from "@/lib/settings-atoms"
import { hasRealTransform } from "@/lib/maplibre-internals"
import { useClientDemUpstream } from "./MapSources"
import { LAYER_SLOTS } from "./MapLayers"

const LIVE_LAYER_ID = "matcap-live"

export function MatcapLiveGlLayer({
  mapRef, enabled,
  matcapUrl, rotationDeg, exaggeration, opacity, lightRelativeToCamera,
  terrainSource, customTerrainSources, mapboxKey, maptilerKey, titilerEndpoint,
}: {
  mapRef: React.RefObject<MapRef | null>
  enabled: boolean
  matcapUrl: string
  rotationDeg: number
  exaggeration: number
  opacity: number
  lightRelativeToCamera: boolean
  terrainSource: TerrainSource | string
  customTerrainSources: CustomTerrainSource[]
  mapboxKey: string
  maptilerKey: string
  titilerEndpoint: string
}) {
  const clientUpstream = useClientDemUpstream(terrainSource, customTerrainSources, mapboxKey, maptilerKey, titilerEndpoint)
  const layerRef = useRef<MatcapLiveLayerImpl | MatcapLiveLayerLegacy | null>(null)

  const nativeDrape = useAtomValue(nativeTerrainDrapeAtom)
  useEffect(() => {
    if (!enabled || !clientUpstream) return
    const map = mapRef.current?.getMap()
    if (!map) return

    const options: MatcapLiveOptions = {
      upstreamTemplate: clientUpstream.template,
      encoding: clientUpstream.encoding,
      tileSize: clientUpstream.tileSize,
      minzoom: clientUpstream.minzoom,
      maxzoom: clientUpstream.maxzoom,
      matcapUrl, rotationDeg, exaggeration, opacity, lightRelativeToCamera,
    }
    // The legacy drape reads projection data from the map's Transform, which
    // MapLibre 6.19 removed: there the native drape is the only one.
    const layer = nativeDrape || !hasRealTransform(map) ? new MatcapLiveLayerImpl(LIVE_LAYER_ID, options) : new MatcapLiveLayerLegacy(LIVE_LAYER_ID, options as never)
    layerRef.current = layer
    let cancelled = false
    let rafHandle: number | null = null

    // The LAYER_SLOTS.MATCAP marker must already exist for `beforeId` to
    // resolve — retry across frames rather than assuming a single effect
    // run wins the race (same reasoning as PhongLiveGlLayer.tsx).
    const tryAddLayer = () => {
      if (cancelled) return
      if (!map.getLayer(LIVE_LAYER_ID) && map.getLayer(LAYER_SLOTS.MATCAP)) {
        map.addLayer(layer as unknown as CustomLayerInterface, LAYER_SLOTS.MATCAP)
        return
      }
      if (!map.getLayer(LIVE_LAYER_ID)) rafHandle = requestAnimationFrame(tryAddLayer)
    }
    tryAddLayer()

    const onStyleData = () => {
      if (!map.getLayer(LIVE_LAYER_ID)) tryAddLayer()
    }
    map.on("styledata", onStyleData)

    return () => {
      cancelled = true
      if (rafHandle !== null) cancelAnimationFrame(rafHandle)
      map.off("styledata", onStyleData)
      layerRef.current = null
      // Same map-teardown guard as PhongLiveGlLayer.tsx: after map.remove()
      // the style is gone and getLayer() itself throws.
      if (map.style && map.getLayer(LIVE_LAYER_ID)) map.removeLayer(LIVE_LAYER_ID)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, clientUpstream?.template, clientUpstream?.encoding, clientUpstream?.tileSize, clientUpstream?.minzoom, clientUpstream?.maxzoom, mapRef, nativeDrape])

  useEffect(() => {
    layerRef.current?.updateOptions({ matcapUrl, rotationDeg, exaggeration, opacity, lightRelativeToCamera })
  }, [matcapUrl, rotationDeg, exaggeration, opacity, lightRelativeToCamera])

  return null
}
