// The vector tile encoder lives in packages/maplibre-dem-modes
// (src/mvt-encode.ts, exported by @iconem/maplibre-dem-modes/isolines);
// the app's files keep importing it from here.
export { encodeVectorTile, GeomType, type PropertyValue, type VectorTileFeature, type VectorTileLayer, type VectorTileInput } from "@iconem/maplibre-dem-modes/isolines"
