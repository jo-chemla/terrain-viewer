// Mound and pit candidates (barrows, tells, spoil heaps, quarry pits) as a
// MapLibre vector source of points, detected in the browser from elevation
// tiles.
//
//   import { demSource } from "@iconem/dem-core"
//   import { mounds } from "@iconem/maplibre-dem-modes/mounds"
//
//   const dem = demSource({ tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", tileSize: 512, maxzoom: 12 })
//   const found = mounds(maplibregl, dem, { method: "dog", dogMinDiameterM: 20, dogMaxDiameterM: 200 })
//   found.addTo(map, "mounds")
//   map.addLayer({ id: "mounds", type: "circle", source: "mounds", "source-layer": "mounds", paint: { "circle-radius": 5, "circle-color": ["case", ["==", ["get", "pit"], 1], "#06c", "#c30"] } })
//   found.set({ dogThresholdM: 1 })
//
// Two methods (see mounds/mound-tiles.ts and mounds/dog-blobs.ts): "lrm", a
// difference of two local relief scales with three shape vetoes, and "dog",
// a scale-space blob detector whose points carry their own diameter.
// Every point has `a` (relief, m) and `pit` (0 or 1); see the tile function
// for the others.
import type { DemSource } from "@iconem/dem-core"
import { moundTile, type MoundOptions } from "./mounds/mound-tiles.ts"
import type { MapLibreVectorProtocols } from "./isolines.ts"

export interface MoundsSource {
  type: "vector"
  tiles: string[]
  minzoom: number
  maxzoom: number
  attribution?: string
}

export interface Mounds {
  /** The tile scheme registered. */
  readonly scheme: string
  /** The vector source: one layer of points, "mounds". */
  readonly source: MoundsSource
  readonly options: Readonly<Partial<MoundOptions>>
  /** `map.addSource(id, source)`, remembered so that `set` refreshes it. */
  addTo(map: { addSource(id: string, source: never): unknown; getSource(id: string): unknown }, id: string): this
  /** Changes options; the tiles are asked again. */
  set(options: Partial<MoundOptions>): void
  /** Unregisters the scheme. Remove the layers and the source first. */
  remove(): void
}

let nextId = 1

export function mounds(maplibregl: MapLibreVectorProtocols, dem: DemSource, initial: Partial<MoundOptions> = {}): Mounds {
  const scheme = `dem-mounds-${nextId++}`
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
    const data = await moundTile(dem, Number(m[2]), Number(m[3]), Number(m[4]), options, abortController.signal)
    if (stale()) throw new DOMException("Aborted", "AbortError")
    return { data }
  })

  const self: Mounds = {
    scheme,
    get source(): MoundsSource {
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

export * from "./mounds/mound-tiles.ts"
export * from "./mounds/dog-blobs.ts"
