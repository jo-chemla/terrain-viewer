// A Float32 GeoTIFF as terrain: a file (a COG by address), or a service that
// answers one for any box (a WMS GetMap, a WCS GetCoverage, an ArcGIS
// ImageServer exportImage).
//
//   import { geotiffDem } from "@iconem/maplibre-dem-formats/geotiff"
//   const cog = geotiffDem(maplibregl, { url: "https://example.org/dem.tif", maxzoom: 14 })
//   map.addSource("dem", cog.source)
//   map.setTerrain({ source: "dem" })
//   const slope = analysisMode(maplibregl, cog.dem, { type: "slope" })
//
// A service: the address holds `{bbox-epsg-3857}` where the box goes, and
// WIDTH and HEIGHT equal to `tileSize`:
//   geotiffDem(maplibregl, { url: "https://example.org/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=dem&FORMAT=image/geotiff&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256", nodataFloor: -20, nodataFill: 0 })
import { createFormat, type DemFormat, type FormatOptions, type MapLibreProtocols } from "./format.ts"
import { fetchFloat32Raster, type Float32RequestOptions } from "./geotiff-service.ts"
import { geotiffInfo, openGeotiff, readGeotiffTile, type GeotiffFile, type GeotiffFileOptions, type GeotiffInfo } from "./geotiff-file.ts"

export interface GeotiffDemOptions extends FormatOptions, GeotiffFileOptions, Omit<Float32RequestOptions, "signal"> {
  /** A GeoTIFF's address, its bytes (ArrayBuffer, Blob or File), or a
   *  service's request with `{bbox-epsg-3857}` in it. */
  url: string | ArrayBuffer | Blob
}

export interface GeotiffDem extends DemFormat {
  /** A file's extent and zooms, read from its header (`bounds`, `minzoom`,
   *  `maxzoom` to give a later source); null for a service. */
  info(): Promise<GeotiffInfo | null>
}

const EARTH_RADIUS = 6378137

/** The box of a Web Mercator tile as `minX,minY,maxX,maxY` metres: what
 *  MapLibre puts in place of `{bbox-epsg-3857}`. */
export function tileBboxEPSG3857(x: number, y: number, z: number): string {
  const size = 1 << z
  const resolution = (2 * Math.PI * EARTH_RADIUS / 256) / size
  const merc = (px: number) => px * resolution - Math.PI * EARTH_RADIUS
  const flippedY = size - y - 1
  return `${merc(x * 256)},${merc(flippedY * 256)},${merc((x + 1) * 256)},${merc((flippedY + 1) * 256)}`
}

export function geotiffDem(maplibregl: MapLibreProtocols, options: GeotiffDemOptions): GeotiffDem {
  const { url } = options
  const tileSize = options.tileSize ?? 256
  const service = typeof url === "string" && url.includes("{bbox-epsg-3857}")
  let file: Promise<GeotiffFile> | null = null
  const opened = () => (file ??= openGeotiff(url).catch((error) => { file = null; throw error }))
  const format = createFormat(maplibregl, {
    kind: "geotiff",
    read: service
      ? (z, x, y, signal) => fetchFloat32Raster((url as string).replace("{bbox-epsg-3857}", tileBboxEPSG3857(x, y, z)), {
        supersample: options.supersample, wcs2: options.wcs2, nodataFloor: options.nodataFloor, nodataFill: options.nodataFill,
        onHostResult: options.onHostResult, signal,
      })
      : async (z, x, y, signal) => readGeotiffTile(await opened(), z, x, y, tileSize, options, signal),
  }, options)
  return Object.assign(format, {
    info: async () => (service ? null : geotiffInfo(await opened(), tileSize, options.maxReadPixels)),
  })
}

export { fetchFloat32Raster, type Float32RequestOptions } from "./geotiff-service.ts"
export { openGeotiff, readGeotiffTile, geotiffInfo, type GeotiffFile, type GeotiffFileOptions, type GeotiffInfo } from "./geotiff-file.ts"
export { readRastersSparse, allowSparseBlocks } from "./geotiff-sparse.ts"
export type { DemFormat, ElevationRaster, FormatOptions, FormatSource, MapLibreProtocols, MapWithSources } from "./format.ts"
