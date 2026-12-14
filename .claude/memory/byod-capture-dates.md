---
name: byod-capture-dates
description: User raster sources carry captureDate (read from the COG header / STAC sidecar); dated ones are "own" ticks on the timeline; single-view pills follow the theme
type: project
---

Built 2026-12-14 (fix/timeline-round4).

- `RasterSourceEntry.captureDate` ("YYYY-MM-DD"). Read by `lib/cog-capture-date.ts` (geotiff header: GDAL_METADATA acquisition items, JSON ImageDescription, then tag 306; a `scene.json` STAC item beside `scene.tif`) with the pure rules in `lib/capture-date.ts` (tested). The basemap dialog fills it until the user types or clears it; a stored date is never re-read. STAC search "Add" passes the item's date.
- Timeline: `OWN_SOURCE = "own"` in historical-timeline-panel.tsx. Not in the Sources select (always shown, filtered only by the overlap selects through `meta.bounds`); tick `ref` = the source id; a source that is a catalog item's file (itemRefOf) stays on the catalog tick. Picking an own overlay puts it on top of the view's overlays, an own basemap becomes the view's historicalActiveSource.
- Unverified in a real browser: the own tick, its handle, picking it; reading a date from a real COG over CORS.
- View chips: a view on a catalog item's raw address takes the item's name and date once `catalogTick(itemRefOf(url))` exists (TerrainViewer reads catalogStatusAtom to re-render).
- Single view: the timeline handle and overlay pills were hard-coded #000000; now `handleBackground` is the same rule in every layout (view colour, else bg-primary).

**Why:** the user wanted their own dated imagery on the timeline, and the Eyes on Heritage link exposed the raw-address label gap.
**How to apply:** a new dated BYOD path (drag-drop, Library) should set `captureDate` the same way; don't put "own" in SOURCE_IDS.
