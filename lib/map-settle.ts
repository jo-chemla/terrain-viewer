// Waiting for maps to finish drawing before a video frame is captured: the
// pre-rendered look of a timelapse (every frame complete, no half-loaded
// tiles), used by the Animation panel's export (CameraUtilities.tsx).
//
// A map counts as settled when its style and sources are loaded
// (`map.loaded()`), every source's tiles are in (`map.areTilesLoaded()`,
// which covers the custom protocol tiles too: they go through the same tile
// managers), it is not moving, and no data request started during the last
// `quietMs`. The quiet window catches the gap between a state change and the
// source swap it causes: React commits, react-map-gl updates the source in
// an effect, and only then does the map start loading the new tiles. Without
// it a map still idle on the old date reads as settled.

import type { Map as MaplibreMap } from "maplibre-gl"

export interface SettleOptions {
  /** Give up on this frame after this long (the frame is captured anyway). */
  timeoutMs: number
  /** No data request may have started in this window. */
  quietMs?: number
  /** Frames to wait before the first check (lets React commit and the map react). */
  minFrames?: number
  /** Called once if the maps are not settled at the first check. */
  onWaiting?: () => void
  /** Stop waiting (export cancelled). */
  signal?: { aborted: boolean }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))

/** Maps worth waiting for: mounted, laid out and visible (a view outside the
 *  current grid keeps its <Map> but has no size, and never loads). */
export function visibleMaps(maps: (MaplibreMap | null | undefined)[]): MaplibreMap[] {
  const seen = new Set<MaplibreMap>()
  const out: MaplibreMap[] = []
  for (const m of maps) {
    if (!m || seen.has(m)) continue
    seen.add(m)
    const c = m.getContainer?.()
    if (!c || c.clientWidth === 0 || c.clientHeight === 0) continue
    if (typeof getComputedStyle === "function" && getComputedStyle(c).visibility === "hidden") continue
    out.push(m)
  }
  return out
}

export function isMapSettled(m: MaplibreMap): boolean {
  try {
    return m.loaded() && m.areTilesLoaded() && !m.isMoving()
  } catch {
    return true // a removed map: nothing to wait for
  }
}

/** Resolves true when every map settled, false on timeout or abort. */
export async function waitForMapsSettled(maps: MaplibreMap[], o: SettleOptions): Promise<boolean> {
  const quietMs = o.quietMs ?? 200
  const start = performance.now()
  let lastActivity = start
  const onData = () => { lastActivity = performance.now() }
  for (const m of maps) { m.on("dataloading", onData); m.on("sourcedataloading", onData) }
  let warned = false
  try {
    for (let f = 0; f < (o.minFrames ?? 2); f++) await nextFrame()
    for (;;) {
      if (o.signal?.aborted) return false
      const now = performance.now()
      const settled = maps.every(isMapSettled)
      if (settled && now - lastActivity >= quietMs) return true
      if (!warned && !settled) { warned = true; o.onWaiting?.() }
      if (now - start >= o.timeoutMs) return false
      // Tiles still loading do not trigger a render by themselves on every
      // map (a map with nothing to draw sleeps): nudge it so `idle` and the
      // loaded flags are re-evaluated.
      for (const m of maps) if (!isMapSettled(m)) m.triggerRepaint()
      await nextFrame()
    }
  } finally {
    for (const m of maps) { m.off("dataloading", onData); m.off("sourcedataloading", onData) }
  }
}
