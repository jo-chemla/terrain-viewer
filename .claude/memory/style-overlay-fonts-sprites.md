---
name: style-overlay-fonts-sprites
description: 2026-11-28 several MapLibre styles on one map - the tvglyphs:// glyph router (fonts per style), sprites added per style id, never setSprite; the copies in public/styles/ (gpx.studio, Carte Facile) and their build script
type: project
---

# Style overlays: fonts and sprites per style (2026-11-28)

See [[vector-overlays-round4]]. User docs: `docs/content/docs/features/vector-overlays.mdx`.

**Fonts.** A map has one `glyphs` address. Every style laid on the map (`VectorOverlayLayers` StyleOverlay, `VectorBasemapLayer`) calls `routeGlyphs` (`lib/style-overlay.ts`): the map's glyphs become `tvglyphs://{fontstack}/{range}.pbf` and each font the style names is registered to that style's own glyphs address (first registration wins). The protocol (registered in `TerrainViewer.tsx`) routes on the stack's FIRST font; an unregistered font goes to OpenFreeMap in Noto Sans. Check in a page: `globalThis.__tvGlyphRoutes`.

**Sprites.** An overlay's sprite is `map.addSprite("vo-<entry id>", url)` and its image names are prefixed (`withSprite`). The OSM basemap adds its sprite as `"default"`. Never call `map.setSprite`: it drops every other sprite.

**One sprite per address (fixed 2026-11-29).** MapLibre's sprite validation refuses a second sprite at a URL already on the map (`all the sprites' URLs must be unique`), and only fires an error event: no throw, so a try/catch never sees it. The Liberty basemap, Liberty/Bright/Positron/Dark/Fiord and gpx.studio's Liberty Topo and Satellite all name OpenFreeMap's `ofm_f384/ofm`, so every style after the first lost its icons and road shields. Both loaders now go through `acquireSprite(map, url, id)` / `releaseSprite` (ref-counted per map): the style takes the id the address is already held under and prefixes with it (`withSprite(layer, "default")` leaves names alone, so the basemap may also be prefixed with an overlay's id). A burst of `Image "…" could not be loaded` warnings while several sprites load at once is a MapLibre race (one `imageManager` loaded flag) and clears when the sprite lands; check `map.hasImage` before calling it a bug.

**Credit.** StyleOverlay puts `sourceCredit(entry)` on every source it adds: an explicit `attribution` beats the TileJSON's in MapLibre, so the map names gpx.studio / Carte Facile, not only OpenFreeMap / IGN.

**Copies served by the app** (`public/styles/`): gpx.studio's liberty-satellite, liberty-topo, osm (its hosts send no CORS header) and Carte Facile's aerial (lives in an npm bundle). Regenerate with `node scripts/build-vector-styles.mjs` (pinned upstream commits, needs network and sharp); what each copy dropped is in its `metadata["terrain-viewer:changes"]`, and `lib/vector-sources.test.ts` checks every address is open and keyless and every font is one OpenFreeMap serves. Nobody at gpx.studio was asked: the copies rest on the licences (MIT, BSD 3-Clause, CC BY 4.0), with credit.
