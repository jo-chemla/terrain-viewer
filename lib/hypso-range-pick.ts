// What a pick on the map does to Elevation Color's range (the pick buttons
// beside the min and max inputs, components/TerrainControlPanel/hypso-range-pick.tsx).
//   node scripts/test-lib.mjs lib/hypso-range-pick.test.ts
import type { HypsoRangePick } from "./settings-atoms"

export interface HypsoRange { minElevation: number; maxElevation: number; hypsoSliderMinBound: number; hypsoSliderMaxBound: number }

const round1 = (v: number) => Math.round(v * 10) / 10

/** The range after `bound` was picked at `elevation` (metres, to 10 cm). A min
 *  picked above the max (or the reverse) moves the other bound too, keeping the
 *  range's width, so a whole range can be carried to other ground in one click.
 *  The slider's own track grows to hold the result. */
export function pickHypsoBound(range: HypsoRange, bound: HypsoRangePick, elevation: number): HypsoRange {
  const v = round1(elevation)
  let { minElevation: min, maxElevation: max } = range
  if (bound === "magnitude") { max = Math.max(0.1, Math.abs(v)); min = -max }
  else {
    const width = Math.max(1, max - min)
    if (bound === "min") { min = v; if (max <= v) max = round1(v + width) }
    else { max = v; if (min >= v) min = round1(v - width) }
  }
  return {
    minElevation: min, maxElevation: max,
    hypsoSliderMinBound: Math.min(range.hypsoSliderMinBound, Math.floor(min)),
    hypsoSliderMaxBound: Math.max(range.hypsoSliderMaxBound, Math.ceil(max)),
  }
}
