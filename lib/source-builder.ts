// Shared tile-source URL/config builder for both terrain (raster-dem) and basemap
// (raster) sources, given a source `type`. Consolidates what used to be two
// independently-drifting implementations: the terrain-only `cogTileUrl` and an inline
// COG-vs-titiler branch duplicated in RasterBasemapSource.
import { appendNodataMarkers, type NodataConfig } from "./nodata"
import { buildVrtUrl, isCellRoutedUrl } from "./vrt-protocol"
import { buildEpsg3395Url, buildEpsg4326Url } from "./epsg3395-protocol"
import { fillKeyPlaceholders } from "./key-placeholders"
import { TITILER_CACHE_KEY } from "@/lib/titiler-health"

// titiler's terrainrgb algorithm can encode masked (nodata) pixels as a
// chosen height instead of leaving them transparent - a transparent pixel is
// premultiplied to RGB 0 on decode, i.e. the Terrain-RGB floor, -10000 m,
// which drew a 10 km cliff and a pit along every nodata edge. `nodata_height`
// does server-side, for free, what this app used to do by decoding and
// re-encoding every tile in the browser (the retired demfix:// protocol);
// `return_mask=false` then drops the now-pointless alpha channel (~9%
// smaller tiles, measured on a Bhotekoshi tile).
//
// Omitted when the app decodes the tile itself (the client-side viz modes
// and the difference source, see `forClientDecode`): those need the mask to
// tell a hole from real ground, and they decode the tile anyway.
const TITILER_FLAT_NODATA = `&algorithm_params=${encodeURIComponent(JSON.stringify({ nodata_height: 0 }))}&return_mask=false`

export type RasterSourceType =
  | "dem-diff"
  | "cog"
  | "vrt"
  | "tilejson"
  | "terrarium"
  | "terrainrgb"
  | "tms"
  | "wms"
  | "wmts"
  | "wms-raw"
  | "lerc"
  | "quantized-mesh"

/** The pixels MapLibre draws a tile of a raster source at: the entry's own
 *  `tileSize` for an XYZ / TMS template whose tiles are 512 px (TimeAtlas's
 *  Venice maps: at 256 the view asks four times the tiles, each half a
 *  megabyte), 256 for everything else (a WMS template states its own size,
 *  a COG or a TileJSON brings its own). */
export function rasterTileSize(source: { type?: string; tileSize?: number } | null | undefined): number {
  return source?.type === "tms" && source.tileSize === 512 ? 512 : 256
}

export function buildRasterTileSource(params: {
  url: string
  type: RasterSourceType
  useCogProtocol: boolean
  titilerEndpoint: string
  scheme?: "xyz" | "tms"
  /** Elevation (raster-dem) sources need titiler's terrainrgb algorithm + the
   *  cog:// protocol's "#dem" hash (selects the DEM color function); plain
   *  raster imagery sources need neither. */
  isDem?: boolean
  /** Out-of-coverage floor/fill in metres (lib/nodata.ts). Only the float32dem
   *  branch consumes these — the cog:// branch carries them via the protocol's
   *  color function instead, since a `cog://` URL is just the file's address. */
  nodata?: NodataConfig
  /** titiler `nodata=` override for the cog/vrt titiler branches; see
   *  CustomTerrainSource.titilerNodata. Unset keeps the historical defaults. */
  titilerNodata?: number
  /** True when THIS app decodes the returned tile (client viz modes, the
   *  difference source) rather than handing it to maplibre: titiler then
   *  keeps its nodata mask, which those decoders read as a validity flag.
   *  See TITILER_FLAT_NODATA. */
  forClientDecode?: boolean
  /** A class raster (land cover codes with a colour table): titiler reads and
   *  warps it with nearest neighbour. Bilinear averages two class codes into a
   *  third that is another class or not in the table at all, which drew holes
   *  along every class edge (Copernicus LC100, measured 2026-11-21). */
  categorical?: boolean
}): { url: string } | { tiles: string[]; scheme?: "xyz" | "tms" } {
  const { type, useCogProtocol, titilerEndpoint, scheme, isDem, nodata, titilerNodata, forClientDecode, categorical } = params
  const kernel = categorical ? "nearest" : "bilinear"
  const url = fillKeyPlaceholders(params.url)

  switch (type) {
    case "tilejson":
      // MapLibre natively fetches and parses the TileJSON manifest (tiles array,
      // minzoom/maxzoom) — no protocol or titiler involvement needed.
      return { url }

    case "cog":
      // reproject=bilinear: titiler's `resampling` only covers the read (overview
      // decimation); the warp from the file's CRS to Web Mercator has its own
      // kernel, `reproject`, and it defaults to nearest - which drew every 30 m
      // cell of an EPSG:4674/4326 DEM as a cross-hatched staircase at z13+
      // (measured: second-difference roughness 2.6 m nearest vs 0.27 m bilinear).
      return useCogProtocol
        ? { url: `cog://${url}${isDem ? "#dem" : ""}` }
        : {
            tiles: [
              isDem
                ? // encodeURIComponent: a float32 sentinel like 3.4e38 stringifies as
                  // "3.4e+38", and a raw "+" in a query string is a space.
                  `${titilerEndpoint}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?${TITILER_CACHE_KEY}&nodata=${encodeURIComponent(String(titilerNodata ?? 0))}&resampling=bilinear&reproject=bilinear&algorithm=terrainrgb&url=${encodeURIComponent(url)}${forClientDecode ? '' : TITILER_FLAT_NODATA}`
                : `${titilerEndpoint}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?${TITILER_CACHE_KEY}&resampling=${kernel}&reproject=${kernel}&url=${encodeURIComponent(url)}`,
            ],
          }

    case "vrt":
      // In-browser: lib/vrt-protocol.ts parses the VRT's own XML index and
      // Range-reads the source COGs it points at, which is the same
      // intersect/read/composite GDAL's VRT driver does for titiler below.
      // A source can still pin itself to titiler (cogViaTitiler) when its
      // sources have no CORS, or when a tile spans too many files. A gem15://
      // or openbuildings:// URL is not a file titiler could open, so it stays
      // on vrt:// whatever the toggle; for gem15 the toggle travels inside
      // the URL and the reader asks titiler cell by cell.
      if (useCogProtocol || isCellRoutedUrl(url)) return { tiles: [buildVrtUrl(url, !useCogProtocol)] }
      return {
        tiles: [
          `${titilerEndpoint}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?${TITILER_CACHE_KEY}&nodata=${encodeURIComponent(String(titilerNodata ?? -999))}&resampling=bilinear&reproject=bilinear&algorithm=terrainrgb&url=vrt:///vsicurl/${encodeURIComponent(url)}${forClientDecode ? '' : TITILER_FLAT_NODATA}`,
        ],
      }

    case "lerc":
      // An ArcGIS tiled elevation service: LERC-compressed float rasters, one
      // per tile, decoded in the browser (lib/lerc-protocol.ts). The template
      // keeps its own placeholders - ArcGIS orders them z/y/x, which maplibre
      // substitutes the same as any other order. There is no titiler
      // alternative: the service's exportImage endpoint only answers
      // anonymously from a ~2.5 km overview, so the tile pyramid is the only
      // way to reach real resolution.
      return { tiles: [`lerc://${url.replace(/^https?:\/\//, "")}`] }

    case "quantized-mesh":
      // Cesium terrain TINs, rasterised to a grid in the browser (see
      // lib/quantized-mesh-protocol.ts). The tile placeholders stay maplibre's
      // own Web Mercator ones; the protocol maps them onto quantized mesh's
      // geographic tiling itself, since the two schemes do not line up.
      // The placeholders are appended here rather than stored on the source:
      // an ion entry's url is just "ion/<assetId>", and a bare
      // quantized-mesh://ion/1 has no tile for the protocol to resolve.
      return { tiles: [`quantized-mesh://${url.replace(/^https?:\/\//, "").replace(/\/$/, "")}${/\{z\}/.test(url) ? "" : "/{z}/{x}/{y}"}`] }

    case "wms-raw":
      if (useCogProtocol) {
        // geomatico's cogProtocol reads a real COG file directly — it can't stream a
        // live WMS endpoint, so geomatico mode always goes through the client-side
        // float32dem:// protocol (decoded by float32demProtocol), regardless of what
        // FORMAT the source's own GetMap URL requests.
        // The nodata pair rides along as URL markers — float32demProtocol gets a
        // URL and nothing else — and is stripped again before the GetMap goes out.
        return { tiles: [appendNodataMarkers(`float32dem://${url.replace(/^https?:\/\//, "")}`, nodata ?? {})] }
      }
      // Titiler mode: GDAL's WMS minidriver (the `WMS:` connection-string prefix)
      // lets titiler/GDAL treat the live WMS service as a single addressable raster
      // dataset — the same trick the VRT case below uses (vrt:///vsicurl/) — so
      // titiler handles reprojection/windowing server-side per z/x/y tile instead of
      // this app hand-rolling per-tile GetMap+bbox requests itself.
      return {
        tiles: [
          `${titilerEndpoint}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?${TITILER_CACHE_KEY}&nodata=0&resampling=bilinear&reproject=bilinear&algorithm=terrainrgb&url=${encodeURIComponent(`WMS:${url}`)}${forClientDecode ? '' : TITILER_FLAT_NODATA}`,
        ],
      }

    // terrarium / terrainrgb / tms / wms / wmts: already a plain XYZ/WMS tile
    // template — nothing to route through titiler or a custom protocol. One
    // exception: an `epsg3395://` template (Yandex: tiles cut in World
    // Mercator) is wrapped for the protocol that resamples its rows onto
    // Web Mercator (lib/epsg3395-protocol.ts); likewise `epsg4326://`, tiles
    // on the geographic WGS84 grid (an ArcGIS Online cache in 4326).
    default:
      if (/^epsg3395:\/\//.test(url)) return { tiles: [buildEpsg3395Url(url.replace(/^epsg3395:\/\//, ""))] }
      if (/^epsg4326:\/\//.test(url)) return { tiles: [buildEpsg4326Url(url.replace(/^epsg4326:\/\//, ""))] }
      return { tiles: [url], ...(scheme === "tms" ? { scheme } : {}) }
  }
}
