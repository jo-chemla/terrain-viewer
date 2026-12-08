// Roof shapes in 3D for a vector overlay in Color by roof shape: the
// buildings that state a roof shape get the gabled, hipped, dome … roof the
// Landmarks draw (maplibre-landmarks' RoofsLayer, components/LayersAndSources/
// LandmarksLayers.tsx), built on the overlay's own fill-extrusion walls. The
// walls keep the overlay's colors (roof shape green, height only yellow,
// neither red); the roofs take their tagged color or material, else the
// library's roof beige. Only stated shapes get a roof, none is guessed (the
// Landmarks' "inferred" style does that, on its own buildings).
//
//   node scripts/test-lib.mjs lib/vector-roofs-3d.test.ts
import type { VectorSourceEntry } from "./source-schema"
import type { VectorOverlayStyle } from "./vector-sources"

/** Whether an overlay draws roof shapes: 3D, Color by roof shape, a tiled
 *  source with a roof shape and a height field (its walls are extruded). */
export function overlayDrawsRoofs(entry: VectorSourceEntry, style: Pick<VectorOverlayStyle, "mode" | "colorBy">): boolean {
  return style.mode === "3d" && style.colorBy === "roof" && !!entry.roofShapeField && !!entry.heightField
    && entry.polygonFill !== false && (entry.type === "pmtiles" || entry.type === "mvt" || entry.type === "tilejson")
}

/** The library's field names (Overture's by default) mapped to the source's own. */
export function roofFieldsOf(entry: VectorSourceEntry): Record<string, string> {
  const out: Record<string, string> = {}
  if (entry.roofShapeField) out.roof_shape = entry.roofShapeField
  if (entry.heightField) out.height = entry.heightField
  if (entry.minHeightField) out.min_height = entry.minHeightField
  if (entry.floorsField) out.num_floors = entry.floorsField
  if (entry.hasPartsField) out.has_parts = entry.hasPartsField
  return out
}

/** The overlay's extrusion layer ids (vectorLayerSpecs names them `<prefix>-<source layer>-3d`). */
export function overlayExtrusionIds(layers: readonly { id: string; type: string }[]): string[] {
  return layers.filter((l) => l.type === "fill-extrusion").map((l) => l.id)
}
