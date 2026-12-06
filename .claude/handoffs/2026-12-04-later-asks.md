# Bigger asks for a later agent (noted 2026-12-04)

The user asked on 2026-12-04 to park these here for a later agent. None is started. Read `2026-12-04-handoff-to-fable.md` first for the working rules.

## The four large items

1. **The rest of Dan Coe's rivers.** 100 of about 200 are done (`docs/content/docs/features/rems-after-dan-coe.mdx`, which lists the rivers left out and why). Method and traps: `.claude/memory/rem-headless-renders.md`, `.claude/memory/river-rem-mode.md`.
2. **The second mound detector, after megalith-lidar.** A DoG mode with user parameters, or their U-Net weights on our DoG tiles: `.claude/memory/mound-detector-dog-todo.md`.
3. **The Caraffa deep dive.** No memory note covers it. Search the docs and `.claude/memory` again, then ask the user for the context before starting.
4. **A fuller Overture trees converter** (`lib/landmarks-tiles.ts`), only if the user wants Overture to replace Protomaps for trees entirely. The no-key case already works.

**Update 2026-12-06:** items 1 (Dan Coe's rivers) and 2 (mound detector) were started by agents on 2026-12-06 at the user's request; see the changelog of that day for what landed. The user's tracker is Iconem/terrain-viewer#5 (`.claude/memory/meta-tracker-issue.md`); on 2026-12-06 it gained a "plates" mode idea (everycitymap.com) and a static-camera state animation mode.

## Follow-ups left from the 2026-12-04 rounds

- TimeAtlas: a date range on the POI tiles tied to the timeline (`not_before` / `not_after`), the per-decade record counts as a timeline histogram, its IIIF thumbnails in coverage under the cursor (`.claude/memory/timeatlas-venice.md`).
- Heritage Map: a `?lat&lng&zoom` parameter in Iconem/open-geodata-catalog, if the user asks for it.
- The Library's Basemap tab counter showed 0 while a search listed six rows (seen once by an agent, not investigated).
- After the user runs `chkdsk C: /f`: delete the damaged pnpm folders and the leftover worktrees (section 2 of the main handoff).
- The GEM-15 check scheduled on 2026-12-07.

## Dropped by the user on 2026-12-04 (never offer again)

- "REM symbology changes show only after a pan": the user has not seen it.
- Rechecking EEA Corine.
- A keyed OpenWeatherMap entry.
- gtimelapse decoding in the app (Mediabunny).

## Posts: state on 2026-12-04

- Posted by the user: cholmes tylertoo #893, aturi.to, the AT Protocol record preview, the r/QGIS reply, and the Fumadocs discussion comment.
- Still for the user to post: the tmcw reply (placemark #227), the Esri Community Wayback post, the MapLibre newsletter showcase, the Fumadocs showcase PR (`apps/docs/lib/showcases.ts`), the MapLibre viewport-clip style-spec proposal. Drafts: `docs/content/docs/dev/advocacy/post-drafts.mdx` and sections 4 and 9 of the main handoff.
- Not mentioned either way: the QGIS native PMTiles feature request. Ask once.
- 2026-12-06: the user confirmed the five posts above are still to do, plus the MapLibre newsletter alternatives (maplibre.github.io issues #955 and #956). QGIS River REM is untested by the user (not reported broken).
