// Pure helpers for a placed timelapse video (lib/video-overlay.ts) and its
// bracket on the shared timeline: the four ground corners of a top-down
// frame, and which timeline date the video shows at a given time.

import { stepAt } from "./keyframe-steps"
import type { LngLat, VideoDate } from "./video-library"

// ─── Frame corners ───────────────────────────────────────────────────────────

const TILE_SIZE = 512 // MapLibre's world size at zoom 0, in CSS pixels
const MAX_LAT = 85.051128779806604

const mercX = (lng: number) => (lng + 180) / 360
const mercY = (lat: number) => {
  const φ = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180
  return (1 - Math.log(Math.tan(Math.PI / 4 + φ / 2)) / Math.PI) / 2
}
const lngOf = (x: number) => x * 360 - 180
const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

export interface FrameCornersInput {
  /** The camera's centre and zoom (MapLibre's). */
  lng: number
  lat: number
  zoom: number
  /** The rendered frame's size in CSS pixels (the map container's
   *  clientWidth/clientHeight, never canvas.width: the canvas counts device
   *  pixels, devicePixelRatio times more). */
  width: number
  height: number
  /** The map's padding in CSS pixels: the centre sits in the middle of
   *  the padded box, not of the frame. */
  padding?: { top?: number; bottom?: number; left?: number; right?: number }
  /** The camera's bearing in degrees (MapLibre's: the compass direction at
   *  the top of the frame, clockwise from north). 0 when left out. */
  bearing?: number
}

/**
 * The ground under the four corners of a still, top-down (nadir) frame, in
 * MapLibre's video source order (top left, top right, bottom right, bottom
 * left of the frame). Pure Web Mercator arithmetic: at pitch 0 a CSS pixel
 * spans 1 / (512 · 2^zoom) of the world on the plane the zoom is defined on
 * (the centre's elevation), so the frame maps onto the ground linearly.
 *
 * A bearing turns the frame around MapLibre's centre point: each corner's
 * offset from that point is rotated by the bearing in mercator pixel space
 * (y down, so a positive angle turns clockwise, as the bearing does), then
 * unprojected. The quad is no longer north-up then, which the image and
 * video sources take as it is: four corners, in frame order.
 *
 * It replaces map.unproject() on the four canvas corners, which with
 * terrain on reads the terrain's coordinate framebuffer: a corner pixel on
 * the frame's very edge falls outside that buffer and drops back to the sea
 * level plane, other corners hit the relief, so the quad came out skewed
 * and too large over high ground. The frame is draped on the terrain by
 * mercator position, so the centre-elevation plane is the one that lines
 * the video up with the map around the centre.
 */
export function frameCorners(o: FrameCornersInput): [LngLat, LngLat, LngLat, LngLat] {
  const world = TILE_SIZE * 2 ** o.zoom
  const pad = { top: 0, bottom: 0, left: 0, right: 0, ...o.padding }
  // MapLibre's centre point: the middle of the padded box.
  const cxPx = (o.width + pad.left - pad.right) / 2
  const cyPx = (o.height + pad.top - pad.bottom) / 2
  const cx = mercX(o.lng)
  const cy = mercY(o.lat)
  const θ = ((o.bearing ?? 0) * Math.PI) / 180
  const cos = Math.cos(θ)
  const sin = Math.sin(θ)
  const at = (px: number, py: number): LngLat => {
    const dx = px - cxPx
    const dy = py - cyPx
    return [lngOf(cx + (dx * cos - dy * sin) / world), latOf(cy + (dx * sin + dy * cos) / world)]
  }
  return [at(0, 0), at(o.width, 0), at(o.width, o.height), at(0, o.height)]
}

// ─── Dates over the video's duration ──────────────────────────────────────────

/** The index of the date shown at `currentTime`: the export spreads the
 *  dates evenly over the duration (keyframe-steps stepAt), -1 without dates. */
export function videoDateIndexAt(dateCount: number, currentTime: number, duration: number): number {
  return stepAt(dateCount, duration > 0 ? currentTime / duration : 0)
}

/** The time to seek to for date `index`: the middle of its slot, so float
 *  rounding never lands on the neighbour. */
export function videoTimeForDateIndex(dateCount: number, index: number, duration: number): number {
  if (dateCount <= 0 || !(duration > 0)) return 0
  const i = Math.max(0, Math.min(dateCount - 1, Math.round(index)))
  return ((i + 0.5) / dateCount) * duration
}

/** The date nearest `ms` (dates in ascending order), -1 without dates. */
export function nearestVideoDateIndex(dates: VideoDate[], ms: number): number {
  let best = -1
  let bestD = Infinity
  dates.forEach((d, i) => {
    const dist = Math.abs(d.ms - ms)
    if (dist < bestD) { best = i; bestD = dist }
  })
  return best
}

/** "1:05" for 65 s, "0:03" for 3.4 s. */
export function formatClock(sec: number): string {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

// ─── Footprint ───────────────────────────────────────────────────────────────

/** The [west, south, east, north] box around a placed video's four ground
 *  corners, for "Fit video" (fitBounds). Null when a corner is not finite. */
export function cornersBounds(corners: readonly LngLat[]): [number, number, number, number] | null {
  if (!corners.length || corners.some((c) => !Number.isFinite(c[0]) || !Number.isFinite(c[1]))) return null
  const lngs = corners.map((c) => c[0])
  const lats = corners.map((c) => c[1])
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)]
}
