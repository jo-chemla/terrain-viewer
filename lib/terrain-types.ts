// The ids of the built-in Worldwide Defaults (BUILTIN_TERRAIN_SOURCES in
// lib/terrain-sources.ts). Any other terrain source id is a string.
export type TerrainSource = "mapterhorn" | "maptiler" | "aws" | "mapbox" | "esri" | "cesium"


export const HILLSHADE_METHODS = [
  "standard",
  "combined",
  "igor",
  "basic",
  "aspect-multidir",
  "multidir-colors",
  "duotone-nw-ne"
] as const
