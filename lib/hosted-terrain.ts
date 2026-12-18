// The elevation archives this project hosts itself (hosted-terrain/, served
// under /hosted-terrain/<id>.pmtiles). They hold one small survey each and
// nothing around it. Alpha cannot say where the data stops (MapLibre reads a
// DEM's RGB only, and a browser multiplies it by alpha), so the archive says it
// in the last bit of blue: odd = outside the data. The height there goes on
// smoothly from the edge, 4 mm off at most, so 3D shows no wall and a reader
// that does not know the mark draws nothing wild.
// docs/content/docs/dev/hosted-terrain.mdx

/** Whether a tile address or template reads one of these archives. */
export const isHostedTerrain = (url: string): boolean => /\/hosted-terrain\/[^/]+\.pmtiles(\/|$)/.test(url)

/** Whether coverage/hosted-terrain.geojson outlines the data of this address: the archives
 *  above, and INFOMAR's survey squares around the Irish wrecks (no outside mark in that one:
 *  its squares come from the build's own list, scripts/build-hosted-terrain-coverage.mjs). */
export const hasHostedOutline = (url: string): boolean => isHostedTerrain(url) || /\/bathymetry\/infomar-wrecks\.pmtiles(\/|$)/.test(url)

/** Whether a pixel of such an archive lies outside the data. */
export const isOutsideData = (blue: number): boolean => (blue & 1) === 1

/** Ends a tile address whose reader wants the outside at -10000 m, the DEM
 *  hole the colour relief paints transparent (DEM_HOLE_M, lib/layer-paints.ts)
 *  and the hillshade, flat there, leaves empty. */
export const HOLES = "#holes"

/** RGBA Terrarium pixels, in place: -10000 m outside the data. */
export function writeHoles(pixels: Uint8ClampedArray): void {
  for (let i = 0; i < pixels.length; i += 4) {
    if (!isOutsideData(pixels[i + 2])) continue
    pixels[i] = 88
    pixels[i + 1] = 240
    pixels[i + 2] = 0
  }
}
