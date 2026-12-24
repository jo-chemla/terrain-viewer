# @iconem/maplibre-dem-formats

Elevation formats as MapLibre GL JS `raster-dem` sources, read in the browser. Each format is a source you add to the map (3D terrain, hillshade, color relief, contours) and a `dem` the modes of `@iconem/maplibre-dem-modes` compute from.

Not on npm: the package is `private` in this repository (`packages/maplibre-dem-formats`). The terrain viewer's own `float32dem://`, `lerc://`, `quantized-mesh://` and `vrt://` protocols call it. `npm install @iconem/maplibre-dem-formats` does not work yet. How to install it in another project today (packed files), with examples that were run: [Use the Packages](https://terrain-viewer.iconem.com/docs/dev/use-the-packages). It needs `@iconem/dem-core` and `maplibre-gl` (4 or later) beside it.

| Entry | Reads | Brings |
|---|---|---|
| `@iconem/maplibre-dem-formats/geotiff` | a Float32 GeoTIFF by its address (cloud-optimised or not), and a WMS, a WCS or an ArcGIS ImageServer answering Float32 GeoTIFF | `geotiff` |
| `@iconem/maplibre-dem-formats/lerc` | LERC tiles (ArcGIS ImageServer `/tile/{z}/{y}/{x}`) | `lerc` (WebAssembly) |
| `@iconem/maplibre-dem-formats/quantized-mesh` | Cesium quantized-mesh terrain, by address or Cesium ion asset | `@loaders.gl/terrain` |
| `@iconem/maplibre-dem-formats/vrt` | a GDAL `.vrt` mosaic of GeoTIFF files, in any projection | `geotiff`, `proj4` |

An entry loads only its own library: importing `/lerc` does not bring `geotiff`, and so on. `@iconem/maplibre-dem-formats` alone (`createFormat`) brings none, for a format of your own.

## Usage

```ts
import * as maplibregl from "maplibre-gl" // before MapLibre 6: import maplibregl from "maplibre-gl"
import { geotiffDem } from "@iconem/maplibre-dem-formats/geotiff"
import { analysisMode } from "@iconem/maplibre-dem-modes/analysis"

const cog = geotiffDem(maplibregl, { url: "https://example.com/dem.tif" })
const { bounds, minzoom, maxzoom } = (await cog.info()) ?? {} // from the file's header

cog.addTo(map, "dem") // map.addSource("dem", cog.source)
map.setTerrain({ source: "dem" })
map.addLayer({ id: "hillshade", type: "hillshade", source: "dem" })

// A mode from the same elevation: it reads the decoded heights, not the map's tiles.
const slope = analysisMode(maplibregl, cog.dem, { type: "slope" })
slope.addTo(map, "slope")
map.addLayer({ id: "slope", type: "color-relief", source: "slope", paint: { "color-relief-color": slope.ramp() } })

cog.remove() // after map.removeLayer / map.removeSource
```

`maplibregl` is passed as an argument (only `addProtocol` and `removeProtocol` are called): the package imports no MapLibre of its own. Each format registers a tile scheme of its own, so several can be on a map at once.

## What a format is

| | |
|---|---|
| `source` | The `raster-dem` source to add (Terrarium; a pixel without data has alpha 254 and 0 m). |
| `dem` | The same elevation as a `@iconem/dem-core` source, for the modes. One read of a tile serves the map and every mode. |
| `tile(z, x, y)` | One tile as metres: `{ data, width, height, hole? }`, or `null` where the source has nothing. |
| `addTo(map, id)` | `map.addSource(id, source)`. |
| `remove()` | Unregisters the scheme and empties the cache. |
| `scheme` | The tile scheme registered (`dem-geotiff-1`, …). |

Options every format takes: `tileSize` (256), `minzoom` (0), `maxzoom` (14), `bounds`, `attribution`, `cacheSize` (200 decoded tiles), `pool` (the worker pool of the modes reading `dem`).

## GeoTIFF

```ts
// A file: its address, or its bytes (ArrayBuffer, Blob, File).
geotiffDem(maplibregl, { url: "https://example.com/dem.tif" })

// A service: the request with {bbox-epsg-3857} where the tile's box goes.
geotiffDem(maplibregl, {
  url: "https://example.com/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=dtm&FORMAT=image/geotiff&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256",
  nodataFloor: -500, // heights below are holes
})
```

A file in Web Mercator or in degrees (EPSG:4326) needs nothing else. A file in another projection needs `project(lng, lat)`, which returns the file's coordinates (with proj4: `(lng, lat) => proj4("EPSG:4326", def).forward([lng, lat])`); `info()` then has no bounds, give `bounds` and `maxzoom` yourself. The reader takes the overview that suits the zoom, reads only the blocks a tile covers, and treats the file's no-data value, NaN and values beyond ±1e30 as holes. A file without overviews is refused below the zoom where a tile would decode more than `maxReadPixels` (16 million).

| Option | |
|---|---|
| `band` | The band holding the heights. Default the first. |
| `project` | Longitude and latitude to the file's coordinates, for a projection other than Web Mercator or degrees. |
| `nodataFloor`, `nodataFill` | Heights at or below `nodataFloor` are holes; `nodataFill` is written in a hole's place (default 0). |
| `decoderPool` | A `geotiff` `Pool`, to decode in workers. |
| `supersample` | A service: ask each tile at 2, 3 or 4 times the size and average down (a server that fills a small request by picking one pixel in many). |
| `wcs2` | A WCS 2.0 service: `{ x, y, scale }`, the axis labels and how the size is asked. |
| `onHostResult(host, ok)` | A service: called after each request, to keep a host's health. |

A service is asked with a few requests at a time per host, a time limit, and again after a 429 or a 5xx. `fetchFloat32Raster`, `openGeotiff` and `readGeotiffTile` are exported for use without a map.

## LERC

```ts
import { lercDem } from "@iconem/maplibre-dem-formats/lerc"
import wasmUrl from "lerc/lerc-wasm.wasm?url" // Vite; any address the file is served at

const lerc = lercDem(maplibregl, {
  url: "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer/tile/{z}/{y}/{x}",
  wasmUrl,
})
```

The decoder is WebAssembly; `wasmUrl` says where `lerc-wasm.wasm` is served (without it the decoder looks beside its own script, which a bundler usually breaks). ArcGIS tiles are 257 pixels a side: the shared last row and column are dropped. Masked pixels are holes.

## Quantized mesh

```ts
import { quantizedMeshDem } from "@iconem/maplibre-dem-formats/quantized-mesh"

quantizedMeshDem(maplibregl, { url: "https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/20250101" })
quantizedMeshDem(maplibregl, { ion: { assetId: 1, token: "…" } }) // Cesium World Terrain
```

The meshes are in the geographic tiling scheme; each Web Mercator tile is drawn from the meshes under it, triangle by triangle. `detail` (default 1) is how many levels finer than the tile the meshes are taken, `maxLevel` (15) the tileset's deepest level. Heights are above the ellipsoid, as the tileset gives them.

## VRT

```ts
import { getVrtInfo, vrtDem } from "@iconem/maplibre-dem-formats/vrt"

const url = "https://example.com/mosaic.vrt"
const info = await getVrtInfo(url) // bounds, minzoom, maxzoom, sourceCount
const mosaic = vrtDem(maplibregl, { url, ...info })
```

The index is read once; a tile reads only the files it touches (their overviews when they have some), reprojected from the mosaic's projection. UTM, Web Mercator and degrees are known; for another EPSG code give a lookup with `setEpsgLookup((code) => proj4String)`. A tile that would touch more than `maxSourcesPerTile` files (40) is refused: give the source the `minzoom` of `getVrtInfo`. Files must allow cross-origin range requests.

## A format of your own

```ts
import { createFormat } from "@iconem/maplibre-dem-formats"

const format = createFormat(maplibregl, {
  kind: "mine",
  read: async (z, x, y, signal) => ({ data: new Float32Array(256 * 256), width: 256, height: 256 }), // or null
})
```

## Demos

```sh
pnpm --filter @iconem/maplibre-dem-formats demo        # http://localhost:5191
pnpm --filter @iconem/maplibre-dem-formats demo:build  # static files in demo/dist
```

One page per entry, each with the format as 3D terrain and hillshade and a slope computed from it: a 10 GB swisstopo COG in the Swiss projection, Esri's world elevation in LERC, swisstopo's Cesium terrain, a VRT of a drone survey.

## Build and tests

```sh
pnpm --filter @iconem/maplibre-dem-formats build  # dist/: ES modules and .d.ts
pnpm --filter @iconem/maplibre-dem-formats test   # no network: fixtures in test/fixtures
```

Bundled and minified, without MapLibre: `/geotiff` 312 KB (117 KB gzipped, most of it geotiff.js's decoders, loaded when a file needs them), `/lerc` 22 KB plus the 117 KB WebAssembly file, `/quantized-mesh` 31 KB, `/vrt` 694 KB (254 KB gzipped: geotiff.js whole, proj4), the root entry 11 KB.

## Licence

MIT. The libraries each entry uses keep their own: geotiff.js (MIT), lerc (Apache-2.0), loaders.gl (MIT), proj4js (MIT).
