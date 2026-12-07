---
name: amazon-geoglyphs-page
description: Amazon geoglyphs docs page (2026-12-07) - coordinate sources, split-link recipe, why no open DEM shows the ditches, GEM-15 zoom cap at 15
metadata:
  type: project
---

`docs/content/docs/features/amazon-geoglyphs.mdx`: 21 published Acre / southern Amazonas geoglyphs, each a 2x1 split link (hillshade A, Esri B): `splitStyle=side-by-side&gridLayout=2x1&vizSync=false&vizViews=showHillshade:A;showRasterBasemap:B&basemapSourceB=esri&hillshadeMethod=standard` (Standard gave the most contrast on flat ground; basic was blank). Thumbnails `docs/public/screenshots/amazon-geoglyphs/` (media release), headless renders per [[rem-headless-renders]] at 1600x800, 60 s wait, `sidebarCollapsed=true`.

**Coordinates** come from two open sources only: the Kalliola et al. 2024 earthwork list (Fairdata, CC BY, doi:10.23729/31c411bf-...; its "latitude longitude" columns are lon, lat; `pdftotext -raw`) and Ranzi & Pärssinen 2021 (photo captions, nearest second). UNESCO's tentative list (ref 5999, not 5763), Wikipedia and Wikidata have no per-site coordinates. Rondônia sites are in the list by working code only.

**Result: terrain shows none of them.** Mapterhorn there is GLO-30 (30 m, a DSM: canopy dominates); GEM-15 DSM/DTM are flat in pasture with void patches, and ANADEM is smoother still. Only airborne lidar shows the ditches (Peripato et al. 2023), none streamable.

**GEM-15 caps the camera at zoom 15** (maxzoom 13 + OVERZOOM_LEVELS 2, the smallest across synced views, `viewZoomCaps` in TerrainViewer.tsx): a link asking z16 on GEM-15 opens at 15, and with it in any view of a split the whole split is capped.
