---
name: contour-worker
description: The "Contours in a Worker" setting (2026-11-16) - maplibre-contour inside MapLibre's own workers via importScriptInWorkers, DEM tiles answered from the main thread; gotchas and how it was tested
type: project
---

Since 2026-11-18 there is no switch: `contourWorkerAtom` was removed and ContoursLayer.tsx's `contourWorker` is a constant `true` (the old DemSource paths stay, unreachable, until Jonathan says to delete them). It routes ContoursLayer.tsx
through `lib/contour-worker-client.ts` + `lib/contour-worker-entry.js` instead
of maplibre-contour's DemSource. HarelM's suggestion on maplibre-style-spec#1374
(2026-11-15); it makes our maplibre-contour#434 request unnecessary.

- The worker script is `lib/contour-worker-entry.js`, an ES module that
  imports maplibre-contour, bundled by Vite into its own file
  (`?worker&url`) and loaded with `importScriptInWorkers(<absolute address> + "#.mjs")`.
  MapLibre 6 imports a script whose address ends in ".mjs" with a true
  `import()`; any other address is fetched as text and run through `eval`.
  Until 2026-12-26 it was a Blob (UMD text plus a plain body) on that second
  route: in a frame without an origin (sandbox without allow-same-origin: the
  MCP app frame, any sandboxed embed) the worker's fetch of the page's blob:
  address fails ("[ContoursLayer] Worker init error: Failed to fetch", five
  times, no contours), and under a content security policy `eval` is refused
  as well. Proven in headed Chrome with `mcp/host-test.mjs`
  (`HOST_ARGS` with the contours mode, `TV_BASE_URL` on a local build).
- `tv-contour://<key>/{z}/{x}/{y}?o=<JSON>` is registered in the workers; MapLibre
  loads vector tiles there, so isolines run off the main thread.
- DEM reads: http(s) fetched in the worker; any other scheme goes to the main
  thread as a `tv-contour-tile` message answered by `loadTileBitmap`.
- **Gotcha:** a worker message to the main thread must carry
  `targetMapId: "global-dispatcher"`. Without it every map's actor receives it
  and the ones without the handler complete it with null.
- **Gotcha when testing in the preview browser:** import maplibre-gl with the
  same `?v=` query the app uses, or you get a second module copy with its own
  worker pool and broadcasts hang.
- Verified 2026-11-16 in the preview browser without rendering (a test script
  in the workers called `self.makeRequest` on a `tv-contour://` URL): Mapterhorn
  53 KB tile in 0.27 s, LRM over Mapterhorn 50 KB in 1.1 s. Drawn contours
  were checked in headed Chrome on 2027-01-01, see the last paragraph.
- "cog-local" and the client COG path keep their own single worker (lib/cog-contour-worker.ts).
- MapLibre's pool is 4 workers since 2026-11-18 (src/main.tsx, was 1 on Chrome): each worker has its own LocalDemManager and cache. Timings in [[raster-compute-worker]].
- Fixed 2026-11-18: with the switch OFF, LRM contours were empty (a bitmap wrapped as PNG bytes); buildLrmDemSource now goes through buildRegistryDemSource.

**maplibre-contour 0.2.0 (2027-01-01, from 0.1.1; `tile-server/` too).** 0.2.0 = `sparse` / `minzoom` (a 404 DEM tile falls back to a lower zoom) and a timeout message; isolines unchanged (contour tiles byte-identical on seven views, MCP `terrain_features` identical). It does not answer issue 434 (no fetch function on `DemSource`), which we no longer need. **Trap:** 0.2.0's `fetchContourTile` reads tiles through `fetchNeighbors` -> `fetchDemAtZoom`, no longer `fetchDem`: our `climb` wrapper, left on `fetchDem`, was skipped in silence (Andes, Mapterhorn shallow: 145 lines of 220). It now wraps `fetchDemAtZoom` and logs an error if that function is gone: check it at the next bump (view `lat=-13.16&lng=-72.54&zoom=14`, 220 features). Upstream `sparse` is not used: it drops a missing neighbor instead of filling it from the coarser tile, reads only `status === 404`, and asks again for a missing tile. Fixed the same day: a hole of our own formats says `404 <address>` (`TileNotFound`, packages/maplibre-dem-formats), which the worker's missing test did not read, so a small VRT (Quirigua, one z15 tile) drew no contour at all since the formats package landed; now 589 features there. Not done: `tile-server/contours.mjs` has no fallback, so MCP `terrain_features` returns 0 lines where Mapterhorn is shallower than the tile zoom (Andes box); `sparse: true` could do it there.

**Checked in headed Chrome, 2027-01-01 (0.2.0, MapLibre 6.23.1).** A `type: "cog"` terrain source (`custom-ch-swissaltiregio`, whose contours read titiler's terrain-rgb tiles through `tv-contour://`) at the Matterhorn: lines and labels drawn in 2D and in 3D (pitch 60) at zoom 12 and 14, 157 to 455 line features and 20 to 53 labels in view, elevations 500 to 4450 m, no contour error in the console (only the known Mapterhorn 404 of [[console-noise]]). An A4 150 dpi "as seen" poster of that view, and of the same view on Mapterhorn, carries the contour lines where the screen has them (side-by-side crops). Not checked: a `cog-local` file and the in-browser COG reader's own worker (`lib/cog-contour-worker.ts`), a several-piece poster with contours.

**Why:** custom-scheme contours (VRT, LERC, demdiff, LRM) were traced on the main thread.
**How to apply:** always on since 2026-11-18; buildRegistryDemSource/buildLrmDemSource and the toggle were deleted on 2026-12-02, so the worker is the only contour path besides the COG worker.
