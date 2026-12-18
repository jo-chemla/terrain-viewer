---
name: infomar-fine-grids
description: Finer depths than the streamed 10 m grid over the 608 INFOMAR wrecks - GSI per-survey 2 to 8 m GeoTIFFs, mostly 2 or 5 m (491 wrecks, CC BY 4.0, zip download only) and raw sonar pings at NCEI; how to read them, what streams and does not help, cost of hosting cut-outs
metadata:
  type: project
---

Research of 2026-12-16. Question: is the 10 m grid really the best there is at the wrecks? **No finer grid streams, but finer grids are published as downloads for 491 of the 608 wrecks.** List by GSI reference: `docs/scripts/infomar-fine-grids.json`. Since 2026-12-16 the app has a source for them, `custom-ie-infomar-wrecks` (last section). Related: [[shipwrecks-page]], [[fine-bathymetry-wrecks]].

## The source: one zip per survey

- Index layer: `https://gsi.geodata.gov.ie/server/rest/services/Marine/IE_GSI_MI_Marine_Download_Seabed_Survey_Leg_Data_IE_Waters_WGS84/MapServer/0` : 373 survey footprints (1996 to 2026) with `GRID_URL` (float GeoTIFF, UTM, LAT, negative down), `XYZ_URL`, `SURVREPURL`. CC BY 4.0 (its copyright text). Surveys named `_prelim` have no download yet.
- Over the 608 entries (603 distinct references): 126 have a GeoTIFF cell under 3 m, 37 at 3 to 4.5 m, 309 at 5 to 8 m, 19 only an XYZ at 5 m or finer. 117 have 10 m or nothing: mostly the 2003 to 2005 Donegal surveys (Justicia, Audacious, Empress of Britain).
- This count is by footprint and by the file's box, not by pixel: a few wrecks can fall in a gap. Read from the pixels: 540, 155, 122, 464 only.
- `25cm` in two XYZ names (CE06_01, CE07_01) is a vertical shift, not a cell size. `50cm` in CV12_03 is cable routes only.

Reading the zips: the server honours range requests, sends no CORS header, and refuses folder listings. Inside, `.tfw` and `.tif.xml` give cell and box for a few kB. The TIFF itself is uncompressed inside the deflate stream (method 8, or 9 = deflate64: Python needs `inflate64`), its tiles are written in a shuffled order and the index is at the END, so no window can be read: each TIFF must be inflated whole. Opening one through GDAL `/vsizip//vsicurl/` downloads it all. Cell sizes are odd (2.03, 5.24 m) and nodata is 0 or -99999. File box in the XML may be degrees in a UTM file.

## Raw pings at NCEI, for the wrecks with only 10 m

- `https://gis.ngdc.noaa.gov/arcgis/rest/services/web_mercator/multibeam_dynamic/MapServer/0`, `SOURCE LIKE '%Ireland%'`: 130 surveys, 1996 to 2016, 40,391 files. The geometry of a survey has one part per file, in file order (checked on CE03_04), which tells which line passes over a wreck.
- Files: `https://data.ngdc.noaa.gov/platforms/ocean/ships/<ship>/<survey>/multibeam/data/version1/MB/`, Simrad `.all` (`.mb56.gz`), 6 to 350 MB each, CORS `*`. No licence stated, only "Cite as: Geological Survey of Ireland (GSI) (year) ... NCEI"; ask GSI before publishing a grid made from them, or rely on GSI's CC BY for the same surveys with that doubt noted.
- A track passes within 2.5 water depths of 101 of the 117 wrecks without a finer grid. Remaining without anything: 102, 129, 146, 150, 152, 177, 180, 184, 188, 521, 522, 523, 605, 610, 647, 648.
- Proved on Justicia (58): files 0461 to 0463 of CE03_04, depth datagrams (0x44) placed with position datagrams (0x50), one line levelled on another (1.5 m, tide), 2 m cells. 63 % of the cells hold a sounding. Hull, plating and scour show where the 10 m grid has a blob. Raw depths have no tide: shifted 2.5 m to meet the 10 m grid.

## Streams that look finer and are not

| Service | What it is |
|---|---|
| `infomar.marine.ie/arcgis/rest/services/INFOMAR/AllBathymetry/ImageServer` (Marine Institute) | F32, CORS, 6.78 Mercator units = about 4 m. The same 10 m grid resampled: seen on six wrecks, neighbours repeat |
| `gsi.geodata.gov.ie/imagehost` | Only 10, 25 and 100 m are public. Folders `INFOMAR_BATHY`, `Hosted`, `Imagery` ask for a token: not opened |
| ArcGIS Online `tiles-eu1.arcgis.com/2zdLB7oo67wV4Ezg` : `Bathymetry_Elevation_Layer`, `5M_Bathymetry`, `5m_Bathymetry_Elevation_Surface` | LERC tiles that stop at z13 (Lusitania) and z14; the 5 m ones cover Galway Bay only (2 wrecks) |
| EMODnet high-resolution areas (WFS `emodnet:hr_bathymetry_area`) | INFOMAR's own data at about 7, 14 or 29 m, zip downloads. 17 wreck hits at 7 m. Its WCS is 115 m |
| ERDDAP, THREDDS (`*.marine.ie`) | Ocean models, SeaRover, AORA: no INFOMAR bathymetry grid found |
| Sketchfab models (`URL3DMODEL`) | 234 distinct: 232 not downloadable and no licence, 2 deleted. Do not extract |
| `jetstream.gsi.ie/iwdds` (old delivery system), `secure.dccae.gov.ie` | No answer; certificate of another host |
| Bangor University, 150 wrecks | Irish Sea, UK side. data.gov.uk record: no licence, link to a portal. Ulster University (2015, 2016 WWI wrecks): pictures, no download found |
| ADMIRALTY Seabed Mapping | Downloads under its own licence; not matched to the wrecks |

INFOMAR's pictures are gridded for the picture itself: file names say 25 cm to 5 m (`_3D_2m`, `allpts`). Those grids are not published; only INFOMAR can give them.

## Hosted cut-outs (approved and built 2026-12-16)

`docs/scripts/build-infomar-cutouts.py`, run by `.github/workflows/infomar-cutouts.yml` (by hand, Iconem only), result on the `hosted-terrain` release (on `infomar-wrecks` until 2026-12-18), taken into the site by `pnpm datasets:adopt` (docs: `dev/dataset-indexes.mdx`). `docs/src/generated/infomar-cutouts.json` says which wrecks have one; the cards' "Compare with the N m grid" link follows it.

- **One PMTiles of Terrarium WebP, not a COG per wreck**: one id in links. About 0.27 MB a wreck, plus the shared low zooms. Finest zoom 16 for every wreck, 5 m ones too: the app has one maxzoom per source, and the computed modes draw nothing when the tiles at it are missing.
- **Missing tiles**: pmtiles' Protocol answers `data: null` for one, MapLibre counts that as a loaded tile and draws a hole. `pmtilesTile` (`lib/pmtiles-readers.ts`) throws instead, as a 404 would, and MapLibre draws the parent tile. So the archive is deep at the wrecks only, with the 10 m grid baked in below and beside them. Do not write holes as alpha 0 or 254: MapLibre reads RGB only, and premultiplied alpha corrupts the red byte (256 m a step).
- **Checked**: the survey grids sit within 0.1 m (median) of the streamed 10 m grid at the 11 wrecks tried, so same datum and sign. A larger offset is logged (`LOOK AT wreck`).
- deflate64 must be fed by 4 kB (a nodata run inflates a thousandfold, MemoryError). GDAL's average resampling of a small cut-out over a whole zoom 13 tile takes 13 s: warp only the window.
- Not done: the 19 XYZ-only wrecks, Justicia from raw pings (108 kB, but 420 MB of pings for one wreck).

The comparison pictures and three sample COGs are on the user's PC in `C:/Users/jonathan/t3-worktree-leftovers-20261216/infomar-fine`.

**2026-12-16, all wrecks:** the `all` run gave 452 of 468 cut-outs (65 min, 163 MB, z13 alone 42 MB, so z13 is stored to 1/16 m since). `hull()` in the build script finds each hull (322 of 452): the cards open on its centre, zoomed so the hull is about 400 px. Rebuild only: run the workflow with `wrecks=` empty.
