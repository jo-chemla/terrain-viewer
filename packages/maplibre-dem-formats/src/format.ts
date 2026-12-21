// What every format is, whatever it reads: a tile scheme of its own
// registered with MapLibre, a `raster-dem` source to add to the map, and a
// `dem` the modes of @iconem/maplibre-dem-modes accept. A tile is read and
// decoded once: the map's terrain and every mode share it.
import { createDemCore, demSource, toTileImage, type ComputePool, type DecodedTile, type DemSource, type TileImage } from "@iconem/dem-core"
import { terrariumPixels } from "./terrarium.ts"

/** The two functions of MapLibre GL JS a format calls: pass the `maplibregl`
 *  your app already imports. */
export interface MapLibreProtocols {
  addProtocol(scheme: string, handler: (params: { url: string }, abortController: AbortController) => Promise<{ data: TileImage }>): void
  removeProtocol(scheme: string): void
}

/** The part of a MapLibre map `addTo` uses. */
export interface MapWithSources {
  addSource(id: string, source: never): unknown
}

/** One tile, or any window, of heights in metres, row by row from the
 *  north-west. */
export interface ElevationRaster {
  data: ArrayLike<number>
  width: number
  height: number
  /** Same layout: 1 where the source has no data (the height there is the
   *  fill). Absent: every pixel is real. */
  hole?: Uint8Array
}

export interface FormatSource {
  type: "raster-dem"
  tiles: string[]
  tileSize: number
  minzoom: number
  maxzoom: number
  encoding: "terrarium"
  bounds?: [number, number, number, number]
  attribution?: string
}

/** What the map needs to know of a source, common to every format. */
export interface FormatOptions {
  /** Side of a tile in pixels. Default 256. */
  tileSize?: number
  minzoom?: number
  /** The deepest zoom worth asking. Default 14 (see each format's `info`). */
  maxzoom?: number
  /** [west, south, east, north] in degrees: the map asks nothing outside. */
  bounds?: [number, number, number, number]
  attribution?: string
  /** Decoded tiles kept (least recently used out first). Default 200. */
  cacheSize?: number
  /** The worker pool of the modes reading `dem`. Default: dem-core's own. */
  pool?: ComputePool
}

export interface DemFormat {
  /** The tile scheme this format registered. */
  readonly scheme: string
  /** The `raster-dem` source: `map.addSource("dem", format.source)`, then
   *  `map.setTerrain({ source: "dem" })` or a `hillshade` layer. */
  readonly source: FormatSource
  /** The same elevation for the modes: `analysisMode(maplibregl, format.dem, { type: "slope" })`.
   *  They read the decoded heights, not the map's Terrarium bytes. */
  readonly dem: DemSource
  /** One tile as metres; null where the source has none. */
  tile(z: number, x: number, y: number, options?: { signal?: AbortSignal }): Promise<ElevationRaster | null>
  /** `map.addSource(id, format.source)`. */
  addTo(map: MapWithSources, id: string): this
  /** Unregisters the scheme and empties the cache. Remove the layers and the source from the map first. */
  remove(): void
}

export interface FormatDefinition {
  /** Start of the scheme's name. */
  kind: string
  /** One tile's heights; null where the source has none (the map is told 404, which it keeps quiet). */
  read(z: number, x: number, y: number, signal: AbortSignal): Promise<ElevationRaster | null>
  /** How a raster is written as Terrarium RGBA. Default: terrariumPixels. */
  pixels?: (raster: ElevationRaster) => Uint8ClampedArray<ArrayBuffer>
}

/** A tile the source does not have: MapLibre keeps a failure quiet only when `status` is 404. */
export class TileNotFound extends Error {
  status = 404
  constructor(url: string) { super(`404 ${url}`) }
}

let nextId = 1

type Entry = { promise: Promise<ElevationRaster | null>; controller: AbortController; waiters: number; done: boolean }

export function createFormat(maplibregl: MapLibreProtocols, definition: FormatDefinition, options: FormatOptions = {}): DemFormat {
  const scheme = `dem-${definition.kind}-${nextId++}`
  const tileSize = options.tileSize ?? 256, minzoom = options.minzoom ?? 0, maxzoom = options.maxzoom ?? 14
  const cacheSize = options.cacheSize ?? 200
  const tiles = `${scheme}://{z}/{x}/{y}`
  const cache = new Map<string, Entry>()

  /** A tile's read, shared by everything that asks for it: it runs on a
   *  controller of its own, cancelled only once every waiter has cancelled
   *  (a tile the map dropped must not fail the mode still waiting on it). */
  function read(z: number, x: number, y: number, signal?: AbortSignal): Promise<ElevationRaster | null> {
    const key = `${z}/${x}/${y}`
    let entry = cache.get(key)
    if (entry) { cache.delete(key); cache.set(key, entry) } else {
      const controller = new AbortController()
      const made: Entry = { promise: definition.read(z, x, y, controller.signal), controller, waiters: 0, done: false }
      entry = made
      cache.set(key, made)
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value as string)
      const forget = () => { if (cache.get(key) === made) cache.delete(key) }
      made.promise.then((raster) => { made.done = true; if (!raster) forget() }, () => { made.done = true; forget() })
    }
    const shared = entry
    if (!signal) shared.waiters = Infinity
    else if (!signal.aborted) {
      shared.waiters++
      signal.addEventListener("abort", () => {
        if (--shared.waiters <= 0 && !shared.done) { shared.controller.abort(); if (cache.get(key) === shared) cache.delete(key) }
      }, { once: true })
    }
    return shared.promise
  }

  maplibregl.addProtocol(scheme, async (params, abortController) => {
    const m = params.url.match(/:\/\/(\d+)\/(-?\d+)\/(-?\d+)/)
    if (!m) throw new Error(`Invalid ${scheme} tile address: ${params.url}`)
    const raster = await read(Number(m[1]), Number(m[2]), Number(m[3]), abortController.signal)
    if (abortController.signal.aborted) throw new DOMException("Aborted", "AbortError")
    if (!raster) throw new TileNotFound(params.url)
    return { data: await toTileImage((definition.pixels ?? terrariumPixels)(raster), raster.width, raster.height) }
  })

  // The modes' way in: the decoded heights, with the holes as a mask.
  const core = createDemCore(options.pool ? { pool: options.pool } : {})
  core.decodedTileLoader = async (url, _encoding, signal) => {
    const m = url.match(/:\/\/(\d+)\/(-?\d+)\/(-?\d+)/)
    if (!m) return null
    const raster = await read(Number(m[1]), Number(m[2]), Number(m[3]), signal).catch((error) => {
      if ((error as { status?: number })?.status === 404) return null
      throw error
    })
    return raster ? decodedTile(raster) : null
  }
  const dem = demSource({ tiles, encoding: "terrarium", tileSize, minzoom, maxzoom, attribution: options.attribution, core })

  const format: DemFormat = {
    scheme,
    get source(): FormatSource {
      return {
        type: "raster-dem", tiles: [tiles], tileSize, minzoom, maxzoom, encoding: "terrarium",
        ...(options.bounds ? { bounds: options.bounds } : {}),
        ...(options.attribution ? { attribution: options.attribution } : {}),
      }
    },
    dem,
    tile: (z, x, y, o) => read(z, x, y, o?.signal),
    addTo(map, id) {
      map.addSource(id, format.source as never)
      return format
    },
    remove() {
      maplibregl.removeProtocol(scheme)
      cache.clear()
    },
  }
  return format
}

const decoded = new WeakMap<ElevationRaster, DecodedTile>()
/** A raster as dem-core's decoded tile: Float32 heights, `valid` 0 on a hole
 *  or on a height that is not a number (written 0). */
export function decodedTile(raster: ElevationRaster): DecodedTile {
  const hit = decoded.get(raster)
  if (hit) return hit
  const { width, height, hole } = raster
  const data = raster.data instanceof Float32Array ? raster.data : Float32Array.from(raster.data)
  let valid: Uint8Array | undefined
  for (let i = 0; i < data.length; i++) {
    const bad = !Number.isFinite(data[i])
    if (bad || hole?.[i]) {
      if (!valid) valid = new Uint8Array(data.length).fill(1)
      valid[i] = 0
      if (bad) data[i] = 0
    }
  }
  const tile: DecodedTile = valid ? { data, width, height, valid } : { data, width, height }
  decoded.set(raster, tile)
  return tile
}
