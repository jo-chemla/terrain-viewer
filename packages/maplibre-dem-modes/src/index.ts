// @iconem/maplibre-dem-modes: every entry at once. Import an entry on its
// own ("/relief", "/analysis", "/lighting") to bundle only that one.
export { reliefMode, reliefTile, type ReliefOptions } from "./relief.ts"
export { analysisMode, analysisTile, type AnalysisOptions } from "./analysis.ts"
export { lightingMode, lightingTile, type LightingOptions } from "./lighting.ts"
export * from "./relief-tiles.ts"
export * from "./analysis-tiles.ts"
export * from "./lighting-tiles.ts"
export { createMode, type DemMode, type Measure, type ModeSource, type RampExpression, type ModeDefinition, type MapLibreProtocols, type MapWithSources, type CommonModeOptions, type ColoredOptions } from "./mode.ts"
export { RAMPS, rampColors, rampTable, type RampName, type RampOptions } from "./ramps.ts"
export type { DemAddress } from "./address.ts"
