// Zoom to for a vector overlay with no useful extent of its own.
//
// A local file or a regional source carries its bounds, and Zoom to fits
// them. A worldwide tiled source (the heritage exports, Known mounds,
// Overture, OSM buildings) has no extent worth fitting: its bounds are the
// whole world, and the features are only known tile by tile as the map loads
// them. Those entries name a sample place instead (Known mounds: the barrows
// around Stonehenge), which is where Zoom to used to fly every time, even
// with mounds drawn in the view. Now the features the map has drawn of the
// overlay frame the camera, and the sample is the fallback when it has drawn
// none.
//
//   node scripts/test-lib.mjs lib/vector-zoom.test.ts
import type { Geometry, Position } from "geojson"

export type Bbox = [number, number, number, number]

/** The box around a set of GeoJSON geometries (null when there are none). */
export function geometriesBounds(geoms: readonly (Geometry | null | undefined)[]): Bbox | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  const add = (p: Position) => {
    const [x, y] = p
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < w) w = x
    if (x > e) e = x
    if (y < s) s = y
    if (y > n) n = y
  }
  const walk = (g: Geometry) => {
    switch (g.type) {
      case "Point": add(g.coordinates); break
      case "MultiPoint": case "LineString": g.coordinates.forEach(add); break
      case "MultiLineString": case "Polygon": g.coordinates.forEach((r) => r.forEach(add)); break
      case "MultiPolygon": g.coordinates.forEach((p) => p.forEach((r) => r.forEach(add))); break
      case "GeometryCollection": g.geometries.forEach(walk); break
    }
  }
  for (const g of geoms) if (g) walk(g)
  return w <= e && s <= n ? [w, s, e, n] : null
}

/** The map style's layers drawing a vector overlay: its own source, its
 *  companions' (`<id>--1`…) and, for a whole style (`isStyle`), its
 *  prefixed sources (`<id>-<style source>`). The prefix is not matched for
 *  other entries: "osm-buildings" would take "osm-buildings-overture". */
export function overlayLayerIds(layers: readonly { id: string; source?: unknown }[], entryId: string, isStyle = false): string[] {
  const own = `vector-overlay-${entryId}`
  return layers
    .filter((l) => typeof l.source === "string" && (l.source === own || l.source.startsWith(`${own}--`) || (isStyle && l.source.startsWith(`${own}-`))))
    .map((l) => l.id)
}
