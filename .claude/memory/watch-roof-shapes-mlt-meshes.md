---
name: watch-roof-shapes-mlt-meshes
description: Watch MapLibre GL JS PR 9213 (fill-extrusion roof shapes, style-spec #2014 merged) and MLT v2 meshes (tile-spec PR 2026, GL JS only on mactrem's fork); adopt roof-shape properties once 9213 lands
type: project
---

# Roof shapes and MLT meshes: adopt when they land (noted 2026-12-13)

- **Roof shapes on fill-extrusion.** maplibre-style-spec PR 2014 (roof
  properties of issue 2013) merged 2026-12-03; GL JS PR 9213 is the renderer,
  a draft on 2026-12-06. Once 9213 is released: map Overture's and OSM's
  `roof_shape` / `roof_direction` / `roof_height` / `roof_color` onto the new
  properties in the vector overlays' fill-extrusion layers
  (`lib/vector-sources.ts`, the `-3d` layer), and the inferred roofs of
  Landmarks (`tv_roof_shape`, `lib/landmarks-tiles.ts`) could use them without
  three.js. The CityJSON roof parts (3DBAG, Urbs; `lib/cityjson.ts`) are
  stepped extrusions today; a roof shape per building is a possible
  simplification, not a must (the parts are measured, the shape is a
  category).
- **MLT v2 meshes for LoD3 landmarks.** maplibre-tile-spec PR 2026 merged
  2026-11-19 (a `Mesh` geometry type, heights above ground so meshes sit on
  terrain); the GL JS `mesh` layer exists only as mactrem/maplibre-gl-js#1
  (open, needs a style-spec design proposal and a released @maplibre/mlt
  decoder first). Umbrella: maplibre/maplibre discussion 555, "likely early
  2027". The proof of concept draws LGV Hamburg's city model (dl-de/by-2-0).
  Nothing to do until GL JS ships it; the Landmarks glTF models stay.
- Both are listed under Watch on docs/content/docs/dev/upstream-requests.mdx,
  and the datasets they would serve on docs/content/docs/resources/building-datasets.mdx.

Related: [[building-shadows-tiles]], [[vector-overlays-round3]], [[maplibre-3d-overlays-idea]].
