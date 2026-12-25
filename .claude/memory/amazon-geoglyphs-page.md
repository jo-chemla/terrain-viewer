---
name: amazon-geoglyphs-page
description: Amazon geoglyphs docs page (2026-12-07) - coordinate sources, split-link recipe, why no open DEM shows the ditches, GEM-15 zoom cap (rule changed 2026-12-08)
metadata:
  type: project
---

`docs/content/docs/features/amazon-geoglyphs.mdx`: 21 published Acre / southern Amazonas geoglyphs, each a 2x1 split link (hillshade A, Esri B): `splitStyle=side-by-side&gridLayout=2x1&vizSync=false&vizViews=showHillshade:A;showRasterBasemap:B&basemapSourceB=esri&hillshadeMethod=standard` (Standard gave the most contrast on flat ground; basic was blank). Thumbnails `docs/public/screenshots/amazon-geoglyphs/` (media release), headless renders per [[rem-headless-renders]] at 1600x800, 60 s wait, `sidebarCollapsed=true`.

**Coordinates** come from two open sources only: the Kalliola et al. 2024 earthwork list (Fairdata, CC BY, doi:10.23729/31c411bf-...; its "latitude longitude" columns are lon, lat; `pdftotext -raw`) and Ranzi & Pärssinen 2021 (photo captions, nearest second). UNESCO's tentative list (ref 5999, not 5763), Wikipedia and Wikidata have no per-site coordinates. Rondônia sites are in the list by working code only.

**Our own candidates (2026-12-25).** PA-1 (-1.9724, -55.6015), AC-1 (-9.8424, -67.2648) and PA-2 (-1.9734, -55.6031) are on the page with positions, app links (hillshade beside local relief, ±0.4 m) and pictures, marked unverified; the email drafts stay in the private folder, never in the repo.

**Result: terrain shows none of the 21.** Mapterhorn there is GLO-30 (30 m, a DSM: canopy dominates); GEM-15 DSM/DTM are flat in pasture with void patches, and ANADEM is smoother still. Only airborne lidar shows the ditches (Peripato et al. 2023), none streamable.

**GEM-15 zoom cap** (until 2026-12-08: maxzoom 13 + 2, the smallest across synced views, so it capped a whole split at 15). Since 2026-12-08 the rule is `lib/map-zoom-limits.ts`: 1 + the highest maxzoom among every view's terrain and every drawn raster basemap, built-ins unlimited (22), overlays never; GEM-15 alone with the basemap hidden caps at 14, and any shown built-in basemap or a finer view lifts it.
