---
name: heap-growth-react-scan
description: The "5 MB of heap per cycle of layout and mode switches" (2026-12-31) was react-scan's notifications log in the dev server, not the app nor MapLibre; how it was found, the fix in src/main.tsx, the scripts to rerun
metadata:
  type: project
---

**Finding (2027-01-01).** The heap growth seen in the MapLibre 6.13 → 6.23 leak check ([[maplibre-623-upgrade]]) exists only on the dev server. react-scan 0.5.7's toolbar runs a "notifications" log whatever `enabled` says: every frame over 150 ms and every interaction is an event (cap 200) that keeps the props, state and context of every component that rendered. A layout or mode switch is a slow frame, so each one adds 0.5 to 2 MB. The production build has no react-scan and settles (41 → 53 MB over 60 cycles; the rest is compiled code and the measuring tool).

**Fix.** `src/main.tsx` defines a setter on `window.reactScanCleanupListeners` before `scan()`: react-scan stores its cleanup there each time it starts the log, and the setter runs it on the spot. The toolbar, FPS counter and outlines stay. `localStorage.reactScanNotifications = "1"` keeps the log. If a react-scan upgrade renames that global the growth comes back silently: rerun the script below after bumping react-scan.

**How to apply.** Before calling any heap growth a leak: measure a production build, or the dev server with `--no-react-scan`. A dev-server heap number includes the dev tools.

**Scripts.**
- `node scripts/heap-per-cycle.mjs <address> --kind=layout|mode|both --cycles=20 [--snap=5,25] [--no-react-scan] [--local=reactScanNotifications=1] [--fail-above=1]`: headed Chrome through playwright-core of `slides/`, heap after forced GC per cycle, plus map listeners, sources, layers, the result cache and live WebGL contexts.
- `node --max-old-space-size=14000 scripts/heap-snapshot-diff.mjs a.heapsnapshot b.heapsnapshot --paths=Object,Array`: class deltas and retaining paths; parses by hand because a 400 MB snapshot does not fit one string.
- Production build with the `window.__tv` handle: `VITE_TV_HANDLE=1 pnpm exec vite build --outDir .cache/heap/dist`, then `pnpm exec vite preview --outDir .cache/heap/dist --port <n>`.

**Traps met.** Several Chrome windows at once are throttled when covered: the script passes `--disable-backgrounding-occluded-windows` and `--disable-features=CalculateNativeWinOcclusion`. Editing `src/main.tsx` reloads every open dev page, which ruins a run in progress. A `createTexture` minus `deleteTexture` count must drop contexts that are lost, or closing a split looks like 56 leaked textures a cycle. `areTilesLoaded()` can stay false on some views: cap the wait. Pipe a long run to a log file, not through `tail`.

Numbers and the ruled-out suspects: `docs/content/docs/dev/performance.mdx#heap-while-switching`. Draft upstream issue (not posted): `docs/content/docs/dev/advocacy/post-drafts.mdx`.
