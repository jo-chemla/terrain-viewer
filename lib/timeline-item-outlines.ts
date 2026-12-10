// The outlines of the catalog items the historical timeline shows (the ticks
// in its current window that stand for an item with an extent: a STAC scene,
// an OAM upload, a dated old map, a national archive's layer), drawn on every
// map view by TimelineItemOutlinesLayer, the item under the pointer on the
// timeline bolder. One GeoJSON source for all; the hover is a filter on a
// second line layer, so moving along the axis never rebuilds the data.
import { atom } from "jotai"
import type { FeatureCollection, Polygon } from "geojson"

export type Bbox = [number, number, number, number]

/** The items in the timeline's window, as rectangles; null while the
 *  timeline is hidden or holds none (published by the timeline panel). */
export const timelineItemOutlinesAtom = atom<FeatureCollection<Polygon> | null>(null)
/** The catalog item (its basemap id, the tick's ref) under the pointer on the
 *  timeline, or null. */
export const timelineHoveredItemAtom = atom<string | null>(null)

export interface OutlineTick { source: string; ref?: string; label: string; dateMs: number }

const validBbox = (b: Bbox | undefined): b is Bbox =>
  !!b && b.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1]

/** One rectangle per item (by ref, the first tick wins), in the colour of its
 *  catalog; ticks with no item (a Wayback release, a Bing date) or no usable
 *  extent are left out. */
export function timelineItemOutlines<T extends OutlineTick>(
  ticks: Iterable<T>,
  boundsOf: (t: T) => Bbox | undefined,
  colorOf: (source: string) => string,
): FeatureCollection<Polygon> {
  const seen = new Set<string>()
  const features: FeatureCollection<Polygon>["features"] = []
  for (const t of ticks) {
    if (!t.ref || seen.has(t.ref)) continue
    const b = boundsOf(t)
    if (!validBbox(b)) continue
    seen.add(t.ref)
    const [w, s, e, n] = b
    features.push({
      type: "Feature",
      properties: { ref: t.ref, source: t.source, label: t.label, dateMs: t.dateMs, color: colorOf(t.source) },
      geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
    })
  }
  return { type: "FeatureCollection", features }
}

/** A stable key of an outline set, so the panel republishes only when the
 *  items in the window change (not on every render of the axis). */
export const outlinesKey = (fc: FeatureCollection<Polygon>): string =>
  fc.features.map((f) => `${f.properties?.ref}`).join("|")
