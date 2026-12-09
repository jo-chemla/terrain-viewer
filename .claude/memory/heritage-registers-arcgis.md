---
name: heritage-registers-arcgis
description: National heritage registers read live from ArcGIS FeatureServers (format "arcgis", paged at 2,000), which inventories endpoints were rejected, the inventories default-list fix and the GPU mojibake
type: project
---

# Heritage registers (2026-12-09)

- `hwai-heritage-inventories` loaded fine (layer `sources`, 9.3 M points;
  companion `shapes`); it "did not show" because it was not in
  `VECTOR_LIBRARY_DEFAULT_IDS` (OSM and Wikidata were). Added; applyNewDefaults
  gives it once to saved lists.
- FRA GPU servitudes points in that archive: ~1/3 of names double-encoded
  UTF-8; `repairMojibake` in `propertyText` (cards only).
- `format: "arcgis"` on a geojson vector entry = an ArcGIS FeatureServer
  `query?...&f=geojson` read page by page (`resultOffset`, until
  `exceededTransferLimit` is false, max 16 pages): `lib/arcgis-features.ts`.
  ArcGIS Online caps every page at 2,000 whatever maxRecordCount says (NHLE
  says 22,000, serves 2,000). `maxAllowableOffset` cuts size (SM 14 MB → ~6).
  Entries need `bounds` (the extent code skips them). QGIS: f=json, GDAL's
  ESRIJSON driver pages itself (verified: 4,991 HAR records).
- Rejected: NHLE listed buildings (~400k), IE SMR (151k), NL Rijksmonumenten
  (PDOK OGC API, ~60k by 1,000), HES/Canmore/DK (raster MapServer/GWC png only),
  DataMapWales (403 to scripts), geopf TMS (no heritage vector layer).
  Next step for those: build PMTiles on the dataset release.

**Why:** the app has no bbox-driven vector transport; small registers fit a
few pages, large ones need tiles.
