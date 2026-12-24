# @iconem/maplibre-tile-grids

Imagery tiles cut on a grid other than Web Mercator's, as a MapLibre GL JS raster source. The warp runs in the browser: no tile server, no GDAL.

Not on npm yet (`"private": true`).

```ts
import maplibregl from "maplibre-gl"
import { tileGrid } from "@iconem/maplibre-tile-grids"

const yandex = tileGrid(maplibregl, { tiles: "https://example.com/{z}/{x}/{y}.jpg", grid: "EPSG:3395" })
map.addSource("yandex", yandex.source)
map.addLayer({ id: "yandex", type: "raster", source: "yandex" })
// later: map.removeLayer("yandex"); map.removeSource("yandex"); yandex.remove()
```

| Grid | What it is | Who serves it |
|---|---|---|
| `EPSG:3395` | World Mercator on the WGS84 ellipsoid, same tile numbering as Web Mercator | Yandex |
| `EPSG:4326` | The geographic grid: origin (-180, 90), 256 px tiles, level 0 is 2 x 1 tiles | An ArcGIS tile cache published in WGS84, WMTS `WorldCRS84Quad` |

## How

Both grids share their columns with Web Mercator: the same longitude lands on the same pixel column. Only the rows differ. So a Web Mercator tile reads one or two source tiles of the same column and resamples rows alone, each output row interpolated between the two source rows around its latitude. An `EPSG:4326` tile at zoom `z` is read at level `z - 1`; zoom 0 is transparent.

Tiles are 256 px. Pictures only: interpolating the bytes of Terrarium or Mapbox elevation tiles would corrupt the heights.

## Without the source

```ts
import { warpTile } from "@iconem/maplibre-tile-grids"
const rgba = await warpTile("EPSG:3395", "https://example.com/{z}/{x}/{y}.jpg", 12, 2121, 1441) // Uint8ClampedArray, 256 x 256 x 4
```

`warpTile` needs `fetch`, `createImageBitmap` and `OffscreenCanvas` (a browser or a worker).

## In Terrain Viewer

`lib/epsg3395-protocol.ts` registers the two warps as `epsg3395://` and `epsg4326://`. Their outputs on fixed inputs are in the golden test (`lib/dem-golden.test.ts`, keys `extra/epsg3395/*` and `extra/epsg4326/*`).
