# Terrain Viewer — Agent Context

## What this is
A client-side MapLibre GL terrain visualization app (React 19 + Vite + TypeScript).
Repo: https://github.com/jo-chemla/terrain-viewer  
Live: https://terrain-viewer.iconem.com (Iconem fork, blue favicon) and https://historical-satellite.iconem.com (this repo's Pages site, historical mode default; jo-chemla.github.io/terrain-viewer redirects there)

Two co-located apps share this repo:
- **Main app** — Vite SPA, root. `pnpm app` → port 5173 (a worktree gets its own ports, see below).
- **Docs** — Next.js 16 (Fumadocs), `docs/`. `pnpm docs` → port 3100, proxied at `/docs` by the Vite dev server. Like `slides/` and `theme-editor/` (the theme-token editor library, imported as `theme-editor`), a package of the root pnpm workspace: one `pnpm install` at the root covers them all (one lockfile). `video/` is a standalone pnpm root with its own install.

## Dev servers

```bash
pnpm dev   # BOTH servers at once (concurrently; no extra args — they'd go to concurrently, not vite)
pnpm app   # app only (vite; accepts vite flags like --port)
pnpm docs  # docs only, port 3100 (proxied at /docs), plus Fumadocs Studio on 5180 (visual MDX editor; `pnpm --dir docs dev:next` for Next alone)
pnpm slides         # open-slide decks (slides/, installed with the root), port 3200 under /docs/slides/ (the app dev server proxies /docs/slides/ to it when it is up)
pnpm slides:static  # the decks as published (static, under /docs/slides/), port 4180
pnpm slides:pdf     # the static decks plus five PDFs in .cache/slides-site/ (the deploy runs this)
pnpm dev:all        # app, docs and slides together
```

Ports: the main checkout keeps app 5173, docs 3100, Fumadocs Studio 5180,
slides 3200, TanStack devtools event bus 42169. A git worktree gets ports of
its own, derived from its name by `scripts/dev-ports.mjs` (app 45000+n, docs
46000+n, studio 47000+n, slides 48000+n, bus 44000+n, n = 1-899), so `pnpm app`,
`pnpm docs`, `pnpm dev` and `pnpm slides` work there as they are, beside the
main checkout's servers. vite.config.ts (server port, `/docs` and
`/docs/slides/` proxies, event bus), `docs/package.json` (`next dev -p {docs}`
through `dev-ports.mjs exec`) and `slides/scripts/dev.mjs` read the same
numbers. The event bus also moves to the next free port when its own is taken.
`node scripts/dev-ports.mjs` prints this checkout's ports. `DOCS_PORT`,
`SLIDES_PORT`, `DEVTOOLS_EVENT_BUS_PORT` still override; `pnpm app --port <n>`
sets the app's port (Vite takes the next free one when its own is taken).

The preview browser available to agents does NOT fire `requestAnimationFrame` — MapLibre never loads a style there. Do not try to verify map behavior in the agent browser; ask the user to test in a real browser. What CAN be checked there: map instances and app state exist, and in dev builds `window.__tv = { mapRefs, state, setState }` (TerrainViewer.tsx) lets `preview_evaluate` read `getMaxBounds()`, zoom limits, the transform, and drive nuqs state - used to prove the Map Bounds "None" path releases the fence.

## Environment file

`.env` (gitignored) lives in the main checkout, `C:/Dev/Iconem/terrain-viewer/.env`: the Mapbox and Planet keys the build reads (`VITE_…`) and keys for scripts and agents (`BING_WEBMASTER_API_KEY`). A worktree has none until it is copied: `cp /c/Dev/Iconem/terrain-viewer/.env .env` (Git Bash). Add new keys to the main checkout's file first, then copy.

## Tech stack

| Layer | Library |
|---|---|
| Map | maplibre-gl 6.x, react-map-gl 8 |
| State (URL) | nuqs (all shareable/bookmarkable settings) |
| State (local) | jotai + jotai/utils atomWithStorage |
| UI | Base UI (@base-ui/react), shadcn/ui on base preset, Tailwind v4 |
| Viz protocols | Custom MapLibre protocols in `lib/*-protocol.ts` |
| Docs | Next.js 16 + Fumadocs, `docs/` |

## Key files

- `components/TerrainViewer.tsx` — root component (~3000 lines). All map instances, camera sync, split/grid layout, terrain, and viz-mode protocols live here.
- `components/TerrainControlPanel/TerrainControlPanel.tsx` — sidebar shell, section routing.
- `lib/settings-atoms.ts` — all jotai atoms (API keys, beta flags, section-open state, etc.).
- `lib/grid-layouts.ts` — split/grid layout definitions (`GRID_LAYOUTS`, `rightmostViewsPerRow`, padding logic).
- `lib/layout-constants.ts` — sidebar/timeline footprint pixels, `getSidebarFootprintPx`, `splitRatioAtom`.
- `lib/terrain-types.ts` — `TerrainSource` type, hillshade method enums.
- `lib/source-schema.ts` — the one source record (terrain and raster) every list uses.
- `lib/terrain-sources.ts` — the built-in Worldwide Defaults as schema entries; `lib/terrain-catalog.ts` — `findTerrainSource`, the one lookup by id (built-ins, library defaults like GEM-15, user sources).
- `lib/basemap-sources.ts` — the fixed-address built-in basemaps as schema entries.
- `lib/dated-imagery.ts` — the dated imagery (Wayback, HLS, Google Earth historical, Planet, EOX, Bing) as entries of the dated schema: dates at a place, tiles of a date, ceiling.
- `lib/stac-dated.ts` — STAC catalogs as dated sources: one adapter configured per catalog (OAM, Maxar, Vantor, NOAA via HOT; Planetary Computer S2, signed); items grouped by day, mosaicked, ceiling from GSD. Test: `node scripts/test-lib.mjs lib/stac-dated.test.ts` (offline, recorded fixture).
- `lib/landmark-sources.ts` — the 3D landmark models of three open catalogs merged in one (a `fetch` given to maplibre-landmarks), duplicates dropped, credits; `lib/landmark-index.json` is built by `node scripts/build-landmark-index.mjs`.
- `lib/*-protocol.ts` — custom MapLibre tile protocols (slope, curvature, SVF, phong, matcap, …).

## Architecture patterns

**URL state vs local state:** Anything shareable/bookmarkable (viz modes, camera pose, app mode, split style) lives in `nuqs` (`useQueryStates` in `TerrainViewer.tsx`). Persistent-but-not-shareable settings (API keys, beta flags, collapsed sections) live in `jotai atomWithStorage`. Ephemeral UI state is plain `useState`/`useRef`.

**Beta flags:** `betaEnabledAtom` in `settings-atoms.ts` — a single `atomWithStorage` record for `{ tells, georef }`, each exposed as a slice. Default is `{ tells: false, georef: false }`. Since 2026-10-07 the flags are local only (no URL field): `TerrainViewer.tsx` merges them into `state` as `tellsBeta` and `georefBeta` and routes a `setState({ tellsBeta })` to the atom. The Sun Shadow Calculator and the STAC search left beta on 2026-10-06, the historical imagery sources on 2026-10-08, the poster export on 2026-12-26 (always on, no flag).

**Poster export:** `components/PosterExport.tsx` (panel, frame), `lib/poster.ts` (pure: sizes, piece plans, tile needs, PNG/PDF metadata; tested by `lib/poster.test.ts`), `lib/poster-render.ts` (the offscreen map and the sheet). Read `.claude/memory/poster-export.md` before touching the offscreen map.

**Viz protocols:** Each mode (slope, curvature, SVF, …) is a custom MapLibre `addProtocol` handler in `lib/*-protocol.ts`. The tile cache (`lib/tile-result-cache.ts`) is shared — always clone `ArrayBuffer`s before storing (MapLibre detaches them on transfer).

**Split/grid layout:** Up to 8 views (A–H), defined by `GRID_LAYOUTS` in `lib/grid-layouts.ts`. Views are absolutely positioned; switching layout never remounts a `<Map>` (keeps WebGL context/tile cache). Camera sync is handled in `handleViewMove` in `TerrainViewer.tsx`.

**react-map-gl `<Layer>` source is immutable:** `<Layer source="...">` ignores runtime `source` prop changes. Key the element to force remount when the source changes.

**UI overflow rule (selects, dialogs, sheets, popovers):** new selects, dialogs, sheets and popovers use the primitives in `components/ui/`, which already carry the overflow contract (`min-w-0` + `overflow-hidden` on the box, `truncate` on the select value with the full label as a hover title, `break-words` on titles and descriptions, a viewport-capped `max-w` on popups, `grid-cols-[minmax(0,1fr)]` on the dialog grid). Never set a fixed width on a `SelectTrigger` that holds labels longer than that width (use `flex-1 min-w-0` or `w-full`). Any flex or grid parent of a select or of a dialog title gets `min-w-0` (a grid `1fr` track is `minmax(0,1fr)`), or the min-content of a nowrap child widens it past the box. See `.claude/memory/ui-overflow-rules.md`.

**`setTerrain` is expensive:** It rebuilds `Terrain` + `RenderToTexture` and drops the RTT tile cache. Never call it in a loop or on every idle. Compare `map.terrain?.tileManager?.getSource()` (object identity) and exaggeration before re-applying.

## Camera sync — read before touching TerrainViewer.tsx

See `.claude/memory/camera-sync.md` for a full summary of the PR #10 fixes (elevation as a sixth synced camera parameter, `recalculateZoomAndCenter` settle, `_elevationFreeze` upstream wart, ground-clamping bookkeeping, drag-eaten-by-stop bug, and dead ends to avoid).

Key rule: **never issue a programmatic camera command while a pointer is held.** Use `map.transform.*` setters directly — they don't call `stop()`.

## Docs screenshots live on a release

`docs/public/screenshots` is not tracked (about 170 MB). `docs/media.lock` names the tar archive on the `docs-media` release of Iconem/terrain-viewer that a commit uses, and `pnpm docs:media` (`scripts/docs-media.mjs pull`) unpacks it; `pnpm app`, `pnpm docs`, the docs build and the slide scripts run it first. After adding or retaking a screenshot: `pnpm docs:media:push`, then commit `docs/media.lock` with the change. Built VRT indexes (`public/vrt/`), the coverage footprints (`public/coverage/*.geojson`) and the vector overlays' own files (`public/vector/*.geojson`: UNESCO's lists, rebuilt by `node scripts/build-unesco-vectors.mjs`) are not tracked either: they are on the `dataset-indexes` release, listed with their hashes in `datasets.lock.json`, fetched by `scripts/dataset-assets.mjs pull` before `pnpm app` and, strictly, before `pnpm build` (website and desktop). After rebuilding one: `pnpm datasets:push public/<dir>/<file>`, then commit the lock; a locally changed file is never overwritten by a pull. On another computer or a fresh clone nothing is needed: the pull is a public download. The push needs `gh` with write access; until `docs/media.lock` is committed and pushed, other machines and the deployed site keep the old pictures. Never leave a retake unpushed across a `git pull`: when the lock changes, the pull replaces the folder and an unpushed picture is lost. A clone that predates the move (2026-11-13) sees the pictures deleted on its next pull and gets them back on its first `pnpm app` or `pnpm docs`. Every release tag, what it holds and who reads it: `docs/content/docs/dev/releases.mdx` (create a non-software release with `--prerelease --latest=false`; the Latest badge belongs to `desktop-latest`).

## Heavy media never goes in git

The history was rewritten on 2026-11-13 to drop 450 MB of old media (a clone went from 464 MB to 15 MB). Pictures, videos, footprints and indexes go on a release (see the section above and `docs/content/docs/dev/releases.mdx`); a picture that must be tracked is recompressed to 600 KB or less. `node scripts/check-media.mjs` enforces it and the deploy fails on it. Never push from a clone or worktree made before the rewrite: `git push origin main` reaches both remotes and would bring the old commits back. Details and the branches left on the old history: `.claude/memory/history-rewrite-2026-11-13.md`.

## Generated URL reference

`docs/scripts/build-url-params.mjs` scans `QUERY_STATE_PARSERS` and the `atomWithStorage` atoms and writes `docs/src/generated/url-params.json` and `docs/public/openapi.json`. Both are tracked but regenerated by hand: run `pnpm run url-params` when parameters change or before a release. No hook. The docs build regenerates them anyway, so the deployed site is always current; the deploy workflow prints a warning when the tracked copies are stale.

## Docs site

`docs/content/docs/` — MDX source. Some files are also imported `?raw` into the main app (e.g. Keyboard Shortcuts, Visualization Modes) as a single source of truth. The proxy in `vite.config.ts` handles `/docs/content/` bypass so Vite serves the raw module instead of proxying to Next.js.

## Agent memory — use `.claude/memory/`, not global

Project-wide knowledge (architecture decisions, known gotchas, fix history) belongs in **`.claude/memory/`** — it's git-tracked, shared across contributors and agents, and indexed in `.claude/memory/MEMORY.md`.

Do **not** write project architecture or gotcha notes to `~/.claude/projects/*/memory/` (the global auto-memory). That path is user-local and not shared. Reserve it for user-preference notes that apply across all of the user's projects.

When saving a project memory:
1. Write the file to `.claude/memory/<slug>.md` with the standard frontmatter (`name`, `description`, `type`).
2. Add a one-line pointer to `.claude/memory/MEMORY.md`.
3. Commit both files with the code change they document.
