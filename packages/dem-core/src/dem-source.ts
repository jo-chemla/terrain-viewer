// A DEM as tiles: the address of an elevation pyramid and how to read it,
// bound to a core (its cache and its pool). What a mode is given to work on.
//
//   const dem = demSource({ tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", tileSize: 512, maxzoom: 12 })
//   const grid = await dem.padded(z, x, y, { halo: 8, signal })
//   // grid.data: (n + 2·halo)² metres; grid.valid: the mask, when a tile had holes
import {
  defaultDemCore, fetchAncestorGrid, fetchDecodedTile, fetchPaddedElevationGrid,
  type AncestorGrid, type DecodedTile, type DemCore, type UpstreamEncoding,
} from "./dem-core.ts"
import { tileGroundResolutionM } from "./tile-math.ts"

export interface DemSourceOptions {
  /** The tile address, with {z}, {x} and {y}. */
  tiles: string
  /** How a pixel's colour holds the height. Default "terrarium". */
  encoding?: UpstreamEncoding
  /** Side of a tile in pixels. Default 256. A source that serves tiles a
   *  whole number of times larger is averaged down to it. */
  tileSize?: number
  minzoom?: number
  /** The deepest zoom the source has. Default 14. */
  maxzoom?: number
  /** Shown by the map when the source is drawn. */
  attribution?: string
  /** The core to read through. Default: the shared one (defaultDemCore). */
  core?: DemCore
}

export interface PaddedDem {
  /** `(n + 2 halo)²` heights in metres, row by row from the north-west. */
  data: Float32Array
  /** Same layout: 1 where the height is real. Absent: every pixel is real. */
  valid?: Uint8Array
  /** Width of a row: n + 2 halo. */
  stride: number
  /** The tile's side. */
  n: number
  halo: number
  /** Ground size of a pixel at the tile's latitude, metres. */
  pixelSizeM: number
  /** The tile alone, as decoded. */
  centerTile: DecodedTile
}

export interface DemSource {
  readonly tiles: string
  readonly encoding: UpstreamEncoding
  readonly tileSize: number
  readonly minzoom: number
  readonly maxzoom: number
  readonly attribution?: string
  readonly core: DemCore
  /** The address of one tile. */
  url(z: number, x: number, y: number): string
  /** One tile as metres; null when the source has none there. */
  tile(z: number, x: number, y: number, options?: { signal?: AbortSignal }): Promise<DecodedTile | null>
  /** The tile with a border of `halo` pixels (default 1) from its
   *  neighbours: the pixels beyond the tile's edge, for any kernel. */
  padded(z: number, x: number, y: number, options?: { halo?: number; signal?: AbortSignal }): Promise<PaddedDem>
  /** The ancestor `levels` zooms up, padded by one pixel: what lies further
   *  than the neighbours, one level per octave of radius. */
  ancestor(z: number, x: number, y: number, levels: number, options?: { signal?: AbortSignal }): Promise<AncestorGrid>
  /** Ground size of a pixel of the tile row y at zoom z, metres. */
  pixelSizeM(z: number, y: number): number
}

const never = () => new AbortController().signal

export function demSource(options: DemSourceOptions): DemSource {
  const core = options.core ?? defaultDemCore()
  const encoding = options.encoding ?? "terrarium"
  const n = options.tileSize ?? 256
  const tiles = options.tiles
  const url = (z: number, x: number, y: number) => tiles.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  return {
    tiles, encoding, tileSize: n, minzoom: options.minzoom ?? 0, maxzoom: options.maxzoom ?? 14, attribution: options.attribution, core,
    url,
    tile: (z, x, y, o) => fetchDecodedTile(core, url(z, x, y), encoding, o?.signal ?? never()),
    async padded(z, x, y, o) {
      const halo = o?.halo ?? 1
      const grid = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, o?.signal ?? never(), halo)
      return { data: grid.padded, valid: grid.paddedValid, stride: grid.stride, n, halo, pixelSizeM: tileGroundResolutionM(n, z, y), centerTile: grid.centerTile }
    },
    ancestor: (z, x, y, levels, o) => fetchAncestorGrid(core, tiles, encoding, z, x, y, n, levels, o?.signal ?? never()),
    pixelSizeM: (z, y) => tileGroundResolutionM(n, z, y),
  }
}
