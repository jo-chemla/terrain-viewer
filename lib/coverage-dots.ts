import type { Feature, FeatureCollection, Point, Position } from "geojson"

/**
 * Dots for the footprints too small to draw on screen.
 *
 * MapLibre cuts a GeoJSON source into tiles with geojson-vt, which drops a
 * ring whose area is under its tolerance squared and simplifies the points of
 * a sub-pixel ring away: zoomed out, a 200 m mesh footprint (or one patch of a
 * MultiPolygon) leaves no fill and no outline at all, and neighbouring patches
 * read as one. Each polygon part gets a dot at its bbox centre instead, shown
 * by a circle layer while the part spans fewer than DOT_MIN_PX (or two outline
 * widths, see dotMinPx) on screen
 * (`dotMaxZoom`, read by the layer's zoom filter), so every footprint stays
 * visible at every zoom.
 */
export const DOT_MIN_PX = 4

/** A footprint turns into a dot once it spans fewer than about two outline
 *  widths (its outline would cover it), and never later than DOT_MIN_PX. */
export const dotMinPx = (strokePx: number): number =>
  Math.max(DOT_MIN_PX, Number.isFinite(strokePx) && strokePx > 0 ? 2 * strokePx : 0)
/** MapLibre's tile size: a zoom-z world is 512 * 2^z pixels wide. */
const WORLD_PX_Z0 = 512

const mercY = (lat: number) => {
  const c = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + c / 2)) / (2 * Math.PI)
}

/** The zoom below which a part with this bbox spans fewer than minPx pixels
 *  (its larger side in Web Mercator); -Infinity for an empty part. */
export const dotMaxZoom = (bbox: [number, number, number, number], minPx = DOT_MIN_PX): number => {
  const [w, s, e, n] = bbox
  const size = Math.max((e - w) / 360, Math.abs(mercY(s) - mercY(n)))
  if (!(size >= 0)) return -Infinity
  // A point-like part (size 0) keeps its dot at every zoom.
  if (size === 0) return 99
  return Math.log2(minPx / (WORLD_PX_Z0 * size))
}

const ringBbox = (ring: Position[]): [number, number, number, number] | null => {
  if (!ring.length) return null
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y }
  return [w, s, e, n]
}

/** One dot per polygon part (the outer ring's bbox centre) that is tiny at
 *  some zoom the map reaches (dotMaxZoom > 0), with the footprint's
 *  properties, so hovering or clicking the dot lists the footprint. `minPx`
 *  is the size under which a part is a dot: a number, or one per feature
 *  (from its outline width, see dotMinPx). */
export const footprintDots = (
  fc: FeatureCollection,
  minPx: number | ((properties: Feature["properties"]) => number) = DOT_MIN_PX,
): FeatureCollection<Point> => {
  const features: Feature<Point>[] = []
  for (const f of fc.features) {
    const g = f.geometry
    if (!g) continue
    const px = typeof minPx === "function" ? minPx(f.properties) : minPx
    const parts = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : null
    if (!parts) continue
    for (const part of parts) {
      const bb = part[0] && ringBbox(part[0])
      if (!bb) continue
      const z = dotMaxZoom(bb, px)
      if (!(z > 0)) continue
      features.push({ type: "Feature", properties: { ...f.properties, dotMaxZoom: z }, geometry: { type: "Point", coordinates: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2] } })
    }
  }
  return { type: "FeatureCollection", features }
}
