// The app's own tile computations, bundled for Node by build.mjs into
// generated/app-render.mjs for the tile service's direct engine
// (direct.mjs): the derived-mode and lighting protocols, the paint
// functions of the map's layers, and the per-mode colour settings. One
// source of truth: a direct tile is computed by the code the map runs.
export { buildSlopeProtocolUrl, slopeProtocol } from "../lib/slope-protocol"
export { buildAspectProtocolUrl, aspectProtocol } from "../lib/aspect-protocol"
export { buildTriProtocolUrl, triProtocol } from "../lib/tri-protocol"
export { buildCurvatureProtocolUrl, curvatureProtocol, CURVATURE_ENCODE_SCALE } from "../lib/curvature-protocol"
export { buildTpiProtocolUrl, tpiProtocol } from "../lib/tpi-protocol"
export { buildRoughnessProtocolUrl, roughnessProtocol } from "../lib/roughness-protocol"
export { buildBlobnessProtocolUrl, blobnessProtocol } from "../lib/blobness-protocol"
export { buildLrmProtocolUrl, lrmProtocol, lrmMetricOf, LRM_METRIC_DEFAULT_SCALES, LRM_METRIC_DEFAULT_WEIGHTS } from "../lib/lrm-protocol"
export { buildSvfProtocolUrl, svfProtocol } from "../lib/svf-protocol"
export { buildOpennessProtocolUrl, opennessProtocol } from "../lib/openness-protocol"
export { buildLocalDominanceProtocolUrl, localDominanceProtocol } from "../lib/local-dominance-protocol"
export { buildMatcapProtocolUrl, matcapProtocol } from "../lib/matcap-protocol"
export { buildPhongProtocolUrl, phongProtocol } from "../lib/phong-protocol"
export { buildShadowProtocolUrl, shadowProtocol } from "../lib/shadow-protocol"
// The building footprints the building shadows sweep (BuildingShadowLayer.tsx),
// from any vector source with heights (buildings.mjs picks it): the app's
// own tile reader, the Library's vector sources, the shared PMTiles readers.
export { openBuildingSource, requestBuildingTile as requestBuildingSourceTile, buildingSourceEntry, isBuildingSource, DEFAULT_BUILDING_SOURCE_ID, BUILDING_TILE_ZOOM, BUILDING_TILE_BUFFER } from "../lib/building-tiles"
export { VECTOR_LIBRARY } from "../lib/vector-sources"
export { pmtilesReader } from "../lib/pmtiles-readers"
export { computeColorReliefPaint, computeHillshadePaint } from "../lib/layer-paints"
export { MODE_RELIEF } from "../lib/mode-relief"
export { ndsmTileSpec } from "../lib/ndsm-mode"
export { demDiffProtocol } from "../lib/demdiff-protocol"
export { MATCAP_TEXTURES, DEFAULT_MATCAP_ID } from "../lib/matcap-textures"
export { parseAsCustomRampStops, DEFAULT_SLOPE_CUSTOM_STOPS, DEFAULT_SHAPE_INDEX_CUSTOM_STOPS } from "../lib/color-ramps"
export * from "./app-sources"
export * from "./app-overlays"
// The imagery retiler (raster.mjs): proj4 and the app's CRS lookup (a code
// to a definition, the bundled EPSG registry), and its WMTS capabilities
// reader.
export { default as proj4 } from "proj4"
export { resolveSrs } from "../lib/vrt-protocol"
export { parseWmtsCapabilities, wmtsCapabilitiesUrl, crsCode } from "../lib/wmts-client"
// Georeferenced IIIF maps (iiif.mjs): Allmaps' own fit, from the
// annotation's control points to Web Mercator.
export { GeneralGcpTransformer } from "@allmaps/transform"
// NASA G-LiHT's DTM KMZs (the gliht:// protocol's reader, lib/gliht-kmz.ts),
// for the imagery retiler: read from NASA's host itself (no CORS in Node).
export { readGreyTile as readGlihtGreyTile, parseGlihtUrl } from "../lib/gliht-kmz"
// River REM (rem.mjs): the waterways from OpenStreetMap, the heights along
// them and the trend grid (the map's own steps), the riverrem:// kernel, and
// the ramp spread with its stretch.
export { buildRiverRemProtocolUrl, riverRemProtocol, registerRiverRemTrend, releaseRiverRemTrend } from "../lib/river-rem-protocol"
export { sampleRiverLines, riverTrendPoints, fillRiverTrend } from "../lib/river-rem-pipeline"
export { mergeWaterways, chooseRiverLines, clipLineToBbox, decodeLines, createTrendGrid, lngToMercX, latToMercY, REM_GRID_SIZE } from "../lib/river-rem"
export { fetchWaterways, boxFitsQuery, OverpassError } from "../lib/overpass-rivers"
export { buildRemColorExpression } from "../lib/river-rem-style"
export { colorRampsFlat } from "../lib/color-ramps"
// Shadow removal and sharpening of the imagery (deshadow.mjs): the app's
// deshadow:// protocol, its jobs run in the calling thread (no Worker in
// Node: setDeshadowJobRunner), and "Estimate from the image".
export { buildDeshadowUrl, deshadowProtocol, setDeshadowJobRunner, setDeshadowLightStore, DESHADOW_SHOWS, DESHADOW_MIN_ZOOM, DESHADOW_DETAIL_MAX } from "../lib/deshadow-protocol"
export { runDeshadowJob } from "../lib/deshadow-jobs"
export { estimateSunForView } from "../lib/deshadow-estimate"
export { DESHADOW_METHODS, STRENGTH_MAX, SKY_MIN, SKY_MAX, patchPlace, sunSeparationDeg } from "../lib/deshadow"
export { registerProtocol } from "../lib/protocol-registry"
