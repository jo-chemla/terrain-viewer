---
name: imagery-deshadow
description: Shadow removal on imagery basemaps (deshadow://, beta, 2026-12-29) - what was measured, the traps met wiring and testing it, what to do next
type: project
---

# Shadow removal on imagery basemaps (2026-12-29)

`deshadow://` wraps a basemap's tile template (RasterBasemapSource); the model is `lib/deshadow.ts` (C-correction, sun search, sky fit), docs in `docs/content/docs/features/shadow-removal.mdx`. Idea from Mapshaper's `-deshadow` (MPL-2.0, `docs/development/deshadow-notes.md` in its repo describes the method); no code copied.

**Traps**
- react-map-gl's `<Source>` applies ONE changed prop per update (the last key that differs). Adding `scheme` beside a new `tiles` meant `tiles` was never set. On/off remounts the source through its key; settings then only change `tiles`.
- In a Playwright page, `import("/lib/x.ts")` is a second module instance once Vite has hot-updated the file (the app imports `x.ts?t=...`): stores read empty. Import the URL found in `performance.getEntriesByType("resource")`.
- Editing any source file while a capture runs reloads the page and kills the capture.
- Planetary Computer's item tile API renders a tile in 10 to 17 s and drops parallel requests: download test tiles once, serve them locally with CORS.
- Sentinel-2 `visual` tiles from that API are transparent in the deepest shadows (nodata).

**Measured** (three Sentinel-2 mountain scenes with the sun in their metadata): azimuth within 6 degrees, altitude within 1; flat scenes refused. Slope shading evens out well; cast shadows in 8-bit imagery only reach about half the sunlit brightness.

**Next, by value**: a sun per mosaic patch (Mapshaper scores every sun per tile and labels regions); shadow-edge score for the altitude; the sunlit reference across tiles instead of per tile (seams); snow shadows; `tileLight` off the main thread (30 to 60 ms per DEM tile).
