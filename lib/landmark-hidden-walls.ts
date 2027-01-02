// The walls under a landmark model, taken out of their layers.
//
// maplibre-landmarks hides a building under a model with a feature state that scales its height
// to zero. MapLibre still draws a fill-extrusion of no height: its top at the terrain's height
// under the building's center, its walls going 10 m down from there. On flat ground that top
// lies in the ground and nothing shows. Where the ground under the building is not level, or
// where the terrain model holds a bump of the monument itself, the flattened building stands out
// of the ground as a pale slab, through the model's courts and around its foot: the Bayon (one
// building of 7,200 m2 on the temple's mound), Hohenzollern Castle (a hilltop), Longhua Pagoda.
// A feature state cannot remove a feature, a layer's filter can: the buildings the library has
// fully hidden are also left out of the wall layers by their id (components/LayersAndSources/
// LandmarksLayers.tsx, removeHiddenWalls). The library's own state stays: it acts at once, the
// filter a moment later, when the tiles have been laid out again.
//
//   node scripts/test-lib.mjs lib/landmark-hidden-walls.test.ts

/** A building the library has written a fade to: 0 shown, 1 fully replaced by a model. */
export interface FadedWall { source: string; sourceLayer?: string; id?: string | number; fade: number }

/** The ids of the buildings of one source layer that are fully hidden, as text, sorted, each once.
 *  As text because Overture's ids are 64-bit numbers, past what a `match` takes as a number. */
export function hiddenWallIds(faded: Iterable<FadedWall>, source: string, sourceLayer?: string): string[] {
  const ids = new Set<string>()
  for (const f of faded) {
    if (f.fade >= 1 && f.source === source && (f.sourceLayer ?? "") === (sourceLayer ?? "") && f.id !== undefined && f.id !== null) ids.add(String(f.id))
  }
  return [...ids].sort()
}

/** A layer's filter without the buildings of these ids: `own` is the layer's filter before any
 *  was hidden (null for none), and is returned as it is when nothing is hidden. */
export function wallsFilter(own: unknown[] | null | undefined, hidden: readonly string[]): unknown[] | null {
  if (!hidden.length) return own ?? null
  const shown = ["match", ["to-string", ["id"]], [...hidden], false, true]
  return own ? ["all", own, shown] : shown
}
