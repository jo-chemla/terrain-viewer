// A map warped in the browser by Allmaps, on a poster. Allmaps' WarpedMapLayer
// is a MapLibre custom layer bound to one map and one WebGL context (its
// renderer holds the programs, a texture array of IIIF tiles per map and a
// worker pool), so the live layer cannot be moved to the print map; a second
// instance of the same class can be made there and given the same maps (the
// georeferenced maps the live layer parsed from its annotation, with each
// map's options: background removal, transformation, mask) and the same
// opacity. Three things differ from the screen:
//
// - Resolution. The library reads its viewport in CSS pixels and picks the
//   IIIF zoom level for those (it ignores the pixel ratio), and it takes the
//   pixel ratio from `window`, not from the map. A print map of 3.125 device
//   pixels per CSS pixel (300 dpi) would get tiles three times too coarse.
//   The copy hands the library a viewport counted in the canvas' device
//   pixels, so the level is the print's, no finer than the image has.
// - Loading. MapLibre's `idle` knows nothing of the image descriptions and
//   IIIF tiles the layer fetches by itself, nor of the 200 ms throttles
//   between a tile's arrival and its upload to the GPU: `posterBusy` says so
//   (lib/poster-render.ts waits for it between two idles).
// - Failed tiles. The library (1.0.0-beta.84) fetches a tile in a worker and,
//   when that fails, only logs it: no error event, its count of tiles being
//   fetched never comes down, the tile is never asked again. On screen that
//   is a hole; on a poster the export waited for the tile until its time
//   limit, six minutes a piece (seen on an A1 from David Rumsey's server,
//   which dropped twenty requests at once). The copy's tiles are fetched here
//   instead, as the library's own non-worker tile does, three tries each, and
//   a tile that still fails is told to the library (its count comes down) and
//   counted (`posterErrors`), so the export ends and says what is missing.
// - No interaction to anticipate: the print asks for no overview level and no
//   tiles past the canvas (which already has the piece's margin).
//
// Flat only, as on screen: tilted or with terrain the app shows Allmaps' tile
// server instead (a raster layer, printed like any other), and the custom
// layer is hidden, which keeps it out of the poster.
import type { CustomLayerInterface, Map as MlMap } from "maplibre-gl"
import type { WarpedMapLayer } from "@allmaps/maplibre"

type WarpedMapLayerClass = typeof WarpedMapLayer
type Printable = CustomLayerInterface & { posterBusy: () => boolean; posterErrors: () => number }

/** After the last sign of activity (a tile in, a texture uploaded, a new
 *  viewport) the copy is still held busy this long: the library's throttles
 *  (200 ms to ask for tiles, 200 ms to upload textures, 50 ms to repaint) run
 *  one after the other. */
const QUIET_MS = 700

/** The private parts of the renderer the loading signal reads, checked before use. */
type RendererParts = {
  tileCache?: { tilesFetchingCount?: number; addEventListener?: (type: string, fn: () => void) => void; cacheableTileFactory?: TileFactory }
  warpedMapList?: { getWarpedMaps?: () => Iterable<{ fetchingImageInfo?: boolean }>; addEventListener?: (type: string, fn: () => void) => void }
  addEventListener?: (type: string, fn: () => void) => void
}

/** A tile of the library's cache, as far as its fetch is replaced (checked before use). */
type CacheTile = {
  fetchableTile?: { tileUrl?: string; tile?: { tileZoomLevel?: { width?: number; height?: number } }; options?: { spritesInfo?: unknown } }
  abortController?: AbortController
  data?: unknown
  fetch?: () => Promise<unknown>
  dispatchTileFetched?: () => void
  dispatchTileFetchError?: (error: unknown) => void
}
type TileFactory = (fetchableTile: unknown, fetchFn?: unknown) => CacheTile

/** Tries a tile is fetched, and the waits between them. */
export const TILE_TRIES = 3
const TILE_RETRY_MS = [700, 2000]

/** `run` until it succeeds, `tries` times at most, waiting `waits[i]` ms
 *  after failure i; an abort ends it at once. Throws the last error. */
export async function withRetries<T>(run: () => Promise<T>, tries: number, waits: readonly number[], signal?: AbortSignal, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (signal?.aborted || (error as { name?: string } | null)?.name === "AbortError" || attempt >= tries - 1) throw error
      await sleep(waits[Math.min(attempt, waits.length - 1)] ?? 0)
      if (signal?.aborted) throw error
    }
  }
}

/** Replaces the fetch of the tiles a factory makes (see the file's header):
 *  the tile's picture read here, tried again when it fails, and the library
 *  told of a tile that cannot be had. Tiles cut from a sprite sheet and tiles
 *  that lack the parts read here keep the library's own fetch. */
function retryingFactory(make: TileFactory, onFailed: (url: string, error: unknown) => void): TileFactory {
  return (fetchableTile, fetchFn) => {
    const tile = make(fetchableTile, fetchFn)
    const url = tile.fetchableTile?.tileUrl
    const level = tile.fetchableTile?.tile?.tileZoomLevel
    const signal = tile.abortController?.signal
    if (!url || !level?.width || !level.height || !signal || tile.fetchableTile?.options?.spritesInfo || typeof tile.dispatchTileFetched !== "function" || typeof tile.dispatchTileFetchError !== "function") return tile
    const { width, height } = level as { width: number; height: number }
    tile.fetch = async () => {
      try {
        tile.data = await withRetries(async () => {
          const response = await fetch(url, { signal })
          if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
          const bitmap = await createImageBitmap(await response.blob())
          const context = new OffscreenCanvas(width, height).getContext("2d")
          if (!context) throw new Error("Could not create OffscreenCanvas context")
          context.drawImage(bitmap, 0, 0)
          bitmap.close()
          return context.getImageData(0, 0, width, height)
        }, TILE_TRIES, TILE_RETRY_MS, signal)
        tile.dispatchTileFetched!()
      } catch (error) {
        if (signal.aborted || (error as { name?: string } | null)?.name === "AbortError") return tile.data
        onFailed(url, error)
        tile.dispatchTileFetchError!(error)
      }
      return tile.data
    }
    return tile
  }
}

/** A copy of `live` for the print map: the same maps, options and opacity. */
function printCopy(live: WarpedMapLayer, Layer: WarpedMapLayerClass): Printable {
  class PrintWarpedMapLayer extends Layer {
    private lastActivity = performance.now()
    private lastView = ""
    private added = false
    private failed = 0

    onAdd(map: MlMap, gl: WebGL2RenderingContext) {
      super.onAdd(map as never, gl)
      const touch = () => { this.lastActivity = performance.now() }
      const renderer = this.renderer as unknown as RendererParts | undefined
      const cache = renderer?.tileCache
      if (cache && typeof cache.cacheableTileFactory === "function") {
        cache.cacheableTileFactory = retryingFactory(cache.cacheableTileFactory, (url, error) => {
          this.failed++
          console.warn(`[poster] a tile of the warped map could not be loaded after ${TILE_TRIES} tries: ${url}`, error)
        })
      }
      for (const type of ["imageloaded", "changed"]) renderer?.addEventListener?.(type, touch)
      for (const type of ["maptileloaded", "requestedtilesloading", "allrequestedtilesloaded", "tilefetcherror"]) renderer?.tileCache?.addEventListener?.(type, touch)
      for (const type of ["warpedmapadded", "imageinfofetcherror"]) renderer?.warpedMapList?.addEventListener?.(type, touch)
      try {
        for (const warped of live.getWarpedMaps()) {
          const result = this.addGeoreferencedMap(warped.georeferencedMap, live.getMapMapOptions(warped.mapId))
          if ((result as unknown) instanceof Error) console.warn("[poster] a warped map could not be copied:", result)
        }
        this.setOpacity(live.getOpacity())
      } catch (error) {
        console.warn("[poster] the warped maps could not be copied to the print map:", error)
      }
      this.added = true
      touch()
    }

    render() {
      const map = this.map as unknown as MlMap | undefined
      if (!map) return
      const canvas = map.getCanvas()
      const ratio = canvas.width / Math.max(1, canvas.offsetWidth)
      const key = `${canvas.width}x${canvas.height}:${map.unproject([0, 0]).toArray().join(",")}:${map.unproject([canvas.offsetWidth, canvas.offsetHeight]).toArray().join(",")}`
      if (key !== this.lastView) { this.lastView = key; this.lastActivity = performance.now() }
      // The library's own render(), reading a map whose pixels are the
      // canvas' device pixels (see the file's header).
      const device = {
        getCanvas: () => ({ offsetWidth: canvas.width, offsetHeight: canvas.height }),
        unproject: ([x, y]: [number, number]) => map.unproject([x / ratio, y / ratio]),
        getBearing: () => map.getBearing(),
        // What the library may call on its map while it draws (an event passed on, a repaint asked).
        fire: (...args: unknown[]) => (map.fire as (...a: unknown[]) => unknown)(...args),
        triggerRepaint: () => map.triggerRepaint(),
      }
      this.map = device as never
      try { super.render() } finally { this.map = map as never }
    }

    /** Whether a description or a tile is still on its way, or has just come in. */
    posterBusy(): boolean {
      if (!this.added) return false
      if (performance.now() - this.lastActivity < QUIET_MS) return true
      const renderer = this.renderer as unknown as RendererParts | undefined
      try {
        if ((renderer?.tileCache?.tilesFetchingCount ?? 0) > 0) return true
        for (const warped of renderer?.warpedMapList?.getWarpedMaps?.() ?? []) if (warped.fetchingImageInfo) return true
      } catch { /* a part of the library that is no longer there: the quiet time alone */ }
      return false
    }

    /** The tiles that could not be had since this was last asked. */
    posterErrors(): number {
      const failed = this.failed
      this.failed = 0
      return failed
    }
  }
  return new PrintWarpedMapLayer({ layerId: live.id, anticipateInteraction: false } as never) as unknown as Printable
}

/** Makes a live WarpedMapLayer printable: gives it the `posterClone` the
 *  poster export looks for on a custom layer (lib/poster-render.ts). */
export function makeWarpedMapPrintable(live: WarpedMapLayer, Layer: WarpedMapLayerClass): void {
  (live as unknown as { posterClone: () => Printable }).posterClone = () => printCopy(live, Layer)
}
