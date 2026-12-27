// React wrapper for lib/phong-live-gl-layer.ts's PhongLiveLayer — the "Fast"
// (live-uniform) alternative to PhongSource/PhongRasterLayer's raster-
// protocol pipeline (flat in 2D, draped by MapLibre on 3D terrain). Mounted
// imperatively via map.addLayer/removeLayer since react-map-gl's declarative
// <Layer> doesn't support `type: "custom"`, matching the mount/update split
// the prior (deleted) PhongGlLayer wrapper used: a full remount only when the
// upstream DEM changes (every cached normal texture would otherwise be for
// the wrong terrain), light/strength/exaggeration/opacity changes go through
// updateOptions() instead — a live uniform write, never a remount.
import { useEffect, useRef, useState } from "react"
import type { MapRef } from "react-map-gl/maplibre"
import type { CustomLayerInterface } from "maplibre-gl"
import type { TerrainSource } from "@/lib/terrain-types"
import type { CustomTerrainSource } from "@/lib/settings-atoms"
import { PhongLiveLayer as PhongLiveLayerImpl, type PhongLiveOptions } from "@/lib/phong-live-gl-layer"
// The pre-2026-11-17 hand-built drape, kept for Settings → Streaming → Native
// Terrain Draping off (renderToTerrainTile is an experimental MapLibre API).
import { PhongLiveLayer as PhongLiveLayerLegacy } from "@/lib/phong-live-gl-layer-legacy"
import { useAtomValue } from "jotai"
import { nativeTerrainDrapeAtom } from "@/lib/settings-atoms"
import { useClientDemUpstream } from "./MapSources"
import { LAYER_SLOTS } from "./MapLayers"
import { onContextLoss } from "@/lib/webgl-context-loss"

const LIVE_LAYER_ID = "phong-live"

function hexToRgb01(hex?: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "")
  if (!m) return [1, 1, 1]
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export function PhongLiveGlLayer({
  mapRef, enabled,
  diffuseStrength, specularStrength, fresnelStrength = 0, fresnelPower = 3, fresnelDark = false, lightDir, lightAlt, lightRelativeToCamera, lightColor, extraLights, exaggeration, opacity,
  terrainSource, customTerrainSources, mapboxKey, maptilerKey, titilerEndpoint,
}: {
  mapRef: React.RefObject<MapRef | null>
  enabled: boolean
  diffuseStrength: number
  specularStrength: number
  /** Fresnel rim strength (0 = off) and falloff exponent; live renderer only. */
  fresnelStrength?: number
  fresnelPower?: number
  /** Dark rim (light theme) instead of a white one (dark theme). */
  fresnelDark?: boolean
  lightDir: number
  lightAlt: number
  lightRelativeToCamera: boolean
  /** Hex colours; lights 2 and 3 only reach the live renderer. */
  lightColor?: string
  extraLights?: { dir: number; alt: number; color: string }[]
  exaggeration: number
  opacity: number
  terrainSource: TerrainSource | string
  customTerrainSources: CustomTerrainSource[]
  mapboxKey: string
  maptilerKey: string
  titilerEndpoint: string
}) {
  const clientUpstream = useClientDemUpstream(terrainSource, customTerrainSources, mapboxKey, maptilerKey, titilerEndpoint)
  const layerRef = useRef<PhongLiveLayerImpl | PhongLiveLayerLegacy | null>(null)

  const nativeDrape = useAtomValue(nativeTerrainDrapeAtom)
  // Counts the WebGL contexts restored: the layer is built again for each.
  const [contextEpoch, setContextEpoch] = useState(0)
  useEffect(() => {
    if (!enabled || !clientUpstream) return
    const map = mapRef.current?.getMap()
    if (!map) return

    const options: PhongLiveOptions = {
      upstreamTemplate: clientUpstream.template,
      encoding: clientUpstream.encoding,
      tileSize: clientUpstream.tileSize,
      minzoom: clientUpstream.minzoom,
      maxzoom: clientUpstream.maxzoom,
      diffuseStrength, specularStrength, fresnelStrength, fresnelPower, fresnelDark, lightDir, lightAlt, lightRelativeToCamera, exaggeration, opacity,
      lightColor: hexToRgb01(lightColor), extraLights: (extraLights ?? []).map((l) => ({ dir: l.dir, alt: l.alt, color: hexToRgb01(l.color) })),
    }
    const layer = nativeDrape ? new PhongLiveLayerImpl(LIVE_LAYER_ID, options) : new PhongLiveLayerLegacy(LIVE_LAYER_ID, options as never)
    layerRef.current = layer
    let cancelled = false
    let rafHandle: number | null = null

    // A lost WebGL context kills this instance's programs and textures: it is
    // removed while the style is still there, and a new one is made once
    // MapLibre has its style back (lib/webgl-context-loss.ts).
    let released = false
    const stopWatching = onContextLoss(map, {
      lost: () => { released = true; if (map.style && map.getLayer(LIVE_LAYER_ID)) map.removeLayer(LIVE_LAYER_ID) },
      restored: () => setContextEpoch((n) => n + 1),
    })

    // The LAYER_SLOTS.PHONG marker (a `background`-type layer rendered by
    // MapLayers.tsx's LayerOrderSlots) must already exist for `beforeId` to
    // resolve — on first mount/a basemap style swap that isn't guaranteed to
    // be true yet, so retry across frames rather than assuming a single
    // effect run wins the race (same reasoning the prior, now-deleted
    // PhongGlLayer wrapper had for the same problem).
    const tryAddLayer = () => {
      if (cancelled || released) return
      if (!map.getLayer(LIVE_LAYER_ID) && map.getLayer(LAYER_SLOTS.PHONG)) {
        map.addLayer(layer as unknown as CustomLayerInterface, LAYER_SLOTS.PHONG)
        return
      }
      if (!map.getLayer(LIVE_LAYER_ID)) rafHandle = requestAnimationFrame(tryAddLayer)
    }
    tryAddLayer()

    // A basemap style swap (map.setStyle) clears every layer, including ones
    // added imperatively outside react-map-gl's own bookkeeping — re-add once
    // the new style has finished loading rather than silently staying gone.
    const onStyleData = () => {
      if (!map.getLayer(LIVE_LAYER_ID)) tryAddLayer()
    }
    map.on("styledata", onStyleData)

    return () => {
      cancelled = true
      if (rafHandle !== null) cancelAnimationFrame(rafHandle)
      map.off("styledata", onStyleData)
      stopWatching()
      layerRef.current = null
      // The whole <Map> may be tearing down in this same commit (e.g.
      // turning split mode off unmounts pane B's map entirely) — after
      // map.remove() the style object is gone and even getLayer() throws
      // ("Cannot read properties of undefined (reading 'getLayer')"), so
      // only clean up layers on a map that still has a live style.
      if (map.style && map.getLayer(LIVE_LAYER_ID)) map.removeLayer(LIVE_LAYER_ID)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, clientUpstream?.template, clientUpstream?.encoding, clientUpstream?.tileSize, clientUpstream?.minzoom, clientUpstream?.maxzoom, mapRef, nativeDrape, contextEpoch])

  const extraKey = JSON.stringify(extraLights ?? [])
  useEffect(() => {
    layerRef.current?.updateOptions({ diffuseStrength, specularStrength, fresnelStrength, fresnelPower, fresnelDark, lightDir, lightAlt, lightRelativeToCamera, exaggeration, opacity, lightColor: hexToRgb01(lightColor), extraLights: (extraLights ?? []).map((l) => ({ dir: l.dir, alt: l.alt, color: hexToRgb01(l.color) })) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffuseStrength, specularStrength, fresnelStrength, fresnelPower, fresnelDark, lightDir, lightAlt, lightRelativeToCamera, exaggeration, opacity, lightColor, extraKey])

  return null
}
