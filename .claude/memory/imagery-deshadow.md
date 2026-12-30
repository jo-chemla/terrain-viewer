---
name: imagery-deshadow
description: Shadow removal and sharpening on imagery basemaps (deshadow://, beta; rounds of 2026-12-29 and 2026-12-30) - what was measured, the traps met wiring and testing it, what was tried and left out, what to do next
type: project
---

# Shadow removal on imagery basemaps (2026-12-29, round 2 on 2026-12-30)

`deshadow://` wraps a basemap's tile template (RasterBasemapSource); the model is `lib/deshadow.ts` (C-correction, sun search, sky fit, methods, light picture, shared reference, unsharp mask, building heights), docs in `docs/content/docs/features/shadow-removal.mdx`. Idea from Mapshaper's `-deshadow` (Matthew Bloch, MPL-2.0, `docs/development/deshadow-notes.md` in its repo describes the method); no code copied (0 lines in common with its `src/rasters/mapshaper-deshadow.mjs`, checked 2026-12-30).

**Round 2 added**: `deshadowShow` (corrected / light / original), `deshadowMethod` (c, ratio, log, full), strength to 200 %, `deshadowDetail` (zooms added to the light's finest zoom, for a DSM in a city), `deshadowBuildings` (OSM buildings rasterised on the elevations, `withBuildings` in the protocol), `sharpen` / `sharpenAmount` / `sharpenRadius` (same worker, method `off` when the removal is off, needs no DEM), the sunlit reference shared by neighbouring tiles (`tileStats` two zooms up, `cornerRefs`), the incidence in the worker, the sun from a dated source (`DeshadowView.captureDayMs` / `captureTimeMs` / `captureSun`; STAC fields through `captureSunFromStac`).

**Traps**
- react-map-gl's `<Source>` applies ONE changed prop per update (the last key that differs). Adding `scheme` beside a new `tiles` meant `tiles` was never set. On/off remounts the source through its key; settings then only change `tiles`.
- In a Playwright page, `import("/lib/x.ts")` is a second module instance once Vite has hot-updated the file (the app imports `x.ts?t=...`): stores read empty. Import the URL found in `performance.getEntriesByType("resource")`.
- Editing any source file while a capture runs reloads the page and kills the capture.
- Planetary Computer's item tile API renders a tile in 10 to 17 s and drops parallel requests: download test tiles once, serve them locally with CORS.
- Sentinel-2 `visual` tiles from that API are transparent in the deepest shadows (nodata).
- The tile result cache answers a `deshadow://` address it has seen: a dev switch read by the protocol (`window.__deshadowOwnRef`, per-tile reference, for measuring seams) must be set before the first tile, with an init script.
- Wayback's `date` state is the date asked for, not the tile's: the capture day comes from `useWaybackCaptureDate`, and it can be far off (1999-01-15 read over the Grand Canyon). The panel runs the free search beside the day's path and keeps the free sun when it fits 0.1 better.
- The IGN Lidar HD DSM is a WMS of 1024 px tiles: the light of a street view at detail 2 takes 40 to 55 s the first time and the "tiles have stopped arriving" notice shows.
- `pnpm docs:media` replaces `docs/public/screenshots`: pull BEFORE adding pictures, or keep a copy.

**Measured** (round 1) three Sentinel-2 mountain scenes with the sun in their metadata: azimuth within 6 degrees, altitude within 1; flat scenes refused. (Round 2, on screen captures) cast shadows gain 20 to 43 levels and end 13 to 52 under the sunlit ground; the three guarded methods end within 3 levels of each other, the full lift overshoots (151 against 117); the shared reference halves the step at tile edges (4.4 to 2.2, 6.4 to 3.2 levels); Lyon with the DSM 62 to 95 against 143 sunlit, with OSM buildings 74 to 104 against 136.

**Tried and left out: shadows found from the image alone** (trees, buildings without a DSM). A per-pixel detector (dark under 0.3 to 0.4 of the view's 70th percentile, a pixel 2 to 2.5 times brighter within 30 to 40 px away from the sun that stays bright) scored against the DSM's cast shadows in Lyon: 38 to 66 % of shadows found at 82 to 92 % right (loose), 19 to 42 % at 86 to 99 % (strict); 4 to 7 % of water flagged along the bank away from the sun, 9 % of rail ballast (loose). A green-ratio filter removed nearly every detection (imagery shadows are greenish). Not shipped: it finds the strip near a shadow's far edge, not its inside. Next: region growing from the marks, acceptance by the sharp share of the down-sun edge, a water mask.

**Next, by value**: a sun per mosaic patch and per view (Mapshaper scores every sun per tile and labels regions); shadow-edge score for the altitude; a sky light that varies with how open the sky is; image-detected shadows as above; sharpen across tile edges (the blur stops at the tile's edge); the estimate with OSM buildings (it sees bare earth and refuses).
