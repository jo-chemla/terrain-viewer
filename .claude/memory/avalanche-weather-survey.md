---
name: avalanche-weather-survey
description: 2026-12-04 survey of open avalanche, snow and weather sources (BERA, EAWS, GIBS, DWD, EUMETSAT, swisstopo) - what answers keyless with CORS, what was rejected and why, and how the daily avalanche overlay joins ratings to regions at view time
type: project
---

# Avalanche, snow and weather sources (2026-12-04)

User docs: `docs/content/docs/features/snow-avalanche-weather.mdx` (entries, credits, rejected list). Schema: `join` in `docs/content/docs/dev/source-schema.mdx`. Every address below was requested with an `Origin` header on 2026-12-04.

## The avalanche overlay (`eaws-avalanche-danger`)

- **Ratings**: `https://static.avalanche.report/eaws_bulletins/{date}/{date}.ratings.json` (pyAvaCore's collection, 110 kB, `Access-Control-Allow-Origin: *`). `{ maxDangerRatings: { "FR-01": 2, "FR-01:high": 2, "FR-01:low": 1, "FR-01:am": …, "FR-01:pm": … } }`; 0 and -1 mean no rating. 517 regions of 14 countries, the 35 French massifs included (source: Météo-France's BRA XML, kept beside it as `{date}-FR.raw.xml`). Files exist from the evening before; tomorrow's file appears during the afternoon and is partial at first (3 kB at 23:00), so the app never asks for tomorrow. Summer files exist with every rating 0. Oldest day found: 2025-01-15 yes, 2020-01-15 no.
- **Per service**: `{date}-{provider}.json` is CAAML v6 (text, validTime, elevation bounds, `source.provider.website`); `{date}-{provider}.problems.json`, `.raw.*`. Provider codes: AD, AT-02, AT-05..08, CH (4.5 MB: one bulletin per region), DE-BY, ES-CT, ES-CT-L, FI, FR (95 kB), GB, IT-21/23/25/25-SO-LI/32-BZ/32-TN/34/57, IT-MeteoMont, NO, PL, PL-12, RO, SI, SK. The directory answers JSON with `Accept: application/json`. `lib/vector-join.ts` `EAWS_PROVIDERS` copies names and websites from these files.
- **Regions**: `https://static.avalanche.report/eaws-regions.pmtiles` (8.7 MB, z0-10, layers `micro-regions`, `micro-regions_elevation`, `outline`; property `id`). 751 features for 650 ids: replaced regions carry `end_date`, hence the entry's filter `["!", ["has", "end_date"]]` (632 current ids, every rated id among them). `regions.avalanches.org` (repo gitlab.com/eaws/eaws-regions, CC0) has the same as GeoJSON (16 MB, too heavy) and `micro-regions_names/{en,fr,de,…}.json`.
- **Why a join and not a baked file**: tiles carry only the id. Categories are declared on a joined property (`danger`) and rewritten at view time into `id in [...]` per class (`joinedEntry`), so the legend is static and no feature-state is needed; the card merges the row into the clicked feature's properties. Not done: the elevation limit and validity hours (they are in the per-service CAAML only; loading 25 files for a card was not worth it), tomorrow's bulletin, a date picker, the join in the QGIS plugin (the generator leaves `join` entries out).

## Météo-France (BERA)

- `public-api.meteofrance.fr/public/DPBRA/v1/...` (massif list, BRA PDF and XML): 401 without a key (portal account, token). AROME / ARPEGE WMS: 401 too. `donneespubliques.meteofrance.fr/donnees_libres/Pdf/BRA/...`: redirects to "donnée indisponible". data.gouv.fr has only the archive of past bulletins.
- Public pages per range answer 200: `meteofrance.com/meteo-montagne/{alpes-du-nord|alpes-du-sud|pyrenees|corse}/risques-avalanche`; a per-massif address (`/meteo-montagne/chablais/risques-avalanche`) is 404. The card's BERA link is the range page, by massif number (1-15, 16-23, 40-41, 64-74).

## Rasters added (group `snow-weather`, `lib/library-groups.ts`)

- GIBS, `default/default` time: `MODIS_Terra_L3_Snow_Extent_8Day` (Level8), `MODIS_Terra_L3_Snow_Cover_Monthly_Average_Pct` (Level6). The daily `MODIS_Terra_NDSI_Snow_Cover` and `VIIRS_NOAA20_NDSI_Snow_Cover` return a blank 934-byte tile over the Alps at their default day and real tiles two days back: not added.
- EUMETView WMS `view.eumetsat.int/geoserver/wms`: `msg_fes:rgb_snow` (daytime), `mtg_fd:rgb_geocolour`. CORS `*`; a 512 px request came back as JPEG whatever the format asked.
- DWD `maps.dwd.de/geoserver/dwd/wms`: `dwd:Niederschlagsradar` (0.15 s over Germany, 25 s or 504 at the composite's edge: bounds fenced to Germany), `dwd:Icon-eu_reg00625_fd_sl_TOTSNOW`, `dwd:Warnungen_Gemeinden_vereinigt`. `dwd:Radar_wn-product_1x1km_ger` answered a service exception.
- swisstopo WMTS (`wmts.geo.admin.ch/1.0.0/<layer>/default/current/3857/{z}/{x}/{y}.png`): `ch.swisstopo.hangneigung-ueber_30`, `ch.swisstopo-karto.skitouren`, `ch.swisstopo-karto.schneeschuhrouten` (3857_17), `ch.bafu.wrz-wildruhezonen_portal`, `ch.bafu.silvaprotect-lawinen` (3857_18). No `ch.slf.*` layer exists (400).
- Existing IMERG and MERRA-2 wind and temperature entries moved into the group. IGN's slope map stays in `relief`.

## Rejected

- RainViewer: first rejected (per-frame hash in tile paths, no `latest` alias); added in the second pass through a scheme of its own (below).
- OpenWeatherMap tiles: 401 without `appid`; no `SourceApiKey` for it (the type is mapboxKey, maptilerKey, cesiumIonKey, hereKey, planetKey).
- Copernicus HR-S&I: `cryo.land.copernicus.eu/wms/FSC/` 502, products behind an account. NVE Bratthet WMS: 404 at the address tried. SLF snow maps: not served. ExoLabs: commercial.
- Open-Meteo (`api.open-meteo.com/v1/forecast`, keyless, CORS `*`: snow_depth, freezing_level_height, snowfall_sum): good for a card on a clicked point, not a layer. Not built.

## Second pass, 2026-12-04: RainViewer, snow depth, Météo-France open data

Every address requested with an `Origin` header that day.

### RainViewer (added: `rainviewer://`, `lib/rainviewer.ts`)

- `https://api.rainviewer.com/public/weather-maps.json`: 200, `Access-Control-Allow-Origin: *`, `cache-control: no-cache`, 818 bytes. `{ host: "https://tilecache.rainviewer.com", radar: { past: [13 frames, 10 min apart, the last 2 h], nowcast: [] }, satellite: { infrared: [] } }`. Nowcast and satellite are empty on the free API now.
- Tile `{host}{path}/{256|512}/{z}/{x}/{y}/{color}/{smooth}_{snow}.png`: 200, CORS `*`, `cache-control: max-age=172800`. **Zoom 7 at most** (zoom 8 and up answer a 200 picture reading "Zoom Level Not Supported"). The color segment is ignored: 1, 2, 4 and 8 return byte-identical tiles (one scheme left, Universal Blue). `.webp` answers too.
- Limits: headers `x-ratelimit-limit: 500`, `x-ratelimit-window: 60` (500 tiles a minute per address), burst 300. Terms (rainviewer.com/api.html): free for personal, educational and small community use, no key, no SLA, credit "RainViewer" with a link is mandatory.
- Mechanism: a tile scheme, not a schema field. Library entry `rainviewer-radar-now` (maxzoom 7), address `rainviewer://{z}/{x}/{y}`: `lib/rainviewer.ts` reads the frame list (kept `FRAME_TTL_MS`, 5 minutes; a failed read is not kept) and fetches `{host}{path}/256/{z}/{x}/{y}/2/1_1.png` of the latest past frame (smoothed, snow colors). Registered by `lib/rainviewer-protocol.ts`, imported for its side effect by `components/LayersAndSources/MapSources.tsx` (not TerrainViewer.tsx). `lib/source-tile-urls.ts` APP_SCHEMES notes it has no public URL; the tile service refuses it as not http(s); `qgis-plugin/make_app_defaults.py` leaves it out (`VIEW_TIME_SCHEMES`). Test: `lib/rainviewer.test.ts`, fixture `lib/fixtures/rainviewer-weather-maps.json`. Tiles MapLibre already holds keep their frame until the overlay is switched off and on. The frames do not fit the dated schema cheaply: its ticks are days (labels, the timeline's scale), the frames are 13 ten-minute steps. Follow-up: a frame slider of its own.

### Snow depth as tiles

Added (all keyless, CORS, 200 on a real request, re-checked with an `Origin` header when the entries were written; ids `can-eccc-gdps-snow-depth`, `can-eccc-hrdps-snow-depth`, `can-eccc-caldas-snow-depth`, `usa-noaa-nohrsc-snow-depth`, `usa-noaa-nohrsc-swe`, `nasa-gibs-smap-snow-mass`, `fin-syke-snow-water-equivalent`, `nor-nve-steepness-runout`; QGIS plugin 0.12.15):

- ECCC GeoMet WMS `https://geo.weather.gc.ca/geomet` (CORS `*`, licence: Environment and Climate Change Canada Data Servers End-use Licence, attribution): `GDPS_15km_SnowDepth` (world, 15 km, the hour's forecast step of the global model, default time = now), `HRDPS.CONTINENTAL_SD` (Canada and the northern US, 2.5 km), `CaLDAS-NSRPS_2.5km_SnowDepth` (analysis, 2.5 km, same area). Style SNOWDEPTH-LINEAR: 1 to 95 cm and over, dark blue to dark red; nothing drawn under 1 cm. Also there, not added: `RDPS_10km_SnowDepth`, the `…SnowWaterEquiv` twins, CAPS (experimental).
- NOAA NOHRSC (SNODAS) `https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer/export` with `layers=show:3` (snow depth) or `show:7` (snow water equivalent): contiguous US and southern Canada, 1 km, daily, CORS echoes the origin, public domain. Legend in inches. Its WMSServer answered a blank 888-byte tile for the same box: use `export`.
- NASA GIBS `SMAP_L4_Snow_Mass` (default 2026-11-30, real tile over the Alps, Level6, 9 km, kg/m², daily, 3 to 4 days behind). Land without snow is drawn gray, opaque.
- SYKE `https://paikkatiedot.ymparisto.fi/geoserver/vespa/wms` layer `vespa:finnlumi_absoluteValue` (snow water equivalent, Finland, CORS `*`): its default time is the END of the forecast (today + 6 days), classes 5, 20, 40, 80, 130, 180, 230 mm.
- NVE steepness and runout tiles answer after all: `https://gis3.nve.no/arcgis/rest/services/wmts/Bratthet_med_utlop_2024/MapServer/tile/{z}/{y}/{x}` (Web Mercator cache, Norway and Svalbard, CORS echoes the origin; level 16 answers, 17 is 404, so maxzoom 16). Its legend service gives only class numbers (slope 1-6, runout reaches short/medium/long).

Rejected:

- GIBS: `AMSRU2_Snow_Water_Equivalent_*` stop at 2025-09-01 (default is a summer day), `AMSRUE_*` and `AMSRE_Snow_Depth_Over_Ice` at 2011, `MERRA2_Snow_Depth_Over_Glaciated_Surface_Monthly` is glaciers only. No GLDAS or SNODAS layer.
- DWD GeoServer: no snow depth layer (only `TOTSNOW` accumulated snowfall, already listed, and climate normals of snow days). swisstopo WMTS: no snow depth, no `ch.slf.*`; `ch.meteoschweiz.*` is hail and climate normals. FMI open WMS, EUMETView, ECMWF's public WMS (`eccharts.ecmwf.int/wms/?token=public`, 679 names): no snow depth layer. GeoSphere Austria SNOWGRID: a data API (`dataset.api.hub.geosphere.at`, grid subsets as NetCDF or GeoJSON), no tiles or WMS. NVE seNorge snow depth: grid values through `gts.nve.no/api/GridTimeSeries` (points), `XgeoClassified1` is stations; no keyless WMS found (the seNorge WMS addresses tried: 400 or no answer). SMHI: no WMS at the addresses tried (404, 418). Copernicus (ERA5-Land snow depth on CDS, CLMS snow water equivalent): files behind an account. C-SNOW (Sentinel-1 snow depth, KU Leuven): files only.

### Météo-France open data, precisely

- Open since 2024-01-01 under Licence Ouverte 2.0 (Etalab). Open does not mean keyless.
- **Keyed (free account on `portail-api.meteofrance.fr`, API key or a token to renew every hour)**: every `public-api.meteofrance.fr` route answered 401 without credentials: `DPBRA/v1/massif/BRA` (the day's BERA per massif, XML or PDF) and `liste-massifs`, the AROME and ARPEGE WMS and WCS, `DPRadar` (5-minute radar mosaic), `DPVigilance` (the live vigilance map). CORS `*` on the 401, so a browser call with the user's key would work.
- **Keyless on meteo.data.gouv.fr (128 datasets, files on OVH object storage, CORS `*`)**: AROME 0.01° and 0.025°, ARPEGE, wave and surge models as **GRIB2 only** (`meteofrance-pnt.s3.rbx.io.cloud.ovh.net/pnt/{run}/arome/001/HP1/…`, kept 14 days): no keyless WMS or WMTS. Station climatology (6 min to monthly), the snow station network (`data/OBS/NIVOSE/nivo_{year}.csv.gz`), the snowpack model per massif (`data/REF_CC/NIVO/donnees_nivologiques_{year}.csv.gz`, daily), vigilance archive, Coméphore radar reanalysis. Radar and vigilance in real time point to the keyed API.
- **BERA keyless, a day late**: `https://meteofrance.s3.sbg.io.cloud.ovh.net/data/BULLETIN/BRA/{yyyy}/{mm}/{dd}/xml/{Massif}_{yyyymmddHHMMSS}.xml` (and `/pdf/`), listed with `?prefix=data/BULLETIN/BRA/2026/12/&list-type=2`, CORS `*`. The bulletin issued 2026-12-02 16:00 (valid for the 3rd) was uploaded 2026-12-03 15:57: it arrives when its day ends, so it is an archive, not the day's bulletin. `liste-massifs-2026.geojson` (massif polygons) is in the same dataset. `donneespubliques.meteofrance.fr` (the old keyless BRA PDFs): still redirects to "donnée indisponible".
- The day's danger number per massif stays keyless through avalanche.report's collection (the overlay above).
- An optional Météo-France key in the app would unlock: the day's BERA per massif (full XML: text, rose of aspects, snow depth by elevation, PDF link) in the region's card, AROME and ARPEGE as WMS overlays (snow, wind, freezing level, 1.3 km), the 5-minute radar mosaic. Cost: a new `SourceApiKey`, and the hourly token (an API key of the portal's "API Key" type avoids it).
