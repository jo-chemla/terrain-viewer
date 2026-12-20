// Slope by the Horn 3 x 3 kernel, ported from GDAL's GDALSlopeHornAlg
// (apps/gdaldem_lib.cpp, GDAL 3.9): `gdaldem slope` gives the same degrees.
const RAD_TO_DEG = 180 / Math.PI

/** Slope in degrees of every pixel of a grid padded by one pixel. `invEwres`
 *  and `invNsres` are 1 / (ground size of a pixel, m) east-west and
 *  north-south. `out` gets `cols * rows` numbers. */
export function computeSlopeDegrees(
  padded: Float32Array, stride: number, cols: number, rows: number,
  invEwres: number, invNsres: number, out: Float64Array | Float32Array,
): void {
  for (let row = 0; row < rows; row++) {
    const pr = row + 1
    for (let col = 0; col < cols; col++) {
      const pc = col + 1
      // 3x3 window indexed 0 1 2 / 3 4 5 / 6 7 8, matching GDAL's convention.
      const a0 = padded[(pr - 1) * stride + (pc - 1)]
      const a1 = padded[(pr - 1) * stride + pc]
      const a2 = padded[(pr - 1) * stride + (pc + 1)]
      const a3 = padded[pr * stride + (pc - 1)]
      const a5 = padded[pr * stride + (pc + 1)]
      const a6 = padded[(pr + 1) * stride + (pc - 1)]
      const a7 = padded[(pr + 1) * stride + pc]
      const a8 = padded[(pr + 1) * stride + (pc + 1)]

      // The 1/8 normalization is folded into the atan call rather than into the
      // inverse-resolution factors, matching upstream.
      const dx = (a0 + a3 + a3 + a6 - (a2 + a5 + a5 + a8)) * invEwres
      const dy = (a6 + a7 + a7 + a8 - (a0 + a1 + a1 + a2)) * invNsres
      const key = dx * dx + dy * dy
      out[row * cols + col] = Math.atan(Math.sqrt(key) * (1 / 8)) * RAD_TO_DEG
    }
  }
}
