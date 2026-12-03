import { useState, useRef, useEffect, useCallback } from "react"

// matcapRotationDeg/illuminationDir/illuminationAlt/phongDiffuseStrength/
// phongSpecularStrength/exaggeration each feed directly into the matcap:// /
// phong:// tile URL (see lib/matcap-protocol.ts, lib/phong-protocol.ts) —
// every change re-fetches/recomputes every currently-visible tile. Dragging
// a slider or the XY pad fires many changes per second, so this debounces
// the actual `setState` call (which is what rebuilds the tile URL) while
// tracking a LOCAL value for the control itself, so the slider/pad still
// feels instantly responsive to drag even though the expensive recompute
// only happens ~150ms after the user stops moving it.
// `pending` is null whenever there's no in-flight drag — the displayed value
// is then just the real prop. While dragging, `pending` holds the optimistic
// local value and only clears once the prop actually catches up to it (not
// on a fixed timer and not via an unconditional "resync from props" effect,
// which risks a render loop if the round-tripped prop is ever a fraction off
// from what was sent — e.g. float precision through a URL-backed store).
// Generic over the value type (numbers for sliders, strings for e.g. the
// matcap material id) — `null` doubles as the no-pending sentinel, so null
// itself isn't a usable T (no current call site needs it).
// The light direction's debounce for what recomputes tiles (shadow:// and
// phong:// raster tiles): 50 ms, down from 150 on 2026-12-03. The shadow
// kernel takes 4 to 10 ms a 256 px tile (scripts/bench-shadow.mjs
// --tiles-only: 24 tiles of a Chamonix view in 130 to 230 ms on one core,
// spread over the worker pool), so a pause of 50 ms in a drag is enough to
// redraw; the tiles of a light superseded meanwhile are dropped by the
// protocols (shadow-protocol.ts, phong-protocol.ts). Read side
// (TerrainViewer.tsx) and the shadows' light pad (write side) both use it.
export const LIGHT_TILE_DEBOUNCE_MS = 50

// The light's pace for the tiles it recomputes (shadow:// and phong://
// raster), read side (TerrainViewer.tsx), since 2026-12-03: a throttle,
// leading and trailing, rather than a debounce. A debounce only fires once
// the pointer rests: pointer moves come every 8 to 17 ms, so a steady drag
// redrew nothing until it paused, whatever the delay, and 20 ms would only
// have fired on the drag's random hitches, a full view at a time, with no
// cap. The throttle draws the first move at once, then at most one light per
// 50 ms during the drag, and the last one within 50 ms of the release. 50 ms
// is about one redraw: a view of 24 tiles is 45 to 110 ms of kernel on one
// core (scripts/bench-shadow.mjs --tiles-only, 1.7 to 4.6 ms a tile), 12 to
// 30 ms over the pool's 4 workers before encoding and upload, so each light
// mostly finishes before the next and at most one is in flight. One frame
// (16 ms) would start three lights per redraw and throw two away: the
// protocols drop a superseded light's queued requests before they compute
// (shadow-protocol.ts, phong-protocol.ts), but not the tiles already on a
// worker, and every change makes MapLibre re-request the whole view.
export const LIGHT_TILE_THROTTLE_MS = 50

export function useDebouncedState<T extends number | string>(value: T, setValue: (v: T) => void, delayMs = 150) {
  const [pending, setPending] = useState<T | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (pending !== null && value === pending) setPending(null)
  }, [value, pending])
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  const onChange = useCallback((v: T) => {
    setPending(v)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setValue(v), delayMs)
  }, [setValue, delayMs])
  return [pending !== null ? pending : value, onChange] as const
}

// Same idea as useDebouncedState above, for an XY pad's (azimuthDeg,
// elevationDeg) pair together.
export function useDebouncedLightDir(azimuthDeg: number, elevationDeg: number, setValue: (v: { azimuthDeg: number; elevationDeg: number }) => void, delayMs = 150) {
  type Dir = { azimuthDeg: number; elevationDeg: number }
  const [pending, setPending] = useState<Dir | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (pending !== null && azimuthDeg === pending.azimuthDeg && elevationDeg === pending.elevationDeg) setPending(null)
  }, [azimuthDeg, elevationDeg, pending])
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  const onChange = useCallback((v: Dir) => {
    setPending(v)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setValue(v), delayMs)
  }, [setValue, delayMs])
  return [pending !== null ? pending : { azimuthDeg, elevationDeg }, onChange] as const
}

// A read-side debounce: unlike useDebouncedState/useDebouncedLightDir above
// (which debounce a control's own WRITE into some shared state), this
// debounces CONSUMPTION of a value that may be written by several independent
// writers at different cadences — e.g. illuminationDir/illuminationAlt is one
// shared nuqs field written by both the (cheap, undebounced) Hillshade pad and
// the (already write-debounced) Phong pad. Without a debounce at the read
// side, Phong's raster tile source would refetch on every one of Hillshade's
// undebounced writes too. `delayMs <= 0` bypasses the debounce entirely —
// returns `value` directly, same-render, so a live/cheap consumer (Phong's 2D
// Fast GPU-uniform renderer) sees the raw value with zero added lag — while
// still keeping the internal `debounced` state in sync in the background, so
// there's no stale jump if `delayMs` later becomes positive again (e.g.
// switching Phong from 2D Fast back to 3D Slow).
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    if (delayMs <= 0) {
      setDebounced(value)
      return
    }
    timerRef.current = setTimeout(() => setDebounced(value), delayMs)
    return () => { if (timerRef.current) clearTimeout(timerRef.current) }
  }, [value, delayMs])
  return delayMs <= 0 ? value : debounced
}

// A read-side throttle, leading and trailing (see LIGHT_TILE_THROTTLE_MS):
// the first change after a quiet spell passes at once, later ones at most
// every `intervalMs`, and the last one always lands. `intervalMs <= 0`
// passes the value through in the same render, as useDebouncedValue does.
export function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [throttled, setThrottled] = useState(value)
  const lastRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (intervalMs <= 0) {
      setThrottled(value)
      return
    }
    const wait = lastRef.current + intervalMs - performance.now()
    if (timerRef.current) clearTimeout(timerRef.current)
    if (wait <= 0) {
      lastRef.current = performance.now()
      setThrottled(value)
      timerRef.current = null
    } else {
      timerRef.current = setTimeout(() => {
        lastRef.current = performance.now()
        timerRef.current = null
        setThrottled(value)
      }, wait)
    }
  }, [value, intervalMs])
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  return intervalMs <= 0 ? value : throttled
}
