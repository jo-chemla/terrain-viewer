---
name: shipwrecks-page
description: Shipwrecks docs gallery (2026-12-15) - 12 wrecks on INFOMAR 10 m and one NOAA BAG grid; which seabed sources stream real depths, capture recipe, Pelagos caveats
metadata:
  type: project
---

`docs/content/docs/features/shipwrecks.mdx` (listed in `galleries/meta.json`). Links and pictures share one file, `docs/scripts/shipwreck-views.mjs`; `docs/scripts/capture-shipwreck-shots.mjs --links` prints the links. The links in the page are pasted from it: change both.

**Groups never mix.** Confirmed, Already known, Proposed (not verified by us). Nine wrecks come from Pelagos; Lusitania, Justicia and Audacious are INFOMAR's named wrecks, not in its catalogue. Pelagos states no licence: link and cite, copy nothing.

**Sources tested.** INFOMAR 10 m: hulls readable from about 75 m long; 25 m gives a blob; finer grids are downloads only. NOAA/NCEI `gis.ngdc.noaa.gov/.../bag_bathymetry/ImageServer`: F32 through `wms-raw`, CORS open, down to 50 cm where a BAG exists. In the library since 2026-12-16 ([[fine-bathymetry-wrecks]]). BlueTopo: 4-8 m tiles, no hulls. ADMIRALTY: no raw-depth stream found.

**2026-12-16, round 8.** Cards are `<WreckCard slug>` (docs/src/components/wrecks.tsx): link, picture and records come from `shipwreck-views.mjs` (`ref` = GSI number) and `docs/src/generated/infomar-wrecks.json`; the page holds words only. INFOMAR's pictures (CC BY 4.0, part of its shipwreck dataset) are shrunk by `docs/scripts/build-infomar-wrecks.mjs` into `screenshots/shipwrecks/infomar/<ref>.webp` (docs-media release). Second page `infomar-shipwrecks.mdx`: all 608, grouped named / Pelagos batch / unnamed, then Pelagos's 87 ADMIRALTY wrecks elsewhere. Pelagos record links: `?wreck=GSI_n`. "Possible errors in Pelagos" was counted from its JSON (v33, 245 entries): recount when it updates.

**The sharpest** (first section of the page) comes from `docs/scripts/fine-wrecks.json` (`<FineWreckCards />`, `<FineWreckList />`; `text` and `place` are the card's words) and is captured by `capture-shipwreck-shots.mjs`, which now shoots only the wrecks without an INFOMAR picture. What was searched and dropped: [[fine-bathymetry-wrecks]].

**Links** use `hypsoRange=view`: the app reads Elevation Color's range from the terrain once, on arrival (TerrainViewer.tsx, lib/hypso-view-range.ts, quantiles 0.05 % to 99.98 %, exact zeros skipped), then drops the parameter. The link seeding was checked again in fresh Firefox, WebKit and Chrome, on both sites: INFOMAR is added and drawn.

**Capture traps.** INFOMAR's camera ceiling is zoom 15 (maxzoom 14 + 1), so the window is small (500x250 at 3.2x). Write the JPEGs at the end: files appearing in the repo reload the dev server. Use a depth range of a few metres around the hull.
