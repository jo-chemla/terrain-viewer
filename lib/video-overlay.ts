// "Place on map" for a saved video (lib/video-library.ts): a MapLibre
// `video` source on the four corners of the view it was rendered from, with
// a raster layer on top. Raster layers are draped on the terrain like every
// other raster, so a top-down timelapse lies back on the ground it shows.
// Placed videos are remembered here and put back when a style rebuild (a
// basemap switch) drops them.

import type { Map as MaplibreMap, VideoSource } from "maplibre-gl"
import type { LngLat } from "./video-library"

interface Placed { url: string; corners: [LngLat, LngLat, LngLat, LngLat] }

const placed = new Map<string, Placed>()
const watched = new WeakSet<MaplibreMap>()
const listeners = new Set<() => void>()

const sourceId = (id: string) => `tv-video-${id}`

function addTo(map: MaplibreMap, id: string, p: Placed) {
  try {
    if (!map.isStyleLoaded() && !map.getStyle()) return
    if (!map.getSource(sourceId(id))) map.addSource(sourceId(id), { type: "video", urls: [p.url], coordinates: p.corners })
    if (!map.getLayer(sourceId(id))) map.addLayer({ id: sourceId(id), type: "raster", source: sourceId(id), paint: { "raster-fade-duration": 0 } })
    ;(map.getSource(sourceId(id)) as VideoSource | undefined)?.play?.()
  } catch (e) {
    console.warn("Could not place the video:", e)
  }
}

function removeFrom(map: MaplibreMap, id: string) {
  try {
    if (map.getLayer(sourceId(id))) map.removeLayer(sourceId(id))
    if (map.getSource(sourceId(id))) map.removeSource(sourceId(id))
  } catch { /* style gone */ }
}

function watch(map: MaplibreMap) {
  if (watched.has(map)) return
  watched.add(map)
  map.on("styledata", () => {
    for (const [id, p] of placed) if (!map.getSource(sourceId(id))) addTo(map, id, p)
  })
}

export function placeVideoOnMaps(maps: MaplibreMap[], id: string, blob: Blob, corners: [LngLat, LngLat, LngLat, LngLat]) {
  const prev = placed.get(id)
  if (prev) { for (const m of maps) removeFrom(m, id); URL.revokeObjectURL(prev.url) }
  const p: Placed = { url: URL.createObjectURL(blob), corners }
  placed.set(id, p)
  for (const m of maps) { watch(m); addTo(m, id, p) }
  listeners.forEach((l) => l())
}

export function removeVideoFromMaps(maps: MaplibreMap[], id: string) {
  const p = placed.get(id)
  if (!p) return
  for (const m of maps) removeFrom(m, id)
  placed.delete(id)
  URL.revokeObjectURL(p.url)
  listeners.forEach((l) => l())
}

export const isVideoPlaced = (id: string) => placed.has(id)

/** For a component to re-render when a video is placed or removed. */
export function subscribePlacedVideos(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
