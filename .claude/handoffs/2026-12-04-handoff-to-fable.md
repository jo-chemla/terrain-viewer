# Handoff 2026-12-04: from the Opus 5.5 lead thread (2026-11-26 → 12-04) to a Fable 5.2 lead

Read `.claude/CLAUDE.md`, `.claude/memory/MEMORY.md` and this file first. The previous handoff is `2026-11-26-vector-overlays-and-next.md` (all of it shipped: vector overlays, River REM app mode, QGIS historical mode).

You are the new **lead**. You talk to the user, delegate work to agents, merge, test, push, release and check deploys. Section 3 is the work to start with (the user's latest message). Sections 4–6 hold everything still open from the thread.

---

## 1. Working rules the user set (keep them all)

### Git
- Everything merges straight to `main`: `git push origin HEAD:main` reaches both remotes (Iconem/terrain-viewer and jo-chemla/terrain-viewer, see `.claude/memory/push-both-remotes.md`).
- When work is split "each on its own branch", the branches are only for isolation: merge every branch to main when done, fixing conflicts, and never leave them unmerged waiting for approval.
- Never push from a clone or worktree made before the 2026-11-13 history rewrite.
- Commit attribution: `Co-Authored-By: <your model> <noreply@anthropic.com>`.

### Media
- Heavy media never goes in git: screenshots go through `pnpm docs:media:push`, then commit `docs/media.lock`.
- `node scripts/check-media.mjs` caps tracked media at 600 KB.

### CHANGELOG.md
- One entry per day, `# Changelog — <Title>`, a `<!-- released: YYYY-MM-DDTHH:MM -->` marker, `#### TL;DR`, `#### Details` with a `##### QGIS Plugins` group then `##### App, docs`.
- The TL;DR holds concise major features only, one short line each with a docs link, never bugfixes.
- Subagents never edit it: the lead folds their reports in.
- Check with `node scripts/test-lib.mjs lib/changelog.test.ts`.
- The current entry is 2026-12-03 ("River REM in QGIS, Old Maps Gallery, 100 Rivers after Dan Coe"). Today's work starts a new 2026-12-04 entry.

### Secrets
- API keys and tokens are never printed, committed or put in prompts: `.env`, QGIS ini files, `EARTHDATA_TOKEN`, and the Protomaps key (stored in the `.env` files and as the GitHub secret `VITE_PROTOMAPS_KEY`).
- Never put the user's email in QGIS plugin metadata or in any outside request.

### QGIS plugin
- After any plugin change, install it into both profiles: `%APPDATA%\QGIS\QGIS3\profiles\default\python\plugins\iconem_terrain_viewer` and the same under `QGIS4`.
- Verify with `diff -rq --strip-trailing-cr -x __pycache__`.
- Also install the pinned tile service: unzip `terrain-viewer-tile-service-windows-x64.zip` into `<profile>\terrain_viewer\tile-service\<release>\windows-x64`, after checking its sha256 against the release's `SHA256SUMS`.

### Releases
1. Create the GitHub releases first, on Iconem/terrain-viewer, with a **full** SHA (a short one is refused):
   `gh release create <tag> --repo Iconem/terrain-viewer --prerelease --latest=false --target <full SHA>`, for both `tile-service-YYYY-MM-DD[b|c…]` and `qgis-plugins-YYYY-MM-DD[b|c…]`.
2. Run `gh workflow run qgis-plugins.yml --repo Iconem/terrain-viewer --ref main -f service_release_tag=… -f release_tag=…`.
3. When it is done, download `service_pins.json` from the qgis-plugins release into `qgis-plugin/iconem_terrain_viewer/service_pins.json`, then commit and push it.

### Before every push
- the scratchpad check `fm.mjs` (MDX frontmatter: a `description:` containing a colon must be quoted; recreate the check if the scratchpad is gone);
- `node scripts/check-docs-links.mjs`;
- `node scripts/build-redirects.mjs --check`;
- `node scripts/check-media.mjs`;
- `pnpm run url-params` when URL parameters change, then commit `docs/src/generated/url-params.json` and `docs/public/openapi.json`.

### Tests the lead runs after merging
- `pnpm exec tsc --noEmit`;
- `node scripts/test-lib.mjs lib/*.test.ts` (359 passed at handoff);
- `pnpm lint --quiet` (0 errors) and `pnpm lint` (24 warnings at handoff);
- `cd tile-server && node build.mjs && node test.mjs` (rebuild the bundle first, or the test fails with stale-bundle errors);
- `npx vite build`;
- the QGIS 4.2 panel units: from `qgis-plugin/`, PowerShell `$env:QT_QPA_PLATFORM="offscreen"; & "C:\Program Files\QGIS 4.2.0\bin\python-qgis.bat" test_panel_units.py`. It ends with `OK` (571+ checks).
- QGIS 3.44.11 crashes intermittently partway through, in `QgsProject.clear()` (`panel_0128_checks.py:132`) or in the source-filter/nDSM checks. This is known and environment-dependent, not a regression.

### After every push
- Check "Deploy static built site to Github Pages" on **both** repos for that commit, for example with `gh run watch <id> --exit-status`.
- Never report work as done before both deploys succeed.

### Replies to the user
- Write "color" (American spelling).
- Put one "Open for you / Open for me" list, once, at the very end, after every agent has resolved.
- Answer every question the user asked. They write long lists: go through them item by item.

### Agents
- Use `mcp__t3-code__delegate_task` with `isolation:"worktree"`, target `driverKind: claudeAgent`, and the model the user wants (they asked for Fable 5.2 from now on: `claude-fable-5-2`).
- Each brief starts with a pointer to a child preamble file. The old one is in the previous session's scratchpad; recreate it in yours from the text in section 7.
- Children commit on their branch, never push, never edit CHANGELOG.md. The lead merges, tests, pushes, releases and checks deploys.
- Don't poll children: completion wakes you.

### Things the user told us to drop (never offer them again)
- Asking IGN or Urbs about CORS or a licence.
- A deck.gl install. gpx.studio.
- The Search Console snippet.
- The `color` blend bug, impasto.dev, the maplibre-cog-protocol bilinear draft, the MapTiler note, Make with MapLibre (already listed).
- More Planetary Computer work (done).

### Other
- The agent browser does not fire `requestAnimationFrame`: MapLibre never renders there. Map behavior is tested by the user in a real browser.
- QGIS screenshots are window-only captures.

---

## 2. State at handoff (2026-12-04)

### main at `80f7f2c`
Both deploys succeeded on Iconem and jo-chemla.

### The QGIS plugin
- Version **0.12.13** on `qgis-plugins-2026-12-03c`, with the tile service `tile-service-2026-12-03c`.
- Installed in both profiles, with the diff clean and the sha256 checked.

### Merged in the last round (2026-12-03 third batch)
- **Coverage under the cursor** (`components/LayersAndSources/CoverageResults.tsx`, `use-coverage-results-layout.ts`, `lib/coverage-results.ts`, `lib/eli-thumb.ts`, `ThumbPreview.tsx`, `lib/timeline-catalogs.ts`):
  - the list opens enlarged and in a grid when most results are old maps;
  - old maps sort oldest first, terrain sources finest resolution first;
  - "Load as overlay" (or "Load as basemap") in the lightbox closes both windows;
  - the Map Warper query box is at least 0.5° × 0.35°, and three pages are read;
  - Map Warper previews come from the unwarped scan at 1600 px;
  - ELI thumbnails are built from one of the layer's own tiles.
- **Landmarks** (`components/LayersAndSources/LandmarksLayers.tsx`, `lib/landmarks-tiles.ts`, `lib/landmarks-worker.ts`, `lib/landmarks-protocol.ts`):
  - roofs Flat, Real, or Real + inferred (guessed): `landmarksRoofStyle=flat|real|inferred`;
  - trees come from Overture's base theme when there is no Protomaps key;
  - "height when unknown" goes from 0 to 20 m, and 0 hides untagged buildings and their shadows.
- **River REM:**
  - a River REM row under Hillshade (`showRiverRem`);
  - River centerline in REM Symbology, with "Hide once the REM is drawn" (`remLineAuto`);
  - the shadow and Phong light tiles are throttled at 50 ms;
  - in QGIS, River REM is its own collapsible section.
- **Lint:** 251 → 24 warnings.
- **Library id aliases** (`lib/library-id-aliases.json`; tile service; QGIS `links.link_state`). **The user now wants these reverted, see 3.9.**
- **Docs:** the tile service tagline in `docs/content/docs/dev/tile-service.mdx`.

### Local machine problems
- **The C: drive has file system errors.** `pnpm install` hit unreadable files.
  - Damaged pnpm store folders were renamed `*.bad*` under `C:\Users\jonathan\AppData\Local\pnpm\store\v10\files\` and `...\index\`.
  - Damaged package folders were moved to `C:\Users\jonathan\.nm-quarantine\`.
  - There is a half-made store at `C:\Users\jonathan\.pnpm-store-fresh\`.
  - After the user runs `chkdsk C: /f`, delete those three, and delete the ~28 leftover worktree folders (lists in the old scratchpad, `wt-left*.txt`).
- **Many old worktrees** under `C:\Users\jonathan\.t3\worktrees\terrain-viewer\` symlink their `node_modules` to `t3-cfb4b260-dcb51a2b8f3429ae\node_modules`. Don't rename or delete that folder while they exist.
- **A failed `pnpm install` empties `node_modules`.** If one fails, run it with `CI=true` and move aside whatever the error names.

### Scheduled
- A GEM-15 check on 2026-12-07 (scheduled task in T3).

---

## 3. The user's latest message: work to do now (2026-12-04)

The full message is in section 8. Items:

### 3.1 "Open in" buttons
- Find them in `comparison-mix-section.tsx` (the `openIn` section) and the related components.
- Remove the Tibet REM entry: we compute REMs ourselves now, just as the older historical imagery viewers were removed a few months ago, keeping only search-eo.
- Add "Open in OSM" (openstreetmap.org/#map=z/lat/lon).
- Add "Open on Heritage Map": the Iconem/HeritageWatch TerriaMap at terria-catalog.prod.heritagewatch.ai (see the open-geodata-catalog repo).
- **Answer:** can Heritage Map take lat/lon/zoom URL parameters? TerriaMap supports `#start=` init JSON with a camera, and share links. If it has nothing simple, propose adding a small `?lat&lng&zoom` (nuqs-like) parameter to the Heritage Map in its own repo.

### 3.2 Snow, avalanche and weather overlays, like Whympr
- Avalanche risk bulletins (BERA, Météo-France), plus weather.
- Both raster and vector overlays are supported now, so these can be Library entries or vector overlays.
- Reference: https://www.01net.com/actualites/lapplication-de-cartographie-francaise-plus-precise-que-google-maps-ameliore-ses-cartes-3d.html
- Research what is open and keyless: Météo-France open data (BERA PDFs/XML per massif via the public API portal, which needs an API key), massif polygons, data.gouv, avalanche danger WMS from EAWS/avalanche.report (Euregio, open GeoJSON/CAAML), and Météo-France WMS (keyed?). Add whatever works without a key, or with an optional user key. Docs and Library entries.

### 3.3 Streets GL (question, research)
- What is Streets GL? Likely streets.gl by StrandedKitty: an open-source WebGL2 3D OpenStreetMap renderer with its own vector tile server built from OSM, including roof shapes.
- Is it a better roof source than Overture? Does it need a key? Does maplibre-landmarks support it?
- Verify each point and answer. If its tiles are usable (license, CORS, rate), consider them as a roof source.

### 3.4 Venice Time Machine / TimeAtlas
Add to the basemap and vector overlay sources, and to the docs:
- https://timeatlas.eu/
- POI vector tiles: `https://api.timeatlas.eu/v1/mvt/poi/{z}/{x}/{y}?not_before=0940-01-01&not_after=2026-12-31`. A date range could map onto the timeline.
- Records: `https://api.timeatlas.eu/v1/historical-records?query&not_before=…&not_after=…&bbox=…&dataset_slug&per_page=50&page=1`. Its timerange endpoint (`/v1/historical-records/timerange?…&interval=decade`) could feed coverage under the cursor or the timeline.
- Datasets: `https://api.timeatlas.eu/v1/datasets/<uuid>`.
- Maps: `https://timeatlas.eu/api/maps?uuids=…` (the uuids are in section 8).
- The maps list (Dorigo zoning 946–1408, Scoto travel manuals 1650–1700, Harvard 1729, Ughi 1729, parishes 1740, Napoleonic cadaster 1808–1848, Bertoja 1834, Clarke 1838, Leventhal 1846, building footprints 2024) is in section 8.
- Check licenses (EPFL) and CORS. Find each map's tile or IIIF endpoint (likely XYZ/IIIF, or Allmaps-georeferenced) and add the raster ones as basemaps with dates and the vector ones (zoning, parishes, footprints, POIs) as vector overlays.

### 3.5 Coverage gallery layout
- When most items have no thumbnail, use the classic condensed list, not the enlarged grid.
- The "mostly old maps → enlarged grid" default should apply only when the items actually have pictures.

### 3.6 Map Warper
- The user regrets the API can't ask which maps intersect the viewport. Check the mapwarper.net API docs: I believe `/api/v1/maps?bbox=…&operation=intersect` (or `within`) exists. If so, use intersect instead of the widened `within` box.
- Keep undated Map Warper maps too, according to the filters (the "dated" filter decides), instead of dropping them. Venice's two undated Ughi copies (76801, 68016) should then appear.

### 3.7 ELI thumbnails missing
- The user sees none when clicking in Paris. Debug `lib/eli-thumb.ts` and its wiring in `CoverageOverlayLayer.tsx` (which layers, tile URL placeholders, http, keys, the zoom chosen, `onError` hiding them).

### 3.8 River REM row in terrain mode
- Offer the River REM viz-mode only in REM app mode, not in terrain app mode (`riverRemOn` in `lib/river-rem-atoms.ts`, and the row in the viz modes list).

### 3.9 Library id aliases
- Revert the alias mechanism (`lib/library-id-aliases.json`, `migrateLegacyUrlKeys` use, the tile service's rewrite, QGIS `links.link_state`, and the memory note `.claude/memory/library-id-aliases.md`).
- Instead, discard unknown library ids from URL params and show a warning toast naming the unknown id.
- The user doesn't care much about old links.

### 3.10 Source info (i) buttons are missing
The previous round said they were added; the user doesn't see them.
- In Basemaps and Overlays › Worldwide defaults (Google hybrid, Bing aerial…), the rows have only a radio pill and a title. Add a right-aligned (i) like the BYOD rows have.
- In Historical mode, Wayback, Google Earth and Planet are now in the Sources pills selector, so add the info there (in the pill's popover or menu).
- Check what commit `241c3ec` actually added and where.

### 3.11 Sources coverage tree layer list overflow
- The list overflows its container. Fix it per the UI overflow rules (`.claude/memory/ui-overflow-rules.md`).
- The zoom-to-fit button, when present, should stick to the right edge.

### 3.12 Screenshots
- Did the Landmarks and coverage gallery docs get screenshots? (They did not.) Add them.
- MapLibre doesn't render in agent browsers, so ask the user for real-browser captures, or capture the gallery dialog UI where possible.
- Then `pnpm docs:media:push` and commit the lock.

### 3.13 Inferred roofs
- Keep the three options: Flat, Real, Real + inferred. The user first said "don't do that", then tried it on the Paris Opéra, found it works not bad, and said keep them for now.
- Answer their question: maplibre-landmarks itself does **not** infer roofs. It builds only stated `roof_shape`s. The inference is ours (`lib/landmarks-tiles.ts`), and so is the 3DTiled demo's absence of inference.

### 3.14 Answers already known (include them in the reply)
- **Building parts** are drawn with their roofs. "40%" is of only 7,102 parts against 103,467 buildings.
- **Roof data:** Overture's `roof_shape` is copied from OSM, so it is just as sparse. Roofs start at zoom 15. Landmark models hide the buildings under them.

---

## 4. Open for the user (keep reminding, once, in the final list)

### Posts
The drafts are in `docs/content/docs/dev/advocacy/post-drafts.mdx`, with venues in `advocacy/index.mdx` and `venues.mdx`.
- **tmcw reply** on https://github.com/placemark/placemark/issues/227. The draft text:
  > Thanks for bringing sharing back with #281, and for the `(did, rkey)` idea! We followed the same path in [terrain-viewer](https://terrain-viewer.iconem.com) (static site, so browser-only OAuth with `@atcute/oauth-browser-client`), plus Dropbox and Google Drive beside it, since your user-owned-storage point stuck with me. Our state was all in the URL (nuqs), so shared links had become very long; a record plus a short `(did, rkey)` link fixes that nicely. The views now sit in the Bookmarks panel as Local (localStorage) and Remote (your PDS, Dropbox or Drive), and a local bookmark can be pushed to a remote one.
  >
  > A few things we learned going browser-only, in case useful:
  > - A public client gets two-week sessions (vs. about two years for a confidential one), so users re-authorize every fortnight.
  > - Tokens and the DPoP key sit in localStorage, readable by any script on the origin; a granular scope (`repo:<collection> blob:image/*`) is what bounds that.
  > - The declared scope is a ceiling and any subset is granted, so incremental consent works with no server.
  > - Reads (`getRecord`, `listRecords`, `getBlob`) are CORS-open, so opening a shared view needs no client at all.
  > - What we can't do without a server: a per-record link preview.
  >
  > One question: is the Worker mainly there for the longer confidential-client sessions and the link previews, or is there something else that made it necessary?
  >
  > Notes in [our docs](https://terrain-viewer.iconem.com/docs/features/saved-views).
- **Esri Community Wayback post:** in post-drafts.mdx, the fold "Esri Community: Wayback releases on a timeline, built on wayback-core", for the ArcGIS Living Atlas board.
- **MapLibre newsletter showcase:** the "Community Spotlight" of the monthly newsletter (`advocacy/venues.mdx` lists it).
- **Fumadocs showcase,** with the Blender and Terrain Viewer docs sites:
  - one comment in https://github.com/fuma-nama/fumadocs/discussions/30, covering three sites: Blender 3D Tiles docs https://blender-3dtiles.iconem.com, Terrain Viewer docs https://terrain-viewer.iconem.com/docs/, and the Open heritage geodata tools docs https://terria-catalog.prod.heritagewatch.ai/tools/docs/, one picture each;
  - optionally a PR adding Terrain Viewer to `apps/docs/lib/showcases.ts`, with a 1200×630 WebP.
  - The draft text, from the 2026-12-01 drafts, is reproduced in section 9.
- **Other drafts from earlier in the thread** (cholmes tylertoo #893, aturi.to, an AT Protocol record preview, a QGIS native PMTiles feature request, the MapLibre viewport-clip style-spec proposal, an r/QGIS reply about Google Earth historical) were offered on 11-29 to 12-01. Ask the user whether any are still wanted before re-drafting. The MapLibre clipping proposal is "if wanted".

### Machine and keys
- Run `chkdsk C: /f`. **Urgent**: the pnpm store is damaged (section 2).
- Restrict the Protomaps key to the sites' origins in the Protomaps dashboard (offered earlier; it may already be done, so ask once).

### Tests only the user can do
- **QGIS:** River REM under both backends (tile service and Python), main and longest, in its new section. Not tested yet.
- **The app, real browser:**
  - Landmarks inferred roofs: the frame rate in central Paris;
  - Overture trees without a key;
  - the REM row toggle;
  - Shadow/Phong drag smoothness;
  - the Venice gallery.
  - Most other items were tested and approved on 2026-12-03.

---

## 5. Open for the lead (large items the user kept)

- **Trees from Overture without a key.** Done for the no-key case. What remains is a fuller converter (`lib/landmarks-tiles.ts`) if the user wants Overture to replace Protomaps entirely.
- **The rest of Dan Coe's rivers:** 100 of about 200 are done (`docs/content/docs/features/rems-after-dan-coe.mdx`). The rivers left out are listed there.
- **The second mound detector** after megalith-lidar (`.claude/memory/mound-detector-dog-todo.md`).
- **The Caraffa deep dive** (ask the user for context if no memory note covers it; search `.claude/memory` and the docs first).

### Smaller items I know of
Mention them; the user trimmed my list to the four above, so don't push these.
- The view render in `TerrainViewer.tsx` lists its dependencies by hand and has no REM symbology fields, so REM color or opacity changes may only show after a pan. Fix it if the user reports it.
- 24 lint warnings left (RiverRem, `coverage-results.ts`, `source-metadata.tsx`, TerraDraw types).
- The QGIS 3.44 intermittent test crash.
- EEA Corine is down on EEA's side; recheck it sometimes.
- **OpenWeatherMap:** its keyless proxy is gone (404). The official tile API needs a key. Offer a keyed Library entry if the user wants one; the user asked why it was off, and the answer was "not a key, the proxy is gone".
- **gtimelapse via Mediabunny:** decoding needs WebCodecs, which works in the browser but not in Node. Decode in the app if the user wants it.

### Long-term ideas
- The user's own tracker. Its items include: AT Protocol saved views next steps, timestamped BYOD basemaps on the timeline, a Placemark-like GeoJSON editor, COG export, 3D Tiles/COPC layers, the Maxar API, a hierarchical DSM source, frescoes tests, a search-eo convergence, cloud providers, react-doctor, react-scan, shadscan, a Ctrl+K command bar, vector tile sources, real shadow mapping, keeping low-res tiles while slow modes load, change detection, line detectors, QGIS live modes, maplibre-gl-export, volume calculation, and MapLibre threads to follow.
- Ask the user for the current version of it rather than relying on an old copy.
- Also: the 3D Tiles renderer for 3DBAG and OSM2World; one Landmarks renderer shared across split views; removing the legacy fast phong/matcap layers once MapLibre's draping API is stable.

---

## 6. Facts worth keeping from this thread

- **River REM:**
  - `lib/river-rem-pipeline.ts` is shared by the app and the tile service.
  - Rivers are picked once per zoom-8 cell and shared across tiles: `remRiver=main` by default, also longest, named or all.
  - An unnamed stretch continuing a named river takes its name (`fillNameGaps`).
  - The Overpass box cap is equal-area: 7 deg² for rivers, 4 with streams.
  - The hillshade is forced on until the first REM is drawn (`riverRemShownAtom`). Afterwards the link's `showHillshade` applies. The hillshade is drawn over the REM as plain transparency.
- **Tile service:**
  - `dem.mjs` holds the shared decoded elevation cache (192 MB per thread, `TV_DEM_CACHE_MB`).
  - `/raster-tiles/{id}` serves Library rasters, IIIF and Allmaps, dated imagery at `imageryDate`, and Planetary Computer and STAC mosaics.
  - `modes=rem` serves River REM.
  - A `domainLocked` Library field is refused by the service and by QGIS.
- **Dev ports:** each worktree gets its own ports (`scripts/dev-ports.mjs`).
- **The deploy** appends `VITE_PROTOMAPS_KEY` from its own secret and runs `pnpm lint --quiet`.
- **`.github/workflows/mirror-releases.yml`** copies releases from Iconem to jo-chemla.
- **Answers already given to the user** (don't redo them):
  - Keep the name "tile service" (not "engine").
  - Raster PMTiles under the Python backend are served by the plugin's local server.
  - `bearing` is a URL param.
  - `hadStoredAppModeAtMount` was removed.
  - Paris roofs: 3.9% of buildings and 40% of parts have a roof shape in OSM.
  - OpenFreeMap has no tree points.
  - Light throttle rationale: a debounce never fires during a drag, and one light takes 12–30 ms on 4 workers.

---

## 7. Child preamble (recreate it as a file in your scratchpad and point each brief at it)

```
## Rules for this task (terrain-viewer repo; read .claude/CLAUDE.md first)
- You work in your own git worktree. Commit your work on your branch with a clear message ending with the Co-Authored-By line for your model. Do NOT push, do NOT merge, do NOT edit CHANGELOG.md. The parent merges, tests, pushes.
- node_modules: the pnpm store is damaged (disk errors), so do not run `pnpm install`. Link node_modules from the lead's worktree as a directory junction (PowerShell `New-Item -ItemType Junction -Path node_modules -Target <lead worktree>\node_modules`; same for docs/node_modules and tile-server/node_modules if needed). Copy `.env` from `C:/Dev/Iconem/terrain-viewer/.env`; never print, commit or quote its values.
- Ports: worktrees get their own ports from scripts/dev-ports.mjs.
- Browser: use the `agent-browser` CLI with your own named session, never `close --all`. MapLibre does not render in agent browsers (no rAF); check UI/DOM/state only and say what the user must test in a real browser.
- Docs screenshots: `pnpm docs:media` first, after retaking `pnpm docs:media:push` and commit `docs/media.lock`. Tracked media max 600 KB.
- MDX frontmatter `description:` containing a colon must be quoted.
- Run `pnpm exec tsc --noEmit`, relevant `node scripts/test-lib.mjs lib/<x>.test.ts`, and eslint on touched files before committing. Update the docs pages that describe what you change. Write "color".
- QGIS plugin changes: bump metadata.txt version + changelog line, run test_panel_units.py under QGIS 4.2 (offscreen). Do not release or install; the lead does.
- Final report: what changed (files), commit SHA(s) and branch, test output, what the user must test by hand. Be concise.
```

---

## 8. The user's latest message, verbatim (2026-12-04)

> The open in button, remove Tibet rem now we do ourselves (like removed the older historical imagery a few months back only to keep search eo), and also add an open in osm and open on heritage map. Can heritage map be passed a latlon zoom nuqs url param by the way?
>
> Can we add bera reports like whympr? As well as avalanche, météo reports now we support both raster and vector overlays? See eg https://www.01net.com/actualites/lapplication-de-cartographie-francaise-plus-precise-que-google-maps-ameliore-ses-cartes-3d.html
>
> Regarding roof shapes in maplibre landmarks What is streets gl? Looks like an interesting source instead of overture? Needs a key? Does maplibre landmarks supports it?
>
> Could you be adding venice time machine data to basemap and vector overlays sources?
> time machine, this is it you can add to the docs: https://timeatlas.eu/ and https://api.timeatlas.eu/v1/mvt/poi/15/17505/11730?not_before=0940-01-01&not_after=2026-12-31 and https://api.timeatlas.eu/v1/historical-records?query&not_before=0940-01-01&not_after=2026-12-31&bbox=12.317477537292632,45.43084909951742,12.336438953233653,45.43966421505601&dataset_slug&per_page=50&page=1 and https://api.timeatlas.eu/v1/datasets/ceae95e7-b6cc-5e0c-849b-69774b6aa43c and https://api.timeatlas.eu/v1/historical-records/timerange?query&not_before=0940-01-01&not_after=2026-12-31&dataset_slug&bbox=12.317477537292632,45.43084909951742,12.336438953233653,45.43966421505601&interval=decade and https://timeatlas.eu/api/maps?uuids=234b7f44-ce6c-544d-aa10-924a683566ec,3b2c940d-573f-57fa-965b-78b00383d533,86e12936-fe7f-51db-bf21-321565c603d4,9c01544e-5bcd-5f48-9046-7a5a6cfbb1bd,aac00b58-c3f6-5467-b567-4e3f41d8de99,b0d28937-b8dc-518f-9113-6e5a2af3194c,b5ee95f2-c17c-5317-aecc-6706d6242188,e325e457-867c-59ff-ab72-04889afe6e02,f231eb4c-5f32-52cb-83b3-adcab99f3878,f3e198ad-3f5c-557a-b047-7cc7db10bce0
>
> And all these maps:
>
> - Digital Layer - Virtual Zoning from Secondary Sources. Vector layer representing zones of property ownership in medieval Venice, based on interpretations from Dorigo's study Venezia Romanica. Digitally reconstructed from textual analysis of historical sources. Information geolocated by machine learning algorithms. Automatic checking. Dataset created at EPFL. 946 — 1408
> - Francesco Scoto travel manuals geodataset map. 1650 — 1700
> - Digital Facsimile of a Map of Venice from Harvard's Library. Digitized reproduction of a map of Venice conserved at the Library of Harvard's University, dated around 1729. Preserves the original cartographic detail and historical toponyms. Dataset created at EPFL. 1729
> - Digital Facsimile of Ughi's Map of Venice. Digitized reproduction of Ludovico Ughi's map of Venice, dated around 1729. Preserves the original cartographic detail and historical toponyms. Dataset created at EPFL. 1729
> - Digital Layer – Parish Boundaries. Vector data manually extracted and realigned from the parishes mentioned in the 1740 Catastici dataset. Provides spatial representations of parish areas based on historical references. Dataset created at EPFL. 1740
> - Digital Facsimile of the Cadastral Map. Digitized version of the cadastral map dated around 1808, commonly referred to as the "Napoleonic Cadaster." Preserves the original visual structure and toponyms for reference and alignment. Dataset created at EPFL. 1808 — 1848
> - Digital Facsimile of Bertoja's Map of Venice. Digitized reproduction of the 1834 map of Venice, drawn by Bertoja, engraved by A. Lazzari, and published by D. Gallo in 1831. Preserves the original cartographic detail and historical references. Dataset created at EPFL. 1834
> - Digital Facsimile of Clarke's Map of Venice. Digitized reproduction of the 1838 map of Venice by William Branwhite Clarke. Preserves original geographic and cartographic details for reference and comparison. Dataset created at EPFL. 1838
> - Digital Facsimile of Leventhal's Map of Venice. Digitized reproduction of the 1846 map of Venice by Normal B. Leventhal. Preserves detailed cartographic features and historical place names. Dataset created at EPFL. 1846
> - Digital Layer - Contemporary Building Footprints. Vector layer of current building footprints in Venice, based on 2024 data. Serves as a reference for comparing historical and present-day urban fabric. Dataset created at EPFL.
>
> Coverage under the cursor gallery, when most items have no thumbnail, you could use the classic condensed, not expanded, list view instead of expanded gallery?
>
> mapwarper query there is no way to request to api which sources intersect or are covered by viewport? sad. Regarding this, i think mapwraper should keep all dated or all even non dated depending on the filters: "Two of the three copies have no date anywhere, and the list only holds dated items, so only 'Venice 1729' appears for now."
>
> OSM ELI layers: "Each now gets one rendered from one of its own tiles under the clicked point." but i see none when clicking on paris.
>
> Landmarks, the buildings roof shapes, is it what maplibre-landmarks is doing under the hood, inferring?? looks so weird. i would say don't do that. understood the fact building parts don't add much.
>
> River REM viz-mode I would say should not be offered on terrain appMode on the webapp, only on REM appMode.
>
> The new info buttons: "in Layers & Sources › Basemap, the (i) on each built-in basemap row, and on the Wayback, Google Earth and Planet rows in Historical mode." I still don't see any (i), only see them for terrain sources. In Basemaps and Overlays, Worldwide defaults, the google hybrid, bing aerial etc only have a radio pill, the title, and no right aligned icon buttons. Only BYOD raster basemaps and overlays have that (i). In historical mode the wayback, earth and planet rows are now in the pills selector, so no (i) button on them.
>
> the sources coverage tree layer list should not overflow its container, and the button zoom to fit if present should stick to the right edge of the component.
>
> simply discards these old libraries ids, and warn toast the user when an unknown id is passed as url param. most of the time i don't care about old links, or at least old options.
>
> did you include screenshots for the landmarks and coverage gallery?
>
> funny idea the inferred roof shapes, works not bad (not checked for real) on osm paris opera. keep indeed flat, real, or real + inferred options for now.
>
> Seems we can now handoff to another fable 5.2 agent, list all todos, all open asks, all comments and drafts to ask or post to github, make sure you don't forget anything from this whole thread, and spawn yourself that agent with the handoff, probably handoff also commit it to github. These in particular, but probably a lot other todos i'm missing i told you before:
> - Post the tmcw reply, the Esri Community Wayback post and the newsletter showcase.
> - Fumadocs showcase, with the Blender and Terrain Viewer docs sites.
> - Run `chkdsk C: /f`, now urgent.
> - the second mound detector after megalith-lidar;
> - the Caraffa deep dive.

---

## 9. Fumadocs showcase draft (from 2026-12-01)

For one comment in https://github.com/fuma-nama/fumadocs/discussions/30, with one picture attached per site where each `[image]` line is:

> Three sites we built with Fumadocs at Iconem:
>
> **3D Tiles for Blender**: https://blender-3dtiles.iconem.com — Docs for a free, open-source Blender add-on that streams OGC 3D Tiles with cesium-native: Google Photorealistic 3D Tiles, Cesium ion, point clouds, Gaussian splats, terrain. Added: Mermaid diagrams and video and slide pages. [image: https://blender-3dtiles.iconem.com/img/slides-blender-3dtiles.jpg]
>
> **Terrain Viewer**: https://terrain-viewer.iconem.com/docs/ — Docs for a MapLibre app for elevation data and historical satellite imagery. Added: the live app embedded in pages (a "Live map" tab sets it apart from screenshots), Open-in-app buttons, a URL parameter reference generated from the app's own parsers, a Scalar API reference, tablecn data tables, embedded slide decks and a lightbox. [image: a capture of the Visualization Modes or Split & Compare page with its live map]
>
> **Open heritage geodata tools**: https://terria-catalog.prod.heritagewatch.ai/tools/docs/ — Docs built from the READMEs of a TerriaMap catalog and its tools (heritage map, coverage, counts, STAC). Added: a screenshot gallery, a lightbox, STAC link cards and snapshot reports. [image: tools/public/screens/docs.png from Iconem/open-geodata-catalog]
>
> Thanks for Fumadocs!

Showcase PR, optional: add to `apps/docs/lib/showcases.ts` `{ image: '/showcases/terrain-viewer.webp', name: 'Terrain Viewer', url: 'https://terrain-viewer.iconem.com/docs/' }`, with a 1200×630 WebP at `apps/docs/public/showcases/terrain-viewer.webp`.
