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
import { viewOrigin } from "@/lib/export-origin"
import { drawnCredits } from "@/lib/stated-credit"
import { tagVideo } from "@/lib/video-tags"
import { isRawH264, tagRawH264 } from "@/lib/h264-sei"
import { CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget } from "mediabunny"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import type { MapRef } from "react-map-gl/maplibre"
import { Play, Pause, Check, Video, Download, Trash2, Eye, EyeOff, Fullscreen, ScanLine, Move3d } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Section, GroupHeading, MobileSlider } from "./controls-components"
import { atomWithStorage } from "jotai/utils"
import { useAtom, useAtomValue, getDefaultStore } from "jotai"
import { track } from "@/lib/analytics"
import { channelsMove, discreteTracksAtom, frameProgress, frameRuns, frameSchedule, isStaticTopDown, runTiming, type FrameRun, pickOf, stepAt, stepRange, type DiscretePick, type DiscreteTrack } from "@/lib/keyframe-steps"
import { isMapSettled, visibleMaps, waitForMapsSettled } from "@/lib/map-settle"
import { deleteVideo, formatBytes, getVideo, listVideos, renameVideo, saveVideo, videoFileName, type LngLat, type VideoDate, type VideoMeta } from "@/lib/video-library"
import { cornersBounds, formatClock, frameCorners } from "@/lib/video-timeline"
import { fitPaddingFor } from "@/lib/underzoom"
import { addSnapshots, decodeSnapshot, encodeSnapshot, POSE_KEYS, subtractSnapshots, type AppSnapshot } from "@/lib/pose-codec"
export type { AppSnapshot } from "@/lib/pose-codec"
import { isVideoPlaced, pausePlacedVideo, placedVideoPlayback, placeVideoOnMaps, playPlacedVideo, removeVideoFromMaps, seekPlacedVideo, subscribePlacedVideos, subscribePlacedVideoTime } from "@/lib/video-overlay"
import type { Map as MaplibreMap } from "maplibre-gl"
import { orbitRequestAtom, verticalFovAtom, clampVerticalFov } from "@/lib/settings-atoms"
import { Tip } from "@/components/ui/tooltip"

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
// Video export: wait for every visible map's tiles before each frame (a
// pre-rendered look, every frame complete).
const waitTilesExportAtom = atomWithStorage("anim-wait-tiles-export", true)
// Live playback: hold the clock on each new timeline step until every visible map's tiles are in.
const waitTilesPlaybackAtom = atomWithStorage("anim-wait-tiles-playback", false)
// Longest wait for tiles per exported frame, in seconds: the frame is captured anyway after it.
const tileTimeoutSecAtom = atomWithStorage("anim-tile-timeout-sec", 20)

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

// ─── Discrete tracks (lib/keyframe-steps.ts) ─────────────────────────────────
// The historical timeline publishes one track per historical view; a pose
// records each track's tick and playback steps between the two poses' ticks.

const jotaiStore = getDefaultStore()
const getTracks = () => jotaiStore.get(discreteTracksAtom)
/** The value id last applied per track during this playback or export, so a
 *  step is written once, not on every frame. Cleared when a run starts. */
const lastAppliedStep = new Map<string, string>()

/** Fields never interpolated: whatever a track owns, and the timeline's
 *  dates in any case (poses captured before the tracks existed carry them
 *  in numericState; a lerped epoch date lands between real captures). */
function isDiscreteOwnedField(key: string, tracks: Record<string, DiscreteTrack>): boolean {
  if (/^date[A-H]?$/.test(key)) return true
  for (const t of Object.values(tracks)) if (t.ownedFields.includes(key)) return true
  return false
}

interface DiscreteRun { track: DiscreteTrack; range: number[] }

function discreteRuns(p1: AppSnapshot, p2: AppSnapshot): DiscreteRun[] {
  const tracks = getTracks()
  const runs: DiscreteRun[] = []
  for (const [id, from] of Object.entries(p1.discreteState ?? {})) {
    const to = p2.discreteState?.[id]
    const track = tracks[id]
    if (!to || !track) continue
    const range = stepRange(track.values, from, to)
    if (range.length) runs.push({ track, range })
  }
  return runs
}

/** The number of values the longest stepping visits (1 when nothing steps). */
function discreteStepCount(p1: AppSnapshot | null, p2: AppSnapshot | null): number {
  if (!p1 || !p2) return 1
  return discreteRuns(p1, p2).reduce((n, r) => Math.max(n, r.range.length), 1)
}

/** Put each track on its step for linear progress `raw`. True when a step
 *  was written (the caller may then wait for the new tiles). */
function applyDiscrete(raw: number, p1: AppSnapshot, p2: AppSnapshot): boolean {
  let changed = false
  for (const { track, range } of discreteRuns(p1, p2)) {
    const idx = range[stepAt(range.length, raw)]
    const value = track.values[idx]
    if (!value || lastAppliedStep.get(track.id) === value.id) continue
    lastAppliedStep.set(track.id, value.id)
    if (track.currentIndex !== idx) { track.apply(idx); changed = true }
  }
  return changed
}

/** True once every stepped track shows the step last applied: React has
 *  committed the new date and the map has been handed the new source. */
function discreteCommitted(): boolean {
  const tracks = getTracks()
  for (const [id, valueId] of lastAppliedStep) {
    const t = tracks[id]
    if (t && t.values[t.currentIndex]?.id !== valueId) return false
  }
  return true
}

/** True when anything continuous changes between the two poses: the
 *  camera (refWidth is not applied, so it does not count) or, with the app
 *  state animated, an interpolated number. A pose pair that only steps
 *  dates shows the same picture between two steps (frameRuns). */
function posesMove(p1: AppSnapshot, p2: AppSnapshot, withAppState: boolean): boolean {
  const cam = (p: AppSnapshot) => Object.fromEntries(POSE_KEYS.filter((k) => k !== "refWidth").map((k) => [k, p.pose[k]]))
  if (channelsMove(cam(p1), cam(p2))) return true
  if (!withAppState || !Object.keys(p1.numericState).length || !Object.keys(p2.numericState).length) return false
  const tracks = getTracks()
  const animated = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).filter(([k]) => !isDiscreteOwnedField(k.split(".")[0], tracks)))
  return channelsMove(animated(p1.numericState), animated(p2.numericState))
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
): boolean {
  if (!map) return false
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

  let stepped = false
  if (appState && onAppStateChange) {
    const tracks = getTracks()
    if (Object.keys(p1.numericState).length > 0 && Object.keys(p2.numericState).length > 0) {
      const nums = Object.fromEntries(Object.entries(lerpNumericMaps(p1.numericState, p2.numericState, t)).filter(([k]) => !isDiscreteOwnedField(k.split(".")[0], tracks)))
      // Only the fields that move, not the whole state: a full copy of a
      // state read a frame ago would put back the date a step just wrote.
      const full = applyNumbers(appState, nums)
      const patch = Object.fromEntries([...new Set(Object.keys(nums).map((k) => k.split(".")[0]))].map((k) => [k, full[k]]))
      if (Object.keys(patch).length) onAppStateChange(patch, shallow)
    }
    // Discrete steps follow the linear progress: each date holds an equal
    // share of the animation, where the eased t would rush the middle ones.
    stepped = applyDiscrete(clamp(raw, 0, 1), p1, p2)
  }
  return stepped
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
//
// Each exporter walks the frames as runs (lib/keyframe-steps.ts frameRuns):
// a run of identical pictures (a still camera on one timeline date) is
// rendered, settled and captured once, then held for the run's length.
async function exportVideoMediaBunny(
  canvas: HTMLCanvasElement, fps: number, totalFrames: number, runs: FrameRun[],
  extraFramesPerStep: number,
  onProgress: (progress: number, codec: string) => void,
  recordFrame: (frameIndex: number, totalFrames: number) => Promise<void>
): Promise<Blob> {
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
    for (const run of runs) {
      await recordFrame(run.start, totalFrames)
      for (let f = 0; f < 2 + extraFramesPerStep; f++) await new Promise(r => requestAnimationFrame(r))

      // One sample held for the whole run: MP4 samples carry their own
      // duration, so a date shown for 2 s is one encoded frame, not 120.
      const { timestamp, duration } = runTiming(run, fps)
      await videoSource.add(timestamp, duration)

      onProgress((run.start + run.length) / totalFrames, "Exporting via MediaBunny (MP4/H.264)")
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
// elementary stream (no MP4 container: saved as .h264, which VLC, mpv and ffmpeg
// open), so playback compatibility is weaker than MediaBunny's proper muxed output;
// kept only as a middle rung before falling all the way back to MediaRecorder/WebM.
// "annexb": start codes between the units and the SPS/PPS in the stream, without
// which no player can read it on its own.
function getAvcLevel(width: number, height: number): string {
  const area = width * height
  if (area <= 414720) return "avc1.42E01E"
  if (area <= 983040) return "avc1.42E014"
  if (area <= 2228224) return "avc1.42E01F"
  if (area <= 8912896) return "avc1.42E028"
  return "avc1.42E033"
}

async function exportVideoWebCodecs(
  canvas: HTMLCanvasElement, fps: number, totalFrames: number, runs: FrameRun[],
  extraFramesPerStep: number,
  onProgress: (progress: number, codec: string) => void,
  recordFrame: (frameIndex: number, totalFrames: number) => Promise<void>
): Promise<Blob> {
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
    avc: { format: "annexb" },
  })

  for (const run of runs) {
    await recordFrame(run.start, totalFrames)
    for (let f = 0; f < 2 + extraFramesPerStep; f++) await new Promise(r => requestAnimationFrame(r))

    // A bare H.264 stream has no sample durations: the run's picture is
    // captured once and encoded once per frame (no render, no wait).
    const bitmap = await createImageBitmap(canvas)
    for (let i = run.start; i < run.start + run.length; i++) {
      const frame = new VideoFrame(bitmap, {
        timestamp: (i / fps) * 1_000_000,
        duration: (1 / fps) * 1_000_000,
      })
      encoder.encode(frame, { keyFrame: i % 30 === 0 })
      frame.close()
    }
    bitmap.close()
    onProgress((run.start + run.length) / totalFrames, "Exporting via WebCodecs (H.264)")
  }

  await encoder.flush()
  encoder.close()

  const total = chunks.reduce((s, c) => s + c.byteLength, 0)
  const data = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) { data.set(c, offset); offset += c.byteLength }
  return new Blob([data.buffer as ArrayBuffer], { type: "video/h264" })
}

async function exportVideoMediaRecorder(
  canvas: HTMLCanvasElement, fps: number, totalFrames: number, runs: FrameRun[],
  extraFramesPerStep: number,
  onProgress: (progress: number, codec: string) => void,
  recordFrame: (frameIndex: number, totalFrames: number) => Promise<void>
): Promise<Blob> {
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
    // MediaRecorder times frames by the wall clock: a run is rendered once,
    // then its picture is re-sent once per frame, a frame apart.
    let r = 0
    const next = async () => {
      if (r >= runs.length) { recorder.stop(); return }
      const run = runs[r]
      await recordFrame(run.start, totalFrames)
      for (let f = 0; f < 2 + extraFramesPerStep; f++) await new Promise(res => requestAnimationFrame(res))
      const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined
      for (let k = 0; k < run.length; k++) {
        if (k > 0) await new Promise(res => requestAnimationFrame(res))
        track?.requestFrame?.()
      }
      onProgress((run.start + run.length) / totalFrames, `Exporting via ${selected.name}`)
      r++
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
  /** Every view's map (A to H): waited on before a frame, and where a saved
   *  video is placed. */
  viewMapRefs?: React.RefObject<MapRef | null>[]
  /** Full nuqs state from TerrainViewer — used for numericState extraction in "complete" mode */
  appState?: Record<string, unknown>
  /** setState for the app state (nuqs or local-safe setter) */
  setAppState?: (state: Record<string, unknown>, shallow?: boolean) => void
  /** Safe setter that buffers during animation to avoid nuqs conflicts */
  setAppStateSafe?: (state: Record<string, unknown>, shallow?: boolean) => void
}

// ─── Component ────────────────────────────────────────────────────────────────

function CameraButtons({ mapRef, viewMapRefs, appState, setAppState, setAppStateSafe }: CameraButtonsProps) {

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
    // animFramesPerStep (frames per timeline date, 2026-12-07) is gone: the
    // dates share the duration evenly. Old links carrying it load and ignore it.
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
  const [waitTilesExport, setWaitTilesExport] = useAtom(waitTilesExportAtom)
  const [waitTilesPlayback, setWaitTilesPlayback] = useAtom(waitTilesPlaybackAtom)
  const [tileTimeoutSec, setTileTimeoutSec] = useAtom(tileTimeoutSecAtom)

  // ═══ Discrete steps and the frame schedule ════════════════════════════════
  // Read for the re-render: the step count follows the timeline's ticks.
  const discreteTracks = useAtomValue(discreteTracksAtom)
  const stepRuns = useMemo(
    () => (!smoothCamera && pose1 && pose2 ? discreteRuns(pose1, pose2) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [smoothCamera, pose1, pose2, discreteTracks],
  )
  const stepCount = stepRuns.reduce((n, r) => Math.max(n, r.range.length), 1)
  const durationMs = durationSec * 1_000

  // ═══ Local state (component-only) ═════════════════════════════════════════
  const [progress, setProgress] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [exportCodec, setExportCodec] = useState("")
  /** "Frame 12/48: waiting for tiles…", or how many frames timed out. */
  const [exportStatus, setExportStatus] = useState("")
  /** Bumped after an export, so the video list reloads. */
  const [videoListVersion, setVideoListVersion] = useState(0)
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
  const durationSecRef = useRef(durationSec)
  useEffect(() => { durationSecRef.current = durationSec }, [durationSec])
  useEffect(() => { loopRef.current = loopMode }, [loopMode])
  useEffect(() => { p1Ref.current = pose1 }, [pose1])
  useEffect(() => { p2Ref.current = pose2 }, [pose2])
  useEffect(() => { appRef.current = effectiveAppState }, [effectiveAppState])
  useEffect(() => { cbRef.current = onAppStateChange }, [onAppStateChange])

  const waitTilesPlaybackRef = useRef(waitTilesPlayback)
  const tileTimeoutMsRef = useRef(tileTimeoutSec * 1000)
  useEffect(() => { waitTilesPlaybackRef.current = waitTilesPlayback }, [waitTilesPlayback])
  useEffect(() => { tileTimeoutMsRef.current = Math.max(1, tileTimeoutSec) * 1000 }, [tileTimeoutSec])

  /** Every mounted view's map, view A first, each once. */
  const viewMapRefsRef = useRef(viewMapRefs)
  useEffect(() => { viewMapRefsRef.current = viewMapRefs }, [viewMapRefs])
  const allMaps = useCallback((): MaplibreMap[] => {
    const refs = [mapRef, ...(viewMapRefsRef.current ?? [])]
    return [...new Set(refs.map((r) => r?.current?.getMap() as MaplibreMap | undefined).filter((m): m is MaplibreMap => !!m))]
  }, [mapRef])

  // Playback timing refs
  const playStartRef = useRef(0)
  /** Live playback holding on a step until its tiles are in ("Wait for tiles"
   *  in playback): when the hold began, the last frame time, frames held. */
  const holdRef = useRef<{ since: number; last: number; frames: number } | null>(null)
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

  // The field of view: Settings → Camera → Vertical field of view is the
  // view's own (TerrainViewer applies it to every view); a keyframe
  // animation plays its poses' field of view instead (applyProgress), and
  // once it stops, paused or finished, the view eases back to the setting.
  // A scrub shows the pose's field of view too and leaves it until the next
  // play stops or the setting is applied again (setting changed, a view
  // loaded). The VFOV buttons below write the setting.
  const [settingFov, setSettingFov] = useAtom(verticalFovAtom)
  const wasPlayingRef = useRef(playing)
  useEffect(() => {
    const was = wasPlayingRef.current
    wasPlayingRef.current = playing
    if (!was || playing) return
    const map = getMap(mapRef)
    const target = clampVerticalFov(settingFov)
    if (map && Math.abs(map.getVerticalFieldOfView() - target) > 1e-3) setVFov(target)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])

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
    const discreteState: Record<string, DiscretePick> = {}
    if (appState && !smoothCamera) {
      const overriddenKeys = new URLSearchParams(window.location.search)
      const cameraKeys = new Set<string>(POSE_KEYS as string[])
      const tracks = getTracks()
      numericState = Object.fromEntries(
        Object.entries(extractNumbers(appState))
          .filter(([key]) => overriddenKeys.has(key) && !cameraKeys.has(key) && !isDiscreteOwnedField(key.split(".")[0], tracks))
      )
      // Each discrete track's value now (the timeline's tick per view).
      for (const t of Object.values(tracks)) {
        const v = t.values[t.currentIndex]
        if (v) discreteState[t.id] = pickOf(v)
      }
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
      ...(Object.keys(discreteState).length ? { discreteState } : {}),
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
    lastAppliedStep.clear()
    holdRef.current = null
    setPlaying(true)

    animEngine.start((now) => {
      const p1 = p1Ref.current; const p2 = p2Ref.current
      const map = getMap(mapRef)
      map?.setCenterClampedToGround(false)
      if (!p1 || !p2 || !map) { setPlaying(false); return false }

      // Holding on a new step until its tiles are in: the clock stands
      // still (the start time slides with it). A few frames first, for React
      // to commit the step and the maps to start on the new source.
      const hold = holdRef.current
      if (hold) {
        const dt = now - hold.last
        hold.last = now
        hold.frames++
        const done = hold.frames > 3 && discreteCommitted() && visibleMaps(allMaps()).every(isMapSettled)
        if (!done && now - hold.since < tileTimeoutMsRef.current) {
          playStartRef.current += dt
          return true
        }
        holdRef.current = null
      }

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
      const stepped = applyProgress(displayRaw, p1, p2, map, appRef.current, cbRef.current, true)
      if (stepped && waitTilesPlaybackRef.current) holdRef.current = { since: now, last: now, frames: 0 }
      setProgress(displayRaw)
      return true // continue
    })
  }, [mapRef, setPlaying, allMaps])

  const scrubReleaseRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleScrub = useCallback((val: number) => {
    const raw = val / 100
    const p1 = p1Ref.current; const p2 = p2Ref.current; const map = getMap(mapRef)
    if (!p1 || !p2 || !map) return
    setProgress(raw)
    if (!playing) lastAppliedStep.clear()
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
    lastAppliedStep.clear()
    setExporting(true); setExportProgress(0); setExportCodec(""); setExportStatus("")
    // The steps as of now (the timeline's ticks can have changed since the
    // last render); they share the duration evenly.
    const steps = appRef.current ? discreteStepCount(p1, p2) : 1
    const sched = frameSchedule({ durationSec: durationSecRef.current, fps })
    const totalFrames = sched.totalFrames
    // Frames that show the same picture are rendered once (a still camera
    // on one date): one render per date for a static timelapse.
    const runs = frameRuns({
      totalFrames,
      moving: posesMove(p1, p2, !!appRef.current),
      stepLengths: appRef.current ? discreteRuns(p1, p2).map((r) => r.range.length) : [],
    })
    track("tools-animation", {
      action: "video-export",
      durationSec: Math.round(sched.durationSec * 10) / 10,
      resolution: resolutionKey,
      fps,
      steps,
      renders: runs.length,
      waitTiles: waitTilesExport,
    })

    let targetW = selectedResolution.width; let targetH = selectedResolution.height
    if (targetW === 0) {
      targetW = canvas.width % 2 === 0 ? canvas.width : canvas.width + 1
      targetH = canvas.height % 2 === 0 ? canvas.height : canvas.height + 1
    }

    const onProgress = (p: number, codec: string) => { setExportProgress(p); setExportCodec(codec) }
    const timeoutMs = Math.max(1, tileTimeoutSec) * 1000
    let timedOutFrames = 0
    // For the file's tags: the view the export was started from, and every
    // source view A draws in any of the frames.
    const viewHref = window.location.href
    const credits = new Set<string>()
    const recordFrame = async (frameIndex: number, total: number) => {
      await poseFrame(frameIndex, total)
      for (const credit of drawnCredits(map)) credits.add(credit)
    }
    const poseFrame = async (frameIndex: number, total: number) => {
      const stepped = applyProgress(frameProgress(frameIndex, total), p1, p2, map, appRef.current, cbRef.current, true)
      if (!waitTilesExport) return
      // A new step first has to reach the app: React commits the date, the
      // timeline republishes its track, the maps get the new source.
      if (stepped) {
        const t0 = performance.now()
        while (!discreteCommitted() && performance.now() - t0 < 3000) await new Promise(r => requestAnimationFrame(r))
      }
      // View A only: the export records view A's canvas, so the other
      // views of a split or grid are not waited on (faster exports).
      const ok = await waitForMapsSettled([map], {
        timeoutMs,
        // After a step, the source swap can trail the commit by a moment:
        // a longer quiet window keeps a map idle on the old date from
        // passing for settled.
        quietMs: stepped ? 300 : 60,
        minFrames: stepped ? 3 : 1,
        onWaiting: () => setExportStatus(`Frame ${frameIndex + 1}/${total}: waiting for tiles…`),
      })
      if (!ok) timedOutFrames++
      setExportStatus(timedOutFrames ? `${timedOutFrames} frame${timedOutFrames > 1 ? "s" : ""} captured before all tiles were in (timeout)` : "")
    }

    // Undefined when the resize itself failed: nothing to restore then.
    let prev: CanvasState | undefined
    try {
      prev = await resizeCanvasForExport(map, targetW, targetH, p1)
      // The ground under the four corners of the rendered frame, for "Place
      // on map": only a still, top-down camera maps a frame onto the ground
      // through its corners (rotated by the bearing when it is not 0).
      // Web Mercator arithmetic on the camera (lib/video-timeline.ts
      // frameCorners), in CSS pixels: map.unproject() on the canvas edges
      // read the terrain's coordinate buffer, which mixes relief and sea
      // level hits at the corners and skewed the placed video.
      let corners: [LngLat, LngLat, LngLat, LngLat] | null = null
      if (isStaticTopDown(p1.pose, p2.pose)) {
        const ctr = map.getCenter()
        corners = frameCorners({
          lng: ctr.lng, lat: ctr.lat, zoom: map.getZoom(),
          width: map.getContainer().clientWidth, height: map.getContainer().clientHeight,
          padding: map.getPadding(),
          bearing: map.getBearing(),
        })
      }

      // MediaBunny first (real MP4/H.264, no format-conversion step) — falls back to
      // raw WebCodecs (still H.264/MP4-ish, no muxing) if MediaBunny itself throws,
      // then all the way to MediaRecorder/WebM if the browser can't do WebCodecs at all.
      let videoBlob: Blob
      let extension = "mp4"
      try {
        videoBlob = await exportVideoMediaBunny(
          canvas, fps, totalFrames, runs, selectedQuality.extraFrames, onProgress, recordFrame
        )
      } catch (mediaBunnyError) {
        console.warn("MediaBunny export failed, falling back to WebCodecs:", mediaBunnyError)
        lastAppliedStep.clear()
        try {
          videoBlob = await exportVideoWebCodecs(
            canvas, fps, totalFrames, runs, selectedQuality.extraFrames, onProgress, recordFrame
          )
          extension = "h264"
        } catch (webCodecsError) {
          console.warn("WebCodecs export failed, falling back to MediaRecorder:", webCodecsError)
          lastAppliedStep.clear()
          videoBlob = await exportVideoMediaRecorder(
            canvas, fps, totalFrames, runs, selectedQuality.extraFrames, onProgress, recordFrame
          )
          extension = "webm"
        }
      }

      // The credits, the licences and the view's link, in the container's
      // tags. The raw WebCodecs tier writes a bare H.264 stream, with no
      // container to tag: there they go in an SEI unit at its head
      // (lib/h264-sei.ts). A file that cannot be read back is saved as it is.
      let untagged = false
      try {
        const origin = viewOrigin("Terrain Viewer animation", [...credits], "Rendered", viewHref)
        videoBlob = isRawH264(videoBlob) ? await tagRawH264(videoBlob, origin) : await tagVideo(videoBlob, origin)
      } catch (error) {
        untagged = true
        console.warn("Video tags not written:", error)
      }

      const createdAt = Date.now()
      const fileName = `terrain-${createdAt}.${extension}`
      const url = URL.createObjectURL(videoBlob)
      const a = document.createElement("a")
      a.href = url; a.download = fileName; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)

      // Kept in the browser's video list (IndexedDB) as well.
      const tracksRun = appRef.current ? discreteRuns(p1, p2) : []
      const longest = tracksRun.reduce<DiscreteRun | null>((best, r) => (!best || r.range.length > best.range.length ? r : best), null)
      // The dates the video steps through, for the timeline's video bracket.
      const dates: VideoDate[] | undefined = longest && longest.range.length > 1
        ? longest.range.map((i) => longest.track.values[i]).filter((v) => v && typeof v.order === "number").map((v) => ({ ms: v.order as number, label: v.label }))
        : undefined
      const stepLabel = longest && longest.range.length > 1
        ? `${longest.track.values[longest.range[0]]?.label ?? "?"} → ${longest.track.values[longest.range[longest.range.length - 1]]?.label ?? "?"}`
        : "Animation"
      const saved = await saveVideo({
        id: `${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
        name: `${stepLabel} · ${targetW}×${targetH}`,
        createdAt,
        durationSec: totalFrames / fps,
        sizeBytes: videoBlob.size,
        mimeType: videoBlob.type || (extension === "mp4" ? "video/mp4" : extension === "h264" ? "video/h264" : "video/webm"),
        width: targetW, height: targetH, fps,
        corners,
        ...(dates && dates.length === longest!.range.length ? { dates } : {}),
        blob: videoBlob,
      })
      if (untagged) setExportStatus((s) => `${s ? `${s}. ` : ""}Saved without its credits and link in the file`)
      if (!saved) setExportStatus((s) => `${s ? `${s}. ` : ""}Not kept in the video list (browser storage refused it)`)
      setVideoListVersion((v) => v + 1)
    } catch (error) {
      console.error("Video export failed:", error)
      alert(`Export failed: ${error instanceof Error ? error.message : "Unknown error"}`)
    } finally {
      if (prev) await restoreCanvas(map, prev)
      reviveMapInteractions(map)
      lastAppliedStep.clear()
      applyProgress(0, p1, p2, map, appRef.current, cbRef.current, false)
      setProgress(0); setExporting(false)
      map?.setCenterClampedToGround(false)
    }
  }, [mapRef, stopPlay, selectedResolution, resolutionKey, selectedQuality, fps, waitTilesExport, tileTimeoutSec])

  // ═══ Cleanup on unmount — do NOT stop engines, just detach ════════════════
  // We intentionally do NOT stop engines on unmount so animation continues
  // while sidebar is closed. User can stop via play/pause when sidebar reopens.

  // ═══ Render ═══════════════════════════════════════════════════════════════
  return (
    <>
      {/* ── FOV / Spin ── */}
      <GroupHeading>Animation & FOV</GroupHeading>
      <div className="flex gap-2">
        <Button variant="outline" className="flex-[2] bg-transparent cursor-pointer" onClick={() => setSettingFov(40)}>
          VFOV 40°
        </Button>
        <Button variant={spinning ? "default" : "outline"} className="flex-[2] cursor-pointer" onClick={toggleSpin}>
          {spinning ? "Stop" : "360°"}
        </Button>
        <Button variant="outline" className="flex-[2] bg-transparent cursor-pointer" onClick={() => setSettingFov(10)}>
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

      {/* ── Discrete steps (timelapse) ── */}
      {stepCount > 1 && (
        <div className="mt-2 flex flex-col gap-1.5 min-w-0">
          {stepRuns.filter((r) => r.range.length > 1).map((r) => (
            <p key={r.track.id} className="text-xs text-muted-foreground break-words">
              {r.track.label}: {r.range.length} dates, {r.track.values[r.range[0]]?.label} → {r.track.values[r.range[r.range.length - 1]]?.label}, {(durationSec / r.range.length).toFixed(2)} s each
            </p>
          ))}
          <div className="flex items-center justify-between gap-2 min-w-0">
            <Tip content="Live playback stops its clock on each new date until every visible map has its tiles (exports have their own switch below).">
              <Label className="text-xs text-muted-foreground">Wait for tiles while playing</Label>
            </Tip>
            <Switch checked={waitTilesPlayback} onCheckedChange={setWaitTilesPlayback} className="cursor-pointer" />
          </div>
        </div>
      )}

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

      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
        <Tip content="Before each frame, wait until view A, the view the export records, has loaded its tiles and stopped drawing (other views of a split or grid are not waited on): every frame complete, a pre-rendered look. Off: the old fast path, a fixed number of frames per step.">
          <Label className="text-xs text-muted-foreground">Wait for tiles</Label>
        </Tip>
        <Switch checked={waitTilesExport} onCheckedChange={setWaitTilesExport} disabled={exporting} className="cursor-pointer" />
        <Tip content="Longest wait per frame, in seconds: the frame is captured anyway after it.">
          <span className="flex items-center gap-1">
            <Input type="number" min={1} max={300} step={1} value={tileTimeoutSec}
              onChange={(e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v) && v > 0) setTileTimeoutSec(Math.min(300, v)) }}
              disabled={exporting || !waitTilesExport}
              className="h-8 w-14 text-xs px-2" aria-label="Timeout per frame (s)" />
            <span className="text-xs text-muted-foreground">s</span>
          </span>
        </Tip>
      </div>

      <Tooltip>
        {/* Same disabled-button span-wrapper pattern as Pose 2 above; content
            only rendered while the poses are missing. */}
        <TooltipTrigger
          render={
            <span className="block mt-2">
              <Button variant="outline" className="w-full min-w-0 overflow-hidden cursor-pointer"
                disabled={!canPlay || exporting} onClick={handleExportVideo}>
                {exporting ? (
                  // Icon, bar, then the text: the text truncates first (the
                  // percentage leads it), the icon and the bar never move.
                  <Tip content={exportCodec ? `${Math.round(exportProgress * 100)}% · ${exportCodec}` : "Exporting…"}><span className="flex w-full min-w-0 items-center gap-2">
                    <Download className="h-4 w-4 shrink-0 animate-pulse" />
                    <span
                      className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"
                      role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(exportProgress * 100)}
                    >
                      <span className="block h-full bg-primary transition-[width]" style={{ width: `${Math.round(exportProgress * 100)}%` }} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-left tabular-nums">
                      {exportCodec ? `${Math.round(exportProgress * 100)}% · ${exportCodec}` : "Exporting…"}
                    </span>
                  </span></Tip>
                ) : (
                  <><Video className="h-4 w-4 mr-2" />Export Video</>
                )}
              </Button>
            </span>
          }
        />
        {!canPlay && <TooltipContent><p>Capture both poses first</p></TooltipContent>}
      </Tooltip>
      {exportStatus && <p className="mt-1 text-xs text-muted-foreground break-words" role="status">{exportStatus}</p>}

      {/* ── Saved videos ── */}
      <VideoList version={videoListVersion} allMaps={allMaps} />
    </>
  )
}

// ─── Saved videos (IndexedDB, lib/video-library.ts) ───────────────────────────

/** A drag, rotate or pinch in progress on this map. */
function isGestureActive(map: MaplibreMap): boolean {
  try {
    return !!(map.dragPan?.isActive() || map.dragRotate?.isActive() || map.touchZoomRotate?.isActive() || map.touchPitch?.isActive())
  } catch { return false }
}

function VideoList({ version, allMaps }: { version: number; allMaps: () => MaplibreMap[] }) {
  const [videos, setVideos] = useState<VideoMeta[]>([])
  const [, setPlacedVersion] = useState(0)
  useEffect(() => subscribePlacedVideos(() => setPlacedVersion((v) => v + 1)), [])
  useEffect(() => {
    let live = true
    listVideos().then((v) => { if (live) setVideos(v) })
    return () => { live = false }
  }, [version])

  const download = async (meta: VideoMeta) => {
    const rec = await getVideo(meta.id)
    if (!rec) return
    const url = URL.createObjectURL(rec.blob)
    const a = document.createElement("a")
    // The video's name (renamed or not) as the file name, sanitised.
    const ext = meta.mimeType.includes("webm") ? "webm" : meta.mimeType.includes("h264") ? "h264" : "mp4"
    a.href = url; a.download = `${videoFileName(meta.name, `terrain-${meta.createdAt}`)}.${ext}`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  const rename = async (meta: VideoMeta, name: string) => {
    // Shown at once; the list is re-read from IndexedDB after the write.
    setVideos((vs) => vs.map((v) => (v.id === meta.id ? { ...v, name } : v)))
    await renameVideo(meta.id, name)
    setVideos(await listVideos())
  }
  const togglePlace = async (meta: VideoMeta) => {
    if (isVideoPlaced(meta.id)) { removeVideoFromMaps(allMaps(), meta.id); return }
    if (!meta.corners) return
    const rec = await getVideo(meta.id)
    if (rec) placeVideoOnMaps(allMaps(), meta.id, rec.blob, meta.corners, { dates: meta.dates, durationSec: meta.durationSec })
  }
  // "Fit video": the lead view (A) flies to the video's ground footprint;
  // the camera sync carries the other views. fitBounds adds the map's own
  // padding (the sidebar and timeline footprint, TerrainViewer's
  // mapPaddingFor) to the fit padding passed here. Never while a gesture
  // holds any view (camera-sync rule: no programmatic camera command under
  // a held pointer); a click lands after pointerup, so this only bites a
  // second finger still dragging a map.
  const fit = (meta: VideoMeta) => {
    const b = meta.corners ? cornersBounds(meta.corners) : null
    const maps = allMaps()
    const map = maps[0]
    if (!b || !map) return
    if (maps.some(isGestureActive)) return
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: fitPaddingFor(map), duration: 800 })
  }
  const remove = async (meta: VideoMeta) => {
    if (isVideoPlaced(meta.id)) removeVideoFromMaps(allMaps(), meta.id)
    await deleteVideo(meta.id)
    setVideos(await listVideos())
  }

  if (!videos.length) return null
  return (
    <div className="mt-3 min-w-0">
      <GroupHeading>Saved videos</GroupHeading>
      <ul className="flex flex-col gap-1.5 min-w-0">
        {videos.map((v) => (
          <VideoCard key={v.id} meta={v} placed={isVideoPlaced(v.id)}
            onDownload={() => download(v)} onTogglePlace={() => togglePlace(v)} onFit={() => fit(v)} onRemove={() => remove(v)}
            onRename={(name) => rename(v, name)} />
        ))}
      </ul>
    </div>
  )
}

/** A saved video's name, renamed in place: a click turns it into a text
 *  field; Enter or leaving the field saves, Escape cancels. An empty name
 *  is not kept. */
function VideoTitle({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  // Escape blurs the field too: the blur must not save then.
  const cancelled = useRef(false)
  const start = () => { setDraft(name); cancelled.current = false; setEditing(true) }
  const commit = () => {
    setEditing(false)
    if (cancelled.current) return
    const next = draft.trim()
    if (next && next !== name) onRename(next)
  }
  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        aria-label="Video name"
        className="block w-full min-w-0 rounded-sm border bg-background px-1 text-xs leading-4 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelled.current = true; e.currentTarget.blur() }
        }}
      />
    )
  }
  return (
    <Tip content={`${name} (click to rename)`}>
      <button type="button"
        className="block w-full min-w-0 cursor-text truncate rounded-sm text-left text-xs leading-4 hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-label={`Rename video: ${name}`}
        onClick={start}>
        {name}
      </button>
    </Tip>
  )
}

/** One saved video: its line, its buttons and its playback row. Play,
 *  pause and the scrubber drive the placed overlay when the video is on the
 *  map (lib/video-overlay.ts), otherwise a small preview in the card. */
function VideoCard({ meta, placed, onDownload, onTogglePlace, onFit, onRemove, onRename }: {
  meta: VideoMeta; placed: boolean
  onDownload: () => void; onTogglePlace: () => void; onFit: () => void; onRemove: () => void
  onRename: (name: string) => void
}) {
  // The placed overlay's clock: re-read on its time events.
  const [, setTimeVersion] = useState(0)
  useEffect(() => (placed ? subscribePlacedVideoTime(() => setTimeVersion((n) => n + 1)) : undefined), [placed])
  const overlay = placed ? placedVideoPlayback(meta.id) : null

  // The preview (not placed): the blob is read on the first play.
  const previewRef = useRef<HTMLVideoElement | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [preview, setPreview] = useState({ currentTime: 0, duration: meta.durationSec, paused: true })
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])
  // Placing the video takes over from the preview.
  useEffect(() => { if (placed) previewRef.current?.pause() }, [placed])
  const syncPreview = () => {
    const el = previewRef.current
    if (el) setPreview({ currentTime: el.currentTime, duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : meta.durationSec, paused: el.paused })
  }

  const playback = overlay ?? preview
  const duration = playback.duration > 0 ? playback.duration : meta.durationSec
  const togglePlay = async () => {
    if (placed) {
      if (overlay?.paused ?? true) playPlacedVideo(meta.id); else pausePlacedVideo(meta.id)
      return
    }
    if (!previewUrl) {
      const rec = await getVideo(meta.id)
      if (!rec) return
      setPreviewUrl(URL.createObjectURL(rec.blob)) // autoPlay starts it
      return
    }
    const el = previewRef.current
    if (!el) return
    if (el.paused) void el.play().catch(() => {}); else el.pause()
  }
  const seek = (t: number) => {
    if (placed) { seekPlacedVideo(meta.id, t); return }
    const el = previewRef.current
    if (el) { el.currentTime = t; syncPreview() }
  }
  const paused = playback.paused

  return (
    <li className="flex flex-col gap-1 min-w-0 rounded-md border px-2 py-1">
      <div className="flex items-center gap-1 min-w-0">
        {/* Show / hide on the map, before the title. Only a still, top-down
            render lies back on the ground through its four corners; other
            rows keep the slot, a muted disabled eye, so titles line up. */}
        {meta.corners ? (
          <Tip content={placed ? "Hide from map" : "Show on map"}>
            <Button variant={placed ? "secondary" : "ghost"} size="icon" className="h-7 w-7 shrink-0 cursor-pointer"
              aria-label={placed ? "Hide from map" : "Show on map"} aria-pressed={placed} onClick={onTogglePlace}>
              {placed ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </Button>
          </Tip>
        ) : (
          <Tip content="Only top-down videos can be shown on the map">
            {/* A disabled button gets no pointer events: the span carries the tooltip. */}
            <span className="inline-flex shrink-0" tabIndex={0} aria-label="Only top-down videos can be shown on the map">
              <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground/50" disabled aria-hidden tabIndex={-1}>
                <EyeOff className="h-3.5 w-3.5" />
              </Button>
            </span>
          </Tip>
        )}
        <div className="flex-1 min-w-0">
          <VideoTitle name={meta.name} onRename={onRename} />
          <div className="flex items-center gap-1 min-w-0 text-[11px] text-muted-foreground">
            {/* The kind: a top-down still render (corners kept: it can be
                placed on the map) or one whose camera moves or tilts. */}
            <Tip content={meta.corners
              ? "Top-down: a still render looking straight down (any bearing), which can be shown on the map"
              : "Camera move: the camera moves or is tilted, so it can't be placed on the map"}>
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 leading-4">
                {meta.corners ? <ScanLine className="h-3 w-3" /> : <Move3d className="h-3 w-3" />}
                {meta.corners ? "Top-down" : "Camera move"}
              </span>
            </Tip>
            <span className="min-w-0 truncate">
              {new Date(meta.createdAt).toLocaleString()} · {meta.durationSec.toFixed(1)} s · {formatBytes(meta.sizeBytes)}
            </span>
          </div>
        </div>
        <Tip content="Download">
          <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Download" onClick={onDownload}>
            <Download className="h-3.5 w-3.5" />
          </Button>
        </Tip>
        {meta.corners && (
          <Tip content="Fit video: move the map to the area the video covers">
            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Fit video" onClick={onFit}>
              <Fullscreen className="h-3.5 w-3.5" />
            </Button>
          </Tip>
        )}
        <Tip content="Delete">
          <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Delete" onClick={onRemove}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </Tip>
      </div>
      {!placed && previewUrl && (
        <video ref={previewRef} src={previewUrl} autoPlay loop muted playsInline
          className="w-full min-w-0 rounded-sm bg-black"
          onPlay={syncPreview} onPause={syncPreview} onTimeUpdate={syncPreview} onLoadedMetadata={syncPreview} onSeeked={syncPreview} />
      )}
      <div className="flex items-center gap-1.5 min-w-0">
        <Tip content={paused ? (placed ? "Play on the map" : "Play a preview") : "Pause"}>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 cursor-pointer" aria-label={paused ? "Play" : "Pause"} onClick={togglePlay}>
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </Button>
        </Tip>
        <input type="range" min={0} max={duration || 0} step={0.01}
          value={Math.min(playback.currentTime, duration || 0)}
          disabled={!placed && !previewUrl}
          aria-label="Video position"
          className="flex-1 min-w-0 h-1 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-50"
          onChange={(e) => seek(Number(e.currentTarget.value))} />
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
          {formatClock(playback.currentTime)} / {formatClock(duration)}
        </span>
      </div>
    </li>
  )
}

// ─── AnimationSection wrapper ─────────────────────────────────────────────────

interface AnimationSectionProps {
  mapRef: RefObject<MapRef | null>
  viewMapRefs?: RefObject<MapRef | null>[]
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  appState: Record<string, unknown>
  setAppState: (state: Record<string, unknown>, shallow?: boolean) => void
  setAppStateSafe: (state: Record<string, unknown>, shallow?: boolean) => void
  withSeparator?: boolean
}

export function AnimationSection({
  mapRef, viewMapRefs, isOpen, onOpenChange,
  appState, setAppState, setAppStateSafe,
  withSeparator
}: AnimationSectionProps) {
  return (
    <Section title="Animation" isOpen={isOpen} onOpenChange={onOpenChange} withSeparator={withSeparator}>
      <CameraButtons
        mapRef={mapRef}
        viewMapRefs={viewMapRefs}
        appState={appState}
        setAppState={setAppState}
        setAppStateSafe={setAppStateSafe}
      />
    </Section>
  )
}
