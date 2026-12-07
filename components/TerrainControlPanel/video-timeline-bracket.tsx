// The placed timelapse video on the shared timeline: a thin bracket over
// the dates it steps through (first to last), and a pill on the date it is
// showing now, read from its currentTime with the dates spread evenly over
// the duration as the export lays them out (lib/video-timeline.ts).
// Pressing or dragging along the bracket seeks the video to the date under
// the pointer. Only the most recently placed video that carries dates is
// shown: records saved before the dates were stored show nothing.

import { useEffect, useRef, useState, type RefObject } from "react"
import { Film } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  placedVideoIds, placedVideoInfo, placedVideoPlayback, seekPlacedVideo,
  subscribePlacedVideos, subscribePlacedVideoTime,
} from "@/lib/video-overlay"
import { nearestVideoDateIndex, videoDateIndexAt, videoTimeForDateIndex } from "@/lib/video-timeline"

export function VideoTimelineBracket({ min, max, trackRef }: {
  /** The timeline's visible window, epoch ms. */
  min: number
  max: number
  trackRef: RefObject<HTMLDivElement | null>
}) {
  const [, bump] = useState(0)
  useEffect(() => {
    const a = subscribePlacedVideos(() => bump((n) => n + 1))
    const b = subscribePlacedVideoTime(() => bump((n) => n + 1))
    return () => { a(); b() }
  }, [])
  const dragging = useRef(false)

  const id = [...placedVideoIds()].reverse().find((v) => (placedVideoInfo(v)?.dates?.length ?? 0) >= 2)
  const info = id ? placedVideoInfo(id) : undefined
  const dates = info?.dates
  if (!id || !dates) return null

  const span = Math.max(1, max - min)
  const fracOf = (ms: number) => (ms - min) / span
  const lo = Math.min(...dates.map((d) => d.ms))
  const hi = Math.max(...dates.map((d) => d.ms))
  // Entirely outside the window: nothing to draw.
  if (fracOf(hi) < 0 || fracOf(lo) > 1) return null
  const left = Math.max(0, fracOf(lo)) * 100
  const right = Math.min(1, fracOf(hi)) * 100

  const playback = placedVideoPlayback(id)
  const duration = playback?.duration || info.durationSec
  const index = videoDateIndexAt(dates.length, playback?.currentTime ?? 0, duration)
  const current = dates[index]
  const currentFrac = current ? fracOf(current.ms) : -1

  const seekAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const ms = min + ((clientX - rect.left) / rect.width) * span
    const i = nearestVideoDateIndex(dates, ms)
    if (i >= 0) seekPlacedVideo(id, videoTimeForDateIndex(dates.length, i, duration))
  }

  return (
    <>
      {/* The bracket, with a taller invisible hit strip. */}
      <div
        role="slider"
        aria-label="Placed video position on the timeline"
        aria-valuemin={0}
        aria-valuemax={dates.length - 1}
        aria-valuenow={Math.max(0, index)}
        aria-valuetext={current?.label}
        tabIndex={0}
        title={`Placed video: ${dates[0].label} → ${dates[dates.length - 1].label}. Press or drag to seek`}
        className="absolute -top-1 h-3 z-30 cursor-ew-resize"
        style={{ left: `${left}%`, width: `${Math.max(0.5, right - left)}%` }}
        onPointerDown={(e) => {
          e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          seekAt(e.clientX)
        }}
        onPointerMove={(e) => { if (dragging.current && e.currentTarget.hasPointerCapture(e.pointerId)) seekAt(e.clientX) }}
        onPointerUp={(e) => { dragging.current = false; e.currentTarget.releasePointerCapture(e.pointerId) }}
        onPointerCancel={() => { dragging.current = false }}
        onKeyDown={(e) => {
          const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
          if (!step) return
          e.preventDefault(); e.stopPropagation()
          const i = Math.max(0, Math.min(dates.length - 1, index + step))
          seekPlacedVideo(id, videoTimeForDateIndex(dates.length, i, duration))
        }}
      >
        <div className={cn(
          "absolute inset-x-0 top-1 h-1.5 border-t-2 border-foreground/50 pointer-events-none",
          fracOf(lo) >= 0 && "border-l-2 rounded-tl-sm",
          fracOf(hi) <= 1 && "border-r-2 rounded-tr-sm",
        )} />
      </div>
      {/* The date the video shows now. */}
      {current && currentFrac >= 0 && currentFrac <= 1 && (
        <div
          className="absolute -top-3 -translate-x-1/2 z-30 pointer-events-none inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 h-4 text-[9px] font-medium leading-none bg-foreground text-background shadow"
          style={{ left: `${currentFrac * 100}%` }}
          aria-hidden
        >
          <Film className="h-2.5 w-2.5 shrink-0" />
          {current.label}
        </div>
      )}
    </>
  )
}
