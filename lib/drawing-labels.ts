// The labels of the drawing's features: a point each, for a symbol layer.
// A feature is labelled when it carries a `label` property (the marks of the
// MCP server's mark_on_map and find_areas, or any GeoJSON that sets one).
// Pure, so the test runs it without a map.
import type { Feature, Point } from "geojson"

type Labelled = { geometry?: { type: string; coordinates: unknown } | null; properties?: Record<string, unknown> | null }

/** Where a feature's label goes: the point itself, the middle of a line by
 *  length, the centroid of a polygon's outer ring (its first corner when the
 *  ring has no area). */
export function labelAnchor(geometry: { type: string; coordinates: unknown }): [number, number] | null {
  if (geometry.type === "Point") { const c = geometry.coordinates as number[]; return [c[0], c[1]] }
  if (geometry.type === "LineString") {
    const cs = geometry.coordinates as number[][]
    if (cs.length < 2) return cs[0] ? [cs[0][0], cs[0][1]] : null
    const legs = cs.slice(1).map((c, i) => Math.hypot(c[0] - cs[i][0], c[1] - cs[i][1]))
    let half = legs.reduce((a, b) => a + b, 0) / 2
    for (let i = 0; i < legs.length; i++) {
      if (half <= legs[i]) { const t = legs[i] ? half / legs[i] : 0; return [cs[i][0] + (cs[i + 1][0] - cs[i][0]) * t, cs[i][1] + (cs[i + 1][1] - cs[i][1]) * t] }
      half -= legs[i]
    }
    return [cs[cs.length - 1][0], cs[cs.length - 1][1]]
  }
  if (geometry.type === "Polygon") {
    const ring = (geometry.coordinates as number[][][])[0]
    if (!ring?.length) return null
    let a = 0, x = 0, y = 0
    for (let i = 0; i < ring.length - 1; i++) {
      const k = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
      a += k; x += (ring[i][0] + ring[i + 1][0]) * k; y += (ring[i][1] + ring[i + 1][1]) * k
    }
    return a ? [x / (3 * a), y / (3 * a)] : [ring[0][0], ring[0][1]]
  }
  return null
}

/** One point per labelled feature, with `label` and `kind` (point, line,
 *  polygon). `hidden`: the ids of the drawing layers switched off. */
export function drawingLabelPoints(features: readonly Labelled[], hidden: ReadonlySet<string> = new Set()): Feature<Point>[] {
  const out: Feature<Point>[] = []
  for (const f of features) {
    const label = f.properties?.label
    if ((typeof label !== "string" && typeof label !== "number") || label === "" || !f.geometry) continue
    if (hidden.has(String(f.properties?.layerId ?? ""))) continue
    const at = labelAnchor(f.geometry)
    if (!at) continue
    out.push({ type: "Feature", properties: { label: String(label), kind: f.geometry.type === "Point" ? "point" : f.geometry.type === "LineString" ? "line" : "polygon" }, geometry: { type: "Point", coordinates: at } })
  }
  return out
}

/** The colour a file gives its layer: the `color` property (#rrggbb) its
 *  features share, or null. Features of several colours give none. */
export function sharedFeatureColor(features: readonly { properties?: Record<string, unknown> | null }[]): string | null {
  const first = features[0]?.properties?.color
  if (typeof first !== "string" || !/^#[0-9a-f]{6}$/i.test(first)) return null
  return features.every((f) => f.properties?.color === first) ? first.toLowerCase() : null
}
