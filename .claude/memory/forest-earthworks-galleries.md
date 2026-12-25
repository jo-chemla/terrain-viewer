---
name: forest-earthworks-galleries
description: The Beneath the Trees, CHTHONOS and American earthworks gallery pages (2026-12) - the coordinates rule (published positions and our own finds may be given, positions another author keeps private are not searched for, Archaeoscape stays closed), how the pictures and the 267-row catalogue were made with the tile service, the IGN and 3DEP traps, the vizViews syntax, reading X and blocked sites
type: project
---

Three gallery pages retrace outside projects that look for unrecorded earthworks in open lidar: `features/beneath-the-trees` (Hassam Gani, 116 earthworks under French forest, positions private) and `features/chthonos` (Michael Sechrest, 267 catalogue rows, positions public but unverified) and `features/american-earthworks` (X post of @Pranavchiku, 2026-12-24, "244 earthworks", one post and a 23 s video, nothing else published).

**Coordinates rule (owner, last changed 2026-12-25).** Three cases:
1. Positions an author or someone else has already published may be given and linked (CHTHONOS's 267 rows, the three Beneath the Trees places a third party identified).
2. Our own finds in open data may be published with their positions and app links, each marked as an unverified reading that nobody has checked on the ground (the three shapes on the Amazon geoglyphs page: PA-1, AC-1, PA-2). The hosted lidar windows may hold them.
3. Positions another author keeps private are still not searched for: the 113 other Beneath the Trees places, the 244 American ones, Davis Dilanchian's mounds. Never try to place them from their pictures.

One limit above all three: the Archaeoscape (Angkor) data's licence forbids locating its sites. Nothing from it, ever ([[angkor-lidar-wreck-audit]]).

**Why:** the first rule (no coordinates of unlisted candidates at all, 2026-12-23) was lifted for published positions on 2026-12-24, and entirely for our own finds on 2026-12-25: a candidate nobody can look at cannot be checked. Other authors' choice to keep positions private is theirs to make, hence no search of our own.

**The American post (state of 2026-12-25).** No site, writeup, catalogue, repo or positions exist. The video's last card reads "244 possible sites in 23 states. Lidar: USGS. Analysis and imagery: Isotach Earth"; the author posts isotach.ai pages and "our API", so it is an Isotach demonstration. Isotach's public API (docs.isotach.ai, `/llms.txt`, every page as `.md`) has wetland and National Register fields at a point; its lidar fields are California only at 10 m, and nothing screens terrain. The page draws three listed earthworks from `custom-us-3dep` with `docs/scripts/build-earthwork-panels.mjs` (places in `earthwork-places.json`, `--links` prints the app links).

**Known sites among the 116 (state of 2026-12-25: still three; nothing new on X without an account, Hacker News, Bluesky, GitHub or the web; none of the three is in Mérimée, checked in `public/vector/merimee-monuments-historiques.geojson` by distance, commune and kind).** The ONF plan of Loches is reference A009817O (approved 2008-06-09, 2006-2025, 3,587 ha); onf.fr was in maintenance (503) on 2026-12-25 and the Wayback Machine has no copy. Anis Ayari (@DFintelligence, post 2135671350249549856) showed three: Bois de Séry at Bouillancourt-en-Séry (Somme; BSPF 1908 p. 115 on Persée, 76 x 87 m; catalog FR-102), a double enclosure in the forêt de Loches by the Chartreuse du Liget (ONF plan of 2008, "enceinte gauloise", plots 16/17/19/6; FR-044), a bank at Les Vaux Roussettes, Abondant (orienteering map; FR-089). He announced more. The match with a catalog record is made from the project's public pictures: `https://beneath-the-trees.vercel.app/catalog.json` lists the records, `/media/relief/<image>.webp` is each one's relief picture.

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
- 3DEP through the tile service: boxes of 800 m and more come back with blank rectangles now and then (ask again at another size), the grid is 1 m only where a 1 m survey exists (a seam of fine and coarse at Pinson Mounds), and Wikipedia's coordinates of a park are its museum, not its mound: draw a wide hillshade first to find the earthwork.
- A hilltop enclosure (Fort Hill) saturates the local relief model; slope and hillshade show its wall.
- The video of an X post: the `TweetDetail` answer caught in headed Chrome lists the mp4 addresses; `ffmpeg -vf fps=1,tile=6x4` makes a contact sheet to read its title cards.
- The CHTHONOS repo is 1.6 GB: do not clone it, read files from raw.githubusercontent (the catalogue is `docs/data/chthonos_ironclad_catalog.csv`).
- Mérimée: POP's search API paths moved; the full CSV on data.gouv.fr (100 MB) searched locally is quicker.

**What the app lacks for these methods** (ideas, none started): a batch runner over 1 km sheets, statistics over a box, a metric or Gaussian LRM, ring and rectangle detectors, Mérimée and other registers as overlays, the French cadastre in the Library, spectral indices and radar.
