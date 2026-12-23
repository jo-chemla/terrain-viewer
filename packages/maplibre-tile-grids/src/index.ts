// Imagery tiles cut on another grid than Web Mercator's, as a MapLibre GL JS
// raster source, warped in the browser.
//
//   import { tileGrid } from "@iconem/maplibre-tile-grids"
//
//   const yandex = tileGrid(maplibregl, { tiles: "https://example.com/{z}/{x}/{y}.jpg", grid: "EPSG:3395" })
//   map.addSource("yandex", yandex.source)
//   map.addLayer({ id: "yandex", type: "raster", source: "yandex" })
//
// Two grids: "EPSG:3395" (World Mercator on the ellipsoid, Yandex) and
// "EPSG:4326" (the geographic grid of an ArcGIS WGS84 cache, WMTS's
// WorldCRS84Quad). Both share their columns with Web Mercator, so only the
// rows are resampled (see warp.ts). Pictures only: interpolating the bytes of
// Terrarium or Mapbox elevation tiles would corrupt the heights.
import { warpEpsg3395Tile, warpEpsg4326Tile, WARP_TILE_SIZE, type Pixels } from "./warp.ts"

export type TileGridName = "EPSG:3395" | "EPSG:4326"

/** The two functions of MapLibre GL JS used here. */
export interface MapLibreProtocols {
  addProtocol(scheme: string, handler: (params: { url: string }, abortController: AbortController) => Promise<{ data: ImageBitmap }>): void
  removeProtocol(scheme: string): void
}

export interface TileGridOptions {
  /** The tile address, with {z}, {x} and {y} (or {-y}). */
  tiles: string
  grid: TileGridName
  minzoom?: number
  maxzoom?: number
  attribution?: string
}

export interface TileGrid {
  /** The tile scheme registered. */
  readonly scheme: string
  /** The raster source to give to `map.addSource`. */
  readonly source: { type: "raster"; tiles: string[]; tileSize: number; minzoom: number; maxzoom: number; attribution?: string }
  /** Unregisters the scheme. Remove the layers and the source first. */
  remove(): void
}

/** One Web Mercator tile, 256 px RGBA, of tiles cut on `grid`. */
export function warpTile(grid: TileGridName, template: string, z: number, x: number, y: number, signal?: AbortSignal): Promise<Pixels> {
  if (grid === "EPSG:3395") return warpEpsg3395Tile(template, z, x, y, signal)
  if (grid === "EPSG:4326") return warpEpsg4326Tile(template, z, x, y, signal)
  throw new Error(`tileGrid: unknown grid ${String(grid)} (EPSG:3395 or EPSG:4326)`)
}

let nextId = 1

export function tileGrid(maplibregl: MapLibreProtocols, options: TileGridOptions): TileGrid {
  const scheme = `tile-grid-${nextId++}`
  maplibregl.addProtocol(scheme, async (params, abortController) => {
    const m = params.url.match(/:\/\/(\d+)\/(-?\d+)\/(-?\d+)$/)
    if (!m) throw new Error(`Invalid ${scheme} tile address: ${params.url}`)
    const pixels = await warpTile(options.grid, options.tiles, Number(m[1]), Number(m[2]), Number(m[3]), abortController.signal)
    return { data: await createImageBitmap(new ImageData(pixels, WARP_TILE_SIZE, WARP_TILE_SIZE)) }
  })
  return {
    scheme,
    source: {
      type: "raster",
      tiles: [`${scheme}://{z}/{x}/{y}`],
      tileSize: WARP_TILE_SIZE,
      // An EPSG:4326 tile at Web Mercator zoom z is read at level z - 1.
      minzoom: options.minzoom ?? (options.grid === "EPSG:4326" ? 1 : 0),
      maxzoom: options.maxzoom ?? 19,
      ...(options.attribution ? { attribution: options.attribution } : {}),
    },
    remove() { maplibregl.removeProtocol(scheme) },
  }
}

export { warpEpsg3395Tile, warpEpsg4326Tile, WARP_TILE_SIZE, type Pixels } from "./warp.ts"
