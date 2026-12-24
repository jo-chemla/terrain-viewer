---
name: forest-screening
description: Screening a forest for earthworks (2026-12-24) - stats.json, metric LRM, VAT preset, Mérimée and cadastre overlays, scripts/screen-forest.mjs; what is wired, what is not, and the traps met
type: project
---

Built on 2026-12-24 on branch `feat/forest-screening`. Docs: `docs/content/docs/features/forest-screening.mdx`. Rule on positions: [[forest-earthworks-galleries]].

**Pieces**
- `/bbox/{w,s,e,n}/stats.json` in the tile service (`summarize`, `statsOf`, `boxRect` in `tile-server/direct.mjs`), MCP tool `box_statistics`. An answer with `validShare` under 1 is not cached.
- Metric LRM: `lrmMethod=gaussian`, `lrmScalesM`, `lrmScaleWeights` (`computeGaussianRelief` in `packages/dem-core/src/kernels/local-relief.ts`, pool kind `gaussianRelief`, `metricLocalReliefTile` in maplibre-dem-modes, `lrm://…?g=…&w=…`). Halo capped at 256 px; sigma = radius / 2. NOT wired into: contours on LRM, plane slicer, elevation picker, mound detector, QGIS plugin.
- VAT preset: `lib/viz-presets.ts`, menu in the Visualization Modes header. MapLibre has no per-layer blend modes, so it uses the overlay split (view B = openness alone, CSS `mix-blend-mode: overlay`), a black-to-clear ramp (`shade-black`) for the multiply, grey slope at 50%. `SPLIT_RATIO_OVERLAY_MIN = 0` lets the wipe reach the left edge. The split ratio lives in `splitRatioAtom`: a preset must set the atom, `setState` alone does not move the wipe. View B must be given view A's terrain (`sameTerrainOnB`).
- Overlays: `merimee-monuments-historiques` (compact GeoJSON on the `dataset-indexes` release, built by `scripts/build-merimee-vectors.mjs` from the Ministry's 100 MB CSV; the old Opendatasoft portal data.culture.gouv.fr is gone, the CSV is `https://ministere-culture.s3.sbg.io.cloud.ovh.net/POP/merimee.csv`), `ign-cadastre-parcelles` (Géoplateforme `PCI` vector tiles, layer `parcelle`). ZPPA: no open national file (checked data.gouv.fr 2026-12-24), not added.
- `scripts/screen-forest.mjs`: 1 km Lambert-93 sheets, canopy share and median slope from stats.json, filter, then five value GeoTIFFs per kept sheet and a three-panel picture (metric LRM, SVF, VAT computed in the script). Starts its own tile service on port 3477 with its own cache in the output folder. Resumable by `sheets/<id>.json`.
- `scripts/prototype-ring-detector.mjs`: a prototype only, tested on made-up ground.

**Traps**
- A script under `scripts/` that a lib test imports is bundled by `scripts/test-lib.mjs` into one file, so `import.meta.url === argv[1]` is true there and `main()` runs inside the test. Guard on the script's own file name too.
- `tsc` type-checks the `.mjs` a test imports: destructured parameters need a JSDoc type or optional members are "missing".
- Many docs files are CRLF: a Python patch must read and write with `newline=''` and convert its search strings.
- The state key of a view's terrain is `sourceA`, its URL key `terrainSourceA` (`lib/url-keys.ts`).
- IGN's WMS: one request at a time. The first kept sheet of a run takes about 90 s, the next ones 30 to 60 s as neighbour tiles are already read.
