---
name: unknown-ids-check
description: The one check for ids nothing knows (links on arrival, bookmarks and saved views applied later, ?project=, ?view=) in lib/unknown-source-ids.ts - which parameters, the rules, where it is called, what was left out
metadata:
  type: project
---

`lib/unknown-source-ids.ts` (2026-12-04) is the only place that decides an id is unknown. Three callers:

- `TerrainViewer.tsx` first-load effect: `findUnknownSourceIds(searchParams, lists)`, overrides into `stateOverrides`, one `pushToast` (tone `warn`) per message. Two overrides are not plain state: `coverageOverlays` is filtered after the block that expands group keys, `addSources` (not a nuqs field) is rewritten in the address with `history.replaceState`.
- `lib/bookmarks.ts` `parseBookmarkSearch(search, origin = "bookmark")`: the lists come from jotai's default store (no Provider in the app), `stripUnknownIds` removes the ids from the query before the nuqs parsers read it. Every bookmark path goes through it (Local, Featured, Remote). The project file import passes `null`: its sources reach the atoms only after the reload, where the link check runs.
- `src/main.tsx` `warnSavedView`: the `?view=` failures, worded by `savedViewProblemOf(error)` (reads `kind` on `ViewLoadError` and `ViewFileError`).

Rules to keep: a self-describing id (an address, `custom-basemap-cat-…`, `-allmaps-…`, `-eli-…`, `cat-…`, `__embed_x__`) is never unknown for source kinds, but the closed kinds (`project`, `catalog`, `timeline`, `coverage`, `matcap`) are checked strictly (`timelineCatalogs=cat-nope` is unknown). A new id-carrying parameter is one line in `SINGLE_FIELDS` or `LIST_FIELDS`, a test, and a row in `docs/content/docs/features/embedding.mdx`.

Left out on purpose: enum parameters nuqs falls back on, the per-mode color ramp names (several ramp tables plus session overrides), `terrainUrl` / `basemapUrl` (a relative address is legal), `openSections`, `bookmarksUrl`.

**Why:** the user asked for one warning wording everywhere and no duplicated logic. **How to apply:** extend the tables, do not add a second check elsewhere.
