// Elevation in and out of tile colours (Terrarium, Mapbox Terrain-RGB, custom
// factors): the code lives in packages/dem-core (@iconem/dem-core); this
// module keeps the app's import path.
export {
  elevationToTerrainrgb, writeTerrarium, pixelView, writeTerrariumPx, terrariumTile, writeTerrainrgbPx, writeTerrainrgb,
  elevationToTerrarium, terrainrgbToElevation, terrariumToElevation, TERRARIUM_FACTORS, TERRAIN_RGB_FACTORS,
  resolveCustomEncoding, type CustomRgbEncoding,
} from "@iconem/dem-core"
