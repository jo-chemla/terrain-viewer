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
 * subtrahend minus the terrain, plus `offsetM` metres. With `deadbandM`, a
 * difference smaller than that either way (after the offset) is not drawn:
 * changes below the DEMs' own error stay transparent, whatever the ramp
 * (see ndsmDeadband in QUERY_STATE_PARSERS). Tiles are cut on the
 * view terrain's own grid (its tile size), so the layer lines up with the
 * terrain under it whatever the subtrahend's tiles are.
 *
 * Zoom range: the floor is the higher of the two (below it one side has
 * nothing), the ceiling the finer operand's, as for the difference source:
 * the coarser side is upsampled from its ancestor tiles.
 */
export function ndsmTileSpec(terrain: NdsmOperand, subtrahend: NdsmOperand, opts: { invert?: boolean; offsetM?: number; deadbandM?: number } = {}): NdsmTileSpec {
  const n = terrain.tileSize
  // Zooms in the output's own tiles: an operand with 512 px tiles at z14 has
  // the pixels of a 256 px one at z15.
  const shift = (op: NdsmOperand) => Math.round(Math.log2(op.tileSize / n))
  const zooms = (key: "minzoom" | "maxzoom") => [terrain, subtrahend].filter((op) => typeof op[key] === "number").map((op) => op[key]! + shift(op))
  const mins = zooms("minzoom"), maxs = zooms("maxzoom")
  const [a, b] = opts.invert ? [subtrahend, terrain] : [terrain, subtrahend]
  const offset = Number.isFinite(opts.offsetM) ? Math.round(opts.offsetM! * 100) / 100 : 0
  const deadband = Number.isFinite(opts.deadbandM) && opts.deadbandM! > 0 ? Math.round(opts.deadbandM! * 100) / 100 : 0
  return {
    template: buildDemDiffUrl(a, b, n, offset, deadband),
    encoding: "mapbox",
    tileSize: n,
    ...(mins.length ? { minzoom: Math.max(0, ...mins) } : {}),
    ...(maxs.length ? { maxzoom: Math.max(...maxs) } : {}),
  }
}

/** The Minimum Change ceiling, in metres: a lidar pair's noise is a few
 *  decimetres, a photogrammetric or SRTM-class pair's several metres. */
export const NDSM_DEADBAND_MAX = 15

// The slider is in steps, finer where the values that matter are: 0.05 m up
// to 2 m (40 steps), then 0.25 m up to 15 m (52 steps). The number input
// next to it stays exact (centimetres).
const DEADBAND_FINE_MAX = 2, DEADBAND_FINE_STEP = 0.05, DEADBAND_COARSE_STEP = 0.25
const DEADBAND_FINE_STEPS = DEADBAND_FINE_MAX / DEADBAND_FINE_STEP
/** The slider's last position. */
export const NDSM_DEADBAND_SLIDER_MAX = DEADBAND_FINE_STEPS + (NDSM_DEADBAND_MAX - DEADBAND_FINE_MAX) / DEADBAND_COARSE_STEP
/** Metres at a slider position. */
export function deadbandFromSlider(pos: number): number {
  const p = Math.max(0, Math.min(NDSM_DEADBAND_SLIDER_MAX, pos))
  const m = p <= DEADBAND_FINE_STEPS ? p * DEADBAND_FINE_STEP : DEADBAND_FINE_MAX + (p - DEADBAND_FINE_STEPS) * DEADBAND_COARSE_STEP
  return Math.round(m * 100) / 100
}
/** The slider position of a value in metres (fractional between steps). */
export function deadbandToSlider(m: number): number {
  const v = Math.max(0, Math.min(NDSM_DEADBAND_MAX, m || 0))
  const p = v <= DEADBAND_FINE_MAX ? v / DEADBAND_FINE_STEP : DEADBAND_FINE_STEPS + (v - DEADBAND_FINE_MAX) / DEADBAND_COARSE_STEP
  return Math.round(p * 1e6) / 1e6
}

/** The narrowest range the ramp can be spread over: 1 cm either way, for
 *  the change between two dates of the same ground. */
export const NDSM_RANGE_MIN = 0.01
/** Positions of the symmetric range slider (log scale from NDSM_RANGE_MIN to
 *  its maximum, so 1 cm and 100 m are both within reach of a drag). */
export const NDSM_RANGE_SLIDER_STEPS = 1000

/** Round a range bound to what the slider shows: 2 significant digits, never
 *  finer than 1 cm. */
function roundRange(m: number): number {
  const digits = Math.max(0, Math.min(2, 1 - Math.floor(Math.log10(m))))
  const f = 10 ** digits
  return Math.round(m * f) / f
}
/** The magnitude, in metres, at a symmetric range slider position. */
export function rangeFromSlider(pos: number, maxM: number): number {
  const p = Math.max(0, Math.min(NDSM_RANGE_SLIDER_STEPS, pos)) / NDSM_RANGE_SLIDER_STEPS
  const top = Math.max(NDSM_RANGE_MIN, maxM)
  return Math.max(NDSM_RANGE_MIN, Math.min(top, roundRange(NDSM_RANGE_MIN * (top / NDSM_RANGE_MIN) ** p)))
}
/** The symmetric range slider position of a magnitude in metres. */
export function rangeToSlider(m: number, maxM: number): number {
  const top = Math.max(NDSM_RANGE_MIN, maxM)
  const v = Math.max(NDSM_RANGE_MIN, Math.min(top, m || 0))
  if (top <= NDSM_RANGE_MIN) return 0
  return (Math.log(v / NDSM_RANGE_MIN) / Math.log(top / NDSM_RANGE_MIN)) * NDSM_RANGE_SLIDER_STEPS
}

/** The mode's look, and the Reset button's: a diverging ramp, blue lower and
 *  red higher, symmetric around 0, ±25 m, 0 itself transparent. Always the
 *  start, for a DSM minus a DTM as for two dates: the difference can turn up
 *  odd things on either side (a DTM above its DSM, a pit, a bad tile), and a
 *  signed view shows both. A ramp spread over 0..30 would put a difference of
 *  0 on its blue end, so a whole view of small differences drew blue. */
export const NDSM_DEFAULT_LOOK = {
  ndsmColorRamp: "diverging-blue-transparent-red",
  ndsmMin: -25,
  ndsmMax: 25,
  ndsmSymmetric: true,
  ndsmInvertColorRamp: false,
} as const

/** The range that goes with a newly picked ramp, given the ramp's own stops
 *  (`domain`: its lowest and highest stop) and the current range. A ramp
 *  centred on 0 (lowest stop = -highest, a diverging one) over a range that
 *  does not cross 0 would put 0 at one end of the ramp: the range turns
 *  symmetric around 0, with the current magnitude (25 m when there is none).
 *  Other picks keep the range. */
export function ndsmRangeForRamp(
  domain: { min: number; max: number },
  range: { ndsmMin: number; ndsmMax: number },
): Partial<{ ndsmMin: number; ndsmMax: number; ndsmSymmetric: boolean }> {
  const { ndsmMin: min, ndsmMax: max } = range
  const magnitude = Math.max(Math.abs(min), Math.abs(max)) || NDSM_DEFAULT_LOOK.ndsmMax
  const diverging = domain.min < 0 && Math.abs(domain.min + domain.max) < 1e-9
  if (diverging && (min >= 0 || max <= 0)) return { ndsmSymmetric: true, ndsmMin: -magnitude, ndsmMax: magnitude }
  return {}
}
