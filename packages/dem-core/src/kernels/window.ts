// The 3 x 3 window every "one pixel and its eight neighbours" measure reads
// (aspect, the curvatures, TPI, TRI, roughness), and the loop that walks it
// over a padded grid.

export interface ElevationWindow {
  /** Indexed 0 1 2 / 3 4 5 / 6 7 8, matching GDAL's convention — a4 is the center pixel. */
  a0: number; a1: number; a2: number
  a3: number; a4: number; a5: number
  a6: number; a7: number; a8: number
  /** 1 / (ground resolution in meters, Mercator-corrected) — multiply a raw elevation
   *  difference by this to get "per meter of ground distance". */
  invEwresXscale: number
  invNsresYscale: number
  /** Ground resolution in meters (Mercator-corrected) — the reciprocal of the above,
   *  handed over pre-computed for formulas (e.g. curvature) that want distance
   *  rather than inverse-distance. */
  groundResolutionM: number
}

/** `computeValue` on every pixel of a grid padded by one pixel: `values`
 *  gets `cols * rows` numbers. One window object is refilled per pixel, not
 *  one allocated per pixel: computeValue reads it at once and keeps nothing. */
export function computeWindowValues(
  padded: Float32Array, stride: number, cols: number, rows: number, pixelSizeM: number,
  computeValue: (window: ElevationWindow) => number, values: Float64Array | Float32Array,
): void {
  const inv = 1 / pixelSizeM
  const window: ElevationWindow = {
    a0: 0, a1: 0, a2: 0, a3: 0, a4: 0, a5: 0, a6: 0, a7: 0, a8: 0,
    invEwresXscale: inv,
    invNsresYscale: inv,
    groundResolutionM: pixelSizeM,
  }
  for (let row = 0; row < rows; row++) {
    const pr = row + 1
    for (let col = 0; col < cols; col++) {
      const pc = col + 1
      const up = (pr - 1) * stride + pc, mid = pr * stride + pc, down = (pr + 1) * stride + pc
      window.a0 = padded[up - 1]; window.a1 = padded[up]; window.a2 = padded[up + 1]
      window.a3 = padded[mid - 1]; window.a4 = padded[mid]; window.a5 = padded[mid + 1]
      window.a6 = padded[down - 1]; window.a7 = padded[down]; window.a8 = padded[down + 1]
      values[row * cols + col] = computeValue(window)
    }
  }
}

/** The Horn gradient of a window: `dx` = west column minus east column, `dy` =
 *  south row minus north row, both per metre and times 8 (GDAL folds the 1/8
 *  into what follows). */
export function hornGradient(w: ElevationWindow): { dx: number; dy: number } {
  const dx = (w.a0 + w.a3 + w.a3 + w.a6 - (w.a2 + w.a5 + w.a5 + w.a8)) * w.invEwresXscale
  const dy = (w.a6 + w.a7 + w.a7 + w.a8 - (w.a0 + w.a1 + w.a1 + w.a2)) * w.invNsresYscale
  return { dx, dy }
}
