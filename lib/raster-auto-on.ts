// Turning raster content on for a view turns the Raster Basemap mode on
// there: a basemap picked, or a basemap, raster or vector overlay switched
// on, would otherwise draw nothing while the mode is off (MapLayers.tsx and
// the overlay layers are gated by showRasterBasemap and, with per-view
// modes, by the view's entry in vizViews). Only user actions call this, never
// the URL loading: a shared link opens as it was written. It never turns the
// mode off.
import { activeViews, VIEW_IDS, type ViewId } from "./grid-layouts"
import { effectiveGridLayout, parseVizViews, serializeVizViews, viewDrawsMode } from "./viz-views"

const KEY = "showRasterBasemap"
type State = Record<string, unknown>

/** The views a write gives raster content to: a basemap picked (a new
 *  value, not "none") or an overlay list that gains an id. "shared" is a
 *  write every view reads (the single basemap, or view A's lists when
 *  basemaps are not per view). */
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
      const side = (m[1] || null) as ViewId | null
      // The single basemap is read only without per-view basemaps, and the
      // per-view ones only with them.
      if (side ? perView : !perView) add(side)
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
 *  active views for `shared`), leaving the views that already draw it, and
 *  every other view, as they are; {} when there is nothing to turn on. With
 *  synced modes (or no split) the mode is one switch: it goes on for all. */
export function rasterBasemapOnPatch(state: State, views: ViewId[], shared = false): State {
  if (!views.length && !shared) return {}
  const split = !!state.splitStyle && state.splitStyle !== "off"
  if (!split || state.vizSync !== false) return state[KEY] ? {} : { [KEY]: true }
  const all = activeViews(effectiveGridLayout(state))
  const v = parseVizViews(String(state.vizViews || ""))
  const drawn = (s: ViewId) => !!state[KEY] && viewDrawsMode(v, KEY, s)
  // Shared content: on everywhere only when no active view draws it yet,
  // so a view the user took the mode off stays off.
  const targets = shared ? (all.some(drawn) ? [] : all) : all.filter((s) => views.includes(s) && !drawn(s))
  if (!targets.length) return {}
  // Kept: the views listed now, active or not (D's entry in a 2x1 grid).
  const next = new Set<ViewId>([...(state[KEY] ? (v[KEY] ?? all) : []), ...targets])
  if (all.every((s) => next.has(s))) delete v[KEY]
  else v[KEY] = VIEW_IDS.filter((s) => next.has(s))
  return { [KEY]: true, vizViews: serializeVizViews(v) }
}

/** `updates` with the Raster Basemap mode turned on for the views it gives
 *  raster content to. An explicit showRasterBasemap in `updates` wins. */
export function withRasterBasemapOn(prev: State, updates: State): State {
  if (KEY in updates) return updates
  const { views, shared } = rasterContentTargets(prev, updates)
  const patch = rasterBasemapOnPatch({ ...prev, ...updates }, views, shared)
  return Object.keys(patch).length ? { ...updates, ...patch } : updates
}
