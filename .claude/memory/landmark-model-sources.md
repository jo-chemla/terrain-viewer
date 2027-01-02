---
name: landmark-model-sources
description: Landmark models merged from Open Landmarks, Barrelman, OpenCities, Codriver and EveryLandmark (lib/landmark-sources.ts, 2026-12-16, OpenCities 2026-12-26, EveryLandmark 2026-12-31) - how the merge, the outlines and the credit work, how to rebuild the index and the OpenCities pack, how EveryLandmark's unplaced models are placed and turned, and the catalogs not used yet (ImmersiveMap, LoD3 cities)
type: project
---

# Landmark model sources (researched and merged 2026-12-16)

Public write-up: docs/content/docs/features/landmarks.mdx, "Where the models come from" and "Landmark model sources".

**In the app:** one `LandmarksLayer` with `catalogueUrl` and `fetch` from `lib/landmark-sources.ts`, which answers a made-up
host (`landmarks.terrain-viewer.invalid`) with merged z12 cells. URL field `landmarksSources` (`open,barrelman,codriver`, all by default).
4,654 models, 4,297 drawn on 2026-12-29 (open 84, barrelman 3,707 of 3,724, opencities 95, codriver 411).

- **Channel:** Open Landmarks' `latest` is 24 approved models, `preview` all 88. The library defaults to `latest`: before this
  merge the app drew 24 while its docs said 88. We ask for `preview`.
- **Outlines decide everything:** the library hides buildings whose center or 40 % of area is inside `replacementFootprint`, shrunk
  1.5 m. `null` means the whole `bounds` rectangle, so "hides nothing" is a point. `basemapReplacement` ids are Protomaps'
  ids: dropped, our walls are Overture's.
- **Index rebuilt 2026-12-29:** Barrelman 3,724 models (3,114 on 12-16, 3,598 on 12-27: about 300 a week), 3,483 outlines. 558 KB
  (331 gzipped) where the old format gave 631: the builder leaves out the holes under 5,000 m2 (1,128; the app filled them anyway, and it
  ends with the very same 128 holes as before, checked) and writes Codriver's list as rows (`fields`, `folders`; `codriverModels` in
  lib/landmark-sources.ts makes them models again), 51 KB less. No outer ring moved (0 of 3,483 against a build with the holes kept).
  Not done: coarser steps or tolerance (0.55 m steps and 1.5 m already; more would move outlines over 0.5 m), and the first point of
  each ring written from the last (10 KB, a second encoding beside OpenCities' list). The 600 KB stop became a warning: what stops the
  build now is bytes per model (127; limit 140), since a catalog that grows is not a fault and a stale index is worse (a model without an
  outline hides the middle of its rectangle).
- **Count what is drawn:** a throw-away test in lib/ that gives landmarksFetch a `fetch` answering Barrelman from
  .cache/landmark-index/barrelman (assets.json cut in z12 cells with `cellOf`) and OpenCities from public/landmarks, then reads every
  occupied cell of the merged catalogue.
- **Index:** `node scripts/build-landmark-index.mjs` (`--refresh` asks the servers again) writes
  `lib/landmark-index.json`: Barrelman's outlines (its repo's `web/replacement-footprints.json`, not on its site) and Codriver's
  list (`/asset-catalog.json`, 8 MB) with outlines drawn from each far GLB seen from above. Checked on Overture's z14 tiles:
  Barrelman leaves a visible piece in 11 of 363 sampled models, Codriver in 80 of 650. Holes of a drawn outline are filled under 5,000 m2
  (Overture's Colosseum parts are rings, never inside an outline with a hole).
- **Order:** Open Landmarks, Barrelman, Codriver (six places compared side by side). Exception: a model of a whole place replaces one under a quarter of it.
  To eyeball duplicates, print pairs under 60 m that are both kept: none on 2026-12-16.
- **`maxHeightM` is capped at 330:** the library pads the view by it, and the Burj Khalifa's 828 m loaded 43 detailed models over the Opéra (12 MB).
- **Credit:** the library links every model to Open Landmarks' licence page. Its text is silenced through a private field
  (`layer.landmarks.getAttribution`) and ours goes through `setStatedCredit`. After a library update, check the map line shows one landmarks credit.
- **`fadeMs: 0`, do not bring the fades back** (2026-12-17). Reported as "Notre-Dame from Open Landmarks, then Codriver over it, then Open Landmarks only".
  Never two catalogs: the library's level-of-detail swap at zoom 17 keeps the coarse model opaque until the fine one has
  faded in over it, and both of Notre-Dame's versions look different enough to pass for two catalogs. The merge is the same tile by tile as
  on the whole world at once (3,603 drawn of 3,878, no double, also with any two catalogs).
- **`hideWallsAtOnce`** (LandmarksLayers.tsx, private `replacement.schedule`): the library hides the walls from a 100 ms timer every
  arriving tile restarts, so walls stood inside the models 1.1 to 1.5 s while a city loaded. Now none.
- **Slow or down catalog:** `landmarksFetch` waits 4 s after the first answer, then draws without it. An answer, failures included, is kept for
  the life of the layer, so nothing is replaced later. The price: the second choice stays until a reload or a toggle.
- **Speed:** Barrelman is on GitHub Pages (`max-age=600`): files whose address holds a hash are fetched with `force-cache`. `warmLandmarks` asks for the
  lists while three.js loads. `shareInside` remembers its samples (the merge took 470 ms of central Paris, 118 after).
- `maxResident` is 48 (library: 8): same frame rate over Midtown with 0, 8, 24 and 48 models.

**OpenCities (fourth catalog, 2026-12-26):** github.com/william-wei-zhu/opencities, 167 hand-made models in 19 places, in a format of its own
(light shape in `models/<id>.json`, detailed `near/<id>.bin` read by its `engine/near.ts`). URL value `opencities`.

- **Converted, not read live:** `node scripts/build-landmarks-opencities.mjs [--repo <clone>]` (needs `meshoptimizer`, a dev dependency) writes
  `public/landmarks/opencities.json` (58 KB) and `opencities.bin` (29 MB: every model as a gzipped, meshopt-packed GLB, one after the other).
  Neither is tracked: `pnpm datasets:push public/landmarks/opencities.json public/landmarks/opencities.bin`, then commit the lock. Without
  them the catalog is empty (a 404, or the page itself as on Vite's dev server), not an error.
- **A model is a slice of the pack:** the list gives offset and length, `landmarksFetch` answers `…invalid/opencities/<hash>/<at>-<length>.glb`
  with a Range request and gunzips it. The pack's hash is in the address (`?v=`), so an old cached slice is never read from a new pack. A server
  that ignores Range sends the whole 29 MB once (kept in memory).
- **Positions must stay 32-bit floats:** the library's Grounding writes the footing's corners back (`setXYZ`) to follow the terrain, which a
  quantized integer attribute would truncate. Meshopt's exponential filter keeps floats and packs them like integers. Colors on 8 bits, linear:
  16 bits doubled the pack (60 MB without meshopt, 40 with 16-bit colors, 29 now).
- **Outlines:** the OSM buildings named by `building` and `replaces`, one Overpass question kept in `.cache/landmarks-opencities/overpass.json`
  (365 elements; `--refresh` asks again); a wing (`partly`), a bridge (`road`) or a node gets the model's own outline, as Codriver.
- **Licences:** places ODbL 1.0; models MIT 86, ODbL 57, CC BY 4.0 24 (the script lists any other value and leaves it out). The credit of a
  model is the entry of its place's `sources` that its `source` starts with, else its author.
- **Rank: third**, after Barrelman, before Codriver (five places side by side; see the comment on `LANDMARK_SOURCES`). 95 of 167 drawn with all four.
- **A "lit" surface is not emissive:** with an emissive factor OpenCities' Tokyo Tower came out pale pink by day.
- **The dark red boxes under Tokyo Tower (fixed 2026-12-27)** were Overture buildings, not a model: OpenStreetMap maps each face of the
  four legs as a `building=roof` way (w12453187xx, red, 40 m, skillion roof of 33 m), thin slivers that Overture carries as buildings.
  Barrelman's outline is the union of the buildings replaced, so (1) it has holes, and the slivers in a hole are never hidden (the library's
  point-in-polygon honours holes), and (2) the library shrinks every outline 1.5 m toward its middle, which leaves the slivers along the
  outer edge with their center 0.1 to 0.5 m outside. `assetOf` now passes Barrelman's index outlines through `withoutSmallHoles` (under
  5,000 m2, 803 of the 923 holes in the index) and `withMarginBack` (the library's shrink backwards); Open Landmarks' own outlines get
  the holes filled only. To look for the same defect elsewhere: in the page, `layer.implementation.landmarks.replacement.regions` are the
  outlines in use, and a building left standing is a `landmarks-overture` feature inside one whose feature-state `landmarks:fade` is not 1.
  How many pieces show changes from one load to the next (tiles arrive in another order): judge by the claims, not by one picture.
- **OpenCities' outlines get the margin back too** (`openCitiesCatalog`, all of them: the 16 drawn from a model get it twice, the json does
  not say which are which). Checked 2026-12-27 in headed Chrome, every one of the 167 models visited (`replacement.regions` against the
  unhidden `landmarks-overture` features), OpenCities alone and all four catalogs: no building left inside an outline, but one roof of
  121 m2 under Barrelman's Tokyo Metropolitan Government Building. Looked into 2026-12-29: not a fault. It stands (no height, so
  nothing shows) in the Citizens' Plaza, a hole of 11,093 m2 in the outline that is kept as a large yard, 7.5 m from its edge, and
  Barrelman does not name it as replaced. Left along the edges with OpenCities alone before
  the margin: 335 thin parts (138 buttresses of the Palace of Westminster, 62 at the Abbey).
- **Still open, OpenCities alone:** 12 leg faces of Tokyo Tower stand beside its model. Its `replaces` names the hall, the shafts and the
  four pads, not the ways w1245318715 to 743. Ways out: report it upstream, or add in the builder the model's own outline seen from above
  to the OpenStreetMap one (needs the clone at commit e93776c5 and a new opencities.json; the pack would not change).
- **Desktop: the full build carries the pack, the light one reads the website** (2026-12-29; before, both read the website).
  gen-config.mjs keeps `landmarks/` when `--docs=bundled`, and the main process serves the two files on 127.0.0.1 with Range
  (`serveLandmarks`, Bun.serve); the page asks for the address (`openCitiesLocal`, host-message `landmarks-local`) and falls back to
  the website. Details and measures: [[desktop-electrobun-gotchas]] and desktop/README.md. Measured on the light Windows build on
  2026-12-27: 65.9 MB with the pack, 36.9 MB without; `views://` answered a Range with 200 and the whole 28.9 MB in 3.6 s; from
  `views://app` the website answers 206 with CORS `*`.
- **Checked in headed Chrome 2026-12-29** after the rebuild (all four catalogs): Tokyo Tower (41 buildings hidden, none left),
  Westminster (Palace 254, Abbey 248, Elizabeth Tower 23), Christiansborg in Copenhagen (new since the old index, 80 hidden, none left,
  its riding ground open), Warsaw by eye for the first time (Palace of Culture, Royal Castle, the cathedral: nothing standing through).
  Left: one part beside Shakespeare's Globe whose center is 1 m inside the outline's edge (the same outline before and after).

**Not in the app:**

- **Next: ImmersiveMap** (immersivemap.dev/api/models, 1,000 per page with `next`, CORS `*`): 1,926, of which 1,754
  around Moscow. Same axes. The library's `fetch` and `catalogueUrl` options are enough: a 20-line shim served the
  list as `catalogue.json` and `cell/{x}/{y}` (z12), tested on Saint Isaac's and Jakarta. No footprint and no bounds,
  only OSM ids: without outlines the OSM building parts poke through the model. Since 2026-12-16 the maintainer's
  new models are all rights reserved, files by a paid API: read `license` per model.
- Offlined Landmarks 3D (173, CC BY): the loader ignores `heading`, so models must be turned first. 3DMR (138): its API
  gives no scale or rotation.
- LoD3 cities: PLATEAU (45 LoD3 tilesets in 18 municipalities, b3dm, CORS `*`) waits for a 3D Tiles renderer;
  Ingolstadt (50 buildings, CityGML, CC BY-SA) is the easy conversion test.
- Roof shapes: the library builds 19, Overture's enum has 14 values, without `cone`.

**Why:** the user asked to merge all open landmark sources, then keep a choice per source.
**How to apply:** rebuild the index when Barrelman has grown or Codriver has new models, and recount before quoting numbers. Never fetch an ImmersiveMap
model without reading its licence. Related: [[watch-roof-shapes-mlt-meshes]], [[maplibre-3d-overlays-idea]].

- **What is fetched** (2026-12-17): the library takes the 48 nearest inside the view's lng/lat rectangle padded by up to 5 km,
  so half to two thirds stood off screen. `lib/landmark-view.ts` picks by the camera's pyramid (15 % margin), and keeps far
  models light. It wraps the private `residency.setWanted`; if a release renames it, the library's own choice is back.

## EveryLandmark (added 2026-12-31, fifth and last in rank; release v1.3.0 on 2027-01-01)

github.com/AlbertAZ1992/every-landmark (Albert Zhang, the author of EveryCityMap), release v1.3.0, commit e2fad8af: packages
`models/<id>/{far,near}.glb` + manifest (bytes, sha256) + rights + LICENSE (MIT each). "Unplaced studies": no position, no heading.
Catalog 86, 79 cleared, 70 placed (55 high, 15 medium), 9 left out, 25 drawn when all five are on. Public write-up: landmarks.mdx,
"EveryCityMap's landmarks" (placement table, left-out list, what the author answered).

- **The list is the catalog file** `https://everylandmark.7mlstudio.com/catalog.json` (their docs/development.md, "Read the catalog"),
  read LIVE at each build, never from the cache. Filter = the maintainer's, word for word (`scripts/landmark-catalog.mjs`, tested by
  lib/landmark-catalog.test.ts): `rights.access === "download" && rights.expires > today && download`. "preview" entries have no
  `download`: never use (7 on 2027-01-01, the CN Tower among them).
- **Pin:** `PIN` (tag + commit) in the build script. Every kept entry's ZIP must be of that tag, or the build throws: a later release is
  taken by moving PIN, rebuilding, and LOOKING at the new models. Files are checked against the catalog's hashes and the manifest's.
- **Expiry is decided at run time** (`everyLandmarkCleared`, `expires > today` UTC, in `everyLandmarkCatalog`): each row carries
  `revision` and `expires`; a model stops being drawn the day its review lapses with no rebuild (the site stays deployed for months),
  and comes back only with a rebuild from a catalog with a later date. Earliest: 2027-12-30. The build warns 60 days ahead.
- **What the author answered** (issue 57, 2027-01-01): the 900 models of everycitymap.com are private, all rights reserved, coming into
  EveryLandmark gradually with no schedule: do not use them. No positions or headings from OSM (ODbL) in his MIT packages: our fits stay
  here. Self-hosting is allowed if each package's LICENSE, REUSE.txt and credit are kept.
- **jsDelivr is not reliable for this release:** the repository is over its 50 MB limit, and first reads of a file answer 403 ("Package
  size exceeded the configured limit of 50 MB"), then 200 later (all 158 files read in the end on 2027-01-01). The build reads two files
  at a time and both the build and the app fall back to `raw.githubusercontent.com/<repo>/<commit>/…` (CORS `*`; the hash check makes
  either copy the same file). If jsDelivr starts refusing for good, self-host (allowed, see above).
- **Ensembles mapped in pieces:** `element` in PLACED may be a list (the Gate of Supreme Harmony and its side gates, the terrace of the
  three halls): fitted to the pieces together, written "way/<first>+<n more>" in `placedBy`.
- **A bridge: check the towers, not the deck.** The Golden Gate was 45 m off along its deck with a fit of 0.59; it is now anchored on the
  middle of the two towers OSM maps. Brooklyn Bridge was not checked that way.
- **A model smaller than its outline fits equally anywhere inside it** and a poor fit can be 17 degrees off (Old Point Loma): on a fit
  under 0.6, compare the heading with the outline's own edges.
- **Looking at them:** real Chrome through playwright-core of slides/node_modules (`channel: "chrome"`, `headless: false`), URL with
  `landmarksSources=everylandmark&showRasterBasemap=true&basemapSource=esri&showHillshade=false`, top view and a 60 degree view, about a
  minute a model on the dev server. In a top view a tall model leans away from the screen's middle (the sidebar shifts the map's
  center): not a placement error. Count of drawn models: in the page, `import("/lib/landmark-sources.ts")` then `landmarksFetch` of all
  five and the merged cells of each model.
- **Hosting:** read from jsDelivr at the pinned commit, then GitHub raw (see above) (`cdn.jsdelivr.net/gh/AlbertAZ1992/every-landmark@<commit>/models/<id>/<lod>.glb`):
  CORS `*`, `model/gltf-binary`, immutable. Release assets on github.com have no CORS header (unusable in a browser); raw.githubusercontent
  has CORS but a 5 minute cache. Nothing is rehosted, nothing to upload. The app re-checks the SHA-256 of each file (`crypto.subtle`) and
  answers 502 on a mismatch. Desktop: not bundled, read online like Barrelman and Codriver.
- **The library has no heading:** maplibre-landmarks 0.6.1 places a model at an anchor only. `lib/glb-turn.ts` rotates POSITION and NORMAL
  in the GLB bytes at fetch time (their files: one node, no transform, float32, no texture; it throws on anything else). Heading =
  degrees clockwise from north; the model's +Z (its stated front, "south") ends up facing `heading + 180`.
- **Placement** (`node scripts/build-landmarks-everylandmark.mjs [--verbose] [--only id] [--refresh]`, maths in scripts/landmark-placement.mjs,
  cache in .cache/landmarks-everylandmark/): Wikidata P625 by ONE SPARQL query (wbsearchentities gets HTTP 429 after a few calls), ONE
  Overpass query with `out geom;` (`out tags geom;` drops relation members), then the model's plan laid over the OSM outline at every
  degree and refined to 0.25 deg; fit = IoU. High >= 0.6, medium >= 0.4, else left out. Skip OSM candidates over 12x the model's area
  (city-wide site relations made the build run for ten minutes).
- **The fit cannot tell a front from a back.** Its `PLACED` table holds what was decided by looking: `front` (compass direction the
  model's +Z must face, with the feature that says so), `accept` (by eye, stays medium), `element` / `wikidata` (forced), `leaveOut`
  (with the reason shown in the docs). Four fronts came out wrong from the fit alone (Angkor Wat, Castillo de San Marcos, Lincoln
  Memorial, White Tower) and the Brandenburg quadriga faced west: after a new release, rebuild and LOOK at every
  new model over imagery before committing the index. `--review` also writes the would-be-left-out models: never commit that index.
- **Index:** `everylandmark` part of lib/landmark-index.json (rows per `fields`; 592 KB, 133 bytes a model with it).
  scripts/build-landmark-index.mjs keeps that part when it rebuilds the rest (shared writer: scripts/landmark-index-file.mjs).
- **Credit:** `LandmarkSource.credit` ("EveryLandmark contributors", MIT, links) + the package's author when it names one (hpppxl on 33 of 70).

## Pale slabs under a model: hidden walls are also filtered out (2027-01-02)

Reported under the Bayon, Longhua Pagoda and Hohenzollern Castle (EveryLandmark alone, Esri, 3D). Not a matching fault: every
building there was claimed (`landmarks:fade` 1). Code: lib/landmark-hidden-walls.ts (tested), `removeHiddenWalls` in LandmarksLayers.tsx.

- **Cause:** the library hides a building by scaling `fill-extrusion-height` and `-base` to 0 with a feature state. MapLibre still
  draws an extrusion of no height: with terrain its top is at the terrain's height under the building's center (one height per
  building), walls 10 m down. On a mound, a hilltop, or where the DEM holds the monument's own bump, that flat top stands above
  the ground at the building's edges: 7.6 m at the Bayon (one OSM relation of 7,200 m2), 8.2 m at Hohenzollern, 37 m at the Potala and
  Mont-Saint-Michel. On flat ground it lies in the ground, which is why Paris and Manhattan never showed it.
- **Fix:** the buildings whose applied fade is 1 are left out of `landmarks-walls` and `landmarks-wall-parts` by a filter on
  `["to-string", ["id"]]` (Overture's ids are 64-bit, over what `match` takes as numbers), 150 ms after the library's `apply`
  (private `replacement.apply` and `.applied`, checked: without them, flattening only, as before). The feature state stays: it acts
  at once, the filter after the tiles are laid out again. The poster gets it through `live.getStyle()`.
- **Dead ends:** a transparent `fill-extrusion-color` still writes depth, so the model behind the invisible slab would be cut;
  height and base are clamped at 0 in the shader, a building cannot be sunk under its center's height; a filter cannot read feature state.
- **Counts** (real Chrome, each catalog alone, 70 EveryLandmark + 5 of each other catalog): before, 87 of 89 models drew flattened
  buildings (3,037), 46 with one standing 1 m or more out of the ground (412 buildings); after, 0 of 90, no unhidden building left out,
  filters stable. Midtown, 48 models, 1,853 hidden: 8 filter changes while loading, the same long tasks with and without (1.8 s).
- **How to measure again:** in the page, a wall feature with `landmarks:fade` 1 that still passes `map.getFilter(layer)`; its rise is
  `queryTerrainElevation` at its center minus the lowest of its corners.
- **Not this defect:** the white blocks west of Hohenzollern are buildings outside the outline (one is Microsoft's, 36 m2, 20 m
  high, no OSM building there): neighbors, left standing.
- **Overture's tile host answered 410 on 2027-01-02** (`tiles.overturemaps.org/<release>/*.pmtiles`, both releases, while the
  STAC catalog still named them): no building was drawn at all. The same files were on
  `overturemaps-extras-us-west-2.s3.amazonaws.com/tiles/<release>/`, which the check read through a Playwright route. Not fixed in the app.
