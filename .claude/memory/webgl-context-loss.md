---
name: webgl-context-loss
description: What MapLibre 6.13 does when the map's WebGL context is lost and restored (graphics process restart), why custom layers and 3D terrain did not come back, the helper that rebuilds them, how to test
type: project
---

> **2026-12-31:** written for 6.13. Not rechecked on 6.23.1 ([[maplibre-623-upgrade]]); 6.23 also fixed a map removed after a context loss staying in memory (#9175).

**What MapLibre 6.13 does.** On `webglcontextlost` the map destroys its painter, keeps a serialized copy of the style, warns once per custom layer ("cannot be restored") and drops the style **without calling `onRemove`** on custom layers. On restore it calls `setStyle(saved, { diff: false })`, then `_setupPainter()`, then fires `webglcontextrestored`. Custom layers are not in the serialized style, so they are gone; their wrappers still think they are added. `map.terrain` (the Terrain object, with the render-to-texture of the dead painter) is kept: a 3D view came back as one flat colour even with no custom layer.

**The fix (2026-12-27), `lib/webgl-context-loss.ts`.** `onContextLoss(map, { lost, restored })`: `lost` runs in the capture phase on the canvas, so before MapLibre's handler, while the style is still there: `map.removeLayer(id)` then calls the layer's `onRemove` (GL calls on a lost context are no-ops). `restored` runs on `webglcontextrestored`: each React wrapper bumps a `contextEpoch` state that is in its mount effect's dependencies, so a fresh layer is built from the current props. Wired in MatcapLiveGlLayer, PhongLiveGlLayer, ShadowLiveGlLayer, BuildingShadowLayer, AllmapsOverlayLayer, LandmarksLayers. `rebuildTerrainOnContextRestore(map)` (one call in TerrainViewer.tsx): `setTerrain(null)` then `setTerrain(options)` once per restore, retried on `sourcedata` until the source exists.

**How to apply:** a new custom layer of ours needs the same three lines in its wrapper (`onContextLoss`, a `released` flag checked before adding, the epoch in the effect's deps). Never keep GL objects across a loss.

**How to test.** Headed Chrome (playwright-core). (1) `canvas.getContext("webgl2").getExtension("WEBGL_lose_context")`: `loseContext()`, wait, `restoreContext()`. (2) Kill the graphics process of the test browser only: its pid comes from CDP `SystemInfo.getProcessInfo` on that browser, then `taskkill /PID <pid> /F`; never by name, other agents run browsers. Compare a screenshot before and after. Measured after the fix, both ways: Matcap, Phong live, terrain shadows, building shadows, Allmaps 0 % of pixels differing; landmarks 0.09 to 0.26 % (models reload; the layer order after is roofs, models, trees instead of trees, roofs, models). Before: 96 to 100 % differing. The poster's own map has a separate guard, see [[poster-export]].
