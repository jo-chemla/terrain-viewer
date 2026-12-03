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

- RainViewer: keyless, CORS, but tile paths hold a per-frame hash from `api.rainviewer.com/public/weather-maps.json`; no `latest` alias (400). Would need a resolver.
- OpenWeatherMap tiles: 401 without `appid`; no `SourceApiKey` for it (the type is mapboxKey, maptilerKey, cesiumIonKey, hereKey, planetKey).
- Copernicus HR-S&I: `cryo.land.copernicus.eu/wms/FSC/` 502, products behind an account. NVE Bratthet WMS: 404 at the address tried. SLF snow maps: not served. ExoLabs: commercial.
- Open-Meteo (`api.open-meteo.com/v1/forecast`, keyless, CORS `*`: snow_depth, freezing_level_height, snowfall_sum): good for a card on a clicked point, not a layer. Not built.
