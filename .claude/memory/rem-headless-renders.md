---
name: rem-headless-renders
description: River REM renders headless (swiftshader Playwright) for thumbnails and framing checks; the 4 deg² river-search cap blanks wide views; how the Dan Coe page views were checked
metadata:
  type: project
---

The River REM mode renders in headless Chromium (Playwright, `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`, a fresh browser per shot, ~30 s wait against prod) — unlike the agent preview browser. Hide the UI with `*{visibility:hidden!important} canvas.maplibregl-canvas{visibility:visible!important}`, then also hide the basemap-switcher minimap (a second, small `maplibregl-canvas`). Bookmark thumbnails (`public/bookmark-thumbs/`, tracked, ~1600x1137 JPEG, < 600 KB) were made this way on 2026-12-02 (Lena, Ivalo). See [[screenshots-context]].

**Blank REM = view too large.** `OVERPASS_MAX_AREA_DEG2 = 4` (lib/overpass-rivers.ts): a view over 4 deg² fetches no rivers ("Zoom in to look for rivers") and renders nothing. The Lena bookmark (zoom 7.68, lat 72.7) passes only for a map area up to about 1.16 Mpx (e.g. 1440x800); its thumbnail was rendered at 1100x782.

**Dan Coe page (docs/content/docs/features/rems-after-dan-coe.mdx), 2026-12-02:** 49 cards. Each view was placed with QLever traces of the OSM waterway (same endpoint as the mode), then rendered and compared side by side with his image, three passes. Dropped because our terrain cannot show them (tidal flats, streams-only, below-river land): Quinn River, Mendenhall Wetlands, Yellowstone Two Oceans, Skallingen, Turnagain Arm, Dee estuary, Connecticut oxbows, Lamar, Pelican Creek. `bearing` in a 2D REM link did not visibly rotate the view, so no card uses it. The Red River of the North card still renders dark at any `remMax`. A stream-only river needs `remWaterways=all`.
