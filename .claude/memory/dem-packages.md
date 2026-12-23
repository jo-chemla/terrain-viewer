---
name: dem-packages
description: packages/dem-core, maplibre-dem-modes and maplibre-dem-formats (private workspace packages the app's protocols call), the two golden tests that guard their outputs, and the traps met building them
type: project
---

The elevation core, the mode tiles and the elevation formats live in three workspace packages, consumed as TypeScript source (like `theme-editor/`), `private: true`, never published so far:

- `packages/dem-core` (`@iconem/dem-core`): decode, tile cache, padded grid, ancestor grid, worker pool, kernels as plain functions. No MapLibre. The app's one core is `appDemCore` in `lib/normal-derived-protocol.ts` (hooks: `loadTile`, `noData`, `paddedTile`); `lib/elevation-encoding.ts`, `tile-image.ts`, `bitmap-pixels.ts`, `*-kernel.ts`, `raster-compute-*.ts` are re-exporting shims.
- `packages/maplibre-dem-modes` (`@iconem/maplibre-dem-modes`): `reliefMode` / `analysisMode` / `lightingMode(maplibregl, dem, options)` and the tile functions (`horizonTile`, `localDominanceTile`, `localReliefValues`, `slopeValues`, `shadowTile`, `normalPixels`, `shadePhong`, `shadeMatcap`). The app's protocol files keep their URL formats, GPU paths and stale-request guards and call these for the tile.
- `packages/maplibre-dem-formats` (`@iconem/maplibre-dem-formats`, 2026-12-21): `geotiffDem` (`/geotiff`: a file, or a WMS / WCS / ImageServer answering Float32), `lercDem` (`/lerc`, `wasmUrl`), `quantizedMeshDem` (`/quantized-mesh`), `vrtDem` (`/vrt`), all built on `createFormat`: `{ source, dem, tile, addTo, remove }`, `dem` a dem-core source read through `decodedTileLoader` (the heights, no Terrarium round trip). `lib/float32dem-protocol.ts`, `lerc-protocol.ts`, `quantized-mesh-protocol.ts` and `vrt-protocol.ts` keep the app's URL schemes, settings, host health, EPSG database and the cell-routed sources (GEM-15, Open Buildings, canopy height, titiler) and call the package. The app's `cog://` is still the patched `@geomatico/maplibre-cog-protocol`; the package's COG reader (`geotiff-file.ts`) is new code, used by the package only.
- The window modes (aspect, TPI, TRI, roughness, curvature, blobness) call the modes package's tile functions like slope; `runNormalDerivedProtocol` is gone (`parseModeUrl` and `valuesTile` in `lib/normal-derived-protocol.ts`; `valuesTile` keeps the unencoded `values` the tile service reads).

- Moved on 2026-12-23/24 (branch `feat/dem-packages-audit`), the app files left as wrappers (URL, app state, the app's core): `/difference` (`demdiff://`), `/isolines` (`isoband://`, `luma://`, the vector tile writer), `/hydrology` (`riverrem://`, the trend pipeline, the jump flood), `/mounds` (`tells://`, `lib/dog-blobs.ts`), the WebGL normals / Phong / matcap (`src/gpu`, `lightingMode`'s `compute`), and a fourth private package `@iconem/maplibre-tile-grids` (`epsg3395://`, `epsg4326://`: imagery, no dependency).
- A package's dependency must also be a direct dependency of the root `package.json`: the Docker bundle stages install with `--filter .` (d3-contour, pbf, vt-pbf are). A new package needs its line in the root `package.json` and the lockfile; `COPY packages` in both Dockerfiles already covers the folder.
- Shape index follows Koenderink and van Doorn since 2026-12-23 (+1 dome, -1 bowl); the app's default stops were swapped with it so the default picture is unchanged; the package's default ramp for it is `burd`.
- Stays in the app on purpose: `cog://` (patched `@geomatico/maplibre-cog-protocol`), contour lines (`maplibre-contour`), `ndsm-mode.ts` (reads the app's catalog), River REM's slot, revisions and jotai atoms, `tiletx://` and `unpaper://` (imagery fixes tied to the source schema), and the protocols bound to a key, a toast or a worker of the app (planettile, meteofrance, rainviewer, gliht, landmarks, capture, pcmosaic, gtimelapse).

**Formats golden test:** `node scripts/test-lib.mjs lib/formats-golden.test.ts` compares 56 outputs of the four format protocols (bytes, holes, the addresses asked) on fixtures in `packages/maplibre-dem-formats/test/fixtures` with `lib/fixtures/formats-golden.json`, recorded before the move; `UPDATE_FORMATS_GOLDEN=1` re-records. `scripts/test-lib.mjs` resolves `*.wasm?url` to the file on disk so LERC loads in Node.

**Golden test:** `node scripts/test-lib.mjs lib/dem-golden.test.ts` hashes 724 outputs on a synthetic DEM (642 tiles of every mode, plus 82 `extra/*` recorded 2026-12-23 before their move: the mound detector, luma, the EPSG:3395 and 4326 warps, River REM from a line to a trend grid) (`lib/fixtures/dem-golden.json`). A refactor must leave it identical; `UPDATE_DEM_GOLDEN=1` re-records and is only for an intended change of output. It covers the CPU paths in Node (no WebGL, no worker).

**GPU paths (beta, 2026-12-21):** `packages/dem-core/src/gpu`: a job per tile (`jobs.ts`, built from the CPU kernel's input and sampling pattern), run by a WebGL 2 fragment shader (`glsl.ts`, `webgl2.ts`), a WebGPU compute shader (`wgsl.ts`, `webgpu.ts`) or a float32 plain function (`reference.ts`, what Node tests). Values out, never colours. App setting: `betaEnabledAtom.gpuCompute`, module copy in `lib/relief-compute.ts`, `compute=` in the tile address. Measurements: `docs/content/docs/dev/performance.mdx`. Traps met:
- Never poll a WebGL fence with `scheduler.yield()`: the fence is never seen signalled and the tab hangs. Poll from `MessageChannel` tasks.
- After `webglcontextrestored` the extensions are gone too: ask `EXT_color_buffer_float` again, or every tile silently falls back to the CPU (and a benchmark then times the CPU under the name WebGL 2; check `gpuStats`).
- A sample offset in float32 texel units loses the fraction (4.8e-4 off, 1.2 % of pixels): pass the whole part and the fraction apart (`splitOffset`), in the three implementations alike.
- The GPU shadow is a march, the CPU a sweep: they agree exactly only with the sun on a diagonal (azimuth 135), so never compare them there.
- A change of shader maths is made three times: GLSL, WGSL and `reference.ts`.
- The frame-gap numbers of 2026-12-21 are polluted by the machine (450 ms stalls in any WebGL page); time "last tile computed" instead.

**How to apply:**
- All tests: `pnpm test` (lib and packages). Build a package: `pnpm --filter <name> build` (tsc to `dist/`, dem-core first). Demos: `pnpm --filter <name> demo`.
- Inside a package, imports carry the `.ts` extension (tsc rewrites them for `dist/`); a package never imports from the app.
- `packages/*/node_modules` is a link into the store: it is ignored in `.gitignore`; never `git add` a package folder that is not.
- MapLibre 6 has no default export (`import * as maplibregl from "maplibre-gl"`), and a bundled page must call `setWorkerUrl` (see `src/main.tsx`, `packages/maplibre-dem-modes/demo/shared.ts`).
- The working copy is CRLF (autocrlf): a script that edits files must split on `/\r?\n/`.
- The compute pool falls back to the calling thread when a worker fails to load (`worker.onerror`), pending tiles included; `runRasterKernel` (`run-kernel.ts`) is what both run.
- The shape index has Koenderink and van Doorn's signs since 2026-12-23: +1 on a dome, +0.5 ridge, 0 saddle, -0.5 valley, -1 in a bowl (it was the reverse, positive concave like the curvatures). The kernel negates (`computeShapeIndex`); the default stops swapped their colours so the picture did not change (dome blue, bowl red); the QGIS Python backend (`live/modes.py` `v_curvature`, `live/ramps.py`) flipped with it. A link with stops or a named ramp of its own shows the colours reversed.
- The padded grid's `valid` mask does not flag the stand-in pixels of a missing neighbour (the design page says it should); kept as is for byte identity.
