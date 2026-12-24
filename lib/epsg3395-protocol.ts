// Imagery tiles cut in EPSG:3395 (Yandex) or EPSG:4326 (an ArcGIS WGS84
// cache) served as Web Mercator tiles, registered as `epsg3395://` and
// `epsg4326://`:
//
//   epsg3395://<encoded template>/{z}/{x}/{y}
//   epsg4326://<encoded template>/{z}/{x}/{y}
//
// The warp (rows resampled, columns shared with Web Mercator) is
// @iconem/maplibre-tile-grids; this file is the two addresses.
import { warpEpsg3395Tile, warpEpsg4326Tile, WARP_TILE_SIZE } from "@iconem/maplibre-tile-grids"
import { toTileImage, type TileImage } from "./tile-image"

const URL_RE = /^epsg3395:\/\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/
const URL_4326_RE = /^epsg4326:\/\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildEpsg3395Url(template: string): string {
  return `epsg3395://${encodeURIComponent(template)}/{z}/{x}/{y}`
}

export function buildEpsg4326Url(template: string): string {
  return `epsg4326://${encodeURIComponent(template)}/{z}/{x}/{y}`
}

export async function epsg3395Protocol(params: { url: string }, abortController: AbortController): Promise<{ data: TileImage }> {
  const m = params.url.match(URL_RE)
  if (!m) throw new Error(`Invalid epsg3395 protocol URL: ${params.url}`)
  const pixels = await warpEpsg3395Tile(decodeURIComponent(m[1]), +m[2], +m[3], +m[4], abortController.signal)
  return { data: await toTileImage(pixels, WARP_TILE_SIZE) }
}

export async function epsg4326Protocol(params: { url: string }, abortController: AbortController): Promise<{ data: TileImage }> {
  const m = params.url.match(URL_4326_RE)
  if (!m) throw new Error(`Invalid epsg4326 protocol URL: ${params.url}`)
  const pixels = await warpEpsg4326Tile(decodeURIComponent(m[1]), +m[2], +m[3], +m[4], abortController.signal)
  return { data: await toTileImage(pixels, WARP_TILE_SIZE) }
}
