// Turning raster content on for a view turns the Raster Basemap mode on
// there: a basemap picked, or a basemap, raster or vector overlay switched
// on, would otherwise draw nothing while the mode is off (MapLayers.tsx and
// the overlay layers are gated by showRasterBasemap and, with per-view
// modes, by the view's entry in vizViews). A restyle (basemap or overlay
// opacity, overlay stack, Phong's albedo) turns it on too, by the global
// rule of lib/parent-auto-on.ts (the selected view, else every view when
// none shows it). Only user actions call this, never the URL loading: a
// shared link opens as it was written. It never turns the mode off.
import type { ViewId } from "./grid-layouts"
import { modeOnPatch, parentTargets } from "./parent-auto-on"

const KEY = "showRasterBasemap"
type State = Record<string, unknown>

/** Settings that restyle the raster content without picking any. */
export const RASTER_RESTYLE_KEYS = new Set(["rasterBasemapOpacity", "basemapSourceOpacity", "overlaysOpacity", "overlaysStack", "basemapPerView"])
const isRestyleKey = (k: string) => RASTER_RESTYLE_KEYS.has(k) || k.startsWith("rasterBasemap")

/** The views a write gives raster content to: a basemap picked (a new
 *  value, not "none") or an overlay list that gains an id. "shared" is a
 *  write every view reads (view A's overlay lists when basemaps are not per
 *  view). The basemap fields follow viewFieldName: view A reads
 *  basemapSourceA with per-view basemaps and basemapSource without; B..H
 *  always read their own suffixed field. */
export function rasterContentTargets(prev: State, updates: State): { views: ViewId[]; shared: boolean } {
  const perView = !!(updates.basemapPerView ?? prev.basemapPerView)
  const views = new Set<ViewId>()
  let shared = false
  const add = (side: ViewId | null) => { if (side) views.add(side); else shared = true }
  for (const [k, next] of Object.entries(updates)) {
    const before = prev[k]
    let m: RegExpMatchArray | null
    if ((m = k.match(/^basemapSource([A-H]?)$/))) {
      if (typeof next !== "string" || !next || next === "none" || next === before) continue
      const side = m[1] as ViewId | ""
      if (side === "") { if (!perView) add("A") }
      else if (side !== "A" || perView) add(side)
    } else if ((m = k.match(/^(?:overlayBasemapIds|vectorOverlayIds)([A-H]?)$/))) {
      if (!Array.isArray(next) || !next.some((id) => !(Array.isArray(before) && before.includes(id)))) continue
      // View A reads the plain list, which every view reads without
      // per-view basemaps (TerrainViewer's overlayIdsForView).
      add((m[1] as ViewId) || (perView ? "A" : null))
    }
  }
  return { views: [...views], shared }
}

/** The patch that turns the Raster Basemap mode on for these views (all the
 *  active views for `shared` when none shows it); see modeOnPatch. */
export function rasterBasemapOnPatch(state: State, views: ViewId[], shared = false): State {
  return modeOnPatch(state, KEY, views, shared)
}

/** `updates` with the Raster Basemap mode turned on for the views it gives
 *  raster content to, or, for a restyle alone, for the selected view
 *  (`activeView`) or every view when none shows it. An explicit
 *  showRasterBasemap in `updates` wins. */
export function withRasterBasemapOn(prev: State, updates: State, activeView?: ViewId | null): State {
  if (KEY in updates) return updates
  const merged = { ...prev, ...updates }
  let { views, shared } = rasterContentTargets(prev, updates)
  if (!views.length && !shared && Object.keys(updates).some(isRestyleKey)) ({ views, shared } = parentTargets(merged, null, activeView))
  const patch = rasterBasemapOnPatch(merged, views, shared)
  return Object.keys(patch).length ? { ...updates, ...patch } : updates
}
