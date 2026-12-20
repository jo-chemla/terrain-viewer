# @iconem/dem-core

Elevation tiles as numbers, the pixels beyond a tile's edge, and terrain kernels as plain functions. No MapLibre, no dependency.

Not published yet: the package is `private` in this repository (`packages/dem-core`), used by the terrain viewer and by `@iconem/maplibre-dem-modes`.

```sh
npm install @iconem/dem-core
```

## Kernels on a raw buffer

A kernel takes heights in metres and the ground size of a pixel, and returns one value per pixel in the measure's own unit.

```ts
import { slope, skyViewFactor, localReliefModel, exactMask } from "@iconem/dem-core/kernels"

const grid = { data: heights /* Float32Array, row by row from the north-west */, width, height, pixelSizeM: 5 }

const degrees = slope(grid)                          // Horn, as `gdaldem slope`
const svf = skyViewFactor(grid, { radius: 32 })      // 0 closed in, 1 open sky
const relief = localReliefModel(grid, { radius: 16 }) // metres above the smoothed ground

slope.unit                              // "degrees"
slope.range                             // [0, 60], a range that suits a ramp
skyViewFactor.halo({ radius: 32 })      // 32: pixels read beyond the pixel computed
exactMask(grid, 32)                     // 1 where the value did not read past the buffer's edge
```

| Kernel | Unit | Options |
|---|---|---|
| `slope` | degrees | |
| `aspect` | degrees clockwise from north | |
| `tpi`, `tri`, `roughness` | m (as `gdaldem`) | |
| `curvature` | 1/m (`det-hessian`: 1/m², `shape-index`: none) | `type`: combined, profile, plan, casorati, det-hessian, shape-index |
| `blobness` | index | `type`: blobness, eigen-ratio, orientation |
| `skyViewFactor` | 0 to 1 | `radius`, `precision` |
| `openness` | degrees (flat ground: 90) | `radius`, `precision`, `negative` |
| `localDominance` | degrees | `minRadius`, `maxRadius` |
| `localReliefModel` | m | `radius` |
| `normals` | unit vectors, 3 numbers per pixel | `gradientScale` |
| `castShadow` | 1 in shadow, 0 lit | `azimuthDeg`, `altitudeDeg`, `radius` |

`grid.valid` (a `Uint8Array`, 1 where the height is real) marks holes. A lone buffer has no neighbours: its edge is repeated outward, so the outer band of `halo` pixels is approximate. Slope, aspect, TRI, TPI and roughness are tested against `gdaldem`'s own outputs (`test/fixtures`).

On a lone buffer, sky-view factor and openness march the radius at the buffer's own resolution ("fast" precision: powers of two only), and the local relief model and local dominance use box-averaged coarser levels of the buffer. On tiles (below) the far field comes from the tile pyramid instead.

## Tiles

```ts
import { demSource } from "@iconem/dem-core"

const dem = demSource({
  tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp",
  encoding: "terrarium", // or "mapbox"
  tileSize: 512,
  maxzoom: 12,
})

const tile = await dem.tile(11, 1063, 729)                    // { data: Float32Array (metres), width, height } or null
const padded = await dem.padded(11, 1063, 729, { halo: 16 })  // the tile plus 16 pixels of its neighbours on every side
const ancestor = await dem.ancestor(11, 1063, 729, 3)         // the tile 3 zooms up, and where this one sits in it

slope({ data: padded.data, width: padded.stride, height: padded.stride, pixelSizeM: padded.pixelSizeM, valid: padded.valid })
```

Decoded tiles are kept (400 by default, `cacheSize`) and a tile asked twice at once is fetched once. A neighbour that the source does not have is stood in for by the tile's own edge.

`createDemCore(hooks)` makes a core of your own instead of the shared default (`demSource({ core })`):

- `loadTile(url, signal)`: read a tile address yourself (an archive, a scheme of your own); returns an `ImageBitmap` or null.
- `noData(url)`: a test of the opaque pixels that hold no data.
- `paddedTile(...)`: answer a padded grid in one request (a WMS asked for a larger picture).
- `cacheSize`, `pool`.

## Workers

The heavy kernels (horizon, local dominance, cast shadows) run in a pool of workers when the page has `Worker`: `core.pool`. The default pool starts `new Worker(new URL("./worker.js", import.meta.url), { type: "module" })`, which Vite, webpack 5, Rollup and esbuild-based bundlers resolve. With another setup, give the worker yourself:

```ts
import { createComputePool, createDemCore } from "@iconem/dem-core"
const pool = createComputePool({ createWorker: () => new Worker("/static/dem-core-worker.js", { type: "module" }) })
const core = createDemCore({ pool })
```

The worker's entry is `@iconem/dem-core/worker`. Without `Worker` (Node) everything runs on the calling thread.

## Demo, tests, build

```sh
pnpm --filter @iconem/dem-core demo        # one tile, three kernels, on plain canvases (no map)
pnpm --filter @iconem/dem-core test
pnpm --filter @iconem/dem-core build       # ES modules and .d.ts in dist/
```

MIT.
