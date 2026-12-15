---
name: shipwrecks-page
description: Shipwrecks docs gallery (2026-12-15) - 12 wrecks on INFOMAR 10 m and one NOAA BAG grid; which seabed sources stream real depths, capture recipe, Pelagos caveats
metadata:
  type: project
---

`docs/content/docs/features/shipwrecks.mdx` (listed in `galleries/meta.json`). Links and pictures share one file, `docs/scripts/shipwreck-views.mjs`; `docs/scripts/capture-shipwreck-shots.mjs --links` prints the links. The links in the page are pasted from it: change both.

**Groups never mix.** Confirmed, Already known, Proposed (not verified by us). Nine wrecks come from Pelagos; Lusitania, Justicia and Audacious are INFOMAR's named wrecks, not in its catalogue. Pelagos states no licence: link and cite, copy nothing.

**Sources tested.** INFOMAR 10 m: hulls readable from about 75 m long; 25 m gives a blob; finer grids are downloads only. NOAA/NCEI `gis.ngdc.noaa.gov/.../bag_bathymetry/ImageServer`: F32 through `wms-raw`, CORS open, down to 50 cm where a BAG exists. Not added to the library because [[national-terrain-sources]] says NOAA is rejected by user choice; the S-49 link carries the URL (`terrainSourceA` + `terrainType=wms-raw` + `sourceNames`). BlueTopo: 4-8 m tiles, no hulls. ADMIRALTY: no raw-depth stream found.

**Capture traps.** INFOMAR's camera ceiling is zoom 15 (maxzoom 14 + 1), so the window is small (500x250 at 3.2x). Write the JPEGs at the end: files appearing in the repo reload the dev server. Use a depth range of a few metres around the hull.
