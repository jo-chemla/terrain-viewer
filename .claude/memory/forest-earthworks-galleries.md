---
name: forest-earthworks-galleries
description: The Beneath the Trees and CHTHONOS gallery pages (2026-12) - how the pictures were made with the tile service, the IGN WMS traps, the vizViews syntax for six views, and the coordinates rule for unlisted candidates
type: project
---

Two gallery pages retrace outside projects that look for unrecorded earthworks in open lidar: `features/beneath-the-trees` (Hassam Gani, 116 earthworks under French forest, positions private) and `features/chthonos` (Michael Sechrest, 267 catalogue rows, positions public but unverified).

**Coordinates rule.** Unlisted, unverified candidates get no coordinates, no app deep links, no commune names and no locating insets on our pages, even when the author publishes them. The CHTHONOS page names candidates by the author's id and a region, and links to the author's plate. The Beneath the Trees positions were never searched for. Only listed monuments (Mérimée record) get coordinates and links.

**Why:** the owner's standing rule is never to publish coordinates of unlisted sites; the Beneath the Trees author sent the positions to the regional archaeology services only.

**How the pictures were made.** The tile service (`tile-server/`, `/bbox/{w},{s},{e},{n}/{W}x{H}.png|tif?terrainSource=…&modes=…`), not app screenshots, then labelled panels composed to WebP. One mode with `.tif` gives raw values: slope in degrees; `modes=ndsm&ndsmSubtrahend=<dtm id>` on the surface model gives height above ground. That is how the 1 km sheet statistics (canopy share above 3 m, mean slope) were computed; the app has no such statistic.

**Traps.**
- IGN's LiDAR HD WMS returns holes or blank images when several renders run at once. Render one at a time and count valid pixels in each tif.
- The tile service caches incomplete results too. Ask for a slightly different pixel size (998x998) to get past a bad cached one.
- `vizViews` takes each key ONCE with all its view letters: `showReliefVisualization:DEF;showLrm:D;showSvf:E;showOpenness:F`. Repeating a key per view leaves views blank.
- Ramp names for stacking: `transparent-black` (slope), `svf-transparent`, `openness-transparent`. `greys` does not exist (500).
- The England EA lidar WCS refused sky-view and openness requests on some boxes in December 2026; 3DEP came back partly empty on one.
- The CHTHONOS repo is 1.6 GB: do not clone it, read files from raw.githubusercontent (the catalogue is `docs/data/chthonos_ironclad_catalog.csv`).
- Mérimée: POP's search API paths moved; the full CSV on data.gouv.fr (100 MB) searched locally is quicker.

**What the app lacks for these methods** (ideas, none started): a batch runner over 1 km sheets, statistics over a box, a metric or Gaussian LRM, ring and rectangle detectors, Mérimée and other registers as overlays, the French cadastre in the Library, spectral indices and radar.
