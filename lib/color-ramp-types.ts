// A color ramp's `colors`: the MapLibre expression the ramp is drawn with,
// ["interpolate", ["linear"], ["elevation"], stop, color, stop, color, ...]
// (lib/colorramps.ts, the cpt-city, CET and SDR sets).
export type RampColors = (string | number | string[])[]

/** One ramp of a tab: its name, its expression, and for the external sets
 *  (cpt-city, CET, SDR) its license and whether it may be redistributed. */
export interface ColorRampEntry {
  name: string
  colors: RampColors
  continuous?: boolean
  license?: string
  author?: string
  distribute?: string
}
