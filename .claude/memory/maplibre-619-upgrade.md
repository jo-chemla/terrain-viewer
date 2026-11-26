---
name: maplibre-619-upgrade
description: maplibre-gl 6.13 to 6.19.0 (2026-11-26) - 6.19 removed the Transform classes (camera state in a store), the getTransform stand-in, the constrain override that lost its `this`, how it was verified, and the per-overlay blend modes read from the installed bundle
type: project
---

# MapLibre 6.19 upgrade and overlay blend modes (2026-11-26)

Branch `feat/maplibre-upgrade-blend-modes`, not merged at the time of writing.

**What broke, and only this:** 6.19 (issue 8694) removed `Transform`; `map._camera.transform`
is undefined. 6.14 to 6.18 changed nothing the app touches. On 6.19 `getTransform(map)`
(lib/maplibre-internals.ts) returns a stand-in over the camera: reads through the public
getters, `setPadding` and `recalculateZoomAndCenter` through `camera.applyStateChange`
(no stop(), no events, like the old setters; the solve is `camera.putCenterBackOnTerrain`),
`isElevationHeld` for the old `elevationFreeze`, `groundElevationAt` because
`terrain.getElevationForLngLat` takes the tile zoom now, not the transform.

- **Constrain override without `this`.** Up to 6.18 MapLibre called `transformConstrain` with
  the transform as `this`; maplibre-xy 1.1.0's Underzoom reads `this.size`, `minZoom`,
  `lngRange` and so on. 6.19 calls it bare (`context.constrainOverride(lngLat, zoom)`), so the
  Map Bounds fence would throw. The stand-in binds the values; `applyBoundedView` passes the
  ranges because the store does not hold the new bounds yet during setMaxBounds's own
  constrain. Never call `camera.getStateForUpdate()` inside a constrain: it dispatches
  startMovement.
- `ensureLegacyTransform`'s getter must not be read by `getTransform` (it recursed: check
  `_camera` first).
- geogrid's `isLocationOccluded`: approximated (more than 90 degrees from the center = hidden).
- The legacy Phong/Matcap drapes (`nativeTerrainDrape` off) need `tr.getProjectionData`:
  on 6.19 the native drape is used whatever the setting (`hasRealTransform`). The legacy
  files can go once nobody runs 6.18 or older.
- react-map-gl 8.1.3 needed nothing (it already reads the camera through public getters).
  The three pnpm patches are for other packages and still apply.

**Verified** in system Chrome through agent-browser: 15 scenes pixel-identical 6.13 vs 6.19
(terrain 3D, hillshade, slope, SVF, live Phong and Matcap drape, building shadows, contours,
both splits before and after a pan / wheel / right-drag sequence, Overture flat and extruded,
River REM, globe), lifecycle check 31/31, fence clamp and release, elevation held in a 3D drag.
The page-error buffer of an agent-browser session is never cleared: diff its length.
River REM needs 10 to 20 s (Overpass) before its layer exists; wait for `river-rem-relief`.
`scripts/browser-lifecycle-check.mjs` hung at start in its own session ("r19") from Git Bash;
a copy pointed at an already running session passed.

**Blend modes** (lib/layer-blend.ts, components/ui/layer-blend-select.tsx): `blend` on
`VectorOverlayStyle` and on a raster source. The modes come from the style spec INSIDE the
installed maplibre-gl bundle (vite.config.ts `__MAPLIBRE_LAYER_BLEND__`), not from the
style-spec package: pnpm resolves that to 26.11.0, which lists the ten modes of PR 9143 that
6.19 cannot draw. The ten show up by themselves after the bump that carries them.
`usableBlend` drops a mode the release lacks. Base UI radio items keep a menu open after a
choice; its inert backdrop covers the page until Escape (a trap for scripted clicks).

**Not checked:** pose playback, a touch device, the desktop app, performance of several
blended layers, labels of the graticule on the globe against 6.13.
