---
name: rem-headless-renders
description: River REM renders headless (swiftshader Playwright) for thumbnails and framing checks; the ground-area river-search cap; 2D bearing; how the Dan Coe page views were checked
metadata:
  type: project
---

The River REM mode renders in headless Chromium (Playwright, `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`, a fresh browser per shot, ~30 s wait against prod) — unlike the agent preview browser. Hide the UI with `*{visibility:hidden!important} canvas.maplibregl-canvas{visibility:visible!important}`, then also hide the basemap-switcher minimap (a second, small `maplibregl-canvas`). Bookmark thumbnails (`public/bookmark-thumbs/`, tracked, ~1600x1137 JPEG, < 600 KB) were made this way on 2026-12-02 (Lena, Ivalo). See [[screenshots-context]].

**Blank REM = view too large.** The river search is capped by ground area: `OVERPASS_MAX_AREA_DEG2` (lib/overpass-rivers.ts) is 7 equal-area deg² for rivers, 4 with streams and canals (deg² x cos(latitude), `boxFitsQuery`), measured on QLever 2026-12-02. Past it: "Zoom in to look for rivers", nothing rendered. Before 2026-12-02 it was 4 plain deg², which blanked the Lena bookmark on windows over ~1440 px; it is now at zoom 7.38 and fills 2560x1440 (thumbnail 1600x1137, rendered against a local dev server since the live site had the old cap). A local dev server render needs ~55 s per shot with 3 in parallel; 35 s with 4 left tiles missing.

**2D keeps a link's bearing** (since 2026-12-02; before, 2D forced north). Switching 3D/globe -> 2D still turns north. Headless checks of a rotated view must hit a build with that change.

**Unnamed OSM ways in a named river** (`fillNameGaps`, lib/river-rem.ts): the Red River of the North through Grand Forks (way 133674585) has no name, which made the named river lose its upstream reach and the card render dark. An unnamed river way that carries a named river on (alone at its head or tail) now takes the name.

**Dan Coe page (docs/content/docs/features/rems-after-dan-coe.mdx):** 49 cards on 2026-12-02, 100 on 2026-12-03, 31 of them with a bearing matching his turned pictures. Each view was placed with QLever traces of the OSM waterway (same endpoint as the mode), rendered and compared side by side with his image (contact sheets, two to three passes). Left out (listed on the page): tidal flats, stream-only and below-river places, and reaches where our terrain or the framing showed too little. A stream-only river needs `remWaterways=all`.
