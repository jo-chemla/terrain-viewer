---
name: maplibre-terrain-orphan-source
description: Remounting terrainSource leaves the terrain on the removed source (stale clicks, wrong maxzoom); narrow-lens and high-pitch LOD on terrain and why setSourceTileLodParams must skip the DEM source
type: project
---

> **2026-12-31, MapLibre 6.23.1:** the internals named below (`map._camera.transform`, `recalculateZoomAndCenter`, `elevationFreeze`, `_keepCameraAboveTerrain`) are those of 6.13 and are gone since 6.19. What replaced each is in [[maplibre-623-upgrade]]. The reasoning and the dead ends below still hold.

Found 2026-12-15, details and numbers in `docs/content/docs/dev/maplibre-terrain-findings.mdx`.

- The probed maxzoom changes the `<Source id="terrainSource">` key (MapSources.tsx), so the source is removed and
  re-added, and `applyTerrain` (TerrainViewer.tsx) does not re-run. The terrain stays on the removed source's
  detached tile manager: no `data` events, wrong maxzoom. Seen on 6 views of 6; the missed clicks are only the
  visible part. Fixed the same day: a `sourcedata` listener in onMapReady calls
  `setTerrain` again when `map.terrain.tileManager.getSource()` is not `map.getSource("terrainSource")` (checked in
  Chrome on six maps: right source, 0 m off). The `resetElevationCache()` idle listener is gone.
- MapLibre 6.22 fixes the clicks (PR 9220) but not the wrong source, and its map can stay flat.
- Never call `setSourceTileLodParams` on the terrain's DEM source: the terrain tiles ignore it, miss their DEM tile
  and fall back to a z5 parent (the Matterhorn at 2,758 m).
- In MapLibre 6 the transform is `map._camera.transform`, not `map.transform`.
- The narrow-lens fix is a local setting since 2026-12-16 (Settings → Camera → "Sharper terrain when looking along the ground", `narrowLensTilesAtom`,
  `lib/narrow-lens-tiles.ts`): it wraps `allowVariableZoom` on MapLibre's two covering-tiles provider prototypes and puts
  `options.calculateTileZoom` there, which `coveringTiles` reads next. That reaches the terrain tiles as well as the DEM.
  Run `node scripts/test-lib.mjs lib/narrow-lens-tiles.test.ts` after a MapLibre upgrade; drop it once upstream has the fix.
- The same switch covers a high pitch at any lens (2026-12-16). Between 80° and 85° MapLibre drops a zoom level because its
  fall-off, `log2(cos(angle)) / 2`, has no limit and the angle is that of a flat plane: on the Matterhorn at 85° the real
  ground is seen at about 50°. The plane's DISTANCE is right (within 6%), so do not go looking there. The fix counts no
  angle over 70° up to the center's distance and resumes the fall-off past it (clamping the far tiles too cost 90 MB for
  nothing visible). Nothing changes up to 60° at the default lens. Test with real tiles: whole zooms hide a limit of 80° or 75°.
- A link at `pitch=95` (max pitch 180) never mounts the map, switch on or off; tilting there by hand works. Not looked into.
