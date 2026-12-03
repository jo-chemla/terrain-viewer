/// <reference types="vite/client" />

// Build stamp, see vite.config.ts `define`.
declare const __BUILD_COMMIT__: string
declare const __BUILD_DATE__: string

// Debugging and test handles the app puts on `window` (dev builds, except
// __tvBusy / __tvIdleSeen, read by tile-server/render.mjs in every build).
// Declared here so setting them needs no cast to `any`.
interface Window {
  /** TerrainViewer.tsx: the map refs and the URL state (dev). */
  __tv?: unknown
  /** TerrainViewer.tsx: the maps still drawing, and whether one went idle (render.mjs waits on them). */
  __tvBusy?: Set<unknown>
  __tvIdleSeen?: boolean
  /** TerraDrawSystem.tsx: the live Terra Draw instance, its timings and its adapter (dev). */
  __draw?: unknown
  __drawPerf?: unknown
  __drawAdapter?: unknown
  /** lib/tile-result-cache.ts: the cache's hit/miss counters (dev). */
  __tileResultCacheStats?: () => unknown
}
