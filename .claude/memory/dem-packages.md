---
name: dem-packages
description: packages/dem-core and packages/maplibre-dem-modes (private workspace packages the app's protocols call), the golden test that guards their outputs, and the traps met building them
type: project
---

The elevation core and the mode tiles live in two workspace packages, consumed as TypeScript source (like `theme-editor/`), `private: true`, never published so far:

- `packages/dem-core` (`@iconem/dem-core`): decode, tile cache, padded grid, ancestor grid, worker pool, kernels as plain functions. No MapLibre. The app's one core is `appDemCore` in `lib/normal-derived-protocol.ts` (hooks: `loadTile`, `noData`, `paddedTile`); `lib/elevation-encoding.ts`, `tile-image.ts`, `bitmap-pixels.ts`, `*-kernel.ts`, `raster-compute-*.ts` are re-exporting shims.
- `packages/maplibre-dem-modes` (`@iconem/maplibre-dem-modes`): `reliefMode` / `analysisMode` / `lightingMode(maplibregl, dem, options)` and the tile functions (`horizonTile`, `localDominanceTile`, `localReliefValues`, `slopeValues`, `shadowTile`, `normalPixels`, `shadePhong`, `shadeMatcap`). The app's protocol files keep their URL formats, GPU paths and stale-request guards and call these for the tile.

**Golden test:** `node scripts/test-lib.mjs lib/dem-golden.test.ts` hashes 642 tiles of every mode on a synthetic DEM (`lib/fixtures/dem-golden.json`). A refactor must leave it identical; `UPDATE_DEM_GOLDEN=1` re-records and is only for an intended change of output. It covers the CPU paths in Node (no WebGL, no worker).

**How to apply:**
- All tests: `pnpm test` (lib and packages). Build a package: `pnpm --filter <name> build` (tsc to `dist/`, dem-core first). Demos: `pnpm --filter <name> demo`.
- Inside a package, imports carry the `.ts` extension (tsc rewrites them for `dist/`); a package never imports from the app.
- `packages/*/node_modules` is a link into the store: it is ignored in `.gitignore`; never `git add` a package folder that is not.
- MapLibre 6 has no default export (`import * as maplibregl from "maplibre-gl"`), and a bundled page must call `setWorkerUrl` (see `src/main.tsx`, `packages/maplibre-dem-modes/demo/shared.ts`).
- The padded grid's `valid` mask does not flag the stand-in pixels of a missing neighbour (the design page says it should); kept as is for byte identity.
