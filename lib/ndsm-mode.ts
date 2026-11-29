// The nDSM / DEM difference visualization mode: a view's own terrain minus a
// second terrain source (the subtrahend), drawn as a colored layer over the
// view. The view keeps its terrain, so hillshade, contours and the 3D relief
// stay those of the real surface, where the difference *source*
// (Add Terrain -> Difference of two sources) replaces the terrain itself.
//
// The tiles are demdiff:// ones (lib/demdiff-protocol.ts): the same reader,
// ancestor-tile upsampling, nodata rule and offset as the difference source,
// so there is no second implementation. Pure: the map
// (components/LayersAndSources/MapSources.tsx, NdsmSource) and the tile
// service (tile-server/direct.mjs) build the mode's tile template here.
import { buildDemDiffUrl } from "./demdiff-protocol"
import customSources from "./custom-sources.json"
import { findTerrainSource } from "./terrain-catalog"
import type { TerrainSourceEntry } from "./source-schema"

/** The list to look the subtrahend up in: the user's sources (the Worldwide
 *  Defaults are found through findTerrainSource), plus the terrain library's
 *  entry of that id when the user has not added it, so a shared link naming a
 *  library source as subtrahend draws without a visit to the library. The
 *  same array when nothing is added (React dependencies stay stable). */
export function withNdsmSubtrahend<T extends TerrainSourceEntry>(customs: T[], subtrahendId: string | null | undefined): T[] {
  if (!subtrahendId || findTerrainSource(subtrahendId, customs)) return customs
  const entry = (customSources.SAMPLE_TERRAIN_SOURCES as unknown as T[]).find((e) => e.id === subtrahendId)
  return entry ? [...customs, entry] : customs
}

/** One operand: the fields of a resolved terrain tile spec that matter here. */
export interface NdsmOperand {
  template: string
  encoding: "terrarium" | "mapbox"
  tileSize: number
  minzoom?: number
  maxzoom?: number
}

export interface NdsmTileSpec {
  /** A demdiff:// template, {z}/{x}/{y} left in. Terrain-RGB. */
  template: string
  encoding: "mapbox"
  tileSize: number
  minzoom?: number
  maxzoom?: number
}

/**
 * The mode's tiles: `terrain` minus `subtrahend`, or with `invert` the
 * subtrahend minus the terrain, plus `offsetM` metres. Tiles are cut on the
 * view terrain's own grid (its tile size), so the layer lines up with the
 * terrain under it whatever the subtrahend's tiles are.
 *
 * Zoom range: the floor is the higher of the two (below it one side has
 * nothing), the ceiling the finer operand's, as for the difference source:
 * the coarser side is upsampled from its ancestor tiles.
 */
export function ndsmTileSpec(terrain: NdsmOperand, subtrahend: NdsmOperand, opts: { invert?: boolean; offsetM?: number } = {}): NdsmTileSpec {
  const n = terrain.tileSize
  // Zooms in the output's own tiles: an operand with 512 px tiles at z14 has
  // the pixels of a 256 px one at z15.
  const shift = (op: NdsmOperand) => Math.round(Math.log2(op.tileSize / n))
  const zooms = (key: "minzoom" | "maxzoom") => [terrain, subtrahend].filter((op) => typeof op[key] === "number").map((op) => op[key]! + shift(op))
  const mins = zooms("minzoom"), maxs = zooms("maxzoom")
  const [a, b] = opts.invert ? [subtrahend, terrain] : [terrain, subtrahend]
  const offset = Number.isFinite(opts.offsetM) ? Math.round(opts.offsetM! * 100) / 100 : 0
  return {
    template: buildDemDiffUrl(a, b, n, offset),
    encoding: "mapbox",
    tileSize: n,
    ...(mins.length ? { minzoom: Math.max(0, ...mins) } : {}),
    ...(maxs.length ? { maxzoom: Math.max(...maxs) } : {}),
  }
}

/** The two looks the mode's settings offer in one click: change between two
 *  dates (diverging, symmetric around 0, ±25 m), the mode's default, and
 *  heights above ground (DSM minus DTM, 0 to 30 m, the ground left untinted).
 *  Change is the default because it reads right whatever the two sources are:
 *  a diverging ramp spread over 0..30 put a difference of 0 on its blue end,
 *  so a whole view of small differences drew blue. */
export const NDSM_PRESETS = {
  change: { ndsmColorRamp: "diverging-blue-transparent-red", ndsmMin: -25, ndsmMax: 25, ndsmSymmetric: true, ndsmInvertColorRamp: false },
  heights: { ndsmColorRamp: "ndsm-heights", ndsmMin: 0, ndsmMax: 30, ndsmSymmetric: false, ndsmInvertColorRamp: false },
} as const

/** What each preset button says on hover. */
export const NDSM_PRESET_HINTS: Record<keyof typeof NDSM_PRESETS, string> = {
  change: "Change: two dates, or two surveys of the same ground. Diverging around 0 (blue lower, red higher), symmetric, ±25 m",
  heights: "Heights: DSM minus DTM, 0 to 30 m, the ground left untinted",
}

/** The range that goes with a newly picked ramp, given the ramp's own stops
 *  (`domain`: its lowest and highest stop) and the current range. A ramp
 *  centred on 0 (lowest stop = -highest, a diverging one) over a range that
 *  does not cross 0 would put 0 at one end of the ramp: the range turns
 *  symmetric around 0, with the current magnitude (25 m when there is none).
 *  The heights ramp (stops from 0, the ground transparent) over a range that
 *  crosses 0 would tint the ground: the range becomes 0 to the current
 *  magnitude. Other picks keep the range (a sequential ramp over a signed
 *  range is a fair choice). */
export function ndsmRangeForRamp(
  rampId: string,
  domain: { min: number; max: number },
  range: { ndsmMin: number; ndsmMax: number },
): Partial<{ ndsmMin: number; ndsmMax: number; ndsmSymmetric: boolean }> {
  const { ndsmMin: min, ndsmMax: max } = range
  const magnitude = Math.max(Math.abs(min), Math.abs(max)) || NDSM_PRESETS.change.ndsmMax
  const diverging = domain.min < 0 && Math.abs(domain.min + domain.max) < 1e-9
  if (diverging && (min >= 0 || max <= 0)) return { ndsmSymmetric: true, ndsmMin: -magnitude, ndsmMax: magnitude }
  if (rampId === NDSM_PRESETS.heights.ndsmColorRamp && min < 0) return { ndsmSymmetric: false, ndsmMin: 0, ndsmMax: Math.max(Math.abs(min), Math.abs(max)) || NDSM_PRESETS.heights.ndsmMax }
  return {}
}
