// @iconem/maplibre-dem-formats: what the format entries share. Import a
// format from its own entry, so that only its library is bundled:
//   import { geotiffDem } from "@iconem/maplibre-dem-formats/geotiff"
//   import { lercDem } from "@iconem/maplibre-dem-formats/lerc"
//   import { quantizedMeshDem } from "@iconem/maplibre-dem-formats/quantized-mesh"
//   import { vrtDem } from "@iconem/maplibre-dem-formats/vrt"
export { createFormat, decodedTile, TileNotFound, type DemFormat, type ElevationRaster, type FormatDefinition, type FormatOptions, type FormatSource, type MapLibreProtocols, type MapWithSources } from "./format.ts"
export { terrariumPixels, terrariumPixelsHolesAtZero, writeTerrariumBytes } from "./terrarium.ts"
export { isSentinel, resolveNodata, SENTINEL_MAGNITUDE, type NodataConfig } from "./nodata.ts"
