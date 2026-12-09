---
name: roadmap-2026-12
description: Jonathan's verdicts (2026-12-09) on the next major to-dos - what is wanted, later, postponed or dropped
type: project
---

Verdicts given 2026-12-09 on the to-do list:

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
