---
name: maplibre-terrain-orphan-source
description: Remounting terrainSource leaves the terrain on the removed source (stale clicks, wrong maxzoom); narrow-lens LOD on terrain and why setSourceTileLodParams must skip the DEM source
type: project
---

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
- The narrow-lens fix is a local setting since 2026-12-16 (Settings → Camera, `narrowLensTilesAtom`,
  `lib/narrow-lens-tiles.ts`): it wraps `allowVariableZoom` on MapLibre's two covering-tiles provider prototypes and puts
  `options.calculateTileZoom` there, which `coveringTiles` reads next. That reaches the terrain tiles as well as the DEM.
  Run `node scripts/test-lib.mjs lib/narrow-lens-tiles.test.ts` after a MapLibre upgrade; drop it once upstream has the fix.
