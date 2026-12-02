---
name: river-rem-server-todo
description: TODO (decided 2026-12-02) — River REM in the tile service (POST a centerline or the settings) and in the QGIS Python backend
type: project
---

River REM runs only in the browser today (`appMode=rem`, `riverrem://`). Decided 2026-12-02 to implement it later in two places:

- **Tile service**: a POST endpoint taking either a river centerline file (GeoJSON/KML/GPX) or the app's REM settings as payload (river name / auto pick, `remInterp`, `remGrid`, `remBlend`, `remSmooth`…) so the service fetches the centerline itself (QLever, then Overpass) and serves REM tiles (Values in metres above the river, and Color).
- **QGIS Python backend**: centerline from a project line layer or OSM fetched in Python, trend grid ported to numpy (EDT default), cached per river.

Estimate given to the user: 4–5 days for the Python backend, 7–8 with the tile service.

**Why:** the user wants REM outside the browser (QGIS, Cesium/Blender through the tile service).
**How to apply:** when picking up REM work, start from this scope; share the trend code between the two (port once).
