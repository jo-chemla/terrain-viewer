---
name: forest-earthworks-galleries
description: The Beneath the Trees and CHTHONOS gallery pages (2026-12) - the coordinates rule (published positions may be given, unpublished ones are not searched for), how the pictures and the 267-row catalogue were made with the tile service, the IGN WMS traps, the vizViews syntax, reading X and blocked sites
type: project
---

Two gallery pages retrace outside projects that look for unrecorded earthworks in open lidar: `features/beneath-the-trees` (Hassam Gani, 116 earthworks under French forest, positions private) and `features/chthonos` (Michael Sechrest, 267 catalogue rows, positions public but unverified).

**Coordinates rule (changed 2026-12-24 by the owner).** Positions an author or someone else has already published may be given and linked. Positions nobody has published are not searched for. So the CHTHONOS page gives every row's position and an app link (the author publishes them in his catalogue file), and the Beneath the Trees page gives the three places a third party identified in public, each from an earlier public document. The other 113 Beneath the Trees places stay unsearched.

**Why:** the first rule (no coordinates of unlisted candidates at all, 2026-12-23) repeated nothing the public did not have; the owner lifted it for published positions. The Beneath the Trees author still sent his positions to the regional archaeology services only, hence no search of our own.

**Known sites among the 116 (state of 2026-12-24).** Anis Ayari (@DFintelligence, post 2135671350249549856) showed three: Bois de Séry at Bouillancourt-en-Séry (Somme; BSPF 1908 p. 115 on Persée, 76 x 87 m; catalog FR-102), a double enclosure in the forêt de Loches by the Chartreuse du Liget (ONF plan of 2008, "enceinte gauloise", plots 16/17/19/6; FR-044), a bank at Les Vaux Roussettes, Abondant (orienteering map; FR-089). He announced more. The match with a catalog record is made from the project's public pictures: `https://beneath-the-trees.vercel.app/catalog.json` lists the records, `/media/relief/<image>.webp` is each one's relief picture.

**The CHTHONOS catalogue.** `node docs/scripts/build-chthonos-catalog.mjs --tiles http://localhost:<port>` reads the author's CSV, picks each row's terrain source by script (bare-earth Library sources at 2 m or finer whose bounds hold the point, smallest bounds first, then Mapterhorn where its national grid is fine; the first with real data, tested by the share of cells with a non-zero slope), draws one three-panel picture per row with fine lidar and writes `docs/src/generated/chthonos-catalog.json`. `--keep` reuses the last run, `--only <ids>` redoes some. Our readings are in `docs/scripts/chthonos-readings.json`, by hand. The page's cards and table: `docs/src/components/chthonos-catalog.tsx`; the app link: `docs/scripts/chthonos-views.mjs`.

**How the pictures were made.** The tile service (`tile-server/`, `/bbox/{w},{s},{e},{n}/{W}x{H}.png|tif?terrainSource=…&modes=…`), not app screenshots, then labelled panels composed to WebP. One mode with `.tif` gives raw values: slope in degrees; `modes=ndsm&ndsmSubtrahend=<dtm id>` on the surface model gives height above ground. That is how the 1 km sheet statistics (canopy share above 3 m, mean slope) were computed; the app has no such statistic.

**Traps.**
- A source without data at a place answers a flat zero, not nodata: a slope `.tif` that is all zeros means "no coverage" (IGN's rectangle covers part of England, Belgium and Switzerland).
- The local relief model's radius is in pixels of the request. Draw at a fixed ground scale (0.4 m a pixel) and reduce afterwards, or it saturates on wider boxes.
- Multidirectional hillshade and the sky-view factor alone are pale on flat forest floors: slope over the hillshade (`transparent-black`, 0.6) and `svfMin=70` give readable panels.
- Switzerland: the Library's own Swiss source is 10 m, but the default source (Mapterhorn) holds swissALTI3D at 0.5 m there.
- A fresh worktree has no `docs/public/screenshots`: run `pnpm docs:media` BEFORE adding pictures (the pull deletes the folder), or a push would publish an archive with only the new ones.
- X answers 402 to a plain fetch, and without an account shows a post with only a few replies, no quote list and a "top posts" profile. Headed Chrome through playwright-core (`slides/node_modules`, `channel: "chrome"`, `headless: false`). The same Chrome downloads PDFs from sites that refuse curl (archives.touraine.fr); onf.fr's management plans did not come that way either.
- Persée pages read with curl and a browser user agent. PyMuPDF (`python -I`, `import pymupdf`) finds words and their positions in a PDF map, which is how forest plot numbers were located.
- IGN's LiDAR HD WMS returns holes or blank images when several renders run at once. Render one at a time and count valid pixels in each tif.
- The tile service caches incomplete results too. Ask for a slightly different pixel size (998x998) to get past a bad cached one.
- `vizViews` takes each key ONCE with all its view letters: `showReliefVisualization:DEF;showLrm:D;showSvf:E;showOpenness:F`. Repeating a key per view leaves views blank.
- Ramp names for stacking: `transparent-black` (slope), `svf-transparent`, `openness-transparent`. `greys` does not exist (500).
- The England EA lidar WCS refused sky-view and openness requests on some boxes in December 2026; 3DEP came back partly empty on one.
- The CHTHONOS repo is 1.6 GB: do not clone it, read files from raw.githubusercontent (the catalogue is `docs/data/chthonos_ironclad_catalog.csv`).
- Mérimée: POP's search API paths moved; the full CSV on data.gouv.fr (100 MB) searched locally is quicker.

**What the app lacks for these methods** (ideas, none started): a batch runner over 1 km sheets, statistics over a box, a metric or Gaussian LRM, ring and rectangle detectors, Mérimée and other registers as overlays, the French cadastre in the Library, spectral indices and radar.
