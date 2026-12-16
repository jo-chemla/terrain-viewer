---
name: landmark-model-sources
description: Open landmark model catalogs beyond Open Landmarks (2026-12-16) - Barrelman's Landmarks (3,114, CC0, same format, works with baseUrl alone), Codriver, ImmersiveMap (shim works, licence of new models closed), LoD3 cities, what is missing (footprints)
type: project
---

# Landmark model sources (researched 2026-12-16)

Public write-up with the tables: docs/content/docs/features/landmarks.mdx, "Landmark model sources". Nothing is wired
in the app yet: `LandmarksLayer` (components/LayersAndSources/LandmarksLayers.tsx) reads Open Landmarks only (88).

- **First choice: landmarks.barrelman.dev** (github alexwohlbruck/landmarks, CC0, CORS `*`, GitHub Pages). 3,114
  models in the Open Landmarks release format. `new LandmarksLayer({ baseUrl: "https://landmarks.barrelman.dev" })`
  draws them with no other change (tested in Chrome: Versailles, Midtown). No `replacementFootprint` in its entries: the
  library falls back to the `bounds` rectangle and hides neighbors. Outlines are in the repo's
  `web/replacement-footprints.json` (ODbL), not on the site. Its `attribution` is OSM only: add the project's name.
  12 of the 88 Open Landmarks models have a counterpart within 60 m: dedupe by distance.
- **Second: Codriver** (github codriver-io/codriver-3d-assets, models CC BY 4.0, CORS `*`): 675 in 217 cities, same axes,
  near and far glTF, one manifest per model (`origin`). Needs an index built by a script.
- **Third: ImmersiveMap** (immersivemap.dev/api/models, 1,000 per page with `next`, CORS `*`): 1,926, of which 1,754
  around Moscow. Same axes. The library's `fetch` and `catalogueUrl` options are enough: a 20-line shim served the
  list as `catalogue.json` and `cell/{x}/{y}` (z12), tested on Saint Isaac's and Jakarta. No footprint and no bounds,
  only OSM ids: without outlines the OSM building parts poke through the model. Since 2026-12-16 the maintainer's
  new models are all rights reserved, files by a paid API: read `license` per model.
- Two catalogs at once: two `LandmarksLayer`s would both wrap the paint of the same walls. Not tested.
  One layer with a `fetch` that merges the z12 cells is the safer idea. `maxResident` is 8 by default.
- Offlined Landmarks 3D (173, CC BY): the loader ignores `heading`, so models must be turned first. 3DMR (138): its API
  gives no scale or rotation.
- LoD3 cities: PLATEAU (45 LoD3 tilesets in 18 municipalities, b3dm, CORS `*`) waits for a 3D Tiles renderer;
  Ingolstadt (50 buildings, CityGML, CC BY-SA) is the easy conversion test.
- Roof shapes: the library builds 19, Overture's enum has 14 values, without `cone`.

**Why:** the user asked which other model sources the app could read, ImmersiveMap first.
**How to apply:** when asked to add models, start with Barrelman's and its footprints; recount before quoting numbers,
these catalogs change daily. Related: [[watch-roof-shapes-mlt-meshes]], [[maplibre-3d-overlays-idea]].
