// A line at a value, and the area above it, as a MapLibre vector source cut
// from elevation tiles in the browser.
//
//   import { demSource } from "@iconem/dem-core"
//   import { isolines } from "@iconem/maplibre-dem-modes/isolines"
//
//   const dem = demSource({ tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", tileSize: 512, maxzoom: 12 })
//   const snow = isolines(maplibregl, dem, { value: 2500 })
//   snow.addTo(map, "snow")
//   map.addLayer({ id: "above", type: "fill", source: "snow", "source-layer": "isoband", paint: { "fill-color": "#fff", "fill-opacity": 0.4 } })
//   map.addLayer({ id: "line", type: "line", source: "snow", "source-layer": "isoline", paint: { "line-color": "#036" } })
//   snow.set({ value: 3000 })
//
// For the line of a mode (a slope of 30 degrees), give the mode's own tiles
// as the DEM: `demSource({ tiles: slope.source.tiles[0], encoding: "terrarium", tileSize, maxzoom })`
// reads them through MapLibre's protocol only if your core's `loadTile`
// knows the scheme; the app does this with its protocol registry.
import type { DemSource } from "@iconem/dem-core"
import { isolineTile, type IsolineTileOptions } from "./isoline-tiles.ts"

/** The two functions of MapLibre GL JS used here, for a vector source. */
export interface MapLibreVectorProtocols {
  addProtocol(scheme: string, handler: (params: { url: string }, abortController: AbortController) => Promise<{ data: Uint8Array }>): void
  removeProtocol(scheme: string): void
}

export interface IsolinesSource {
  type: "vector"
  tiles: string[]
  minzoom: number
  maxzoom: number
  attribution?: string
}

export interface Isolines {
  /** The tile scheme registered. */
  readonly scheme: string
  /** The vector source: layers "isoband" (polygons) and "isoline" (lines). */
  readonly source: IsolinesSource
  readonly options: Readonly<IsolineTileOptions>
  /** `map.addSource(id, source)`, remembered so that `set` refreshes it. */
  addTo(map: { addSource(id: string, source: never): unknown; getSource(id: string): unknown }, id: string): this
  /** Changes the value or the smoothing; the tiles are asked again. */
  set(options: Partial<IsolineTileOptions>): void
  /** Unregisters the scheme. Remove the layers and the source first. */
  remove(): void
}

let nextId = 1

export function isolines(maplibregl: MapLibreVectorProtocols, dem: DemSource, initial: IsolineTileOptions): Isolines {
  if (!Number.isFinite(initial?.value)) throw new Error("isolines: `value` is the number the line is traced at")
  const scheme = `dem-isolines-${nextId++}`
  let options = { ...initial }
  let revision = 1
  const bound: { map: { getSource(id: string): unknown }; id: string }[] = []
  const tilesOf = () => [`${scheme}://${revision}/{z}/{x}/{y}`]

  maplibregl.addProtocol(scheme, async (params, abortController) => {
    const m = params.url.match(/:\/\/(\d+)\/(\d+)\/(-?\d+)\/(-?\d+)/)
    if (!m) throw new Error(`Invalid ${scheme} tile address: ${params.url}`)
    const asked = Number(m[1])
    const stale = () => abortController.signal.aborted || asked !== revision
    if (stale()) throw new DOMException("Aborted", "AbortError")
    const data = await isolineTile(dem, Number(m[2]), Number(m[3]), Number(m[4]), options, abortController.signal)
    if (stale()) throw new DOMException("Aborted", "AbortError")
    return { data }
  })

  const self: Isolines = {
    scheme,
    get source(): IsolinesSource {
      return { type: "vector", tiles: tilesOf(), minzoom: dem.minzoom, maxzoom: dem.maxzoom, ...(dem.attribution ? { attribution: dem.attribution } : {}) }
    },
    get options() { return options },
    addTo(map, id) {
      map.addSource(id, self.source as never)
      bound.push({ map, id })
      return self
    },
    set(changes) {
      options = { ...options, ...changes }
      revision++
      for (const { map, id } of bound) (map.getSource(id) as { setTiles?: (tiles: string[]) => void } | undefined)?.setTiles?.(tilesOf())
    },
    remove() {
      maplibregl.removeProtocol(scheme)
      bound.length = 0
    },
  }
  return self
}

export * from "./isoline-tiles.ts"
export { luminanceTile } from "./luminance.ts"
export { encodeVectorTile, GeomType, type PropertyValue, type VectorTileFeature, type VectorTileLayer, type VectorTileInput } from "./mvt-encode.ts"
