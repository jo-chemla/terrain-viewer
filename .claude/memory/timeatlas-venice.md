---
name: timeatlas-venice
description: 2026-12-04 TimeAtlas (EPFL Venice Time Machine) in the Library - endpoints, what the tiles hold, licence reading, the 512 px raster tile size, tile weights, what was left as follow-ups (date range on POI tiles, timerange histogram)
type: project
---

# TimeAtlas / Venice Time Machine (2026-12-04)

User docs: `docs/content/docs/features/vector-overlays.mdx` (History: Venice and TimeAtlas, with the API table) and `features/basemaps.mdx` (Old maps of Venice). Test: `lib/timeatlas.test.ts`. What is not in either:

**Where the entries are.** Six rasters in `SAMPLE_BASEMAPS_SOURCES` (`timeatlas-venice-<year>-<name>`, group `timeatlas` of `lib/library-groups.ts`), the same six as a timeline series `cat-nat-timeatlas-venice` in `lib/national-historical.ts` (`TIMEATLAS_VENICE_MAPS`; the test holds the two lists to the same tiles), seven vectors in `SAMPLE_VECTOR_SOURCES` (group `timeatlas` of `VECTOR_LIBRARY_GROUPS`).

**The maps list is not CORS-open, the tiles are.** `timeatlas.eu/api/maps?uuids=` sends no `Access-Control-Allow-Origin` (a Nuxt server route): read it from a script. `api.timeatlas.eu/v1/*` echoes any Origin (with credentials), `geo-timemachine.epfl.ch` sends `*`. Rate headers: 3,000 on tiles, 600 on JSON routes (the window is not stated).

**Raster tiles are 512 px** on the standard XYZ addresses (GeoWebCache gridset `EPSG:900913x2`, path `{z}/{y}/{x}`; the cadaster is a plain `{z}/{x}/{y}.png` folder). Custom raster sources were mounted at a hardcoded 256: `rasterTileSize` (`lib/source-builder.ts`) now gives 512 for a `tms` entry that says so, and `NatLayer.tileSize` carries it to timeline picks. At 256 a screen asked four times the tiles, each about 0.5 MB.

**Vector tiles carry an `id` and nothing else** (layer `geometries`), and are not thinned by zoom: one zoom 11-13 tile holds the whole city (parcels 1.5 MB, buildings 0.7 MB raw; gzip on the wire). Hence minzoom 14 for parcels and buildings. The POI tile is an Elasticsearch vector tile: layers `hits` (10,000 at most), `aggs` (grid counts, `_count`), `meta`. Only `hits` is drawn.

**Licence, as read in timeatlas.eu/terms (2025-11-10).** Enrichments (vector layers, georeferencing) CC BY-SA 4.0, metadata CC0, "unless specified otherwise"; the service is for research, education and non-commercial use; mass downloading, redistribution of historical sources and commercial use need an agreement. The app hot-links tiles and stores nothing. Not checked with EPFL: whether the plugin's or the tile service's caching of these tiles counts as redistribution. The map and layer records carry no licence field (`rights_attribution` is null on records); a few datasets state CC0 or CC BY 4.0.

**"Leventhal 1846".** TimeAtlas credits the map to "Normal B. Leventhal"; Norman B. Leventhal is the 20th-century collector (Leventhal Map Center, Boston Public Library), so the entry says "of the Leventhal collection". The mapmaker was not identified.

**Follow-ups, not built.** (1) A date range on the POI tiles: the address takes `not_before` / `not_after` (both optional), the vector overlays have no date control; a `{not_before}` placeholder filled from the timeline date would need a per-entry resolver and a remount on change. (2) `/v1/historical-records/timerange?bbox=&interval=decade` as a histogram on the timeline or a count in Coverage under the cursor. (3) Names for parishes and parcels: only through one request per feature (`/v1/geometries/<id>` gives no name either) or the records search. (4) No public page per map or point on timeatlas.eu was found, so cards link the API record.
