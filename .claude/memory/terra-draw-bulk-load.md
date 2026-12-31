---
name: terra-draw-bulk-load
description: Terra Draw addFeatures is quadratic (1.37, still 1.42.1) (copyAll + ids.includes per change); large drawing loads go through the import worker and loadIntoDraw's quiet chunks; measured numbers; GeoJSON-source idea not done
type: project
---

# Large drawing layers: worker parse, quiet chunks (2026-12-13)

**The cost was in Terra Draw, not the parse.** Every store change (an
`addFeatures` included) runs `c(ids)`: `this._store.copyAll()` (a
JSON.parse(JSON.stringify) of the whole store) then
`copy.filter(f => !ids.includes(f.id) ...)`: O(N) copy plus O(N * n)
compares. 50,000 points in one call: 3.5 s; in chunks of 1,000 still 651 ms
for the last chunk and 7.9 s in all (`lib/drawing-import.bench.ts`, run with
`node scripts/test-lib.mjs lib/drawing-import.bench.ts`; headless Terra Draw
on a stub adapter). Chunking alone does not help.

What the app does (`lib/terra-draw-bulk.ts`, `loadIntoDraw` in
`TerraDrawSystem.tsx`):
- `addFeaturesQuietly`: `_store.copyAll = () => []` for the length of one
  synchronous `addFeatures`, put back in `finally`. The store is filled,
  validated and indexed as usual. Longest chunk at 50k: 8 ms.
- The adapter is muted for that call (`TerraDrawMultiMapAdapter.mute`): its
  render is handed empty lists and would otherwise wipe the td-* sources.
- The 'change' listener returns at once while `quietAdd` (getSnapshot is
  copyAll too, it would read empty) and sets `quietChangePending`.
- End of a load: `draw.updateModeOptions('point', { styles: {} })`, a
  restyle that changes nothing (the base `updateOptions` re-assigns
  `styles`, whose setter fires a full 'styling' render), then one atom sync
  (`syncDrawAtomNow`). Each is one store copy, ~100 ms at 50k points.
- If `_store.copyAll` is gone in a later Terra Draw, it is a plain
  addFeatures (still chunked): re-run the bench after a Terra Draw upgrade.
- Checked on 1.42.1 (2027-01-01): no bulk add upstream, `_store.copyAll` still there, same timings (20,000 points: one call 0.75 to 1.1 s, plain chunks 3.4 to 4.3 s, quiet chunks 0.10 to 0.14 s, on both versions). In the app, through the file input: 5,000 points in the store after 0.26 s, 20,000 after 0.6 s (drawn at 1.0 s).
- A polygon with a hole is still refused by 1.42.1 ("Feature has holes"): `singleRing` in `lib/drawing-normalize.ts` stays.
- Terra Draw ids must be uuids (default idStrategy refuses `id-1`).
- No Terra Draw undoRedo is configured; the app's undo is URL state only.

Parse: `lib/drawing-import.worker.ts` (GeoJSON, CSV bytes; stored OPFS
layers as Blobs) posts features in chunks of `DRAW_CHUNK_SIZE` (1,000);
KML/GPX stay on the main thread (DOMParser; no xmldom dependency), FGB and
SHP too (rare). `lib/drawing-normalize.ts` replaced turf truncate + flatten
(one pass, also the bbox). Project-file import writes OPFS and reloads, so
it goes through the same stored-layer restore.

Not done: drawing a very large layer as a plain read-only GeoJSON source
until edited. Every count, export, persistence and the Feature Iterator read
`drawingFeaturesAtom`, which is Terra Draw's snapshot; a layer outside Terra
Draw would need its own feature list beside it in all of them.
