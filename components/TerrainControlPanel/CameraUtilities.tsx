/**
 * CameraUtilities.tsx
 *
 * State ownership:
 *   nuqs URL params (owned here via useQueryStates):
 *     animDuration, animLoopMode, animSmoothCamera, animPlaying, animPlaying360,
 *     animPose1Delta (absolute — named "Delta" for consistency with animPose2Delta,
 *     though it has nothing to diff against), animPose2Delta (relative to animPose1Delta)
 *   Atoms with storage (persist across sessions):
 *     resolutionKeyAtom, renderQualityAtom, fpsAtom
 *   Local state (component-only):
 *     progress (elapsed fraction), exporting, exportProgress, exportCodec
 *
 * RAF loops use module-level engines (RafEngine instances below) so they
 * survive sidebar close/reopen — the component just reads isRunning() on
 * mount and can stop via engine.stop(). Since `playing`/`spinning` live in
 * the URL (not component state), pause/stop works correctly even right after
 * the sidebar remounts.
 */

import { useRef, useState, useCallback, useEffect, useMemo, type RefObject } from "react"
import { useQueryStates, parseAsBoolean, parseAsString, parseAsFloat, createParser } from "nuqs"
import { CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget } from "mediabunny"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import type { MapRef } from "react-map-gl/maplibre"
import { Play, Pause, Check, Video, Download } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Section, GroupHeading, MobileSlider } from "./controls-components"
import { atomWithStorage } from "jotai/utils"
import { useAtom, useAtomValue } from "jotai"
import { track } from "@/lib/analytics"
import { orbitRequestAtom } from "@/lib/settings-atoms"
import { Tip } from "@/components/ui/tooltip"

// import { type AppSnapshot, type CameraPose, encodeSnapshot, decodeSnapshot } from "@/lib/pose-codec"
// import { animEngine, spinEngine, fovEngine } from "@/lib/animation-engine"

/**
 * animation-engine.ts
 *
 * Module-level RAF manager for keyframe & 360 spin animations.
 * Survives React component unmount/remount (sidebar close/reopen).
 *
 * Usage:
 *   import { animEngine, spinEngine } from '@/lib/animation-engine'
 *   animEngine.start(tickFn)   // starts RAF loop calling tickFn
 *   animEngine.stop()          // cancels RAF
 *   animEngine.isRunning()     // check status
 */






/**
 * pose-codec.ts
 *
 * Compact JSON encode/decode of AppSnapshot for URL storage. A pose has 9 floats
 * (lat, lng, zoom, pitch, bearing, roll, vfov, refWidth, elevation) plus a variable-size
 * numericState map (only populated in "Complete" mode — see captureSnapshot).
 *
 * Format: `{"pose": {lat, lng, ...}, "numericState": {...}?}` — named keys rather
 * than a positional array, deliberately, for forward/backward compatibility: if a
 * pose field is ever added, removed, or reordered in CameraPose, an old encoded
 * URL still decodes correctly (missing fields fall back to DEFAULT_POSE below,
 * extra/unknown fields are ignored) instead of silently misreading values at the
 * wrong array index. The numericState object is omitted entirely when empty (the
 * common case: Smooth mode, or Complete mode where nothing besides camera differs).
 * Numbers are rounded to 6 decimals since raw float64 precision isn't meaningful
 * for lat/lng/opacity/etc and only adds digits. nuqs URL-encodes this string like
 * any other query value — no extra base64 layer needed.
 */

interface CameraPose {
  lat: number
  lng: number
  zoom: number
  pitch: number
  bearing: number
  roll: number
  vfov: number
  refWidth: number
  /** Camera-target elevation (metres, MapLibre's `getCameraTargetElevation`).
   *  NaN when unknown: poses captured before this field existed encode it as
   *  null and decode to NaN, and every delta through NaN stays NaN, so
   *  playback falls back to the height held at play start for that pose. */
  elevation: number
}

export interface AppSnapshot {
  pose: CameraPose
  numericState: Record<string, number>
}

const POSE_KEYS: (keyof CameraPose)[] = [
  "lat", "lng", "zoom", "pitch", "bearing", "roll", "vfov", "refWidth", "elevation",
]

// Fallback values for decoding a pose that's missing fields (e.g. an older/newer
// URL than this build expects) — matches this app's own default camera view.
const DEFAULT_POSE: CameraPose = {
  lat: 21.4208, lng: 0, zoom: 1.52, pitch: 0, bearing: 0, roll: 0, vfov: 36.869898, refWidth: 800, elevation: NaN,
}

// Default values for the numeric (non-camera) state fields that can end up in a
// pose's numericState — kept in sync by hand with the nuqs defaults declared in
// TerrainViewer.tsx's useQueryStates. Used only to backfill a pose that's missing
// a field the *other* pose just introduced (see setPose2 below) — every field
// here was, by construction, at exactly this default when it was omitted from a
// capture, since captureSnapshot only records fields the URL currently overrides.
const NUMERIC_STATE_DEFAULTS: Record<string, number> = {
  hillshadeOpacity: 1.0,
  lightingEffectsOpacity: 1.0,
  colorReliefOpacity: 0.35,
  slopeOpacity: 1.0,
  rasterBasemapOpacity: 1.0,
  exaggeration: 1,
  illuminationDir: 315,
  illuminationAlt: 45,
  hillshadeExag: 1.0,
  contourMinor: 50,
  contourMajor: 200,
  minElevation: 0,
  maxElevation: 8100,
  hypsoSliderMinBound: -8000,
  hypsoSliderMaxBound: 5000,
  graticuleWidth: 1.0,
  graticuleDensity: 0,
  slopeMinDegrees: 0,
  slopeMaxDegrees: 55,
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6

// ─── Encode ─────────────────────────────────────────────────────────────────────

function encodeSnapshot(snap: AppSnapshot): string {
  const pose: Partial<Record<keyof CameraPose, number>> = {}
  for (const k of POSE_KEYS) pose[k] = round6(snap.pose[k])
  const numericEntries = Object.entries(snap.numericState)
  const obj: { pose: typeof pose; numericState?: Record<string, number> } = { pose }
  if (numericEntries.length > 0) {
    obj.numericState = Object.fromEntries(numericEntries.map(([k, v]) => [k, round6(v)]))
  }
  return JSON.stringify(obj)
}

// ─── Decode ─────────────────────────────────────────────────────────────────────

function decodeSnapshot(encoded: string): AppSnapshot | null {
  try {
    const obj = JSON.parse(encoded)
    if (!obj || typeof obj !== "object" || !obj.pose || typeof obj.pose !== "object") return null
    const pose = {} as CameraPose
    for (const k of POSE_KEYS) {
      const v = obj.pose[k]
      pose[k] = typeof v === "number" ? v : DEFAULT_POSE[k]
    }
    const numericState = obj.numericState && typeof obj.numericState === "object" ? obj.numericState : {}
    return { pose, numericState }
  } catch {
    return null
  }
}

// ─── Delta helpers ──────────────────────────────────────────────────────────
// pose2 is stored in the URL as a delta from pose1 rather than an absolute
// snapshot — deltas are small numbers so there's no need for a fancier
// compressed encoding, but we still run them through the same compact binary
// codec above since it already handles the numericState map generically.

function subtractSnapshots(a: AppSnapshot, b: AppSnapshot): AppSnapshot {
  const pose = {} as CameraPose
  for (const k of POSE_KEYS) pose[k] = a.pose[k] - b.pose[k]
  const numericState: Record<string, number> = {}
  // Only keep keys that actually changed between the two captures — a field
  // overridden identically in both poses (or only in one, diffing against the
  // implicit 0) would otherwise pad the delta with pointless `key: 0` entries.
  for (const k of Object.keys(a.numericState)) {
    const delta = a.numericState[k] - (b.numericState[k] ?? 0)
    if (delta !== 0) numericState[k] = delta
  }
  return { pose, numericState }
}

function addSnapshots(a: AppSnapshot, delta: AppSnapshot): AppSnapshot {
  const pose = {} as CameraPose
  for (const k of POSE_KEYS) pose[k] = a.pose[k] + delta.pose[k]
  const numericState: Record<string, number> = {}
  for (const k of Object.keys(delta.numericState)) numericState[k] = (a.numericState[k] ?? 0) + delta.numericState[k]
  return { pose, numericState }
}

// ─── nuqs parser for poses ──────────────────────────────────────────────────────

/**
 * Usage with nuqs:
 *   import { createParser } from 'nuqs'
 *   export const parseAsSnapshot = createParser({
 *     parse: (v) => decodeSnapshot(v),
 *     serialize: (v) => encodeSnapshot(v),
 *   })
 */




type TickFn = (now: number) => boolean // return false to stop

class RafEngine {
  private rafId: number | null = null
  private tickFn: TickFn | null = null

  start(tick: TickFn) {
    this.stop()
    this.tickFn = tick
    const loop = (now: number) => {
      if (!this.tickFn) return
      const cont = this.tickFn(now)
      if (cont) {
        this.rafId = requestAnimationFrame(loop)
      } else {
        this.rafId = null
        this.tickFn = null
      }
    }
    this.rafId = requestAnimationFrame(loop)
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.tickFn = null
  }

  isRunning() {
    return this.rafId !== null
  }
}

/** Keyframe animation (pose1 → pose2) RAF engine */
const animEngine = new RafEngine()
/** Camera-target elevation held for the whole of a playback or scrub - see
 *  applyProgress. Captured when playback starts, cleared when it stops. */
const playbackElevation: { value: number | null } = { value: null }
/** True while the keyframe playback (or a scrub) is driving the camera with a
 *  held elevation. TerrainViewer's idle settle and view reconcile check it:
 *  both would otherwise read the held height as "stale", re-solve zoom and
 *  center onto the ground under the interpolated center, and the flight
 *  would follow the terrain the flight is meant to ignore. */
export function isPosePlaybackActive(): boolean {
  return animEngine.isRunning() || playbackElevation.value != null
}
function holdPlaybackElevation(map: ReturnType<typeof getMap>) {
  const m = map as unknown as { getCameraTargetElevation?: () => number; _camera?: { transform?: { elevation?: number } }; transform?: { elevation?: number } } | null
  const e = m?.getCameraTargetElevation?.() ?? m?._camera?.transform?.elevation ?? m?.transform?.elevation
  playbackElevation.value = Number.isFinite(e as number) ? (e as number) : null
}

/** 360° spin RAF engine */
const spinEngine = new RafEngine()

// Spin timing state lives here, module-level, alongside spinEngine itself — not as a
// useRef inside CameraButtons. The RAF tick closure that reads it is created once by
// whichever component instance called doStartSpin(); if the sidebar closes and reopens,
// a *new* CameraButtons mounts with its own fresh refs, but spinEngine (and the old
// tick closure) keeps running unchanged. Setting the new mount's own local ref to
// request a stop would never be seen by that old closure — the click would silently
// no-op, which is exactly the "shows Stop but the button doesn't work" bug this fixes.
const spinState = { last: null as number | null, elapsed: 0, stoppingAt: null as number | null }

/** FOV animation RAF engine */
const fovEngine = new RafEngine()








// ─── nuqs custom parser for poses ─────────────────────────────────────────────

// Exported so other components (e.g. TerrainControlPanel's Home button) can
// declare their own useQueryStates for animPose1Delta/animPose2Delta — nuqs
// supports multiple independent hook instances targeting the same URL key,
// all staying in sync, which is exactly what a "reset from elsewhere" caller
// needs without threading a callback/ref through this component.
export const parseAsSnapshot = createParser({
  parse: (v: string) => decodeSnapshot(v),
  serialize: (v: AppSnapshot) => encodeSnapshot(v),
})

// ─── Types ────────────────────────────────────────────────────────────────────

type LoopMode = "none" | "forward" | "bounce"
type RenderQuality = "quick" | "normal" | "hq"

interface ExportResolution {
  label: string; width: number; height: number
}

const EXPORT_RESOLUTIONS: ExportResolution[] = [
  { label: "Quick 360p 16:9",  width: 640,  height: 360 },
  { label: "720p 16:9",        width: 1280, height: 720 },
  { label: "1080p FHD 16:9",   width: 1920, height: 1080 },
  { label: "4K UHD 16:9",      width: 3840, height: 2160 },
  { label: "Native",           width: 0,    height: 0 },
  { label: "1080×1080 1:1",    width: 1080, height: 1080 },
  { label: "2048×2048 1:1",    width: 2048, height: 2048 },
]

const RENDER_QUALITY_OPTIONS: { value: RenderQuality; label: string; extraFrames: number }[] = [
  { value: "quick",  label: "Quick (0 extra frames)",  extraFrames: 0 },
  { value: "normal", label: "Normal (2 extra frames)", extraFrames: 2 },
  { value: "hq",     label: "HQ (10 extra frames)",    extraFrames: 10 },
]

// ─── Persistent Atoms (Export Settings) ───────────────────────────────────────

const resolutionKeyAtom = atomWithStorage("anim-resolution-key", "1080p FHD 16:9")
const renderQualityAtom = atomWithStorage<RenderQuality>("anim-render-quality", "normal")
const fpsAtom = atomWithStorage("anim-fps", 60)

// ─── Pure helpers ─────────────────────────────────────────────────────────────

const getMap = (ref: React.RefObject<MapRef | null>) => ref.current?.getMap() ?? null
const smoothstep   = (t: number) => t * t * (3 - 2 * t)
const smootherstep = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
const lerp         = (a: number, b: number, t: number) => a + (b - a) * t
const lerpAngle    = (a: number, b: number, t: number) => {
  const d = ((b - a + 540) % 360) - 180; return a + d * t
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function extractNumbers(obj: Record<string, unknown>, prefix = ""): Record<string, number> {
  const out: Record<string, number> = {}
  for (const key of Object.keys(obj)) {
    const path = prefix ? `${prefix}.${key}` : key
    const val = obj[key]
    if (typeof val === "number") out[path] = val
    else if (val && typeof val === "object" && !Array.isArray(val))
      Object.assign(out, extractNumbers(val as Record<string, unknown>, path))
  }
  return out
}

function applyNumbers(obj: Record<string, unknown>, nums: Record<string, number>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(obj)) as Record<string, unknown>
  for (const [path, val] of Object.entries(nums)) {
    const parts = path.split(".")
    let node = clone
    for (let i = 0; i < parts.length - 1; i++) node = node[parts[i]] as Record<string, unknown>
    node[parts[parts.length - 1]] = val
  }
  return clone
}

function lerpNumericMaps(a: Record<string, number>, b: Record<string, number>, t: number) {
  const out: Record<string, number> = {}
  for (const k of Object.keys(a)) out[k] = k in b ? lerp(a[k], b[k], t) : a[k]
  return out
}

/**
 * Apply a raw [0..1] progress value to the map + optional appState.
 */
function applyProgress(
  raw: number,
  p1: AppSnapshot, p2: AppSnapshot,
  map: ReturnType<typeof getMap>,
  appState: Record<string, unknown> | undefined,
  onAppStateChange: ((s: Record<string, unknown>, shallow?: boolean) => void) | undefined,
  shallow?: boolean
) {
  if (!map) return
  const t = smootherstep(clamp(raw, 0, 1))

  // jumpTo, not easeTo, and with the elevation spelled out. MapLibre 6.11
  // (maplibre-gl-js#8543) makes every unfrozen easeTo glide the camera
  // target's elevation to the terrain under the destination, and #8471
  // re-applies the terrain height the moment a freeze lifts - so a flight
  // driven by one easeTo per frame bobs over every ridge as if it were
  // avoiding the ground, freezeElevation or not. jumpTo with an explicit
  // `elevation` writes that height last and skips the easing machinery, so
  // the pose interpolates in a straight line; the height is the one the
  // target had when playback (or the scrub) began.
  // Roll rides in the same call: Map#setRoll is itself a jumpTo without an
  // elevation, and a second jumpTo per frame re-sampled the terrain under
  // the centre and threw the held height away (traced on 6.11.2).
  //
  // Elevation is a pose field too, so a flight from a high pose to a low
  // one interpolates the target height instead of holding the start value;
  // a pose captured before the field existed (NaN) uses the held height.
  // A pose captured before the field existed (or through a stale module,
  // e.g. Pose 1 set before a reload and Pose 2 after) decodes as NaN: use
  // the terrain height under that pose's centre, which is what its capture
  // would have recorded with the centre clamped to the ground, and only
  // then the height held at play start.
  const held = playbackElevation.value
  const groundAt = (lng: number, lat: number): number | null => {
    const m = map as unknown as { terrain?: { getElevationForLngLat?: (c: { lng: number; lat: number }, tr: unknown) => number }; _camera?: { transform?: unknown }; transform?: unknown }
    const tr = m._camera?.transform ?? m.transform
    const e = m.terrain?.getElevationForLngLat?.({ lng, lat }, tr)
    return Number.isFinite(e as number) ? (e as number) : null
  }
  const e1 = Number.isFinite(p1.pose.elevation) ? p1.pose.elevation : (groundAt(p1.pose.lng, p1.pose.lat) ?? held)
  const e2 = Number.isFinite(p2.pose.elevation) ? p2.pose.elevation : (groundAt(p2.pose.lng, p2.pose.lat) ?? held)
  const elevation = e1 != null && e2 != null ? lerp(e1, e2, t) : held
  map.jumpTo({
    center: [lerp(p1.pose.lng, p2.pose.lng, t), lerp(p1.pose.lat, p2.pose.lat, t)],
    zoom:   lerp(p1.pose.zoom, p2.pose.zoom, t),
    pitch:  lerp(p1.pose.pitch, p2.pose.pitch, t),
    bearing: lerpAngle(p1.pose.bearing, p2.pose.bearing, t),
    roll: lerp(p1.pose.roll, p2.pose.roll, t),
    ...(elevation != null ? { elevation } : {}),
  } as Parameters<typeof map.jumpTo>[0])
  map.setVerticalFieldOfView(lerp(p1.pose.vfov, p2.pose.vfov, t))
  map.triggerRepaint()

  if (appState && onAppStateChange &&
      Object.keys(p1.numericState).length > 0 &&
      Object.keys(p2.numericState).length > 0) {
    onAppStateChange(applyNumbers(appState, lerpNumericMaps(p1.numericState, p2.numericState, t)), shallow)
  }
}

// ─── Canvas resize helpers ────────────────────────────────────────────────────

type ExportMap = NonNullable<ReturnType<typeof getMap>>
/** MapLibre's private synchronous redraw, run after a resize. */
const forceUpdate = (map: ExportMap) => (map as ExportMap & { _update(): void })._update()
/** The container's style and the pixel ratio before an export resized them. */
interface CanvasState { width: string; height: string; position: string; zIndex: string; pixelRatio: number }

async function resizeCanvasForExport(map: ExportMap, targetW: number, targetH: number, refPose: AppSnapshot): Promise<CanvasState> {
  const container = map.getContainer()
  const prev: CanvasState = {
    width: container.style.width, height: container.style.height,
    position: container.style.position, zIndex: container.style.zIndex,
    pixelRatio: map.getPixelRatio(),
  }
  container.style.position = "absolute"
  container.style.left = "0"
  container.style.top = "0"
  container.style.zIndex = "0"
  container.style.width = `${targetW}px`
  container.style.height = `${targetH}px`
  map.setPixelRatio(1)
  map.resize()
  forceUpdate(map)
  await new Promise(r => requestAnimationFrame(r))
  await new Promise(r => requestAnimationFrame(r))
  applyProgress(0, refPose, refPose, map, undefined, undefined)
  map.triggerRepaint()
  await new Promise(r => requestAnimationFrame(r))
  return prev
}

async function restoreCanvas(map: ExportMap, prev: CanvasState) {
  const container = map.getContainer()
  container.style.width = prev.width
  container.style.height = prev.height
  container.style.position = prev.position
  container.style.zIndex = prev.zIndex
  map.setPixelRatio(prev.pixelRatio)
  map.resize()
  forceUpdate(map)
  await new Promise(r => requestAnimationFrame(r))
}

function reviveMapInteractions(map: ExportMap) {
  map.resize()
  forceUpdate(map)
  map.getCanvas().dispatchEvent(new MouseEvent("mousemove", { bubbles: true }))
}

// ─── Video export functions ─────────────────────────────────────────────────
// Import these from a separate file in production, kept inline for brevity.
//
// MediaBunny (npm package, already a dependency) muxes canvas frames straight into
// a real MP4 (H.264) via WebCodecs under the hood — no format-conversion step, no
// codec-support roulette across browsers the way MediaRecorder's mimeType probing
// needs. Falls back to the MediaRecorder/WebM path below if MediaBunny throws
// (e.g. a browser without the WebCodecs VideoEncoder), so export still succeeds
// either way, just as a heavier .webm file instead of .mp4.
async function exportVideoMediaBunny(
  canvas: HTMLCanvasElement, fps: number, durationMs: number,
  extraFramesPerStep: number,
  onProgress: (progress: number, codec: string) => void,
  recordFrame: (frameIndex: number, totalFrames: number) => Promise<void>
): Promise<Blob> {
  const totalFrames = Math.ceil((durationMs / 1000) * fps)
  const chunks: Uint8Array[] = []

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "fragmented" }),
    target: new StreamTarget(new WritableStream({
      write(chunk) { chunks.push(chunk.data) },
    })),
  })

  const videoSource = new CanvasSource(canvas, {
    codec: "avc", // H.264
    bitrate: QUALITY_HIGH,
    keyFrameInterval: 1.0,
  })
  output.addVideoTrack(videoSource, { frameRate: fps })

  await output.start()

  try {
    for (let i = 0; i < totalFrames; i++) {
      await recordFrame(i, totalFrames)
      for (let f = 0; f < 2 + extraFramesPerStep; f++) await new Promise(r => requestAnimationFrame(r))

      const timestamp = i / fps
      const duration = 1 / fps
      await videoSource.add(timestamp, duration)

      onProgress((i + 1) / totalFrames, "Exporting via MediaBunny (MP4/H.264)")
    }

    await output.finalize()
    const mimeType = await output.getMimeType()
    return new Blob(chunks.map((c) => c.buffer as ArrayBuffer), { type: mimeType })
  } catch (error) {
    await output.cancel()
    throw error
  }
}

// Raw WebCodecs fallback tier (no muxing library) — used when MediaBunny throws but
// the browser still supports VideoEncoder/VideoFrame directly. Encodes a bare H.264
// elementary stream (no real MP4 container/moov box), so playback compatibility is
// weaker than MediaBunny's proper muxed output; kept only as a middle rung before
// falling all the way back to MediaRecorder/WebM.
function getAvcLevel(width: number, height: number): string {
  const area = width * height
  if (area <= 414720) return "avc1.42E01E"
  if (area <= 983040) return "avc1.42E014"
  if (area <= 2228224) return "avc1.42E01F"
  if (area <= 8912896) return "avc1.42E028"
  return "avc1.42E033"
}

async function exportVideoWebCodecs(
  canvas: HTMLCanvasElement, fps: number, durationMs: number,
  extraFramesPerStep: number,
  onProgress: (progress: number, codec: string) => void,
  recordFrame: (frameIndex: number, totalFrames: number) => Promise<void>
): Promise<Blob> {
  const totalFrames = Math.ceil((durationMs / 1000) * fps)
  const { width, height } = canvas

  if (!("VideoEncoder" in window)) throw new Error("WebCodecs API not supported")

  const chunks: Uint8Array[] = []
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      chunks.push(data)
    },
    error: (e) => { throw e },
  })

  encoder.configure({
    codec: getAvcLevel(width, height),
    width, height,
    bitrate: 8_000_000,
    framerate: fps,
    avc: { format: "avc" },
  })

  for (let i = 0; i < totalFrames; i++) {
    await recordFrame(i, totalFrames)
    for (let f = 0; f < 2 + extraFramesPerStep; f++) await new Promise(r => requestAnimationFrame(r))

    const bitmap = await createImageBitmap(canvas)
    const frame = new VideoFrame(bitmap, {
      timestamp: (i / fps) * 1_000_000,
      duration: (1 / fps) * 1_000_000,
    })
    encoder.encode(frame, { keyFrame: i % 30 === 0 })
    frame.close()
    bitmap.close()
    onProgress((i + 1) / totalFrames, "Exporting via WebCodecs (H.264)")
  }

  await encoder.flush()
  encoder.close()

  const total = chunks.reduce((s, c) => s + c.byteLength, 0)
  const data = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) { data.set(c, offset); offset += c.byteLength }
  return new Blob([data.buffer as ArrayBuffer], { type: "video/mp4" })
}

async function exportVideoMediaRecorder(
  canvas: HTMLCanvasElement, fps: number, durationMs: number,
  extraFramesPerStep: number,
  onProgress: (progress: number, codec: string) => void,
  recordFrame: (frameIndex: number, totalFrames: number) => Promise<void>
): Promise<Blob> {
  const totalFrames = Math.ceil((durationMs / 1000) * fps)
  const chunks: Blob[] = []
  const codecOptions = [
    { mimeType: "video/webm;codecs=vp9", name: "MediaRecorder (VP9)" },
    { mimeType: "video/webm;codecs=vp8", name: "MediaRecorder (VP8)" },
    { mimeType: "video/webm",            name: "MediaRecorder (WebM)" },
  ]
  const selected = codecOptions.find(c => MediaRecorder.isTypeSupported(c.mimeType)) ?? codecOptions[2]
  const stream = canvas.captureStream(0)
  const recorder = new MediaRecorder(stream, { mimeType: selected.mimeType, videoBitsPerSecond: 12_000_000 })
  return new Promise((resolve, reject) => {
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
    recorder.onstop = () => resolve(new Blob(chunks, { type: selected.mimeType }))
    recorder.onerror = reject
    recorder.start()
    let i = 0
    const next = async () => {
      if (i >= totalFrames) { recorder.stop(); return }
      await recordFrame(i, totalFrames)
      for (let f = 0; f < 2 + extraFramesPerStep; f++) await new Promise(r => requestAnimationFrame(r))
      const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined
      track?.requestFrame?.()
      onProgress((i + 1) / totalFrames, `Exporting via ${selected.name}`)
      i++
      requestAnimationFrame(next)
    }
    next()
  })
}

// ─── Constants ────────────────────────────────────────────────────────────────

const CRUISE_DEG_PER_MS = 360 / 30_000
const EASE_MS = 1_500
const FOV_ANI_MS = 800

// ─── Props ────────────────────────────────────────────────────────────────────

interface CameraButtonsProps {
  mapRef: React.RefObject<MapRef | null>
  /** Full nuqs state from TerrainViewer — used for numericState extraction in "complete" mode */
  appState?: Record<string, unknown>
  /** setState for the app state (nuqs or local-safe setter) */
  setAppState?: (state: Record<string, unknown>, shallow?: boolean) => void
  /** Safe setter that buffers during animation to avoid nuqs conflicts */
  setAppStateSafe?: (state: Record<string, unknown>, shallow?: boolean) => void
}

// ─── Component ────────────────────────────────────────────────────────────────

function CameraButtons({ mapRef, appState, setAppState, setAppStateSafe }: CameraButtonsProps) {

  // ═══ URL-controlled state (nuqs) ═══════════════════════════════════════════
  const [animParams, setAnimParams] = useQueryStates({
    animDuration:     parseAsFloat.withDefault(3),
    animLoopMode:     parseAsString.withDefault("bounce"),
    animSmoothCamera: parseAsBoolean.withDefault(false),
    animPlaying:      parseAsBoolean.withDefault(false),
    animPlaying360:   parseAsBoolean.withDefault(false),
    animPose1Delta:   parseAsSnapshot,
    // Stored as a delta from pose1 (see subtractSnapshots/addSnapshots below), not an
    // absolute snapshot — deltas tend to be small so there's nothing extra to compress.
    animPose2Delta:   parseAsSnapshot,
  }, { shallow: true })

  const {
    animDuration: durationSec,
    animLoopMode: loopModeStr,
    animSmoothCamera: smoothCamera,
    animPlaying: playing,
    animPlaying360: spinning,
    animPose1Delta: pose1,
    animPose2Delta: pose2Delta,
  } = animParams

  const pose2 = useMemo(
    () => (pose1 && pose2Delta ? addSnapshots(pose1, pose2Delta) : null),
    [pose1, pose2Delta],
  )

  const loopMode = loopModeStr as LoopMode
  const durationMs = durationSec * 1_000

  // Setters (all go to URL)
  const setDurationSec = (v: number) => setAnimParams({ animDuration: v })
  const setLoopMode = (v: LoopMode) => setAnimParams({ animLoopMode: v })
  const setSmoothCamera = (v: boolean) => setAnimParams({ animSmoothCamera: v })
  const setPlaying = useCallback((v: boolean) => setAnimParams({ animPlaying: v }), [setAnimParams])
  const setSpinning = useCallback((v: boolean) => setAnimParams({ animPlaying360: v }), [setAnimParams])
  const setPose1 = (v: AppSnapshot | null) => {
    // Re-deriving pose1 keeps the existing pose2 delta, which shifts pose2's
    // absolute position along with it — that's the inherent trade-off of
    // storing pose2 relative to pose1.
    setAnimParams({ animPose1Delta: v })
  }
  // pose1 must exist first — pose2 is only meaningful as a delta from it.
  const setPose2 = (v: AppSnapshot | null) => {
    if (!v || !pose1) {
      setAnimParams({ animPose2Delta: null })
      return
    }
    // A numeric field can be in this new pose2 capture but missing from pose1 —
    // it was at its nuqs default when pose1 was set, then changed before pose2.
    // subtractSnapshots/addSnapshots would silently treat pose1's missing value
    // as 0 (wrong baseline), and interpolation (lerpNumericMaps) only walks
    // pose1's own keys, so the field would never animate at all — effectively
    // "not kept in memory". Backfill pose1 with the field's real default (that's
    // exactly what it was, by construction, since it wasn't overridden then) so
    // both the delta math and the interpolation actually account for it.
    const missingKeys = Object.keys(v.numericState).filter((k) => !(k in pose1.numericState))
    const pose1Backfilled: AppSnapshot = missingKeys.length === 0 ? pose1 : {
      ...pose1,
      numericState: {
        ...pose1.numericState,
        ...Object.fromEntries(missingKeys.map((k) => [k, NUMERIC_STATE_DEFAULTS[k] ?? 0])),
      },
    }
    setAnimParams({
      ...(missingKeys.length > 0 ? { animPose1Delta: pose1Backfilled } : {}),
      animPose2Delta: subtractSnapshots(v, pose1Backfilled),
    })
  }

  // ═══ Atoms with storage (export settings) ═════════════════════════════════
  const [resolutionKey, setResolutionKey] = useAtom(resolutionKeyAtom)
  const [renderQuality, setRenderQuality] = useAtom(renderQualityAtom)
  const [fps, setFps] = useAtom(fpsAtom)

  // ═══ Local state (component-only) ═════════════════════════════════════════
  const [progress, setProgress] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [exportCodec, setExportCodec] = useState("")
  // Draft text for the duration input — lets the field go through an empty/partial
  // state while typing without a controlled-input revert (parseFloat("") is NaN,
  // which used to bounce straight back to the last committed value on every keystroke).
  const [durationDraft, setDurationDraft] = useState(String(durationSec))
  useEffect(() => { setDurationDraft(String(durationSec)) }, [durationSec])

  // ═══ Derived ══════════════════════════════════════════════════════════════
  const canPlay = !!pose1 && !!pose2
  const selectedResolution = EXPORT_RESOLUTIONS.find(r => r.label === resolutionKey) ?? EXPORT_RESOLUTIONS[2]
  const selectedQuality = RENDER_QUALITY_OPTIONS.find(q => q.value === renderQuality) ?? RENDER_QUALITY_OPTIONS[1]

  // In smoothCamera mode, only interpolate camera; in complete mode also interpolate numericState
  const onAppStateChange = smoothCamera ? setAppStateSafe : setAppState
  const effectiveAppState = smoothCamera ? undefined : appState

  // ═══ Stable refs for RAF callbacks ════════════════════════════════════════
  const durationMsRef = useRef(durationMs)
  const loopRef = useRef(loopMode)
  const p1Ref = useRef(pose1)
  const p2Ref = useRef(pose2)
  const appRef = useRef(effectiveAppState)
  const cbRef = useRef(onAppStateChange)

  useEffect(() => { durationMsRef.current = durationMs }, [durationMs])
  useEffect(() => { loopRef.current = loopMode }, [loopMode])
  useEffect(() => { p1Ref.current = pose1 }, [pose1])
  useEffect(() => { p2Ref.current = pose2 }, [pose2])
  useEffect(() => { appRef.current = effectiveAppState }, [effectiveAppState])
  useEffect(() => { cbRef.current = onAppStateChange }, [onAppStateChange])

  // Playback timing refs
  const playStartRef = useRef(0)
  const playOffsetRef = useRef(0)
  const bounceDir = useRef<1 | -1>(1)

  // ═══ Sync running state on mount (survive sidebar reopen) ═════════════════
  useEffect(() => {
    // If URL says playing but engine stopped (e.g. animation finished while unmounted)
    if (playing && !animEngine.isRunning()) {
      // A shared link with animPlaying=true mounts this before the map
      // exists; starting then stopped on the first frame ("no map") and
      // cleared animPlaying, so animation links never autoplayed. Wait for
      // the map to have loaded, up to 20 s.
      let tries = 80
      const tryStart = () => {
        const m = getMap(mapRef) as unknown as { _loaded?: boolean } | undefined
        if (m && m._loaded) startPlay(progress >= 1 ? 0 : progress)
        else if (--tries > 0) autoplayTimer = setTimeout(tryStart, 250)
      }
      let autoplayTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(tryStart, 0)
      return () => clearTimeout(autoplayTimer)
    }
    if (spinning && !spinEngine.isRunning()) {
      doStartSpin()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []) // only on mount

  // ═══ FOV ══════════════════════════════════════════════════════════════════
  const setVFov = useCallback((targetDeg: number) => {
    const map = getMap(mapRef)
    if (!map) return
    const startFov = map.getVerticalFieldOfView()
    const startTime = performance.now()
    fovEngine.start((now) => {
      const t = Math.min((now - startTime) / FOV_ANI_MS, 1)
      map.setVerticalFieldOfView(lerp(startFov, targetDeg, smoothstep(t)))
      map.triggerRepaint()
      if (t >= 1) { requestAnimationFrame(() => map.resize()); return false }
      return true
    })
  }, [mapRef])

  // ═══ Snapshot capture ═════════════════════════════════════════════════════
  const captureSnapshot = useCallback((): AppSnapshot | null => {
    const map = getMap(mapRef)
    if (!map) return null
    const c = map.getCenter()
    const canvas = map.getCanvas()

    // extractNumbers(appState) sweeps every numeric leaf of the *entire* app state
    // (hillshade opacity, contour thresholds, graticule density, ...), most of which
    // the user never touched for this pose — they're just whatever the session's
    // settings happen to be. Only keep the ones that actually differ from their nuqs
    // default (i.e. what nuqs itself considers "changed" and has serialized into the
    // URL right now) — this is "what differs from the nuqs state at the moment the
    // pose button is clicked". Also drop lat/lng/zoom/pitch/bearing: they're already
    // captured in `pose` above, so keeping them here too would just duplicate them.
    let numericState: Record<string, number> = {}
    if (appState && !smoothCamera) {
      const overriddenKeys = new URLSearchParams(window.location.search)
      const cameraKeys = new Set<string>(POSE_KEYS as string[])
      numericState = Object.fromEntries(
        Object.entries(extractNumbers(appState))
          .filter(([key]) => overriddenKeys.has(key) && !cameraKeys.has(key))
      )
    }

    return {
      pose: {
        lat: c.lat, lng: c.lng, zoom: map.getZoom(),
        pitch: map.getPitch(), bearing: map.getBearing(),
        roll: map.getRoll?.() ?? 0,
        vfov: map.getVerticalFieldOfView(),
        refWidth: canvas.clientWidth,
        elevation: (map as unknown as { getCameraTargetElevation?: () => number }).getCameraTargetElevation?.() ?? NaN,
      },
      numericState,
    }
  }, [mapRef, appState, smoothCamera])

  // ═══ Keyframe playback ════════════════════════════════════════════════════
  const stopPlay = useCallback(() => {
    animEngine.stop()
    const map = getMap(mapRef)
    map?.setCenterClampedToGround(false)
    playbackElevation.value = null
    setPlaying(false)
  }, [mapRef, setPlaying])

  const startPlay = useCallback((fromProgress = 0) => {
    if (!p1Ref.current || !p2Ref.current) return
    animEngine.stop()
    const playMap = getMap(mapRef)
    // Off for the flight: with it on, MapLibre re-reads the ground under the
    // center every rendered frame and the held elevation would not hold.
    playMap?.setCenterClampedToGround(false)
    holdPlaybackElevation(playMap)
    bounceDir.current = 1
    playOffsetRef.current = clamp(fromProgress, 0, 1)
    playStartRef.current = performance.now()
    setPlaying(true)

    animEngine.start((now) => {
      const p1 = p1Ref.current; const p2 = p2Ref.current
      const map = getMap(mapRef)
      map?.setCenterClampedToGround(false)
      if (!p1 || !p2 || !map) { setPlaying(false); return false }

      const elapsed = now - playStartRef.current
      let raw = clamp(playOffsetRef.current + elapsed / durationMsRef.current, 0, 1)
      const mode = loopRef.current

      if (raw >= 1) {
        if (mode === "none") {
          applyProgress(1, p1, p2, map, appRef.current, cbRef.current, true)
          setProgress(1); setPlaying(false); return false
        }
        if (mode === "forward") { playStartRef.current = now; playOffsetRef.current = 0; raw = 0 }
        if (mode === "bounce") {
          bounceDir.current = bounceDir.current === 1 ? -1 : 1
          playStartRef.current = now; playOffsetRef.current = 0; raw = 0
        }
      }

      const displayRaw = bounceDir.current === 1 ? raw : 1 - raw
      applyProgress(displayRaw, p1, p2, map, appRef.current, cbRef.current, true)
      setProgress(displayRaw)
      return true // continue
    })
  }, [mapRef, setPlaying])

  const scrubReleaseRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleScrub = useCallback((val: number) => {
    const raw = val / 100
    const p1 = p1Ref.current; const p2 = p2Ref.current; const map = getMap(mapRef)
    if (!p1 || !p2 || !map) return
    setProgress(raw)
    if (playbackElevation.value == null) holdPlaybackElevation(map)
    applyProgress(raw, p1, p2, map, appRef.current, cbRef.current, false)
    if (!playing) {
      if (scrubReleaseRef.current) clearTimeout(scrubReleaseRef.current)
      scrubReleaseRef.current = setTimeout(() => { if (!animEngine.isRunning()) playbackElevation.value = null }, 1500)
    }
    if (playing) { playOffsetRef.current = raw; playStartRef.current = performance.now() }
  }, [playing, mapRef])

  // ═══ 360° spin ════════════════════════════════════════════════════════════
  const doStartSpin = useCallback(() => {
    const map = getMap(mapRef)
    if (!map) return
    spinState.last = null; spinState.elapsed = 0; spinState.stoppingAt = null
    setSpinning(true)

    spinEngine.start((now) => {
      const delta = spinState.last !== null ? now - spinState.last : 0
      spinState.last = now; spinState.elapsed += delta
      const speedIn = smoothstep(Math.min(spinState.elapsed / EASE_MS, 1))
      let mul: number
      if (spinState.stoppingAt) {
        const tOut = Math.min((now - spinState.stoppingAt) / EASE_MS, 1)
        mul = (1 - smoothstep(tOut)) * speedIn
        if (tOut >= 1) { spinState.stoppingAt = null; setSpinning(false); return false }
      } else { mul = speedIn }
      map.setBearing((map.getBearing() + CRUISE_DEG_PER_MS * delta * mul) % 360)
      return true
    })
  }, [mapRef, setSpinning])

  const triggerStopSpin = useCallback(() => {
    if (spinEngine.isRunning() && !spinState.stoppingAt) spinState.stoppingAt = performance.now()
  }, [])

  const toggleSpin = useCallback(() => {
    spinning ? triggerStopSpin() : doStartSpin()
  }, [spinning, triggerStopSpin, doStartSpin])

  // The walkthrough's animation step asks for the orbit through this atom (see
  // orbitRequestAtom): animPlaying360 lives in this component's OWN
  // query-state map, out of reach of the tour's setState.
  //
  // It has to go through doStartSpin, not setSpinning. Setting the flag alone
  // was the first attempt and it is exactly wrong: animPlaying360 is what the
  // button RENDERS from, so the button showed "playing" while the rAF engine
  // that actually turns the bearing had never been started. Live it read as a
  // stuck button over a motionless map.
  //
  // Declared here rather than beside setSpinning because doStartSpin and
  // triggerStopSpin are defined further down.
  const orbitRequest = useAtomValue(orbitRequestAtom)
  const sawFirstOrbitRequestRef = useRef(false)
  // Keyed on the request VALUE only. doStartSpin/triggerStopSpin change
  // identity whenever the query-state setter does, and every bearing the
  // spin writes is a query-state update: with them in the dependency list
  // the effect re-ran a frame into the spin, saw orbitRequest false and
  // stopped it - an orbit that eased in for a second and eased straight out.
  const lastOrbitRequestRef = useRef(orbitRequest)
  useEffect(() => {
    if (sawFirstOrbitRequestRef.current && lastOrbitRequestRef.current === orbitRequest) return
    lastOrbitRequestRef.current = orbitRequest
    // Skip the mount pass. The mount-sync effect above resumes a spin that the
    // URL says is running; this one firing with its initial `false` would stop
    // it again a tick later, so reloading an animPlaying360=true link would
    // spin for one frame and stop.
    if (!sawFirstOrbitRequestRef.current) { sawFirstOrbitRequestRef.current = true; return }
    if (orbitRequest) { if (!spinEngine.isRunning()) doStartSpin() }
    else triggerStopSpin()
    // `spinning` is deliberately NOT a dependency: this effect reacts to the
    // REQUEST, not to the flag it ends up setting, or stopping the spin by
    // hand mid-step would immediately restart it.
  }, [orbitRequest, doStartSpin, triggerStopSpin])

  // ═══ Video export ═════════════════════════════════════════════════════════
  const handleExportVideo = useCallback(async () => {
    const p1 = p1Ref.current; const p2 = p2Ref.current
    const map = getMap(mapRef); const canvas = map?.getCanvas()
    if (!p1 || !p2 || !map || !canvas) return

    stopPlay()
    setExporting(true); setExportProgress(0); setExportCodec("")
    track("tools-animation", {
      action: "video-export",
      durationSec: Math.round(durationMsRef.current / 100) / 10,
      resolution: resolutionKey,
      fps,
    })

    let targetW = selectedResolution.width; let targetH = selectedResolution.height
    if (targetW === 0) {
      targetW = canvas.width % 2 === 0 ? canvas.width : canvas.width + 1
      targetH = canvas.height % 2 === 0 ? canvas.height : canvas.height + 1
    }

    const onProgress = (p: number, codec: string) => { setExportProgress(p); setExportCodec(codec) }
    const recordFrame = async (frameIndex: number, totalFrames: number) => {
      applyProgress(frameIndex / totalFrames, p1, p2, map, appRef.current, cbRef.current, true)
    }

    // Undefined when the resize itself failed: nothing to restore then.
    let prev: CanvasState | undefined
    try {
      prev = await resizeCanvasForExport(map, targetW, targetH, p1)

      // MediaBunny first (real MP4/H.264, no format-conversion step) — falls back to
      // raw WebCodecs (still H.264/MP4-ish, no muxing) if MediaBunny itself throws,
      // then all the way to MediaRecorder/WebM if the browser can't do WebCodecs at all.
      let videoBlob: Blob
      let extension = "mp4"
      try {
        videoBlob = await exportVideoMediaBunny(
          canvas, fps, durationMsRef.current, selectedQuality.extraFrames, onProgress, recordFrame
        )
      } catch (mediaBunnyError) {
        console.warn("MediaBunny export failed, falling back to WebCodecs:", mediaBunnyError)
        try {
          videoBlob = await exportVideoWebCodecs(
            canvas, fps, durationMsRef.current, selectedQuality.extraFrames, onProgress, recordFrame
          )
        } catch (webCodecsError) {
          console.warn("WebCodecs export failed, falling back to MediaRecorder:", webCodecsError)
          videoBlob = await exportVideoMediaRecorder(
            canvas, fps, durationMsRef.current, selectedQuality.extraFrames, onProgress, recordFrame
          )
          extension = "webm"
        }
      }

      const url = URL.createObjectURL(videoBlob)
      const a = document.createElement("a")
      a.href = url; a.download = `terrain-${Date.now()}.${extension}`; a.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      console.error("Video export failed:", error)
      alert(`Export failed: ${error instanceof Error ? error.message : "Unknown error"}`)
    } finally {
      if (prev) await restoreCanvas(map, prev)
      reviveMapInteractions(map)
      applyProgress(0, p1, p2, map, appRef.current, cbRef.current, false)
      setProgress(0); setExporting(false)
      map?.setCenterClampedToGround(false)
    }
  }, [mapRef, stopPlay, selectedResolution, resolutionKey, selectedQuality, fps])

  // ═══ Cleanup on unmount — do NOT stop engines, just detach ════════════════
  // We intentionally do NOT stop engines on unmount so animation continues
  // while sidebar is closed. User can stop via play/pause when sidebar reopens.

  // ═══ Render ═══════════════════════════════════════════════════════════════
  return (
    <>
      {/* ── FOV / Spin ── */}
      <GroupHeading>Animation & FOV</GroupHeading>
      <div className="flex gap-2">
        <Button variant="outline" className="flex-[2] bg-transparent cursor-pointer" onClick={() => setVFov(40)}>
          VFOV 40°
        </Button>
        <Button variant={spinning ? "default" : "outline"} className="flex-[2] cursor-pointer" onClick={toggleSpin}>
          {spinning ? "Stop" : "360°"}
        </Button>
        <Button variant="outline" className="flex-[2] bg-transparent cursor-pointer" onClick={() => setVFov(10)}>
          VFOV 10°
        </Button>
      </div>

      {/* ── Poses ── */}
      <div className="flex items-center justify-between mt-3">
        <GroupHeading>Keyframes</GroupHeading>
        <div className="flex items-center gap-2 cursor-pointer">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger render={<Label className="text-xs text-muted-foreground">Complete</Label>} />
              <TooltipContent className="text-xs max-w-xs">
                Smooth: animates only camera poses.<br />
                Complete: also animates numeric state (opacities, illumination, etc.)
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <Switch
            checked={smoothCamera}
            onCheckedChange={setSmoothCamera}
            className="cursor-pointer"
          />
          <Label className="text-xs text-muted-foreground">Smooth</Label>
        </div>
      </div>

      <div className="flex gap-2">
        <Button
          variant={pose1 ? "secondary" : "outline"}
          className="flex-[3] bg-transparent cursor-pointer"
          onClick={() => { const s = captureSnapshot(); if (s) setPose1(s) }}
        >
          {pose1 ? <span className="flex items-center gap-1.5">Pose 1 <Check className="h-4 w-4" /></span> : "Set Pose 1"}
        </Button>
        <Button
          variant={playing ? "default" : "outline"}
          className="flex-[2] cursor-pointer"
          disabled={!canPlay || exporting}
          onClick={playing ? stopPlay : () => startPlay(progress >= 1 ? 0 : progress)}
        >
          {playing
            ? <><Pause className="h-4 w-4 mr-1" />Stop</>
            : <><Play className="h-4 w-4 mr-1" />Play</>}
        </Button>
        <Tooltip>
          {/* Span wrapper keeps the tooltip working while the button is
              disabled (no Pose 1 yet) — exactly when the explanation matters.
              The content is only rendered in that state, so an enabled button
              shows no tooltip (matching the old conditional title). */}
          <TooltipTrigger
            render={
              <span className="flex-[3]">
                <Button
                  variant={pose2 ? "secondary" : "outline"}
                  className="w-full bg-transparent cursor-pointer"
                  disabled={!pose1}
                  onClick={() => { const s = captureSnapshot(); if (s) setPose2(s) }}
                >
                  {pose2 ? <span className="flex items-center gap-1.5">Pose 2 <Check className="h-4 w-4" /></span> : "Set Pose 2"}
                </Button>
              </span>
            }
          />
          {!pose1 && <TooltipContent><p>Set Pose 1 first — Pose 2 is stored as a delta from it</p></TooltipContent>}
        </Tooltip>
      </div>

      {/* Pose debug */}
      {(pose1 || pose2) && (
        <div className="text-xs text-muted-foreground mt-1 grid grid-cols-2 gap-x-2">
          {pose1 && <Tip content={JSON.stringify(pose1.pose, null, 2)}><span>z{pose1.pose.zoom.toFixed(1)} {pose1.pose.lng.toFixed(2)}°/{pose1.pose.lat.toFixed(2)}°</span></Tip>}
          {pose2 && <Tip content={JSON.stringify(pose2.pose, null, 2)}><span className="text-right">z{pose2.pose.zoom.toFixed(1)} {pose2.pose.lng.toFixed(2)}°/{pose2.pose.lat.toFixed(2)}°</span></Tip>}
        </div>
      )}

      {/* ── Timeline ── */}
      <div className="mt-2 flex items-center gap-2">
        <span className="text-xs tabular-nums text-muted-foreground w-10 shrink-0">
          {canPlay ? `${(progress * durationMs / 1000).toFixed(1)}s` : "0.0s"}
        </span>
        <MobileSlider
          sliderId="camera-animation-progress"
          min={0} max={100} step={0.5}
          value={Math.round(progress * 100)}
          onValueChange={(v) => handleScrub(v as number)}
          disabled={!canPlay || exporting}
          className="flex-1 cursor-pointer"
        />
        <span className="text-xs tabular-nums text-muted-foreground w-10 shrink-0 text-right">
          {canPlay ? `${(durationMs / 1000).toFixed(1)}s` : "--"}
        </span>
      </div>

      {/* ── Duration + Loop ── */}
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label className="text-xs text-muted-foreground">Duration (s)</Label>
          <div className="flex items-center gap-1">
            <Input
              type="number" min={0.5} max={300} step={0.5}
              value={durationDraft}
              onChange={e => {
                const raw = e.target.value
                setDurationDraft(raw)
                const v = parseFloat(raw)
                if (!isNaN(v) && v > 0) setDurationSec(v)
              }}
              onBlur={() => {
                const v = parseFloat(durationDraft)
                if (isNaN(v) || v <= 0) setDurationDraft(String(durationSec))
              }}
              disabled={exporting}
              className="w-full h-8 text-xs px-2"
            />
            <span className="text-xs text-muted-foreground shrink-0">s</span>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label className="text-xs text-muted-foreground">Loop</Label>
          <Select value={loopMode} onValueChange={v => setLoopMode(v as LoopMode)} disabled={exporting} items={{ none: "None", forward: "Forward ↻", bounce: "Bounce ↔" }}>
            <SelectTrigger className="h-8 text-xs w-full cursor-pointer"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              <SelectItem value="forward">Forward ↻</SelectItem>
              <SelectItem value="bounce">Bounce ↔</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* ── Export ── */}
      <GroupHeading className="mt-3">Export Video</GroupHeading>
      <div className="flex gap-2 items-start">
        <div className="flex flex-col gap-1 flex-[2] min-w-0">
          <Label className="text-xs text-muted-foreground leading-none pb-[2px]">Resolution</Label>
          <Select value={resolutionKey} onValueChange={(value) => value && setResolutionKey(value)} disabled={exporting}>
            <SelectTrigger className="h-8 text-xs w-full cursor-pointer leading-none"><SelectValue /></SelectTrigger>
            <SelectContent>
              {EXPORT_RESOLUTIONS.map(r => <SelectItem key={r.label} value={r.label}>{r.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1 flex-[1] max-w-[90px]">
          <Label className="text-xs text-muted-foreground leading-none pb-[2px]">FPS</Label>
          <Input type="number" min={1} max={120} step={1} value={fps}
            onChange={e => setFps(parseInt(e.target.value, 10))} disabled={exporting}
            className="h-9 w-full text-xs px-2 leading-none" />
        </div>
        <div className="flex flex-col gap-1 flex-[2] min-w-0">
          <Label className="text-xs text-muted-foreground leading-none pb-[2px]">Render quality</Label>
          <Select value={renderQuality} onValueChange={v => setRenderQuality(v as RenderQuality)} disabled={exporting} items={RENDER_QUALITY_OPTIONS}>
            <SelectTrigger className="h-8 text-xs w-full cursor-pointer leading-none"><SelectValue /></SelectTrigger>
            <SelectContent>
              {RENDER_QUALITY_OPTIONS.map(q => <SelectItem key={q.value} value={q.value}>{q.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Tooltip>
        {/* Same disabled-button span-wrapper pattern as Pose 2 above; content
            only rendered while the poses are missing. */}
        <TooltipTrigger
          render={
            <span className="block mt-2">
              <Button variant="outline" className="w-full cursor-pointer"
                disabled={!canPlay || exporting} onClick={handleExportVideo}>
                {exporting ? (
                  <><Download className="h-4 w-4 mr-2 animate-pulse" />{exportCodec || "Exporting…"}{exportCodec && ` ${Math.round(exportProgress * 100)}%`}</>
                ) : (
                  <><Video className="h-4 w-4 mr-2" />Export Video</>
                )}
              </Button>
            </span>
          }
        />
        {!canPlay && <TooltipContent><p>Capture both poses first</p></TooltipContent>}
      </Tooltip>
    </>
  )
}

// ─── AnimationSection wrapper ─────────────────────────────────────────────────

interface AnimationSectionProps {
  mapRef: RefObject<MapRef | null>
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  appState: Record<string, unknown>
  setAppState: (state: Record<string, unknown>, shallow?: boolean) => void
  setAppStateSafe: (state: Record<string, unknown>, shallow?: boolean) => void
  withSeparator?: boolean
}

export function AnimationSection({
  mapRef, isOpen, onOpenChange,
  appState, setAppState, setAppStateSafe,
  withSeparator
}: AnimationSectionProps) {
  return (
    <Section title="Animation" isOpen={isOpen} onOpenChange={onOpenChange} withSeparator={withSeparator}>
      <CameraButtons
        mapRef={mapRef}
        appState={appState}
        setAppState={setAppState}
        setAppStateSafe={setAppStateSafe}
      />
    </Section>
  )
}
