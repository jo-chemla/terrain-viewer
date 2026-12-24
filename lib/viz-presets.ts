// Named combinations of visualization modes the Visualization Modes panel
// offers (its header menu): settings only, the camera and the terrain
// source stay as they are. A preset is a plain set of URL state, so it is
// also a link: `presetSearch` gives its query.
import type { AppState } from "./app-state"

export interface VizPreset {
  id: string
  name: string
  /** One or two sentences, shown under the name. */
  description: string
  /** The published method, linked from the docs. */
  reference?: { label: string; href: string }
  state: Partial<AppState>
  /** The preset lays view B over view A: B is given A's terrain source. */
  sameTerrainOnB?: boolean
}

/** Kokalj and Somrak's Visualization for Archaeological Topography (2019):
 *  a hillshade, the slope over it (luminosity, 50%), positive openness
 *  (overlay, 50%) and the sky-view factor (multiply, 25%), with their value
 *  ranges for general terrain (slope 0 to 50 degrees, openness 68 to 93
 *  degrees, sky view 0.65 to 1).
 *
 *  The map has no blend mode per layer yet, so the blend is built from what
 *  it has. Grey over grey, luminosity at 50% is a plain 50% layer: the slope
 *  in white-to-black. A multiply is a black layer whose opacity is the
 *  darkening: the sky view in the black-to-clear ramp at 25%. Only the
 *  overlay needs a real blend: the openness is drawn alone on view B, laid
 *  over view A by the overlay split in "overlay" mode at 50%. So the
 *  openness is blended last, where the published order blends the sky view
 *  last: the two differ by the sky view's factor (0.75 to 1) on the
 *  openness' contrast. */
export const VAT_PRESET: VizPreset = {
  id: "vat",
  name: "Archaeology blend (VAT)",
  description: "Hillshade, slope, positive openness and sky-view factor blended after Kokalj and Somrak. Uses the overlay split: view B holds the openness.",
  reference: { label: "Kokalj and Somrak 2019", href: "https://doi.org/10.3390/rs11070747" },
  sameTerrainOnB: true,
  state: {
    viewMode: "2d", pitch: 0,
    splitStyle: "overlay", splitRatio: 0, splitBlendModeEnabled: true, splitBlendMode: "overlay", overlayOpacity: 0.5,
    vizSync: false,
    vizViews: "showHillshade:A;showTerrainAnalysis:A;showSlope:A;showReliefVisualization:AB;showSvf:A;showOpenness:B",
    showRasterBasemap: false, showColorRelief: false, showContoursAndGraticules: false, showLightingEffects: false,
    showHillshade: true, hillshadeOpacity: 1, hillshadeMethod: "standard", illuminationDir: 315, illuminationAlt: 35,
    showTerrainAnalysis: true, terrainAnalysisOpacity: 1,
    showSlope: true, slopeOpacity: 0.5, slopeColorRamp: "white-and-black", slopeMinDegrees: 0, slopeMaxDegrees: 50, slopeInvertColorRamp: false,
    showAspect: false, showTri: false, showCurvature: false, showTpi: false, showRoughness: false,
    showReliefVisualization: true, reliefVisualizationOpacity: 1,
    showLrm: false, showNdsm: false, showLocalDominance: false,
    showSvf: true, svfOpacity: 0.25, svfColorRamp: "shade-black", svfMin: 65, svfMax: 100, svfInvertColorRamp: false, svfRadius: 16,
    showOpenness: true, opennessOpacity: 1, opennessMode: "positive", opennessColorRamp: "black-and-white", opennessMin: -22, opennessMax: 3, opennessInvertColorRamp: false, opennessRadius: 16,
  } as Partial<AppState>,
}

export const VIZ_PRESETS: VizPreset[] = [VAT_PRESET]

/** A preset as a URL query (for a link in the docs): its state, each value as text. */
export function presetSearch(preset: VizPreset, extra: Record<string, string | number | boolean> = {}): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries({ ...preset.state, ...extra })) if (value !== null && value !== undefined) params.set(key, String(value))
  return params.toString()
}
