---
name: poster-export
description: Poster export internals - why it was slow, the offscreen map's MapLibre 6.13 gotchas for off-axis pieces, tile classification, what was measured
type: project
---

Poster export (`lib/poster.ts`, `lib/poster-render.ts`, `components/PosterExport.tsx`) left beta on 2026-12-26.

**Why it was slow (fixed).** The offscreen canvas was always 2000 x 2000 px whatever the piece: an A4 at 150 dpi loaded 36 DEM tiles where 20 are needed, an A3 landscape drew a second full canvas for a 264 px strip, a 30 cm square at 300 dpi took 4 pieces. Those tiles are one zoom deeper than the live map's, so none are cached. Drawing is about 0.3 s; the time is tile download. Now the canvas is the piece plus a 100 px margin, up to 4096 px (or the GPU's limit), in a multiple of `96 / gcd(dpi, 96)` CSS px.

**MapLibre 6.13 gotchas for the offscreen map.**
- The camera's transform is `map._camera.transform`; `map.transform` is undefined. Use `transformOf(map)`.
- "As seen" pieces are sub-frusta: same camera, the centre of perspective moved off the canvas' centre (`setCentreOfPerspective` redefines `_helper.centerPoint`, and wraps `clone` because symbol placement works on a clone). `EdgeInsets` padding cannot do it: it is clamped to the canvas.
- A style load swaps the transform (projection migration) and the shift is lost: wait for the style, set the shift, and check it again after idle.
- Sources recompute their tile cover only on a `move` event: `map.fire("move")` after the shift, or the last piece lacks terrain tiles.
- The sky shader places the horizon from the canvas' centre, wrong for an off-axis piece: the sheet's sky is painted in 2D (`paintSky`) and the style's sky colours are made transparent so only the fog is left to MapLibre.

**Tile classification.** A raster source whose address is a protocol is "computed" (half as deep, counted as terrain) unless its id holds basemap, overlay or imagery: dated imagery and COGs also come through protocols (`gehist://`, `cog://`).

**Not bugs.** A blurry strip on a Google Earth historical poster is the date's capture ending at a Keyhole packet boundary: `_pickTileForPath` keeps the exact date, coarser, by design. Patch edges in Esri imagery are Esri's mosaic; the seams are at the middle of the picture.

**River REM.** The trend grid is one module-level grid (`slot.grid`); the offscreen map reads it, so pieces agree. `riverRemTrendExtent()` feeds the panel's "frame past the computed area" warning.

**How to apply:** measure with a cold cache and alternate old and new, since tile server speed swings more than the code does. Dev handles: `window.__tvPoster` (open, setOptions, setFrame, last) and `window.__tvPosterMap` during an export.
