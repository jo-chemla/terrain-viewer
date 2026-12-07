// "Place on map" for a saved video (lib/video-library.ts): a MapLibre
// `video` source on the four corners of the view it was rendered from, with
// a raster layer on top. Raster layers are draped on the terrain like every
// other raster, so a top-down timelapse lies back on the ground it shows.
// Placed videos are remembered here and put back when a style rebuild (a
// basemap switch) drops them.
//
// Playback. Every map (view A..H) gets its own source, so its own <video>
// element; play, pause and seek go to all of them, the time is read from
// the first. MapLibre redraws a playing video by itself only without
// terrain: with terrain on, raster layers are drawn into cached
// render-to-texture tiles keyed by the source's feature-state revision
// (maplibre src/webgl/render_to_texture.ts, rtt_fingerprint.ts), which a
// new video frame never moves, so the drape froze until the camera moved.
// Each new video frame here bumps that revision (a throwaway feature state
// on the source; raster tiles ignore the state itself) and repaints, from
// requestVideoFrameCallback where the browser has it, a rAF loop otherwise.
// The loop stops on pause and on removal. A seek while paused uploads the
// frame itself: MapLibre's VideoSource only uploads while playing.

import type { Map as MaplibreMap, VideoSource } from "maplibre-gl"
import type { LngLat, VideoDate } from "./video-library"

export interface PlacedVideoInfo {
  url: string
  corners: [LngLat, LngLat, LngLat, LngLat]
  /** The timeline dates the video steps through, spread evenly over its
   *  duration (lib/video-timeline.ts). Absent on records saved before. */
  dates?: VideoDate[]
  durationSec: number
}

const placed = new Map<string, PlacedVideoInfo>()
const watched = new WeakSet<MaplibreMap>()
/** The maps each placed video was put on, for play/pause/seek. */
const placedMaps = new Map<string, MaplibreMap[]>()
const listeners = new Set<() => void>()
/** Time listeners: currentTime / play state changes of any placed video. */
const timeListeners = new Set<() => void>()
/** Video elements already hooked (repaint loop, time events). */
const hooked = new WeakSet<HTMLVideoElement>()

const sourceId = (id: string) => `tv-video-${id}`
const notify = () => listeners.forEach((l) => l())
const notifyTime = () => timeListeners.forEach((l) => l())

function videoOf(map: MaplibreMap, id: string): HTMLVideoElement | null {
  try {
    return (map.getSource(sourceId(id)) as VideoSource | undefined)?.getVideo?.() ?? null
  } catch { return null }
}

/** Moves the draped video's render-to-texture tiles to the current frame
 *  (see the header) and repaints. */
function refreshMap(map: MaplibreMap, id: string, frame: number) {
  try {
    if (!map.getSource(sourceId(id))) return
    map.setFeatureState({ source: sourceId(id), id: 0 }, { f: frame })
    map.triggerRepaint()
  } catch { /* style mid-rebuild */ }
}

/** A paused video's frame after a seek: MapLibre uploads only while playing. */
function uploadPausedFrame(map: MaplibreMap, id: string) {
  try {
    const src = map.getSource(sourceId(id)) as (VideoSource & { texture?: { bind: (f: number, w: number) => void } }) | undefined
    const video = src?.getVideo?.()
    const gl = (map as unknown as { painter?: { context?: { gl?: WebGLRenderingContext } } }).painter?.context?.gl
    if (!src?.texture || !video || !gl || video.readyState < 2) return
    src.texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video)
  } catch { /* internals moved: the frame shows on the next play */ }
}

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

/** Starts the repaint loop of one map's video, once per element. */
function hookVideo(map: MaplibreMap, id: string, video: FrameCallbackVideo) {
  if (hooked.has(video)) return
  hooked.add(video)
  let frame = 0
  let handle: number | null = null
  let viaFrameCallback = false
  const stop = () => {
    if (handle == null) return
    if (viaFrameCallback) video.cancelVideoFrameCallback?.(handle)
    else cancelAnimationFrame(handle)
    handle = null
  }
  const tick = () => {
    handle = null
    // Gone from the map (removed, or the style rebuilt with a new element).
    if (videoOf(map, id) !== video || video.paused) return
    refreshMap(map, id, ++frame)
    schedule()
  }
  const schedule = () => {
    if (handle != null) return
    viaFrameCallback = typeof video.requestVideoFrameCallback === "function"
    handle = viaFrameCallback ? video.requestVideoFrameCallback!(tick) : requestAnimationFrame(tick)
  }
  video.addEventListener("playing", () => { schedule(); notifyTime() })
  video.addEventListener("play", notifyTime)
  video.addEventListener("pause", () => { stop(); refreshMap(map, id, ++frame); notifyTime() })
  video.addEventListener("seeked", () => {
    if (video.paused) uploadPausedFrame(map, id)
    refreshMap(map, id, ++frame)
    notifyTime()
  })
  video.addEventListener("timeupdate", notifyTime)
  video.addEventListener("loadedmetadata", notifyTime)
  if (!video.paused) schedule()
}

/** Hooks the map's video as soon as the source has created it (it loads
 *  asynchronously after addSource). */
function hookWhenReady(map: MaplibreMap, id: string, tries = 0) {
  const video = videoOf(map, id)
  if (video) { hookVideo(map, id, video); notifyTime(); return }
  if (!placed.has(id) || tries > 200) return
  setTimeout(() => hookWhenReady(map, id, tries + 1), 50)
}

function addTo(map: MaplibreMap, id: string, p: PlacedVideoInfo) {
  try {
    if (!map.isStyleLoaded() && !map.getStyle()) return
    if (!map.getSource(sourceId(id))) map.addSource(sourceId(id), { type: "video", urls: [p.url], coordinates: p.corners })
    if (!map.getLayer(sourceId(id))) map.addLayer({ id: sourceId(id), type: "raster", source: sourceId(id), paint: { "raster-fade-duration": 0 } })
    ;(map.getSource(sourceId(id)) as VideoSource | undefined)?.play?.()
    hookWhenReady(map, id)
  } catch (e) {
    console.warn("Could not place the video:", e)
  }
}

function removeFrom(map: MaplibreMap, id: string) {
  try {
    videoOf(map, id)?.pause()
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

export function placeVideoOnMaps(
  maps: MaplibreMap[], id: string, blob: Blob, corners: [LngLat, LngLat, LngLat, LngLat],
  extra: { dates?: VideoDate[]; durationSec?: number } = {},
) {
  const prev = placed.get(id)
  if (prev) { for (const m of placedMaps.get(id) ?? maps) removeFrom(m, id); URL.revokeObjectURL(prev.url) }
  const p: PlacedVideoInfo = { url: URL.createObjectURL(blob), corners, dates: extra.dates, durationSec: extra.durationSec ?? 0 }
  placed.set(id, p)
  placedMaps.set(id, maps)
  for (const m of maps) { watch(m); addTo(m, id, p) }
  notify()
  notifyTime()
}

export function removeVideoFromMaps(maps: MaplibreMap[], id: string) {
  const p = placed.get(id)
  if (!p) return
  for (const m of new Set([...maps, ...(placedMaps.get(id) ?? [])])) removeFrom(m, id)
  placed.delete(id)
  placedMaps.delete(id)
  URL.revokeObjectURL(p.url)
  notify()
  notifyTime()
}

export const isVideoPlaced = (id: string) => placed.has(id)

/** The placed videos, oldest placement first. */
export const placedVideoIds = (): string[] => [...placed.keys()]
export const placedVideoInfo = (id: string): PlacedVideoInfo | undefined => placed.get(id)

/** For a component to re-render when a video is placed or removed. */
export function subscribePlacedVideos(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** For a component to re-render on a placed video's time or play state. */
export function subscribePlacedVideoTime(fn: () => void): () => void {
  timeListeners.add(fn)
  return () => { timeListeners.delete(fn) }
}

function videosOf(id: string): HTMLVideoElement[] {
  return (placedMaps.get(id) ?? []).map((m) => videoOf(m, id)).filter((v): v is HTMLVideoElement => !!v)
}

export interface PlacedPlayback { currentTime: number; duration: number; paused: boolean }

/** The placed video's playback, read from its first map; null before the
 *  element exists. */
export function placedVideoPlayback(id: string): PlacedPlayback | null {
  const v = videosOf(id)[0]
  if (!v) return null
  const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : placed.get(id)?.durationSec ?? 0
  return { currentTime: v.currentTime, duration: d, paused: v.paused }
}

export function playPlacedVideo(id: string) {
  for (const v of videosOf(id)) void v.play().catch(() => {})
}

export function pausePlacedVideo(id: string) {
  for (const v of videosOf(id)) v.pause()
}

/** Seeks every map's copy, clamped to the video. */
export function seekPlacedVideo(id: string, seconds: number) {
  for (const v of videosOf(id)) {
    const d = Number.isFinite(v.duration) ? v.duration : seconds
    v.currentTime = Math.max(0, Math.min(d, seconds))
  }
  notifyTime()
}
