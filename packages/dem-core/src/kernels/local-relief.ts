// The local relief model: a pixel's height minus the height of the smoothed
// ground around it. The smoothed ground is a coarser level of the same DEM
// (an ancestor tile of the pyramid, or the buffer averaged down), read with
// a bilinear blend so the coarse pixels leave no boxes.

/** `out[row * cols + col]` = fine height minus the coarse level's height
 *  there, in metres.
 *  - `fine`: the heights, `fineWidth` a row.
 *  - `coarse`: the coarse level padded by one pixel, `coarseStride` a row and
 *    `coarseRows` rows (a square tile: the same number).
 *  - `scale`: fine pixels per coarse pixel; `xOffsetPx`, `yOffsetPx`: where
 *    the fine grid starts inside the coarse level's footprint, in fine pixels.
 *  A coarse pixel i is the mean of the fine pixels centred at i + 0.5, hence
 *  the half-pixel shifts. */
export function computeLocalRelief(
  fine: Float32Array, fineWidth: number, cols: number, rows: number,
  coarse: Float32Array, coarseStride: number, coarseRows: number,
  scale: number, xOffsetPx: number, yOffsetPx: number,
  out: Float64Array | Float32Array,
): void {
  const maxCol = coarseStride - 1, maxRow = coarseRows - 1
  const clampCol = (v: number) => Math.min(Math.max(v, 0), maxCol)
  const clampRow = (v: number) => Math.min(Math.max(v, 0), maxRow)
  // The bilinear tap's columns and weight depend on the column only: made
  // once per tile, not once per pixel.
  const colX0 = new Int32Array(cols), colX1 = new Int32Array(cols), colFx = new Float64Array(cols)
  for (let col = 0; col < cols; col++) {
    const gx = (xOffsetPx + col + 0.5) / scale - 0.5 + 1
    const x0 = Math.floor(gx)
    colX0[col] = clampCol(x0); colX1[col] = clampCol(x0 + 1); colFx[col] = gx - x0
  }
  for (let row = 0; row < rows; row++) {
    const gy = (yOffsetPx + row + 0.5) / scale - 0.5 + 1
    const y0 = Math.floor(gy)
    const fy = gy - y0
    const row0 = clampRow(y0) * coarseStride, row1 = clampRow(y0 + 1) * coarseStride
    for (let col = 0; col < cols; col++) {
      const x0 = colX0[col], x1 = colX1[col], fx = colFx[col]
      const coarseElevation = coarse[row0 + x0] * (1 - fx) * (1 - fy) + coarse[row0 + x1] * fx * (1 - fy)
        + coarse[row1 + x0] * (1 - fx) * fy + coarse[row1 + x1] * fx * fy
      out[row * cols + col] = fine[row * fineWidth + col] - coarseElevation
    }
  }
}

/** The pyramid levels a radius in pixels stands for: its nearest power of
 *  two, between 2 and 64 pixels. */
export function radiusToLevels(radiusPx: number): number {
  return Math.min(6, Math.max(1, Math.round(Math.log2(Math.max(2, radiusPx)))))
}
