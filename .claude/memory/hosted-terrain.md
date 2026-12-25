---
name: hosted-terrain
description: Elevation archives we host (hosted-terrain/, Mapterhorn's steps made small) - nodata is an odd blue byte, how the app hides it, and what went wrong while building it
type: project
---

`hosted-terrain/pipelines/run.py <id>` makes `<id>.pmtiles` from
`hosted-terrain/source-catalog/<id>/`; `.github/workflows/hosted-terrain.yml`
runs it and fills the `hosted-terrain` release; `pnpm datasets:adopt` pins it.
User page: `docs/content/docs/dev/hosted-terrain.mdx`.

- **The Action replaces `<id>.pmtiles` on the release**, which main's lock pins by hash: main
  then cannot build until the new lock is merged. For an archive already live, build it locally
  and `node scripts/dataset-assets.mjs push --by-hash public/hosted-terrain/<id>.pmtiles`.
- **Nodata = blue odd** (free bit: Mapterhorn's rounding keeps it 0 up to z18).
  Never alpha: MapLibre ignores it on a DEM and the browser premultiplies.
  Outside the data the height is a smooth fill, so 3D has no wall.
- `lib/hosted-terrain.ts` recognises the archives by the path
  `/hosted-terrain/<name>.pmtiles`. `hillshadeSource` gets `#holes` at the end of
  its tiles (the pmtiles handler writes -10000 m), `terrainSource` does not.
  Computed modes are emptied in one place, `withTileResultCache` ->
  `clipToHostedData`; the live lighting layers in `live-dem-gl-layer.ts`.
  Contours stop there too: `lib/contour-worker-body.js` writes NaN, which maplibre-contour skips.
- `fetchPaddedElevationGrid`: a missing neighbour tile used to be read from the
  OPPOSITE side of the centre tile, which drew a steep line at the edge of any
  small archive. It now repeats the near edge.
- Zenodo answers 403 to a User-Agent "Mozilla/5.0" from a script; an honest name works.
- The three old `custom-mx-gliht-kiuic[123]-kmz` ids are unknown ids now, like any removed one
  (the user dropped the alias list on 2026-12-04: do not add rewrites).

**Why:** the user wants no coarser fallback, so that the extent of the fine data is visible.

**How to apply:** a new source is a catalog folder and an Action run. Until 2026-12-25 an earthwork
in no published list stayed out of the window, the docs and the commits. The owner lifted that for our own
finds ([[forest-earthworks-galleries]]): eba-amazon now has a window on the Acre banks (AC-1) and a wider
one in Pará (PA-2), built locally (pdal, a venv with `pmtiles`) and pushed `--by-hash`. History of the rule:
Exception the user asked for (2026-12-17): the second ditch on NP_T-0333 in Pará is in the archive
(its own window, so that nothing else new shows) and on the Amazon geoglyphs page. Drafts for IPHAN
and the authors are outside the repository; if they ask, remove the window, the entry text and the docs part.
The user is holding the IPHAN and authors emails (2026-12-17): better with more datasets, as IPHAN could
become a user of the app for its lidar campaigns. Do not ask again at each round.
Outlines: `node scripts/build-hosted-terrain-coverage.mjs` -> `hosted-terrain.geojson` on the release.
See [[hostable-datasets]], [[infomar-fine-grids]].
