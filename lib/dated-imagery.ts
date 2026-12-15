// The dated imagery sources, entries of the shared schema (DatedImagerySource
// in lib/source-schema.ts): for each, the catalog of dates at a place, the
// tiles of a date and the ceiling. The map's basemap (RasterBasemapSource),
// the multi-date export (lib/historical-export-sources.ts), the timeline's
// fixed date lists and the MCP server's imagery_dates read them from here.
// The national and regional series (an agency's flights, Google Earth
// Timelapse, Planetary Computer's mosaics) are dated sources too, in the
// library section: NATIONAL_DATED_SOURCES (lib/national-dated.ts), found by
// the same lookup. So are the STAC catalogs (OpenAerialMap, Maxar Open
// Data, Planetary Computer's Sentinel-2...): STAC_DATED_SOURCES
// (lib/stac-dated.ts), one adapter configured per catalog.
//
// Not here: the per-place live walks the timeline runs as React hooks
// (useWaybackItemsWithLocalChanges, useGeHistoricalDates, useBingCaptureDate:
// debounced, cached, progressive), and the dynamic attribution hooks
// (useWaybackDynamicAttribution, useGeHistoricalDynamicAttribution,
// useBingDynamicAttribution); listDates is their one-shot equivalent.
// Ids are the URL's (?historicalActiveSourceA=wayback) and never change.
import type { DatedImagerySource, DatedImageryTick, SourceKeys } from "./source-schema"
import { STATIC_BASEMAP_ATTRIBUTIONS } from "./basemap-attribution"
import { builtinBasemap } from "./basemap-sources"
import { listWaybackTicksInRange, waybackTileUrl, type WaybackItem } from "./wayback"
import { syntheticHlsTicks, hlsTileUrl } from "./hls"
import { listGeHistoricalTicksInRange, geHistoricalTileSource, fetchGeHistoricalTileBlob } from "./ge-historical"
import { planetMonthlyTicks, planetTileUrl, PLANET_TILE_SIZE, PLANET_MAXZOOM } from "./planet"
import { planetProtocolUrl, planetTileBlobFetcher } from "./planet-tiles"
import { eoxS2CloudlessTicks, eoxS2CloudlessTileUrl, EOX_S2_TILE_SIZE, EOX_S2_MAXZOOM } from "./eox-s2-cloudless"
import { fetchBingCaptureDate, toQuadkey } from "./bing"
import { NATIONAL_DATED_SOURCES } from "./national-dated"
import { STAC_DATED_SOURCES } from "./stac-dated"

const inRange = (startMs: number, endMs: number) => (t: DatedImageryTick) => t.dateMs >= startMs && t.dateMs <= endMs
const BING_URL_BASE = "https://t.ssl.ak.tiles.virtualearth.net/tiles/a"
const BING_URL_SUFFIX = ".jpeg?g=14603&n=z&prx=1"
const todayUtc = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) }

export const DATED_IMAGERY_SOURCES: readonly DatedImagerySource[] = [
  {
    id: "wayback", name: "Esri World Imagery Wayback", shortName: "Wayback", kind: "raster", section: "defaults",
    description: "Every archived release of Esri World Imagery since 2014; the dates are the real capture dates per tile, one per distinct capture.",
    infoUrl: "https://livingatlas.arcgis.com/wayback/",
    granularity: "capture", realDates: true, historicalEntry: true,
    tileSize: 256, maxzoom: 19, attribution: STATIC_BASEMAP_ATTRIBUTIONS.wayback,
    licence: builtinBasemap("esri")!.licenseName, licenceUrl: builtinBasemap("esri")!.licenseUrl,
    fileStem: "esri-wayback", exportLabel: "Esri Wayback",
    listDates: async ({ lat, lng, zoom }, startMs, endMs) =>
      (await listWaybackTicksInRange(lat, lng, zoom, startMs, endMs)).map((t) => ({ dateMs: t.dateMs, label: t.label, ref: t.item })),
    // The release, not the date, names the tiles: the map resolves a date to
    // the release serving it at the place (useResolvedWaybackRelease).
    tiles: ({ ref }) => (ref ? { tiles: [waybackTileUrl(ref as WaybackItem)], tileSize: 256, maxzoom: 19 } : null),
  },
  {
    id: "hls", name: "NASA Harmonized Landsat Sentinel-2", shortName: "HLS", kind: "raster", section: "defaults",
    description: "Monthly true-colour mosaics of HLS, each the granules of a 30-day window around the date (titiler-cmr). The dates are a monthly cadence, not captures found at the place.",
    infoUrl: "https://hls.gsfc.nasa.gov/",
    // Two products, one per sensor: the mosaics mix both.
    citation: "Neigh, C., Ju, J., Roger, J.-C., Skakun, S., Vermote, E., Claverie, M., Dungan, J., Yin, Z., Freitag, B., & Justice, C. (2021). HLS Sentinel-2 Multi-spectral Instrument Surface Reflectance Daily Global 30m v2.0 (https://doi.org/10.5067/HLS/HLSS30.002) and HLS Operational Land Imager Surface Reflectance and TOA Brightness Daily Global 30m v2.0 (https://doi.org/10.5067/HLS/HLSL30.002). NASA Land Processes Distributed Active Archive Center.",
    doi: "10.5067/HLS/HLSS30.002",
    granularity: "month", realDates: false, historicalEntry: true,
    tileSize: 256, maxzoom: 16, attribution: STATIC_BASEMAP_ATTRIBUTIONS.hls,
    licence: "NASA open data (no restrictions)", licenceUrl: "https://earthdata.nasa.gov/engage/open-data-services-software-policies",
    fileStem: "nasa-hls", exportLabel: "HLS",
    fixedDates: () => syntheticHlsTicks(),
    listDates: async (_p, startMs, endMs) => syntheticHlsTicks().filter(inRange(startMs, endMs)),
    tiles: ({ dateMs }) => (dateMs ? { tiles: [hlsTileUrl(dateMs)], tileSize: 256, maxzoom: 16 } : null),
  },
  {
    id: "ge-historical", name: "Google Earth Historical", shortName: "GE Historical", kind: "raster", section: "defaults",
    description: "Every dated capture Google Earth holds at the place, read from its own quadtree packets.",
    infoUrl: "https://earth.google.com/",
    granularity: "capture", realDates: true, historicalEntry: true,
    // A view's basemap only: no overlay layer reads its tiles.
    overlay: false,
    tileSize: 256, maxzoom: 23, attribution: STATIC_BASEMAP_ATTRIBUTIONS["ge-historical"],
    attributionNote: "Add the imagery provider shown under Source Info for your view and date, as in \"Google Earth, Maxar Technologies\".",
    licence: builtinBasemap("google")!.licenseName, licenceUrl: builtinBasemap("google")!.licenseUrl,
    fileStem: "google-earth", exportLabel: "GE Historical",
    listDates: async ({ lat, lng, zoom }, startMs, endMs) => listGeHistoricalTicksInRange(lat, lng, zoom, startMs, endMs),
    // No date yet (a fresh activation, date 0): today as the target, which
    // the protocol turns into the newest capture on or before it.
    tiles: ({ dateMs }, opts) => {
      const target = dateMs || todayUtc()
      const spec = geHistoricalTileSource(target, opts?.hd)
      return {
        tiles: spec.tiles, tileSize: spec.tileSize, maxzoom: spec.maxzoom,
        // gehist:// is not a scheme fetch accepts: an export goes through this.
        fetchTileBlob: (z, x, y, signal) => fetchGeHistoricalTileBlob(z, x, y, target, signal),
      }
    },
  },
  {
    id: "planet", name: "Planet Global Monthly Basemaps", shortName: "Planet", kind: "raster", section: "defaults",
    description: "Planet's monthly global mosaics, from 2020, two months behind; needs a Planet key.",
    infoUrl: "https://www.planet.com/",
    apiKey: "planetKey",
    granularity: "month", realDates: true, historicalEntry: true,
    tileSize: PLANET_TILE_SIZE, maxzoom: PLANET_MAXZOOM, attribution: STATIC_BASEMAP_ATTRIBUTIONS.planet,
    attributionNote: "Add the year of the image: \"Image © 2026 Planet Labs PBC\".",
    licence: "Planet terms of your own plan", licenceUrl: "https://support.planet.com/hc/en-us/articles/115006038627",
    fileStem: "planet", exportLabel: "Planet",
    fixedDates: (keys) => (keys.planetKey ? planetMonthlyTicks() : []),
    listDates: async (_p, startMs, endMs, keys) => (keys.planetKey ? planetMonthlyTicks().filter(inRange(startMs, endMs)) : []),
    // The map reads planet:// (the key stays in the protocol, and out of the
    // tile cache's key); an export fetches through the same protocol and
    // keeps the https template for its GDAL script.
    tiles: ({ dateMs }, opts) => {
      if (!dateMs || !opts?.keys?.planetKey) return null
      return {
        tiles: [planetProtocolUrl(dateMs)], urlTemplate: planetTileUrl(dateMs, opts.keys.planetKey),
        fetchTileBlob: planetTileBlobFetcher(dateMs), tileSize: PLANET_TILE_SIZE, maxzoom: PLANET_MAXZOOM,
      }
    },
  },
  {
    id: "eox-s2", name: "EOX Sentinel-2 Cloudless", shortName: "EOX S2", kind: "raster", section: "defaults",
    description: "EOX's yearly cloudless Sentinel-2 mosaics, one per published year.",
    infoUrl: "https://s2maps.eu/",
    granularity: "year", realDates: true, historicalEntry: true,
    tileSize: EOX_S2_TILE_SIZE, maxzoom: EOX_S2_MAXZOOM, attribution: STATIC_BASEMAP_ATTRIBUTIONS["eox-s2"],
    attributionNote: "End with the mosaic's year, \"Sentinel data 2024)\"; 2018 reads \"2017 & 2018\" and 2016 \"2016 & 2017\".",
    licence: "CC BY-NC-SA 4.0 (2018 onwards), CC BY 4.0 (2016); commercial licence sold by EOX", licenceUrl: "https://cloudless.eox.at/license-non-commercial",
    fileStem: "eox-sentinel2", exportLabel: "EOX Sentinel-2",
    fixedDates: () => eoxS2CloudlessTicks(),
    listDates: async (_p, startMs, endMs) => eoxS2CloudlessTicks().filter(inRange(startMs, endMs)),
    tiles: ({ dateMs }) => (dateMs ? { tiles: [eoxS2CloudlessTileUrl(new Date(dateMs).getUTCFullYear())], tileSize: EOX_S2_TILE_SIZE, maxzoom: EOX_S2_MAXZOOM } : null),
  },
  {
    id: "bing", name: "Bing Aerial", shortName: "Bing", kind: "raster", section: "defaults",
    description: "Bing's one current mosaic; its capture date at the place is read from the tile's own headers.",
    infoUrl: "https://www.bing.com/maps",
    granularity: "current", realDates: true, historicalEntry: false,
    tileSize: 256, maxzoom: 21, attribution: STATIC_BASEMAP_ATTRIBUTIONS.bing,
    licence: builtinBasemap("bing")!.licenseName, licenceUrl: builtinBasemap("bing")!.licenseUrl,
    fileStem: "bing", exportLabel: "Bing (current)",
    // One tick whatever the range: the current mosaic, dated by its capture
    // date at the place when Bing reports one ("latest" otherwise).
    listDates: async ({ lat, lng, zoom }) => {
      const { dateMs } = await fetchBingCaptureDate(lat, lng, zoom)
      return [{ dateMs: dateMs ?? Date.now(), label: dateMs ? new Date(dateMs).toISOString().slice(0, 10) : "latest" }]
    },
    tiles: () => ({
      tiles: [`${BING_URL_BASE}{quadkey}${BING_URL_SUFFIX}`],
      buildTileUrl: (z, x, y) => `${BING_URL_BASE}${toQuadkey(x, y, z)}${BING_URL_SUFFIX}`,
      quadkeyUrlTemplate: `${BING_URL_BASE}{quadkey}${BING_URL_SUFFIX}`,
      tileSize: 256, maxzoom: 21,
    }),
  },
]

export { NATIONAL_DATED_SOURCES, STAC_DATED_SOURCES }
/** The timeline's own sources, then the national and regional series, then
 *  the STAC catalogs. */
export const ALL_DATED_IMAGERY_SOURCES: readonly DatedImagerySource[] = [...DATED_IMAGERY_SOURCES, ...NATIONAL_DATED_SOURCES, ...STAC_DATED_SOURCES]
const BY_ID = new Map(ALL_DATED_IMAGERY_SOURCES.map((s) => [s.id, s]))

/** A dated source by id (a built-in, a national series or a STAC catalog), or undefined. */
export function findDatedImagery(id: string | null | undefined): DatedImagerySource | undefined {
  return id ? BY_ID.get(id) : undefined
}

/** The dates of a source known without a request, for the timeline. */
export function fixedDatedTicks(id: string, keys: SourceKeys): DatedImageryTick[] {
  return findDatedImagery(id)?.fixedDates?.(keys) ?? []
}
