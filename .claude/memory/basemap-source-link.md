---
name: basemap-source-link
description: Why ?basemapSource=osm alone was ignored (view A reads basemapSourceA, per-view basemaps on by default) and the load rule that now carries it to view A
type: project
---

`basemapPerView` defaults to true, so view A draws `basemapSourceA` (default `esri`) and `basemapSource` is read only with `basemapPerView=false` (`viewFieldName` in `lib/grid-layouts.ts`). A hand-written link `?showRasterBasemap=true&basemapSource=osm` therefore opened on Esri imagery, on the live map as on a poster made from it (seen 2026-12-29 on a Manhattan poster). The docs' own links carry both spellings (`basemapSource=osm&basemapSourceA=osm`). `basemapUrl` had the same flaw: it writes `basemapSource`.

**Rule since 2026-12-29** (`sharedBasemapForViewA`, applied once in the load effect of `TerrainViewer.tsx`, tested in `lib/grid-layouts.test.ts`): a link that names `basemapSource` and neither `basemapSourceA` nor `basemapPerView` gets its value written to `basemapSourceA`. The same for a `basemapSource` the page adds on load (a project's initial state, `basemapUrl`), unless a `basemapSourceA` or a `basemapPerView` is set beside it. The link's own `basemapSource` wins over a page default for view A (the historical host's).

**Known cost.** A link the app wrote after someone picked a basemap in Simple mode (per-view off) and then went back to per-view keeps a stale `basemapSource=…`; when view A is on the default (`esri`, left out of the address) such a link now opens on the stale basemap. Judged rarer than hand-written links (author's judgment, not a user decision).

**How to apply:** write links with `basemapSourceA=` (and `showRasterBasemap=true`, without which no basemap is drawn in Terrain mode). Do not remove the rule without checking `basemapUrl`.
