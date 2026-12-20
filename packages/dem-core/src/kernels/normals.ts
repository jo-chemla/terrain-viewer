// Surface normals from the Horn gradient.

/** Unit normals of rows [row0, row1) of a grid padded by one pixel: `out`
 *  gets (nx, ny, nz) per pixel, `3 * cols` numbers a row, from index 0: x
 *  toward the west, y toward the south, z up. `invScale` is 1 / (ground size
 *  of a pixel, m) for the map's normal tiles, whose gradient is Horn's sum
 *  without its 1/8 (8 times the slope); a geometric normal takes 1/8 of it. */
export function computeNormalRows(
  padded: Float32Array, stride: number, cols: number, row0: number, row1: number,
  invScale: number, out: Float64Array | Float32Array,
): void {
  let o = 0
  for (let row = row0; row < row1; row++) {
    const pr = row + 1
    for (let col = 0; col < cols; col++) {
      const pc = col + 1
      const up = (pr - 1) * stride + pc, mid = pr * stride + pc, down = (pr + 1) * stride + pc
      const a0 = padded[up - 1], a1 = padded[up], a2 = padded[up + 1]
      const a3 = padded[mid - 1], a5 = padded[mid + 1]
      const a6 = padded[down - 1], a7 = padded[down], a8 = padded[down + 1]

      const dx = (a0 + a3 + a3 + a6 - (a2 + a5 + a5 + a8)) * invScale
      const dy = (a6 + a7 + a7 + a8 - (a0 + a1 + a1 + a2)) * invScale
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + 1)
      out[o++] = -dx * invLen
      out[o++] = -dy * invLen
      out[o++] = invLen
    }
  }
}
