---
name: byod-capture-dates
description: User raster sources carry captureDate (read from the COG header / STAC sidecar); dated ones are "own" ticks on the timeline; single-view pills follow the theme
type: project
---

Built 2026-12-14 (fix/timeline-round4).

- `RasterSourceEntry.captureDate` ("YYYY-MM-DD"). Read by `lib/cog-capture-date.ts` (geotiff header: GDAL_METADATA acquisition items, JSON ImageDescription, then tag 306; a `scene.json` STAC item beside `scene.tif`) with the pure rules in `lib/capture-date.ts` (tested). The basemap dialog fills it until the user types or clears it; a stored date is never re-read. STAC search "Add" passes the item's date.
- Timeline: `OWN_SOURCE = "own"` in historical-timeline-panel.tsx. Not in the Sources select (always shown, filtered only by the overlap selects through `meta.bounds`); tick `ref` = the source id; one picture has one tick (see round 6). Picking an own overlay puts it on top of the view's overlays, an own basemap becomes the view's historicalActiveSource.
- View chips: a view on a catalog item's raw address takes the item's name and date once `catalogTick(itemRefOf(url))` exists (TerrainViewer reads catalogStatusAtom to re-render).
- Single view: the timeline handle and overlay pills were hard-coded #000000; now `handleBackground` is the same rule in every layout (view colour, else bg-primary).

**Why:** the user wanted their own dated imagery on the timeline, and the Eyes on Heritage link exposed the raw-address label gap.
**How to apply:** a new path that adds a raster needs nothing for a COG (the watcher below reads it); when the path knows the day, set `captureDate` from `captureDateFromStac` or the catalog's day, never from a year. Don't put "own" in SOURCE_IDS.

## Round 6 (2026-12-15): every way a source is added

- **Two sources of dates.** Catalogs set `captureDate` on the source they register (lib/timeline-catalogs.ts, `eliCaptureDate`), only for a day-precise date. Everything else goes through `useCogCaptureDates()` (lib/use-cog-capture-dates.ts, mounted once in TerrainViewer): it watches `customBasemapSourcesAtom`, so a link, the Library, an import and a dialog saved early are all covered. Each file is read once (`captureDateRead`, stored).
- **Weak dates**: TIFFTAG_DATETIME and tag 306 carry `weak: true`. They are never set in the background; the Add dialog fills them with the reason under the field, the edit dialog offers a "Use <date>" button.
- **No day from a year**: a bare 1 January (`isYearAlone`) and an interval over 31 days give no date. `categorical` COGs are not read.
- **One tick per picture** (`ownTicksOf`, lib/own-ticks.ts): no own tick when a selected catalog lists the item, compared with `tickItemRef` (ELI ticks' refs are bare layer ids). Catalog off: one own tick.
- **The Library refresh wiped it**: the once-per-load refresh of library-managed entries in TerrainViewer dropped every field not in its keep list. A new user-set or file-read field on a source goes in that list.
- **Bounds**: cog-protocol reads any file's coordinates as Web Mercator, so the watcher fills `bounds` only for EPSG:3857 files or through titiler. A UTM COG of the Library needs `bounds` in custom-sources.json.
- There is no drag and drop of a COG in the app (onDrop only reorders rows); local files come through the dialog.
- Verified in Chrome: OAM footprint (catalog on, off, reload), a COG by link with ACQUISITIONDATETIME, one with only TIFFTAG_DATETIME, one with a STAC sidecar, both through the dialog, the Library's Sentinel COG.

Our own exports (2026-12-16) carry ImageDescription, Copyright and Software (lib/export-origin.ts) but no DateTime (306), which the dialog would offer as a capture date; the description never starts with "{", so it is not read as a STAC JSON. Tested in lib/export-origin.test.ts.
