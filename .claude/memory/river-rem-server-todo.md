---
name: river-rem-server-todo
description: DONE 2026-12-02 — River REM in the tile service (modes=rem, zoom-10 regions, river picked per zoom-8 cell since 12-03) and the QGIS Python backend (live/rem.py); the original plan below
type: project
---

**Done 2026-12-02** (branch feat/river-rem-tile-service-qgis): GET tiles, not a POST. A tile belongs to its zoom-10 ancestor region (tile itself at z8-9, nothing below); rivers asked for the region grown 25 %; trend cached per region (`tile-server/rem.mjs`, the app's steps bundled via `lib/river-rem-pipeline.ts`; QGIS `live/rem.py`, numpy port, scipy EDT or numpy jump flood). remRiver main/longest read as `all` until 2026-12-03; since then (branch feat/rem-shared-river-loading-hillshade) the river is picked once per zoom-8 river cell (tile-server: `remCellLines`, in the server's thread for every worker via direct-pool `remCell` messages; QGIS: `rem.cell_lines`, `CELLS`), clipped per region and grown to the river's nearest point when the region misses it; default `main` as the app. fillNameGaps ported to Python (`fill_name_gaps`). A drawn line still goes as `remLine`. Not done: a centerline file upload (POST).

Original plan: River REM ran only in the browser (`appMode=rem`, `riverrem://`). Decided 2026-12-02 to implement it later in two places:

- **Tile service**: a POST endpoint taking either a river centerline file (GeoJSON/KML/GPX) or the app's REM settings as payload (river name / auto pick, `remInterp`, `remGrid`, `remBlend`, `remSmooth`…) so the service fetches the centerline itself (QLever, then Overpass) and serves REM tiles (Values in metres above the river, and Color).
- **QGIS Python backend**: centerline from a project line layer or OSM fetched in Python, trend grid ported to numpy (EDT default), cached per river.

Estimate given to the user: 4–5 days for the Python backend, 7–8 with the tile service.

**Why:** the user wants REM outside the browser (QGIS, Cesium/Blender through the tile service).
**How to apply:** when picking up REM work, start from this scope; share the trend code between the two (port once).
