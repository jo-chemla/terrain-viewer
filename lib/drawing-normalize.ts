// A vector file's features made into what Terra Draw holds, in one pass: the
// Drawing tool's import (a picked file, a pasted URL, a drawingUrl link).
// Pure, so the same code runs in lib/drawing-import.worker.ts (off the main
// thread) and in the fallback in-thread path (lib/drawing-import-client.ts).
//
// What it does to each feature, as the import did before (turf truncate,
// then a flatten, then a feature per part, spread three times):
//   - multi-part geometries split into single parts (Terra Draw holds only
//     points, lines and polygons); a GeometryCollection into its members;
//     a feature without a geometry, or of an unknown type, is skipped;
//   - coordinates cut to 2D and rounded to 6 decimals (about 0.1 m);
//   - a fresh id each (an id from the file could collide with one drawn);
//   - the file's own `layerId` property dropped, the target layer's set,
//     and the Terra Draw `mode` set from the geometry. A file's layerId is a
//     uuid of the session that exported it: kept, re-imported features were
//     tagged with a layer that no longer exists, rendered, and counted by
//     nothing (a 1,470-feature file imported as "0 features").
// The bounding box of what was kept comes out of the same pass (the camera
// fit after an import).
import type { Feature, FeatureCollection, Geometry } from "geojson"

/** A feature as Terra Draw stores it (see GeoJSONFeature in TerraDrawSystem). */
export interface DrawFeature {
  type: "Feature"
  id: string
  geometry: { type: "Point" | "LineString" | "Polygon"; coordinates: unknown }
  properties: Record<string, unknown> & { layerId: string; mode: string }
}

export type Bbox = [number, number, number, number]

const MODE: Record<string, string> = { Point: "point", LineString: "linestring", Polygon: "polygon" }
const FACTOR = 1e6
const round = (v: number) => Math.round(v * FACTOR) / FACTOR

/** Normalizes `input` for the layer `layerId`; `newId` gives each kept
 *  feature its id. Throws when `input` is not a Feature or FeatureCollection. */
export function normalizeDrawingFeatures(input: Feature | FeatureCollection | null | undefined, layerId: string, newId: () => string): { features: DrawFeature[]; bbox: Bbox | null } {
  if (!input || (input.type !== "FeatureCollection" && input.type !== "Feature")) {
    throw new Error("doesn't look like GeoJSON (expected a Feature or FeatureCollection)")
  }
  const raw = input.type === "FeatureCollection" ? input.features : [input]
  const out: DrawFeature[] = []
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const pos = (c: number[]): number[] => {
    const x = round(c[0]), y = round(c[1])
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    return [x, y]
  }
  const line = (cs: number[][]) => { const r = new Array(cs.length); for (let i = 0; i < cs.length; i++) r[i] = pos(cs[i]); return r }
  const rings = (rs: number[][][]) => rs.map(line)

  const emit = (props: Record<string, unknown>, type: "Point" | "LineString" | "Polygon", coordinates: unknown) => {
    out.push({ type: "Feature", id: newId(), geometry: { type, coordinates }, properties: { ...props, layerId, mode: MODE[type] } })
  }
  const visit = (g: Geometry | null | undefined, props: Record<string, unknown>) => {
    if (!g) return
    switch (g.type) {
      case "Point": emit(props, "Point", pos(g.coordinates)); break
      case "LineString": emit(props, "LineString", line(g.coordinates)); break
      case "Polygon": emit(props, "Polygon", rings(g.coordinates)); break
      case "MultiPoint": for (const c of g.coordinates) emit(props, "Point", pos(c)); break
      case "MultiLineString": for (const c of g.coordinates) emit(props, "LineString", line(c)); break
      case "MultiPolygon": for (const c of g.coordinates) emit(props, "Polygon", rings(c)); break
      case "GeometryCollection": for (const m of g.geometries) visit(m, props); break
      default: break // an unknown type: skipped
    }
  }
  for (const f of raw) {
    if (!f?.geometry) continue
    // The file's own layerId names a layer of the session that exported it.
    const { layerId: _fileLayerId, ...props } = (f.properties ?? {}) as Record<string, unknown>
    visit(f.geometry, props)
  }
  return { features: out, bbox: out.length && Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null }
}

/** `items` cut into runs of `size`, in order. */
export function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** The bounding box of features already normalized (a stored layer). */
export function featuresBbox(features: readonly { geometry?: { coordinates?: unknown } | null }[]): Bbox | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const walk = (c: unknown) => {
    if (!Array.isArray(c)) return
    if (typeof c[0] === "number") {
      const x = c[0] as number, y = c[1] as number
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      return
    }
    for (const m of c) walk(m)
  }
  for (const f of features) walk(f.geometry?.coordinates)
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null
}
