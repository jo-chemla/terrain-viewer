---
name: dem-packages
description: packages/dem-core and packages/maplibre-dem-modes (private workspace packages the app's protocols call), the golden test that guards their outputs, and the traps met building them
type: project
---

The elevation core and the mode tiles live in two workspace packages, consumed as TypeScript source (like `theme-editor/`), `private: true`, never published so far:

- `packages/dem-core` (`@iconem/dem-core`): decode, tile cache, padded grid, ancestor grid, worker pool, kernels as plain functions. No MapLibre. The app's one core is `appDemCore` in `lib/normal-derived-protocol.ts` (hooks: `loadTile`, `noData`, `paddedTile`); `lib/elevation-encoding.ts`, `tile-image.ts`, `bitmap-pixels.ts`, `*-kernel.ts`, `raster-compute-*.ts` are re-exporting shims.
- `packages/maplibre-dem-modes` (`@iconem/maplibre-dem-modes`): `reliefMode` / `analysisMode` / `lightingMode(maplibregl, dem, options)` and the tile functions (`horizonTile`, `localDominanceTile`, `localReliefValues`, `slopeValues`, `shadowTile`, `normalPixels`, `shadePhong`, `shadeMatcap`). The app's protocol files keep their URL formats, GPU paths and stale-request guards and call these for the tile.

**Golden test:** `node scripts/test-lib.mjs lib/dem-golden.test.ts` hashes 642 tiles of every mode on a synthetic DEM (`lib/fixtures/dem-golden.json`). A refactor must leave it identical; `UPDATE_DEM_GOLDEN=1` re-records and is only for an intended change of output. It covers the CPU paths in Node (no WebGL, no worker).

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
- The padded grid's `valid` mask does not flag the stand-in pixels of a missing neighbour (the design page says it should); kept as is for byte identity.
