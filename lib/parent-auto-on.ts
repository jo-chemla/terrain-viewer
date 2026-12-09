// Changing a sub-setting turns its parent on: an opacity, a style or a
// threshold edited while the switch that draws it is off would otherwise
// change nothing on the map, which reads as a broken control. Only user
// edits call these, never the URL loading. They never turn anything off, and
// a parent written explicitly in the same update wins.
//
// Which view a per-view parent (a visualization mode, see lib/viz-views.ts)
// goes on for:
//   1. one view, or synced modes (vizSync), or the split off: the mode's one
//      switch, which is every view (view A alone without a split);
//   2. a per-view field edited (a basemap or an overlay list of view X, the
//      view picked in that section's grid): view X;
//   3. a global setting (an opacity, a stack position): the view selected
//      through its pill (activeViewAtom) when there is one, else "shared":
//      every active view, but only when no active view draws the mode yet,
//      so a view the user took the mode off stays off.
// Global parents (the coverage master, Show drawings, Show candidates, Show
// on map) have no views: withFlagOn just sets them.
import { activeViews, VIEW_IDS, type ViewId } from "./grid-layouts"
import { effectiveGridLayout, parseVizViews, serializeVizViews, viewDrawsMode } from "./viz-views"

type State = Record<string, unknown>

export interface ParentTargets { views: ViewId[]; shared: boolean }

/** Rule 2 and 3 above: the per-view side being edited, else the selected
 *  view (when it is one of the active views), else shared. */
export function parentTargets(state: State, side?: ViewId | null, activeView?: ViewId | null): ParentTargets {
  if (side) return { views: [side], shared: false }
  if (activeView && activeViews(effectiveGridLayout(state)).includes(activeView)) return { views: [activeView], shared: false }
  return { views: [], shared: true }
}

/** The patch that turns the per-view mode `key` on for these views (all the
 *  active views for `shared`), leaving the views that already draw it, and
 *  every other view, as they are; {} when there is nothing to turn on. With
 *  synced modes (or no split) the mode is one switch: it goes on for all. */
export function modeOnPatch(state: State, key: string, views: ViewId[], shared = false): State {
  if (!views.length && !shared) return {}
  const split = !!state.splitStyle && state.splitStyle !== "off"
  if (!split || state.vizSync !== false) return state[key] ? {} : { [key]: true }
  const all = activeViews(effectiveGridLayout(state))
  const v = parseVizViews(String(state.vizViews || ""))
  const drawn = (s: ViewId) => !!state[key] && viewDrawsMode(v, key, s)
  const targets = shared ? (all.some(drawn) ? [] : all) : all.filter((s) => views.includes(s) && !drawn(s))
  if (!targets.length) return {}
  // Kept: the views listed now, active or not (D's entry in a 2x1 grid).
  const next = new Set<ViewId>([...(state[key] ? (v[key] ?? all) : []), ...targets])
  if (all.every((s) => next.has(s))) delete v[key]
  else v[key] = VIEW_IDS.filter((s) => next.has(s))
  return { [key]: true, vizViews: serializeVizViews(v) }
}

/** `updates` with the per-view mode `key` turned on for `targets`. */
export function withModeOn(prev: State, updates: State, key: string, targets: ParentTargets): State {
  if (key in updates) return updates
  const patch = modeOnPatch({ ...prev, ...updates }, key, targets.views, targets.shared)
  return Object.keys(patch).length ? { ...updates, ...patch } : updates
}

/** `updates` with a global (not per-view) switch turned on. */
export function withFlagOn<T extends object>(prev: object, updates: T, key: string): T {
  if (key in updates || (prev as State)[key]) return updates
  return { ...updates, [key]: true }
}
