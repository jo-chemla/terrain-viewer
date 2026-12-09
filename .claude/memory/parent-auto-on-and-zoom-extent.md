---
name: parent-auto-on-and-zoom-extent
description: A sub-setting edit turns its parent on (lib/parent-auto-on.ts, the view rule); Zoom to fits the whole dataset extent (lib/dataset-extent.ts), 2026-12-09
type: project
---

**Parent auto-on** (`lib/parent-auto-on.ts`, raster case in `lib/raster-auto-on.ts`): editing a sub-setting while its parent is off turns the parent on; never off; an explicit parent value in the same update wins; never on URL load. View rule for per-view modes: no split / vizSync on → the mode's one switch; a per-view field edited (basemapSourceX, overlay list X, grid cell) → view X; a global setting (opacity, stack, albedo) → the pill-selected view (`activeViewAtom`), else every view only when no active view draws the mode yet. Global parents (coverage master, Show drawings, Show candidates `tellsMarkersVisible`, georef `showGeoref`) use `withFlagOn`.

**Basemap fields:** B..H always read `basemapSourceX`; view A reads `basemapSourceA` only with `basemapPerView`, else `basemapSource`, also in a split. Pickers write through `basemapFieldFor` (lib/grid-layouts.ts). Before 2026-12-09 the split pickers wrote `basemapSourceA` with Simple basemaps, so A's pick did nothing.

**Zoom to (vector overlays):** the dataset's whole extent: entry bounds (world included) → GeoJSON features' box → TileJSON bounds → PMTiles header → style sources' union; sample place only when none is found, else the world. Jonathan rejected the 2026-12-08 "features drawn in the view" version: "really frame the whole dataset, just auto fit zoomto simple".

**How to apply:** a new sub-setting control wraps its write with withModeOn/withFlagOn/withRasterBasemapOn; never reintroduce rendered-feature framing for Zoom to.
