# @iconem/maplibre-tile-grids

Imagery tiles cut on a grid other than Web Mercator's, as a MapLibre GL JS raster source. The warp runs in the browser: no tile server, no GDAL.

Not on npm (`"private": true`): `npm install @iconem/maplibre-tile-grids` does not work yet. How to install it in another project today (packed files), with examples that were run: [Use the Packages](https://terrain-viewer.iconem.com/docs/dev/use-the-packages).

```ts
import * as maplibregl from "maplibre-gl" // before MapLibre 6: import maplibregl from "maplibre-gl"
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

## Was a package of our own needed?

Searched on 24 December 2026 (npm and the web) for a library that warps raster tiles of another grid for MapLibre GL JS.

MapLibre GL JS itself draws Web Mercator tiles only. Other tile projections are an open request ([discussion 163](https://github.com/maplibre/maplibre/discussions/163)) and a line of its [roadmap](https://maplibre.org/roadmap/maplibre-gl-js/non-mercator-projection). OpenLayers [reprojects raster tiles itself](https://openlayers.org/doc/tutorials/raster-reprojection.html); MapLibre does not.

| Library | What it does | State on that day |
|---|---|---|
| [maplibre-gl-raster-reprojection](https://github.com/bwswedberg/maplibre-gl-raster-reprojection) | The closest: an `addProtocol` handler that redraws tiles of another grid onto Web Mercator tiles, on a canvas, strip by strip. Ships one preset, EPSG:4326 to 3857 | npm 1.0.4, last published 2024-10-15, 3 versions, MIT, about 9 KB plus one dependency ([tilebelt-wgs84](https://www.npmjs.com/package/tilebelt-wgs84)), 9 stars |
| [map-tile-adapter](https://www.npmjs.com/package/map-tile-adapter) | The same author's wider take on it | 1.0.0-beta.5, 227 KB, a beta |
| [@qziov/maplibre-reprojected](https://www.npmjs.com/package/@qziov/maplibre-reprojected) | One picture laid over the map, EPSG:4326 to 3857, on a WebGL mesh. Not tiles | one version (August 2025), 1.1 MB |
| [maplibre-proj](https://www.npmjs.com/package/maplibre-proj) | Vector tiles and GeoJSON in other projections, with proj compiled to WebAssembly. Not raster | 0.0.7 (October 2026) |

Compared with the closest one:

| | maplibre-gl-raster-reprojection | this package |
|---|---|---|
| Grids | EPSG:4326 as a preset; another grid by writing its tile maths yourself | EPSG:3395 and EPSG:4326, both built in |
| Method | Strips of the source tiles drawn on a canvas, nearest row by default | Each output row interpolated between the two source rows around its latitude |
| Size | About 9 KB and one dependency | 11 KB of source, 6 KB packed, no dependency |
| Maintained | Last release October 2024 | Here, with the app |
| Tested | Its own unit tests | Recorded outputs in the app's golden test |

Answer: no library found has an EPSG:3395 preset, which is the grid the app needs first (Yandex). The closest library could have been used for EPSG:4326, at about the same size, with a dependency and a coarser resampling by default. So the package was not strictly needed for EPSG:4326, and was needed for EPSG:3395. We keep ours and do not depend on the other: one small file covers both grids, and its outputs are recorded. If MapLibre gains tile reprojection, this package goes.

The sizes, dates and star counts are what npm and GitHub showed on 24 December 2026. The other library's resampling was read from its README, not measured.
