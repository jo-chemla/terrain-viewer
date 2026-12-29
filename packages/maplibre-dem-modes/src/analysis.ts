// Terrain analysis as MapLibre sources: slope, aspect, six curvatures, the
// topographic position index, the terrain ruggedness index, roughness, and
// the structure tensor's measures (blobness).
//
//   import { analysisMode } from "@iconem/maplibre-dem-modes/analysis"
//   const slope = analysisMode(maplibregl, dem, { type: "slope" })
//   slope.addTo(map, "slope")
//   map.addLayer({ id: "slope", type: "color-relief", source: "slope", paint: { "color-relief-color": slope.ramp("ylorrd") } })
import { terrariumTile, type BlobnessMode, type ComputePath, type CurvatureMode, type DemSource } from "@iconem/dem-core"
import { createMode, type CommonModeOptions, type DemMode, type MapLibreProtocols, type Measure } from "./mode.ts"
import { curvatureValues, measureValues, slopeValues, structureTensorValues } from "./analysis-tiles.ts"

export interface AnalysisOptions extends CommonModeOptions {
  type: "slope" | "aspect" | "curvature" | "tpi" | "tri" | "roughness" | "blobness"
  /** Which curvature. Default "combined" (the Laplacian). */
  curvature?: CurvatureMode
  /** Which measure of the structure tensor. Default "blobness". */
  blobness?: BlobnessMode
  /** Where the tiles are computed. Default "cpu". "webgl2", "webgpu" or
   *  "auto" (WebGPU where it runs, else WebGL 2, else the CPU) compute on the
   *  page's thread through a GPU, in 32-bit floats; a path that cannot run
   *  falls back on the CPU. Worth it when several of these modes are drawn at
   *  once (docs: dev/performance). */
  compute?: ComputePath
}

/** Curvatures are small numbers (1/m): their tiles carry them times this,
 *  so that Terrarium's step of 1/256 does not show as bands. */
const CURVATURE_TILE_SCALE: Record<CurvatureMode, number> = {
  combined: 1e5, profile: 1e5, plan: 1e5, casorati: 1e5, "det-hessian": 1e7, "shape-index": 1e3,
}
/** What the kernels return for 1 of the natural unit (1/m × 100, 1/m² × 10000). */
const CURVATURE_KERNEL_SCALE: Record<CurvatureMode, number> = {
  combined: 100, profile: 100, plan: 100, casorati: 100, "det-hessian": 10000, "shape-index": 1,
}

function measureOf(options: AnalysisOptions): Measure {
  switch (options.type) {
    case "slope": return { unit: "degrees", range: [0, 60], scale: 1, offset: 0, ramp: "ylorrd" }
    case "aspect": return { unit: "degrees clockwise from north", range: [0, 360], scale: 1, offset: 0, ramp: "viridis" }
    case "tpi": return { unit: "m", range: [-5, 5], scale: 1, offset: 0, ramp: "rdbu" }
    case "tri": return { unit: "m", range: [0, 30], scale: 1, offset: 0, ramp: "magma" }
    case "roughness": return { unit: "m", range: [0, 30], scale: 1, offset: 0, ramp: "magma" }
    case "curvature": {
      const kind = options.curvature ?? "combined"
      // +1 dome, -1 bowl (Koenderink and van Doorn); "burd" keeps a dome blue.
      if (kind === "shape-index") return { unit: "shape index", range: [-1, 1], scale: CURVATURE_TILE_SCALE[kind], offset: 0, ramp: "burd" }
      if (kind === "det-hessian") return { unit: "1/m²", range: [-0.0002, 0.0002], scale: CURVATURE_TILE_SCALE[kind], offset: 0, ramp: "rdbu" }
      return { unit: "1/m", range: kind === "casorati" ? [0, 0.02] : [-0.02, 0.02], scale: CURVATURE_TILE_SCALE[kind], offset: 0, ramp: kind === "casorati" ? "magma" : "rdbu" }
    }
    case "blobness": {
      const kind = options.blobness ?? "blobness"
      if (kind === "orientation") return { unit: "degrees from north (an axis)", range: [0, 180], scale: 1, offset: 0, ramp: "viridis" }
      if (kind === "eigen-ratio") return { unit: "percent", range: [0, 100], scale: 1, offset: 0, ramp: "viridis" }
      return { unit: "index", range: [0, 5], scale: 1, offset: 0, ramp: "magma" }
    }
    default: throw new Error(`analysisMode: unknown type "${(options as { type: string }).type}"`)
  }
}

/** One tile of a terrain measure, as Terrarium RGBA. */
export async function analysisTile(dem: DemSource, z: number, x: number, y: number, options: AnalysisOptions, signal: AbortSignal): Promise<Uint8ClampedArray> {
  switch (options.type) {
    case "slope": return terrariumTile(await slopeValues(dem, z, x, y, signal, options.compute))
    case "aspect": case "tpi": case "tri": case "roughness":
      return terrariumTile(await measureValues(dem, z, x, y, options.type, signal, options.compute))
    case "curvature": {
      const kind = options.curvature ?? "combined"
      return terrariumTile(await curvatureValues(dem, z, x, y, kind, CURVATURE_TILE_SCALE[kind] / CURVATURE_KERNEL_SCALE[kind], signal, options.compute))
    }
    case "blobness": return terrariumTile(await structureTensorValues(dem, z, x, y, options.blobness ?? "blobness", signal, options.compute))
    default: throw new Error(`analysisMode: unknown type "${(options as { type: string }).type}"`)
  }
}

export function analysisMode(maplibregl: MapLibreProtocols, dem: DemSource, options: AnalysisOptions): DemMode<AnalysisOptions> {
  measureOf(options)
  return createMode(maplibregl, dem, { kind: "analysis", tile: analysisTile, measure: measureOf }, options)
}

export * from "./analysis-tiles.ts"
export type { DemMode, Measure, ModeSource, RampExpression, MapLibreProtocols, CommonModeOptions, ColoredOptions } from "./mode.ts"
export { RAMPS, type RampName, type RampOptions } from "./ramps.ts"
