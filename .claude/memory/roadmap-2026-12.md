---
name: roadmap-2026-12
description: Jonathan's verdicts (2026-12-09 and 2026-12-16) on the next major to-dos - what is wanted, later, postponed or dropped
type: project
---

## Approved roadmap, 2026-12-16 (in the order given)

1. Street-level 360 imagery on the map: Mapillary's and Panoramax's vector tile layers, [[idea-360-imagery-overlay]].
   Panoramax's own viewer (https://api.panoramax.xyz/en/index?focus=map) works in a private window; the user's main
   Chrome profile breaks it, probably an extension.
2. First-person, fly and helicopter controls.
3. MapLibre 6.13 to 6.22+, with blend modes per layer.
4. The 7146 narrow-lens fix as an advanced camera setting (the comment upstream: "later").
5. Summit names only, each on a line up from its peak (waits for style-spec 1993, or a custom layer).
6. COGs in any projection, then polar and Moon terrain.
7. Local COGs that survive a reload in every browser.

Proposed, waiting for a yes: our own 2 to 5 m cut-outs around 491 INFOMAR wrecks, [[infomar-fine-grids]].

Dropped the same day: the Terra Draw "faster bulk add" request upstream.
Watched: mln-rs (night sky, 3D landmarks, true-width streets), plus the Watch table of `docs/dev/upstream-requests.mdx`.

## Verdicts given 2026-12-09

- **Wanted:** 360 street-level imagery overlay (Mapillary, Panoramax, later
  Street View), see [[idea-360-imagery-overlay]].
- **Later:** merge `feat/maplibre-upgrade-blend-modes` (MapLibre 6.19 +
  per-overlay blend modes; pushed, based on 2026-11-26 main).
- **Dropped (2026-12-09):** Allmaps' in-browser warp on 3D terrain (step 1 of
  [[maplibre-613-drape]]) would need changes inside the Allmaps library; the
  user said not to do that. In 3D the app keeps the allmaps.xyz tiles.
  Phong/Matcap live and building shadows are done.
- **Good references, keep:** TimeAtlas, the plates mode.
- **Keep:** polar/projected DEMs via deck.gl-raster, Moon LOLA.
- **Postponed:** the MCP app public host (the app stays purely client-side).
- **Dropped:** mound detector follow-ups (QGIS DoG alias, DSM veto, Dutch
  test area).
- **Not ours:** more Esri meshes in 3DTiled belong to the 3dtiled agent.
- **Umami:** December again ran out of quota before month end; he will
  check the dashboard, then trim unnecessary events ([[umami-analytics]]).

**Why:** keeps future to-do lists from re-proposing dropped or postponed work.
**How to apply:** build next-step lists from the Wanted/Keep lines only.
