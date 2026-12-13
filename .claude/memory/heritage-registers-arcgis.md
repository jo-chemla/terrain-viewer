---
name: heritage-registers-arcgis
description: ArcGIS heritage registers added 2026-12-09 and discarded by the user 2026-12-10; UNESCO (sites, components) and the HW.ai condition layer restored 2026-12-13; endpoints kept in lib/fixtures; format "arcgis" reader kept; rejected inventories; GPU mojibake
type: project
---

# Heritage registers (2026-12-09, discarded 2026-12-10, three back 2026-12-13)

**2026-12-10: the user discarded them.** Removed with the eight ArcGIS
registers: `hwai-heritage-osm-condition`, `unesco-world-heritage`,
`unesco-world-heritage-components`, `amazon-sites-walker2023`.

**2026-12-13: the user restored three** (QGIS plugin 0.12.25):
`unesco-world-heritage` (1,271 sites), `unesco-world-heritage-components`
(5,612 components) and `hwai-heritage-osm-condition` (OSM destroyed features
in red), back in `lib/custom-sources.json` at their old places (after
Wikidata, after the inventories), Library only as before (not in
`VECTOR_LIBRARY_DEFAULT_IDS`), docs rows and sections back. Heritage in the
Library is now HW.ai OSM, Wikidata, condition, inventories, UNESCO list,
UNESCO components (plus the Known mounds filters).

Still removed: the eight ArcGIS registers and `amazon-sites-walker2023`.
Their full entries (urls, bounds, categories, popups) are in
`lib/fixtures/retired-heritage-sources.json`, used by the tests
(`retiredHeritageSource(id)`) and the QGIS panel checks; re-adding one is
moving its entry back into `lib/custom-sources.json` (and out of the
fixture). Their files stay on the dataset release and the build scripts
stay. `lib/arcgis-features.ts` kept (43 lines, tested, no user). Do not
re-add a heritage overlay unasked.

Endpoints (FeatureServer `query?...&f=geojson`, CORS open, no key):
- NHLE `services-eu1.arcgis.com/ZOdPfBS3aqqDYPUQ/arcgis/rest/services/National_Heritage_List_for_England_NHLE_v02_VIEW/FeatureServer/{6 scheduled monuments, 7 parks and gardens, 8 battlefields, 9 protected wrecks}` (OGL v3)
- Heritage at Risk 2026: same org, `Historic%20England%20Heritage%20at%20Risk%20Register%202026%20points/FeatureServer/0`
- Ireland NMS (CC BY 4.0): `services-eu1.arcgis.com/HyjXgkV6KGMSF3jt/arcgis/rest/services/{National_Monuments_Service_Holy_Wells, National_Monuments_Service_Stone_Circles, National_Monuments_Services_Prehistoric_Rock_Art}/FeatureServer/0`

## As built on 2026-12-09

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
