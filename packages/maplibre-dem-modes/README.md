# @iconem/maplibre-dem-modes

Relief and terrain modes for MapLibre GL JS, computed in the browser from any elevation tiles (Terrarium or Mapbox terrain-rgb). Each mode is a source you add to the map.

Not on npm: the package is `private` in this repository (`packages/maplibre-dem-modes`). The terrain viewer's own protocols call its tile functions. `npm install @iconem/maplibre-dem-modes` does not work yet. How to install it in another project today (packed files), with examples that were run: [Use the Packages](https://terrain-viewer.iconem.com/docs/dev/use-the-packages). It needs `@iconem/dem-core` and `maplibre-gl` (4 or later) beside it.

| Entry | Modes |
|---|---|
| `@iconem/maplibre-dem-modes/relief` | sky-view factor, positive and negative openness, local dominance, local relief model |
| `@iconem/maplibre-dem-modes/analysis` | slope, aspect, six curvatures, TPI, TRI, roughness, structure tensor (blobness) |
| `@iconem/maplibre-dem-modes/lighting` | cast shadows, normal map, Phong, matcap |
| `@iconem/maplibre-dem-modes/difference` | one elevation source minus another (a height model, a change between two dates) |
| `@iconem/maplibre-dem-modes/isolines` | the line at a value and the area above it, as vector tiles |
| `@iconem/maplibre-dem-modes/hydrology` | River REM: metres above a river, from its centerline |
| `@iconem/maplibre-dem-modes/mounds` | mound and pit candidates, as vector tiles |

## Usage

```ts
import * as maplibregl from "maplibre-gl" // before MapLibre 6: import maplibregl from "maplibre-gl"
import { demSource } from "@iconem/dem-core"
import { reliefMode } from "@iconem/maplibre-dem-modes/relief"

const dem = demSource({
  tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp",
  encoding: "terrarium",
  tileSize: 512,
  maxzoom: 12,
})

const svf = reliefMode(maplibregl, dem, { type: "sky-view-factor", radius: 32 })

svf.addTo(map, "svf") // map.addSource("svf", svf.source), remembered for set()
map.addLayer({ id: "svf", type: "color-relief", source: "svf", paint: { "color-relief-color": svf.ramp("greys") } })

svf.set({ radius: 64 })                          // the tiles are computed again; the elevation is not fetched again
const value = await svf.valueAt(map.getCenter()) // 0 to 1, in the measure's unit
svf.remove()                                     // after map.removeLayer / map.removeSource
```

`maplibregl` is passed as an argument (only `addProtocol` and `removeProtocol` are called): the package imports no MapLibre of its own. Each mode registers a tile scheme of its own, so several can be on a map at once, on the same `dem` (whose decoded tiles they share).

```ts
import { analysisMode } from "@iconem/maplibre-dem-modes/analysis"
const slope = analysisMode(maplibregl, dem, { type: "slope" })
const curvature = analysisMode(maplibregl, dem, { type: "curvature", curvature: "profile" })

import { lightingMode } from "@iconem/maplibre-dem-modes/lighting"
const shadow = lightingMode(maplibregl, dem, { type: "shadow", azimuth: 135, altitude: 20 })
shadow.addTo(map, "shadow")
map.addLayer({ id: "shadow", type: "raster", source: "shadow", paint: { "raster-opacity": 0.45 } })
```

## What a mode is

| | |
|---|---|
| `source` | The source to add: `raster-dem` (Terrarium) for a measure, `raster` for a picture. Its tile address changes after each `set`. |
| `addTo(map, id)` | Adds the source and remembers it, so that `set` refreshes it (`setTiles`). |
| `set(options)` | Changes options. What was being computed under the previous options is stopped, and a request MapLibre still has in flight for a tile is answered with the tile of the new options (it is refused only when MapLibre cancels it). |
| `valueAt(lngLat, zoom?)` | A promise of the number under a point, in the measure's unit, from the tile at `zoom` (default: the DEM's `maxzoom`). For cast shadows: 1 in shadow, 0 lit. |
| `measure` | `{ unit, range, scale, offset, ramp }`: a tile carries `(value - offset) × scale`. Null for normals, Phong, matcap and shadows. |
| `ramp(name?, { min, max, reverse })` | A `color-relief-color` expression over the measure's range. Names: greys, viridis, magma, rdbu, burd (rdbu the other way), ylorrd. |
| `remove()` | Unregisters the scheme. |

A measure's tiles are Terrarium `raster-dem` tiles: draw them with a `color-relief` layer. For a MapLibre without that layer type, or to skip the layer's ramp, ask for a painted picture:

```ts
const slope = analysisMode(maplibregl, dem, { type: "slope", colored: { ramp: "ylorrd", min: 0, max: 50 } })
map.addSource("slope", slope.source) // a `raster` source
map.addLayer({ id: "slope", type: "raster", source: "slope" })
```

Switching `colored` on or off changes the source's type: remove the layer and the source, then add them again.

## Options

**relief** `type`: `sky-view-factor`, `openness`, `local-dominance`, `local-relief-model`. `radius` in tile pixels (sky-view factor and openness: default 8; local relief model: a power of two from 2 to 64, default 16). `precision`: `fast` (default; powers of two up to 8 pixels, then coarser tiles of the pyramid) or `precise` (every pixel of the radius). `negative` for negative openness. `minRadius`, `maxRadius` for local dominance (defaults 8 and 32). `directions`: 8 (default) or 16, for the sky-view factor and openness. `compute`: `cpu` (default), `webgl2`, `webgpu` or `auto` (beta, see below).

**analysis** `type`: `slope`, `aspect`, `curvature`, `tpi`, `tri`, `roughness`, `blobness`. `curvature`: `combined`, `profile`, `plan`, `casorati`, `det-hessian`, `shape-index` (Koenderink and van Doorn's signs: +1 dome, +0.5 ridge, 0 saddle, -0.5 valley, -1 bowl; the other curvatures are positive where the ground is concave). `blobness`: `blobness`, `eigen-ratio`, `orientation`.

**lighting** `type`: `shadow`, `normals`, `phong`, `matcap`. `azimuth` (degrees clockwise from north, default 315), `altitude` (default 45), `radius` (shadow search, tile pixels, default 256, at most two tiles), `diffuse`, `specular`, `fresnel`, `exaggeration`, `texture` and `rotation` (matcap). Computed on the CPU; the shadows, the sky-view factor, openness and local dominance in workers (see `@iconem/dem-core`). `compute` on `shadow` as on relief; on `normals`, `phong` and `matcap`, any value but `cpu` runs the WebGL 2 shaders of `src/gpu` (the app's default for these three), with the CPU as the fallback.

**compute** (beta): `webgl2` and `webgpu` compute the tile's values on the GPU, `auto` takes WebGPU when the page has it, then WebGL 2. The tile is the same kind of tile (values, not colours), within 2 × 10⁻⁵ of the CPU's values; a path the page lacks, or a lost context, falls back to the CPU tile by tile. A gain for the sky-view factor, openness and local dominance; not for the local relief model nor for shadows. `onTile({ z, x, y, ms })` on any mode reports each tile's time. Demo: `demo/gpu.html`.

The tile functions behind the modes are exported too (`reliefTile`, `horizonTile`, `slopeValues`, `shadowTile`, `normalPixels`, …) for a protocol of your own.

## More entries

Four smaller entries, each a source you add to the map like a mode. Demos: `demo/vectors.html`, `demo/hydrology.html`, `demo/difference.html`.

### `/difference`: one elevation source minus another

```ts
import { differenceMode } from "@iconem/maplibre-dem-modes/difference"
const heights = differenceMode(maplibregl, surface, { minus: ground })   // two demSource(...)
heights.addTo(map, "heights")
map.addLayer({ id: "heights", type: "color-relief", source: "heights", paint: { "color-relief-color": heights.ramp("viridis", { min: 0, max: 40 }) } })
```

A normalised height model (surface minus ground), or the change between two dates, in metres. The two sources may stop at different zooms and have different tile sizes: the coarser one is read from its ancestor tile and interpolated. `offset` (metres added, for two vertical datums), `deadband` (smaller differences are no data), `range`. A pixel missing on either side is no data. `differenceTile` and `differenceValues` are the tile functions.

### `/isolines`: the line at a value, as vector tiles

```ts
import { isolines } from "@iconem/maplibre-dem-modes/isolines"
const snow = isolines(maplibregl, dem, { value: 2500 })
snow.addTo(map, "snow")
map.addLayer({ id: "above", type: "fill", source: "snow", "source-layer": "isoband", paint: { "fill-color": "#fff", "fill-opacity": 0.4 } })
map.addLayer({ id: "line", type: "line", source: "snow", "source-layer": "isoline", paint: { "line-color": "#036" } })
snow.set({ value: 3000 })
```

Marching squares (d3-contour) on the tile and a one-pixel border: one geometry for the area at or above the value (`isoband`) and its outline (`isoline`), so a fill stops exactly on the line. `smooth` (a box blur, 0 to 16 pixels), `minLength` (shorter runs are dropped). For a full set of contour lines at an interval, use [maplibre-contour](https://github.com/onthegomap/maplibre-contour): this entry traces one value. Also here: `isolineTile`, `encodeVectorTile` (a small Mapbox Vector Tile writer) and `luminanceTile` (a colour tile to a Terrarium luminance, to trace a line on a shaded picture).

### `/hydrology`: River REM

```ts
import { riverRemMode, riverTrend } from "@iconem/maplibre-dem-modes/hydrology"
const trend = await riverTrend(dem, [[[3.30, 46.60], [3.31, 46.55], [3.33, 46.50]]])   // the centerline(s), lng lat
const rem = riverRemMode(maplibregl, dem, { trend })
rem.addTo(map, "rem")
map.addLayer({ id: "rem", type: "color-relief", source: "rem", paint: { "color-relief-color": rem.ramp("viridis", { min: 0, max: 10 }) } })
```

The terrain minus a surface that follows a river's water level: a floodplain reads as metres above the river. The centerline is yours to give (OpenStreetMap's waterways, a drawn line). `riverTrend` reads the heights along the line, makes the levels never rise downstream (`monotone`: `min`, `fit` or `none`), and fills a grid from them (`method`: `edt`, the level of the nearest point of the river, by default; `idw`; `jfa`, a WebGL jump flood). Its steps are exported: `sampleRiverLines`, `riverTrendPoints`, `createTrendGrid`, `fillRiverTrend`, `jumpFloodLabels`, and `riverRemTile` for a protocol of your own. `@iconem/maplibre-dem-modes/hydrology/river-rem` is the pure part alone (no tile read, runs in Node).

### `/mounds`: mound and pit candidates, as vector tiles

```ts
import { mounds } from "@iconem/maplibre-dem-modes/mounds"
const found = mounds(maplibregl, dem, { method: "dog", dogMinDiameterM: 20, dogMaxDiameterM: 200 })
found.addTo(map, "mounds")
map.addLayer({ id: "mounds", type: "circle", source: "mounds", "source-layer": "mounds", paint: { "circle-radius": 5 } })
```

Points for barrows, tells, spoil heaps and pits (`polarity`: `mounds`, `pits`, `both`). Two methods. `dog`: a scale-space difference of Gaussians (Lindeberg, Lowe) over a diameter range in metres; each point carries its own diameter (`scaleM`), relief (`a`, metres), roundness (`round`) and `pit`. `lrm`: the difference of two local relief scales, with three shape vetoes (blobness, plan curvature, the Hessian's determinant). Exploratory: every tile is computed alone, so a mound on a tile edge can be found twice or missed. `moundTile` and `detectDogBlobs` are the functions behind it.

## With a bundler

Nothing to configure for these modes with Vite, webpack 5 or Rollup (the worker of `@iconem/dem-core` is found through `new URL(…, import.meta.url)`). MapLibre 6 itself needs its worker's address from a bundled page: see `demo/shared.ts` (`setWorkerUrl`).

## Demo, tests, build

```sh
pnpm --filter @iconem/maplibre-dem-modes demo        # relief, analysis, lighting, gpu, vectors, hydrology, difference (.html)
pnpm --filter @iconem/maplibre-dem-modes demo:build  # static files in demo/dist
pnpm --filter @iconem/maplibre-dem-modes test
pnpm --filter @iconem/dem-core build && pnpm --filter @iconem/maplibre-dem-modes build   # ES modules and .d.ts in dist/
```

MIT.
