---
name: library-id-aliases
description: Removing or renaming a Library entry id needs an alias in lib/library-id-aliases.json, or old links and bookmarks show an empty pane
type: project
---

When a Library entry (lib/custom-sources.json) is removed or its id changes,
add `old-id -> { to, since, notice? }` to `lib/library-id-aliases.json`.
`notice` only when the replacement is other data (a fallback); a toast says it
once. The app applies it in `migrateLegacyUrlKeys` (address bar, bookmarks,
saved views, cloud storage), the tile service on every request
(`tile-server/dem.mjs` `rewriteAliasedIds`, data via `build.mjs`), the QGIS
plugin in `links.link_state` (`app_defaults.json` `libraryIdAliases`, rebuilt by
`qgis-plugin/make_app_defaults.py`).

**Why:** 2026-12-03, `openweathermap-radar` and `aut-oo-dgm-hillshade` were
removed and every link naming them silently lost its layer.

**How to apply:** `lib/library-id-aliases.test.ts` fails if an alias points to
a missing entry or shadows a live id; run it after editing either file.
