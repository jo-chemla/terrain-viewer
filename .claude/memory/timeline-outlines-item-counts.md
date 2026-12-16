---
name: timeline-outlines-item-counts
description: Timeline item outlines, Sources Coverage item counts, overlay pills, one id per catalog item (raw URL match), tick card picture/opacity, overlap filters, Footprints switch, query cache (2026-12-10..14); what is unverified
type: project
---

# Timeline outlines, item counts, overlay pills (2026-12-10)

- **Outlines of the items in the timeline's window**: the panel publishes
  `timelineItemOutlinesAtom` (lib/timeline-item-outlines.ts, one rectangle per
  catalog tick with a ref and bounds in `visibleItems`, republished only when
  the refs change) and `timelineHoveredItemAtom` (a tick's pointerenter/leave).
  `TimelineItemOutlinesLayer` draws one GeoJSON source with three line layers;
  the hover is a one-outline source of its own since 2026-12-16, never a rebuild of the set. Switch:
  `timelineItemOutlinesOnAtom` (storage "timelineItemOutlines", default on),
  and since 2026-12-14 also off with the coverage master switch
  (`coverageVisibleAtom`), like every other coverage layer.
- **Overlay pills on any basemap**: `overlaySidesByRef` was built from
  `showingViews` (views whose basemap is a timeline source), so a catalog item
  used as overlay over Google Hybrid / any static basemap had no pill; Bing and
  Wayback are timeline sources, which is why the pills appeared with them. It
  now iterates `activeViews`; `step()` takes `activeSide` when the selected
  overlay pill belongs to it (resolveSide skips non-historical views).
- **Item counts**: every Sources Coverage group/section header shows on its
  right `aggregateItems` (lib/catalog-progress.ts): "87" once loaded, "17/87(+)"
  while loading, nothing with no row on. Footprint leaves count their features
  via `coverageCountsAtom` (written by the primary view's CoverageOverlayLayer).
  The former on/N source counts and the count beside the spinner are gone.
- **Coverage list sources**: `CoverageFilter.groups: string[]` (empty = all);
  the old single `group` is still read by `selectedCoverageGroups`.
  `components/ui/combobox.tsx` is shadcn's base-vega combobox adapted (no
  input-group in this project: select-like trigger, search input in the popup).

Unverified in a real browser (agent preview has no rAF): the outlines and the
hover, pills over a static basemap, the combobox keeping the popup open on a pick.

## Follow-up (2026-12-13)

- **Pill shapes**: basemap handle round filled disc; overlay pill square
  corners (`rounded-[2px]`), outlined, Layers2 first; both 16 px tall. The
  letter on both follows `showHandleLetters = activeViews.length > 1` (the
  overlay pill used `splitStyle !== "off"`, so with per-view basemaps off it
  showed a lone "A").
- **Active views** now come from `timelineViews(state)` in lib/grid-layouts.ts
  (`visibleViews` = TerrainViewer's activeViewIds, which now calls it too):
  A alone split off, A+B overlay, the grid side by side; A alone when
  basemapPerView is off (every view draws A's basemap and overlays).
  Tested in lib/grid-layouts.test.ts.
- **Sources combobox tree**: lib/coverage-source-tree.ts maps a hit group key
  to its Sources Coverage path (Terrain / 3D and LiDAR, Static, Historical >
  catalog root > continent > country via TIMELINE_CATALOG_BY_ID). The
  combobox gets every row as an item and `filteredItems` from
  `visibleTreeRows` (own filtering, controlled inputValue); a group row press
  arrives as an added item and becomes `toggleTreeGroup`. Unverified in a
  real browser: chevron fold without selecting, Right/Left fold keys.

## Follow-up (2026-12-14): pills by alias, stacked, no auto-fit

- **Overlay id forms**: "Use" on an Allmaps/Rumsey footprint in Sources
  Coverage adds `custom-basemap-allmaps-<map>` (lib/use-coverage-use-request.ts);
  the same map's tick is `custom-basemap-cat-cat-allmaps--<map>` or
  `...cat-rumsey--<map>`. The pills matched on the exact id, so such an
  overlay had no pill. lib/timeline-pills.ts `overlayRefAliases` /
  `sameOverlayItem` / `overlayPillsByTick` match across the forms; swap,
  step, the tick card's isOn and the second-press removal use them too. A
  pill carries the overlay's own id (what is in overlayBasemapIds), not the
  tick's ref.
- **Pills render in the handle layer** (outside the ticks' overflow clip),
  stacked by `stackPills`/`stackOffsetPx` (same tick within 0.05 %, or the
  same edge): basemaps first, then overlays, as `marginTop`. Coincident
  basemap handles no longer overlap with a split gradient. Basemap and
  overlay pills share `pillFill(side)`; shape alone tells them apart.
  Overlay pills outside the window get an edge chip (chevron, Layers2) that
  calls `expandViewWindowToward`. Hovering an overlay pill opens the tick card.
- **No auto-fit**: applyTick framed small catalog items (also on handle drags
  and arrow steps); removed. Only the tick card's Fit moves the camera.
- **Unknown dates**: `timelineShowUndatedAtom` ("timelineShowUndated", off);
  with the window filter on, the panel publishes no undated items
  (`undatedItemsShown`), so their footprints and Sources Coverage rows go.
  The Allmaps/Rumsey coverage footprints (no dates of their own) are not
  filtered by it.
- **Tick card Coverage line**: `bboxOverlapStats` + `overlapPct` in
  lib/coverage-in-view.ts (shared with the Sources Coverage catalog rows).

Unverified in a real browser: stacked pills, edge chips for overlays, the
repro link's pill, the Coverage line.

## Round 2 (2026-12-14): one id, raw addresses, shared picture, cache

- **One id per item** (lib/catalog-item-ref.ts): an Allmaps map is
  `custom-basemap-cat-cat-allmaps--<map>` from the Allmaps catalog, the
  Rumsey catalog (register's `ref` argument; tick.source stays cat-rumsey)
  and Sources Coverage's Use (use-coverage-use-request.ts). The alias table
  is gone; `catalogItemRef` rewrites the two old forms (one regex) and
  `resolveCatalogSourceId` still rebuilds them. Library entries and the
  preset were renamed.
- **Raw addresses**: register/registerUndated note each item's URL
  (`noteCatalogItemUrl`), STAC ticks every .tif asset of their items;
  `catalogItemRef(url)` gives the tick's ref. The panel's
  `activeBasemapSourceFor` passes through it (deps include catalogTicks,
  declared above it), so `basemapSourceA=https://…/scene.tif` gets its
  handle once the catalog loads (Eyes on Heritage had no pills: the view was
  not "historical", isCatalogBasemapId(url) false). Overlays match the same way.
- **Pictures**: lib/item-picture.ts, used by the tick card (ThumbPreview)
  and the coverage click card: own thumb, ELI tile stand-in, tile-template
  item's tile at the point. The tick card used to show only meta.thumb.
- **Pills**: overlay pill 18 px square, 1 px border/padding, 6 px corners;
  `stackPills` returns offsets from sizes with a 1 px gap (squeezed past 56 px).
- **Footprints of deselected catalogs**: catalogsToLoad keeps a view's
  catalog loaded for its handle; footprints/items/undated now use
  `footprintCatalogs` (loaded AND selected).
- **Footprints switch** (`coverageFootprintsDrawnAtom`, "coverageFootprints"):
  opacity 0 on every coverage/catalog layer, hover/click off, outlines off;
  sources stay so lists and counts keep reading them.
- **Overlap filters** (`timelineMinCoverAtom`, `timelineMinInViewAtom`;
  timeline-overlap-filters.tsx) in the timeline's Catalogs picker and Sources
  Coverage controls; `passesOverlap` in timeline-pills.ts.
- **Cache** (lib/query-cache.ts): loadCatalogTicks and VIEW_COVERAGE_LEAVES,
  10 min, key = id + `bboxKey` (power-of-two grid ~1/64 of the view) + window;
  in-flight shared, aborted only when every caller left; Map Warper's undated
  list kept with the answer and put back on a hit.

Unverified in a real browser: all of the above (no rAF in the agent preview).

## Round 3 (2026-12-14): one footprints switch, labels, first landing

- **One footprints switch**: `timelineFootprintsAtom` ("timelineFootprints",
  off by default) is gone; "Footprints on the map" = `coverageFootprintsDrawnAtom`
  in Sources Coverage's Controls and the Catalogs picker, and it also gates
  the catalog items' footprint data (`footprintsOn` in the panel). Catalog
  footprints are therefore drawn by default now. No switch in the section
  header besides the master.
- **First landing** (`firstLandingTick`, lib/timeline-pills.ts): a dateless
  view on a catalog item (ref, raw address, or a user source reading that
  file) never jumps to the newest tick. Root cause of the Cairo link bug: the
  raw COG addresses became catalog refs once the catalog loaded, the views
  were dateless, and the effect wrote the newest scene into both.
- **User sources by address**: `noteSourceUrls` / `itemRefOf` in
  lib/catalog-item-ref.ts (kept apart from `catalogItemRef`, which the
  catalogs use to rebuild sources). `sameCatalogItem` uses `itemRefOf`.
  Templates (`{z}`) are still never noted: several items can share one.
- **Labels**: lib/view-source-label.ts (title · date once or a range, ids
  only when two shown views collide or no date; full name as hover title),
  used by the view chips (TerrainViewer `basemapLabelBySide`), the timeline's
  A/B line and the tick card's item line (`tickCardItemName`, no date).
- Overlap steps are one list in both filters: any, 5, 25, 50, 90 %.
- The image lightbox (ThumbPreview's PreviewWindow) is z-[80], above the
  tick card (z-[60]).

## The link's coverage switch (2026-12-15)

`coverageVisible` (URL, default true) is Sources Coverage's master switch:
`coverageVisibleAtom` is in memory only, seeded from the address bar and
mirrored both ways by TerrainViewer (the colorizeMapBorders pattern). It
replaced the one-day `footprints` parameter; "Footprints on the map" is a
plain atomWithStorage again. Only a user tick (`tickCoverageOverlaysAtom`,
`setTimelineCatalogs`) turns the master on, never the URL mirror, so a link
with overlays and `coverageVisible=false` opens hidden. The "Esri meshes not
in 3DTiled" switch and its `in3dtiled` tag are gone.

## Real outlines (2026-12-15)

- `TickMeta.footprint` (lib/item-footprint.ts `Outline`, Polygon or MultiPolygon)
  is drawn instead of the bbox: `outlineOf` drops degenerate rings, simplifies
  rings over 64 points at 1/400 of their size, unrolls the antimeridian and
  caches by geometry object. Catalog Footprints, timeline outlines, the hit
  list (queryRenderedFeatures) and the overlap shares (`itemOverlapStats`, which
  replaced `bboxOverlapStats`; 491 outlines of 64 points = about 50 ms, only when
  a minimum is set) follow it. `meta.bounds` stays for Fit and prefiltering.
- The footprint is not stored with a kept source: after a reload with the
  catalog off, the own tick's outline is the bbox.
- OAM's STAC geometries are themselves boxes: an axis-aligned OAM outline is right.
- **UNESCO baseline**: since its 2026-12-15 restructuring the root lists
  `all-images` (145,035 items) first and the static crawl reads item by item,
  so it never reaches a site. The by-site part works:
  `.../stac/by-site/catalog.json`.
