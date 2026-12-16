---
name: attribution-page
description: The docs Attribution page is built from the source records; where a credit or licence goes, what checks it, and the credits written in exported files
type: project
---

`docs/content/docs/resources/attribution.mdx` lists the credit line and licence of every source. No list is written by hand: `lib/attribution-list.ts` reads the source records, and `pnpm run attribution` (`docs/scripts/build-attribution.mjs`) writes the tracked `docs/src/generated/attribution.json`. The docs build and dev commands run it too. The licence name and link of the National Datasets table come from the same file.

- A credit goes in the record: `attribution`, `shortAttribution`, `licenseName`, `licenseUrl`, and `attributionNote` for a condition. Never in the page, and not only in a description.
- `lib/attribution-list.test.ts` fails on an entry with no credit. `NO_CREDIT_FOUND` there lists the known exceptions (2026-12-15: the Strava heatmap only); it also fails when an exception is no longer needed.
- A difference (nDSM, DEM change) has no credit of its own: `withOperandCredits()` in `lib/source-credit.ts` joins those of its two operands.
- After changing a raster or vector credit, run `python make_app_defaults.py` in `qgis-plugin/`: `app_defaults.json` packages them. `catalog.json` does not.
- Licences corrected on 2026-12-15 from the publisher's own page: Queensland DEM is CC BY-NC 4.0, Geopera Bhotekoshi is CC BY-NC 4.0, Eaton change is CC0.

**Credits in exported files (2026-12-16), metadata only, nothing drawn (the user's choice):** one builder, `lib/export-origin.ts` (`viewOrigin`), for snapshots, GeoTIFFs (`writeTiff`'s `origin`) and videos (`lib/video-tags.ts`, a copy pass after the recording since the sources of later frames are unknown when the header is written). It takes the map-line credits, adds the licence from the records (none when one credit has two licences, unless the file's own source is given: `terrainFileCredit`) and strips keys from the link (`keylessUrl`). A new writer calls it, never a second builder. A derived source adding data of its own must carry `attribution` on its `<Source>` (nDSM's second terrain, River REM), or no export credits it.

**Gaps left:** the snapshot's credit box is folded to "i"; the clipboard drops metadata; the raw WebCodecs video tier has no container to tag; a Titiler file opened in a new tab, the MCP server's `export_geotiff` and the tile service's `.tif` carry none.
