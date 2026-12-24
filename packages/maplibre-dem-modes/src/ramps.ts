// A few colour ramps, as stops from 0 to 1, for a mode's `ramp(name)` (a
// `color-relief-color` expression) and for `colored: true` tiles.
export type RampName = "greys" | "viridis" | "magma" | "rdbu" | "burd" | "ylorrd"

export const RAMPS: Record<RampName, readonly string[]> = {
  greys: ["#000000", "#ffffff"],
  viridis: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
  magma: ["#000004", "#51127c", "#b73779", "#fc8961", "#fcfdbf"],
  // Diverging, for measures centred on zero: blue below, red above.
  rdbu: ["#2166ac", "#92c5de", "#f7f7f7", "#f4a582", "#b2182b"],
  // rdbu the other way: red at the low end. The shape index's, whose domes
  // (+1) are blue like the convex ground (negative) of the curvatures.
  burd: ["#b2182b", "#f4a582", "#f7f7f7", "#92c5de", "#2166ac"],
  ylorrd: ["#ffffcc", "#fed976", "#fd8d3c", "#e31a1c", "#800026"],
}

export interface RampOptions {
  /** Ends of the ramp, in the mode's unit. Default: the mode's range. */
  min?: number
  max?: number
  reverse?: boolean
}

export function rampColors(name: RampName, reverse = false): string[] {
  const colors = [...(RAMPS[name] ?? RAMPS.greys)]
  return reverse ? colors.reverse() : colors
}

const hex = (c: string, i: number) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16)

/** The ramp as 256 RGBA colours. */
export function rampTable(name: RampName, reverse = false): Uint8ClampedArray {
  const colors = rampColors(name, reverse)
  const table = new Uint8ClampedArray(256 * 4)
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (colors.length - 1)
    const a = Math.min(colors.length - 2, Math.floor(t)), f = t - a
    for (let k = 0; k < 3; k++) table[i * 4 + k] = Math.round(hex(colors[a], k) * (1 - f) + hex(colors[a + 1], k) * f)
    table[i * 4 + 3] = 255
  }
  return table
}
