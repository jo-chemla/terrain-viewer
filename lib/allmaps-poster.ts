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
// - No interaction to anticipate: the print asks for no overview level and no
//   tiles past the canvas (which already has the piece's margin).
//
// Flat only, as on screen: tilted or with terrain the app shows Allmaps' tile
// server instead (a raster layer, printed like any other), and the custom
// layer is hidden, which keeps it out of the poster.
import type { CustomLayerInterface, Map as MlMap } from "maplibre-gl"
import type { WarpedMapLayer } from "@allmaps/maplibre"

type WarpedMapLayerClass = typeof WarpedMapLayer
type Printable = CustomLayerInterface & { posterBusy: () => boolean }

/** After the last sign of activity (a tile in, a texture uploaded, a new
 *  viewport) the copy is still held busy this long: the library's throttles
 *  (200 ms to ask for tiles, 200 ms to upload textures, 50 ms to repaint) run
 *  one after the other. */
const QUIET_MS = 700

/** The private parts of the renderer the loading signal reads, checked before use. */
type RendererParts = {
  tileCache?: { tilesFetchingCount?: number; addEventListener?: (type: string, fn: () => void) => void }
  warpedMapList?: { getWarpedMaps?: () => Iterable<{ fetchingImageInfo?: boolean }>; addEventListener?: (type: string, fn: () => void) => void }
  addEventListener?: (type: string, fn: () => void) => void
}

/** A copy of `live` for the print map: the same maps, options and opacity. */
function printCopy(live: WarpedMapLayer, Layer: WarpedMapLayerClass): Printable {
  class PrintWarpedMapLayer extends Layer {
    private lastActivity = performance.now()
    private lastView = ""
    private added = false

    onAdd(map: MlMap, gl: WebGL2RenderingContext) {
      super.onAdd(map as never, gl)
      const touch = () => { this.lastActivity = performance.now() }
      const renderer = this.renderer as unknown as RendererParts | undefined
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
  }
  return new PrintWarpedMapLayer({ layerId: live.id, anticipateInteraction: false } as never) as unknown as Printable
}

/** Makes a live WarpedMapLayer printable: gives it the `posterClone` the
 *  poster export looks for on a custom layer (lib/poster-render.ts). */
export function makeWarpedMapPrintable(live: WarpedMapLayer, Layer: WarpedMapLayerClass): void {
  (live as unknown as { posterClone: () => Printable }).posterClone = () => printCopy(live, Layer)
}
