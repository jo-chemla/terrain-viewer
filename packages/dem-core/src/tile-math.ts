// Web Mercator tile arithmetic the kernels need: where a tile is, and the
// ground size of one of its pixels.

export const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137
export const RAD_TO_DEG = 180 / Math.PI

export function wrapTileX(x: number, z: number): number {
  const size = 1 << z
  return ((x % size) + size) % size
}

/** Latitude (radians) of a tile row's top edge; `y + 0.5` gives the tile's
 *  vertical centre. */
export function tileRowToLatRad(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / (1 << z)
  return Math.atan(Math.sinh(n))
}

/** Web Mercator meters-per-pixel at a given latitude/zoom — the formula the
 *  modes use, exposed for display too (a radius in pixels as metres). */
export function groundResolutionM(latDeg: number, zoom: number, tileSize = 256): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos(latDeg / RAD_TO_DEG)) / (tileSize * Math.pow(2, zoom))
}

/** Mercator-corrected ground size of one pixel of an n-px tile at z/x/y, in
 *  metres, at the tile's centre latitude: the figure every kernel divides by. */
export function tileGroundResolutionM(n: number, z: number, y: number): number {
  const groundResolutionM = EARTH_CIRCUMFERENCE_M / (n * (1 << z))
  return groundResolutionM * Math.cos(tileRowToLatRad(y + 0.5, z))
}
