# @iconem/dem-core

Elevation tiles as numbers, the pixels beyond a tile's edge, and terrain kernels as plain functions. No MapLibre, no dependency.

Not on npm: the package is `private` in this repository (`packages/dem-core`), used by the terrain viewer and by `@iconem/maplibre-dem-modes`. `npm install @iconem/dem-core` does not work yet. How to install it in another project today (packed files), with examples that were run: [Use the Packages](https://terrain-viewer.iconem.com/docs/dev/use-the-packages).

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
| `curvature` | 1/m (`det-hessian`: 1/m², `shape-index`: none) | `type`: combined, profile, plan, casorati, det-hessian, shape-index. Positive is concave for combined, profile and plan. The shape index has Koenderink and van Doorn's signs: +1 dome, +0.5 ridge, 0 saddle, -0.5 valley, -1 bowl |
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
- `cacheSize`, `ancestorCacheBytes`, `pool`.

The ancestor grids are kept too (`core.ancestors`, 32 MB by default, `ancestorCacheBytes`; least recently used out first): the tiles under one ancestor are given the same grid, which must not be written. A kept grid is only given back while the decoded tiles it was made from are still the ones the source answers, so a source read again or decoded another way gets a new one with nothing to call.

## Workers

The heavy kernels (horizon, local dominance, cast shadows, the metric local relief model, the two mound detectors) run in a pool of workers when the page has `Worker`: `core.pool`. The default pool starts `new Worker(new URL("./worker.js", import.meta.url), { type: "module" })`, which Vite, webpack 5, Rollup and esbuild-based bundlers resolve. With another setup, give the worker yourself:

```ts
import { createComputePool, createDemCore } from "@iconem/dem-core"
const pool = createComputePool({ createWorker: () => new Worker("/static/dem-core-worker.js", { type: "module" }) })
const core = createDemCore({ pool })
```

The worker's entry is `@iconem/dem-core/worker`. Without `Worker` (Node) everything runs on the calling thread.

## GPU paths (beta)

The horizon kernel (sky-view factor, openness), local dominance, the local relief model, cast shadows and the measures of a pixel and its neighbours (slope, aspect, TPI, TRI, roughness, the six curvatures, blobness, eigenvalue ratio, orientation: one "window" kernel for the fourteen) also exist as a WebGL 2 fragment shader and as a WebGPU compute shader, in `src/gpu`. They answer values (a `Float32Array` in the kernel's own units; the shadow mask as pixels, like its kernel), not colours, from the same input as the CPU kernel:

```ts
import { computeHorizonValues, gpuHorizonValues } from "@iconem/dem-core"
let values = await gpuHorizonValues("auto", input)          // input: a HorizonKernelInput
if (!values) {                                              // null: compute on the CPU
  values = new Float32Array(input.n * input.n)
  computeHorizonValues(input, 0, input.n, values)
}
```

- `gpuHorizonValues`, `gpuLocalDominanceValues`, `gpuLocalReliefValues`, `gpuWindowValues`, `gpuShadowPixels`: `("webgl2" | "webgpu" | "auto", input)`. `gpuWindowValues` takes `{ padded, stride, n, halo, measure, pixelSizeM }`, `measure` one of `GPU_WINDOW_MEASURES` and `halo` at least `windowHalo(measure)` (1, or 2 for the structure tensor); it answers the kernel's numbers before any tile scale. `"auto"` tries WebGPU, then WebGL 2 (a path that is missing or fails hands the tile to the next).
- They answer `null` when the path is absent (no float render target, no `navigator.gpu`, Node), when the context or the device is lost, or when the input does not fit the shader; the caller then runs the CPU kernel. `await gpuSupport()` tells what the page has, `gpuStats` counts the tiles of each path and the fallbacks.
- The CPU kernels are the reference. Measured in Chrome on an NVIDIA laptop card: values within 2 × 10⁻⁵ of the CPU's (sky-view factor × 100, degrees), about one pixel in a thousand one Terrarium step away; cast shadows differ on about 0.2 % of the pixels, at shadow edges, because the GPU marches each pixel's own line where the CPU sweep blends two.
- Worth it for the sky-view factor, openness and local dominance (5 to 40 times faster a tile). The window measures cost 5 to 20 ms a tile on the CPU and 6 to 10 ms on a GPU path asked for one tile; asked for a screen of tiles at once, as a map does, the GPU is 1.7 to 6.6 times faster, because the CPU computes them one after the other on the calling thread. The local relief model and cast shadows cost the same on either. Numbers: the Performance page of the docs.
- The coarse levels of a job (the ancestor grids) stay on the GPU between tiles, as textures in WebGL 2 and buffers in WebGPU: 32 MB a path at most, least recently used out first, deleted as they leave and forgotten with a lost context or device. `setGpuLevelCacheBytes(bytes)` changes the bound (0: every tile sends its levels), `gpuLevelCache()` tells what is held. Only grids the core keeps are kept there; any other array is sent for each tile.
- One WebGL 2 context and one WebGPU device serve every tile. The values are read back through a pixel buffer and a fence, so the page is not blocked; `setWebgl2Readback("sync")` reads at once (the fastest for one tile, and the thread waits for the GPU). The read is one float a pixel where the browser offers it. Other ways to read were measured in December 2026 (one buffer for several tiles, a plain read after the fence, one `mapAsync` for several tiles): none was faster when a map moves; the numbers are on the Performance page of the docs.

`directions: 16` on the horizon kernel's input doubles the directions searched (eight is the default); it works on the CPU and on both GPU paths.

## Demo, tests, build

```sh
pnpm --filter @iconem/dem-core demo        # one tile, three kernels, on plain canvases (no map)
pnpm --filter @iconem/dem-core test
pnpm --filter @iconem/dem-core build       # ES modules and .d.ts in dist/
```

MIT.
