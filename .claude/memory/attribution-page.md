---
name: attribution-page
description: The docs Attribution page is built from the source records; where a credit or licence goes, what checks it, and the export credit gaps
type: project
---

`docs/content/docs/resources/attribution.mdx` lists the credit line and licence of every source. No list is written by hand: `lib/attribution-list.ts` reads the source records, and `pnpm run attribution` (`docs/scripts/build-attribution.mjs`) writes the tracked `docs/src/generated/attribution.json`. The docs build and dev commands run it too. The licence name and link of the National Datasets table come from the same file.

- A credit goes in the record: `attribution`, `shortAttribution`, `licenseName`, `licenseUrl`, and `attributionNote` for a condition. Never in the page, and not only in a description.
- `lib/attribution-list.test.ts` fails on an entry with no credit. `NO_CREDIT_FOUND` there lists the known exceptions (2026-12-15: the Strava heatmap only); it also fails when an exception is no longer needed.
- A difference (nDSM, DEM change) has no credit of its own: `withOperandCredits()` in `lib/source-credit.ts` joins those of its two operands.
- After changing a raster or vector credit, run `python make_app_defaults.py` in `qgis-plugin/`: `app_defaults.json` packages them. `catalog.json` does not.
- Licences corrected on 2026-12-15 from the publisher's own page: Queensland DEM is CC BY-NC 4.0, Geopera Bhotekoshi is CC BY-NC 4.0, Eaton change is CC0.

**Export gaps, documented but not fixed (2026-12-15):** the credit box on a snapshot is drawn folded to "i" by default; a picture copied to the clipboard loses its metadata; a video has no credit on its frames or in the file; GeoTIFF, DEM and layer exports have no copyright tag.
