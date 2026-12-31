---
name: maplibre-623-upgrade
description: MapLibre GL JS 6.23.1 and react-map-gl 8.2 (2026-12-31) - the Transform classes are gone since 6.19, what each of our internal hooks became, which pnpm patches remain and why, what to rerun after the next upgrade
metadata:
  type: project
---

The app runs maplibre-gl 6.23.1 and react-map-gl 8.2.0 since 2026-12-31 (from 6.13.0 and 8.1.3). Read this before [[camera-sync-architecture]], [[poster-export]] or any note that names `map._camera.transform`, `recalculateZoomAndCenter`, `elevationFreeze` or `_keepCameraAboveTerrain`: those names describe 6.13 and no longer exist.

**The one breaking change: 6.19 removed the internal `Transform` classes.** The camera is plain state in a store: `map._camera` with `_state.view` (center, zoom, minZoom, maxZoom, lngRange, latRange, width, height, tileSize, padding, renderWorldCopies), `renderedState`, `projectedCamera`, `applyStateChange(fn)`, `isHoldingElevation()`. `map.transform` and `map._camera.transform` are undefined. react-map-gl 8.1.x reads `map.transform` and no map mounts ("Cannot read properties of undefined (reading 'isPaddingEqual')"); 8.2.0 uses public getters.

**What each hook became** (all in `lib/maplibre-internals.ts` unless said):
- `getTransform(map)`: on 6.19+ an adapter over the public getters (`getCenter`, `getZoom`, `getCameraTargetElevation`, `getPadding`, `getVerticalFieldOfView`), plus `_camera.projectedCamera.tileZoom`. `ensureLegacyTransform` still puts a `map.transform` getter on each map for geogrid-maplibre-gl (it reads `isLocationOccluded`, answered by a project/unproject round trip on the globe).
- Padding without stopping a gesture: `_camera.applyStateChange((view) => ({ ...view, unmodified: false, padding }))`. `map.setPadding` is a `jumpTo` and eats a drag.
- `recalculateZoomAndCenter(terrain)` is replaced by `recenterOnTerrain(map)`: clamp on, `easeTo({ duration: 0, freezeElevation: true })`, clamp back. It is a camera command, so never while a pointer is held, and `resettleTerrainElevation` runs it under the `isSyncing` guard.
- Ground height: `groundElevationAt(map, lngLat)` (the terrain's `getElevationForLngLat(lngLat, tileZoom)`; the second argument was the transform). `isElevationHeld(map)` replaces reading `elevationFreeze`.
- The bounds fence: `maplibre-xy`'s `Underzoom.transformConstrain` is a method of the old Transform (`this.size`, `this.lngRange`, ...). 6.19+ calls the override as a plain function, so `setConstrainOverride(constrain, ranges)` binds it to an object built from `_state.view`, with the fence given by `applyBoundedView`, and sets a fresh wrapper on `resize` (a new function identity is what makes MapLibre constrain again). Without it every bounded source threw and the map never appeared.
- Sharper terrain (`lib/narrow-lens-tiles.ts`): each source's `calculateTileZoom` and the terrain tile manager's `update` (the covering-tiles provider is gone). Test: `node scripts/test-lib.mjs lib/narrow-lens-tiles.test.ts`, which reads the installed MapLibre sources.
- Camera under the terrain (`lib/camera-under-terrain.ts`): wraps `_renderedFromProposal`, `_adjustMovement`, `_applyAdjustment`, `releaseElevation` on the Camera instance; while one runs and the centre is not clamped, the Terrain answers "no ground". The functions that raise the camera are module-private and cannot be replaced.
- Poster centre of perspective (`lib/poster-render.ts`): padding through `applyStateChange`, and `EdgeInsets.prototype.getCenter` (exported class) unclamped only when the centre falls outside the canvas.
- Live GL layers: `args.getProjectionData({ tileID: { canonical, wrap }, applyGlobeMatrix: true })`.
- Unchanged and still there in 6.23.1: `style.tileManagers`, `_inViewTiles._tiles`, `dem.backfillBorder`, `releaseAllRTT`, `_terrainSkirtLength`, `_meshCache`, `setCullFace`.

Vite imports the minified `dist/maplibre-gl.mjs`: a private name must be checked there, not in the dev build.

**Patches.** There is no pnpm patch of maplibre-gl. Kept: `@allmaps/maplibre@1.0.0-beta.44` (padded camera; still the latest; it does not read `map.transform`) and `@geomatico/maplibre-cog-protocol@0.10.0` (still the latest). `coachmark` is unrelated. Bumped on 2027-01-01: maplibre-contour 0.2.0 ([[contour-worker]]) and terra-draw 1.42.1 ([[terra-draw-bulk-load]], [[terra-draw-multi-map-adapter]]).

**In the 6.23.1 build:** `zoomSnapOffset`, `distance-from-camera`, `light.ambient-*`, `fill-extrusion-ambient-occlusion-*`, `fill-extrusion-roof-*` (in the style spec; drawing not tried), `heatmap-geometry-mode`. Not there: GeoJSON `heightMode`, `Map.setLocale`.

**After the next upgrade, rerun:** `pnpm test`, `pnpm exec tsc --noEmit`, then in headed Chrome a bounded COG source (the fence), split camera sync (drag, wheel, right-drag), the two Settings → Camera switches, a 3D poster, the globe with the graticule. Not rechecked on 6.23.1: the WebGL context loss path ([[webgl-context-loss]]). Issue 9374 (terrain keeps a removed source) was retested on plain 6.23.1 on 2027-01-01: not fixed (removed source 6 runs of 6 after `setStyle` or `removeSource` + `addSource`), so the second `setTerrain` in `TerrainViewer.tsx` (the `sourcedata` listener) stays. Rerun the page of the posted draft (`docs/content/docs/dev/advocacy/post-drafts.mdx`, "terrain keeps a removed DEM source") after the next upgrade and compare `map.terrain.tileManager.getSource() === map.getSource('dem')`; the fix is promised with the pieces of PR 9281. No comment on 9374 without the user's word.

**The strip of stale pixels along terrain tile edges** ([[maplibre-terrain-findings]], `docs/content/docs/dev/performance.mdx`) shows in Chrome as in Firefox and depends on the order tiles arrive; see the performance page for the 6.23.1 numbers.

**The heap growth of the leak check** (84 to 190 MB over 20 cycles of switches) was not MapLibre's: [[heap-growth-react-scan]].
