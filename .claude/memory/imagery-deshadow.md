---
name: imagery-deshadow
description: Shadow removal and sharpening on imagery basemaps (deshadow://, beta; rounds of 2026-12-29, 2026-12-30 and the sun-estimate fix of 2026-12-31) - what was measured, the traps met wiring and testing it, what was tried and left out, what to do next
type: project
---

# Shadow removal on imagery basemaps (2026-12-29, round 2 on 2026-12-30)

`deshadow://` wraps a basemap's tile template (RasterBasemapSource); the model is `lib/deshadow.ts` (C-correction, sun search, sky fit, methods, light picture, shared reference, unsharp mask, building heights), docs in `docs/content/docs/features/shadow-removal.mdx`. Idea from Mapshaper's `-deshadow` (Matthew Bloch, MPL-2.0, `docs/development/deshadow-notes.md` in its repo describes the method); no code copied (0 lines in common with its `src/rasters/mapshaper-deshadow.mjs`, checked 2026-12-30).

**Round 2 added**: `deshadowShow` (corrected / light / original), `deshadowMethod` (c, ratio, log, full), strength to 200 %, `deshadowDetail` (zooms added to the light's finest zoom, for a DSM in a city), `deshadowBuildings` (OSM buildings rasterised on the elevations, `withBuildings` in the protocol), `sharpen` / `sharpenAmount` / `sharpenRadius` (same worker, method `off` when the removal is off, needs no DEM), the sunlit reference shared by neighbouring tiles (`tileStats` two zooms up, `cornerRefs`), the incidence in the worker, the sun from a dated source (`DeshadowView.captureDayMs` / `captureTimeMs` / `captureSun`; STAC fields through `captureSunFromStac`).

**Round 3 (2026-12-31): "wrong shadow maps" at the inner Grand Canyon and Chamonix.** Four causes, none of them a sign error.
1. The docs view of the inner canyon held TWO Esri images. Hand truth: east image sun 170/36, west image 148/59. One sun (165/33) was applied to both, 26 degrees too low in the west: wide blue shadows where the image has thin ones, which reads as a wrong orientation. The old Chamonix view had another image in its NW corner (about 211/45).
2. The light view painted slopes turned away from the sun near black and only cast shadow blue, so most of the image's shadow was not blue ("not enough shadow length"). Blue is now every cell without direct sun.
3. The estimate read the image at `round(zoom)+1`; MapLibre draws `floor(zoom + log2(512/tileSize))`. Now `imageZoomFor`.
4. Altitude was weakly held: slope shading alone loses 0.006 to 0.05 of score for a sun 8 degrees higher. The score is now `r + 0.5 x shadow`, where `shadow` is the block-pooled correlation of the image with lit / cast, AMONG CELLS FACING THE SUN (incidence at least half of flat ground's). 8 degrees higher now loses 0.11 to 0.13 (was 0.04 to 0.07).
Ruled out with evidence: azimuth convention, y flip, ray-march direction (hand truths within 7 degrees on single images; synthetic terrain lit by an independent renderer recovered in the four quadrants; a tower through the app's own shadow kernel casts away from the sun), pixel size with latitude, the 512 grid, the altitude range.
Also new: `estimateSun` scores candidates per region (6 x 6 blocks) and reports `patches` (a connected part, a tenth of the slopes or more, 15 degrees away or more, score 0.4 or more under its own sun, mean gain 0.08) and `altitudeSpan` (altitudes within 0.03 of the best); the panel names the part (`patchPlace`). Still ONE sun applied. Sharpening reads 10 px strips of the eight neighbour tiles (`tileEdges`, `around` in the tile job) and runs BEFORE the correction; the step at tile edges over tile middles went from 0.92 to 1.03 (image itself: 1.02).

Hand truth against the estimate (az/alt): Grand Canyon 156/35 against 161/32; inner canyon east 170/36 against 163/33; Dolomites 164/38 against 164/37; Chamonix 158/36 against 165/38; Zion about 135/54 against 149/54; Yosemite 158/58 against 142/61 (fit 0.34, azimuth 16 off: not fixed). Lyon not hand-measured (the DSM at the estimate's zoom does not hold the tower).

**Traps**
- A shadow term over ALL unlit cells (cast or turned away) biases the altitude low (a synthetic 250/50 came out 252/34): slopes turned away are dark under any sun on that side. Keep it to cells facing the sun.
- Patch detection without a minimum score and connectivity invents patches on forest (Zion, Yosemite, scores 0.2 to 0.3).
- The docs views had no recorded coordinates: they were found again by matching the light pictures to a hillshade. They are now in the round 3 commit message and here: GC z12.5 36.10,-112.10; inner canyon z14.6 36.1186,-112.1105 (one image; the two-image view is -112.1256); Dolomites z12.8 46.62,12.30; Chamonix z13 45.9226,6.9648; Zion z13 37.2756,-112.9495; Yosemite z12.8 37.7464,-119.5595; Lyon z16.2 45.7605,4.8590. Viewport 1070 x 820, dpr 1.
- Screenshots of the dev app carry the devtools widgets and the mini-map: remove shadow-root hosts and show only the largest maplibre canvas before the shot.
- `window.__sharpenOwnTile = true` (dev only, init script, before the first tile) gives the old edge-clamped sharpening, to measure the seam before and after.
- The brightness tables of the page now use "blue in the light picture" = no direct sun (cast or turned away), not cast shadow alone: numbers are not comparable with round 2.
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

**Next, by value**: APPLY a sun per mosaic patch (it is found and reported, not applied; the light is one sun per elevation tile today) and per view; the azimuth on weak fits (Yosemite); a sky light that varies with how open the sky is; image-detected shadows as above; sharpen across tile edges for basemaps with their own scheme (they still stop at the edge); the estimate with OSM buildings (it sees bare earth and refuses).
