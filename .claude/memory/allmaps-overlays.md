---
name: allmaps-overlays
description: Allmaps WarpedMapLayer has no pitch support (hidden while tilted), catalog overlay ids are self-describing for shared links, and the overlay draw order follows the Overlays list
type: project
---

# Allmaps overlays (2026-10-06)

- `@allmaps/maplibre` 1.0.0-beta.44 (latest) draws a warped map from a flat
  viewport (the four screen corners unprojected, a centre, a scale, a
  rotation); its README: "WarpedMapLayer currently does not support pitch".
  In a tilted view the map lands flat over the perspective. `AllmapsOverlayLayer`
  hides the warped layer while `map.getPitch() > 0.5` and shows a raster layer
  from `https://allmaps.xyz/{z}/{x}/{y}.png?url=<annotation>` instead (works
  for any annotation URL); `allmapsTiles: true` on the source draws from the
  tile server always. Revisit when Allmaps takes MapLibre's projection (request
  drafted in docs/content/docs/dev/upstream-requests.mdx).
- Shared links name catalog overlays by id; `resolveCatalogSourceId` in
  `lib/timeline-catalogs.ts` rebuilds the source from the id alone for Allmaps
  maps (one id since 2026-12-14: `custom-basemap-cat-cat-allmaps--<id>`, from
  the Allmaps and Rumsey catalogs and from Sources Coverage's Use alike; the
  old `custom-basemap-allmaps-<id>` and `…cat-rumsey--<id>` still rebuild, via
  `catalogItemRef` in lib/catalog-item-ref.ts),
  David Rumsey sheets (`…--rumsey-RUMSEY_8_1_…`: the Luna id with `~` as `_`,
  the annotation keyed by the SHA-1 of the IIIF image URL) and Map Warper /
  Wikimaps maps (`…cat-mapwarper--<n>`). Other catalogs' items are not
  rebuildable from their id. The hook lives in TerrainViewer after the state
  declaration.
- Overlay draw order: `OverlayBasemapLayers` inserts the Overlays list in
  reverse, keyed on position, so the first of the list draws on top; edit
  mode's drag handle reorders `customBasemapSources`.

- Rumsey's Luna IIIF server is erratic (one tile 0.6 s, the same tile 102 s
  next time, no cache headers). Allmaps' tile server warps any Allmaps map
  server-side and caches it: `https://allmaps.xyz/maps/<mapId>/{z}/{x}/{y}.png`
  (also `/tiles.json` with bounds, maxzoom 20). Auto turns a Rumsey detail page
  into that template.
- Shared links: `makePortableShareUrl` now names catalog items by URL with
  `?sourceMeta=` (bounds, zooms, stack, type) and leaves the rebuildable ids
  alone; Planet tile URLs carry a `{planetKey}` placeholder filled by
  `lib/key-placeholders.ts` in `buildRasterTileSource`.

- Plain images in Allmaps (the georeferencer's polynomial and TPS fits drawn on
  the GPU): `@allmaps/render` only takes IIIF image services, but it accepts a
  `fetchFn`. The workaround to build when wanted: a synthetic IIIF Image API
  level-0 description (`info.json` with width, height, one tile size) answered
  from memory by that fetchFn, the tiles cut from the image with a canvas, then
  our control points and transformation handed to
  `WarpedMapLayer.addGeoreferencedMap`. The cleaner route is the upstream
  request (docs/dev/upstream-requests.mdx).

**Why:** these three came up together when tilted views broke and shared
links lost their overlays.

## David Rumsey: bulk dates, the 50 cap, the coverage gap (2026-12-09)

- **Bulk dates**: `https://www.davidrumsey.com/luna/servlet/as/fetchMediaSearch?mid=<id>,<id>,...&fullData=true&bs=50`
  (CORS `*`): one record per known id, `attributes` a JSON string with
  `date`, `pub_date`, `short_title`, `georeferencer_status`. Without
  `fullData` no date; without `bs` 10 records; a repeated `mid` keeps only
  the first. Ids are not searchable via `/as/search` (only catalog fields:
  `list_no="10059.013" OR ...` works). `lib/rumsey-batch.ts`; 49 Paris maps
  dated in 0.9 s live, versus tens of seconds of manifests.
- **Allmaps `/maps.geojson` returns 50 max** whatever `limit` says, no paging:
  `loadAllmapsCoverage` asks the four quarters when a call is full (≤ 250).
- **Coverage gap**: LUNA `georeferencer_status="georeferenced"` = 31,365;
  image-hash sample (400): ~23% in Allmaps (~7,000-8,500); 16% of Allmaps'
  Rumsey maps are not marked georeferenced in LUNA. The rest's GCPs are only
  on Georeferencer (davidrumsey.georeferencer.com → oldmapsonline.org,
  Cloudflare managed challenge, no CORS); `wmts.oldmapsonline.org` tiles are
  CORS-open but need a per-user `key`. LUNA manifests carry no geodata. A
  `rumsey://` protocol for those maps is not buildable client-side; the
  routes are a Georeferencer key + ids from Klokan, or an Allmaps re-import.
  The old "57,000 in Allmaps" figure in the docs was wrong.

## Georeferencer protocol, measured (2026-12-09, second pass)

- Rumsey's Georeferencer custom id is the LUNA `list_no` (`2730.001`), not the
  LUNA id: `https://davidrumsey.georeferencer.com/id/2730.001` (→ /maps/<uuid>/view),
  `/state?callback=` JSONP (georeferenced / ungeoreferenced / not_found),
  `/link` (back to LUNA). `RumseyRecord.listNo` carries it (lib/rumsey-batch.ts).
- `/api/v1/georeferences/<id>` answers an **encrypted** base64 string (also in
  Wayback copies since 2019); the viewer's view.js decodes it and warps
  client-side. Do not decode it: that is the access control.
- Tiles: `wmts.oldmapsonline.org/maps/<mapId>/<version ISO timestamp>/{z}/{x}/{y}.png?key=`
  (+ `WMTSCapabilities.xml`), CORS `*` on BunnyCDN. Errors: no key → "Missing
  key parameter"; MapTiler key → "Invalid map key". The key is the signed-in
  user's (viewer 3D mode: "You need to sign in"; "Map links for GIS apps").
  Keys seen in archived public links belong to their publishers: never use.
- Built: `lib/georeferencer.ts` (parse a pasted link, `{georeferencerKey}`
  placeholder, mask), `georeferencerKeyAtom` (Settings, batch name
  GEOREFERENCER_KEY), detection in `detectFromUrl` (adopts the first pasted key).
  Not buildable: id-only rumsey:// source, footprints of the ~24,000 maps.
