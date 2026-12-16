---
name: fine-bathymetry-wrecks
description: Which shipwrecks an open, streaming, raw-depth service shows at 0.25-2 m (NOAA BAG, Rijkswaterstaat), the facts for a library entry of each service, and every service and wreck tried and dropped
metadata:
  type: project
---

Research of 2026-12-16. The list is `docs/scripts/fine-wrecks.json`: 42 wrecks, ranked, tier 1 = the 25 to show first, tier 2 = readable but broken, blocky or plain. Every one was rendered from the raw depths and looked at; `lat`/`lng` is the centre of the hull in the grid, not the published position (Wikipedia and AWOIS were up to 150 m or more off). Related: [[shipwrecks-page]].

**In the library since 2026-12-16**, at the user's request: `custom-us-noaa-bag-bathy` and `custom-nl-rws-bathy1`. Both ask the server for bilinear resampling (nearest neighbour drew stair-steps past the grid's own cell size). Rijkswaterstaat stops at z16: at z17 and z18 its bilinear answer loses the first rows of the box, which drew a seam between tiles. Its survey edges also showed a bug in `lib/float32dem-protocol.ts`: when a server's box drifts, the re-grid blended a hole's 0 with its neighbours, and -0.14 m at alpha 254 read back as +255.86 m; holes now go back to the plain fill after the re-grid.

`measuredLengthM` comes from a detection script (part of the hull for broken wrecks); `recordedLengthM` is from the source. `cause: null` means no source was found. Rank 2, two whole cargo ships on their sides in the Mississippi, is the sharpest picture and is unidentified: never give it a name.

## NOAA BAG (38 of the 42)

- Service: `https://gis.ngdc.noaa.gov/arcgis/rest/services/bag_bathymetry/ImageServer`, the same `exportImage` template as the S-49 view in `docs/scripts/shipwreck-views.mjs`. F32, metres, negative down, CORS `*`, no key.
- No `mosaicRule` or `lockRaster` needed: the default mosaic puts the finest grid on top.
- Extent EPSG:4326: -177.50335, -17.56450, 166.66416, 80.0 (US waters, Great Lakes, Puerto Rico, Guam, Samoa). Nothing at Bikini, Truk or Kwajalein.
- 5,846 grids, cells 0.08 m to 256 m: 1,118 at 0.5 m or finer, 4,000 at 2 m or finer.
- 514 px tiles answer at every zoom z3 to z19 with real depths, 0.5 to 2 s, about 1.6 MB. `compression=LZ77` halves that but returns LZW TIFF, so check the reader first.
- Nodata is exactly -9999 (land, gaps). Grids have gaps between survey lines.
- Vertical datum differs per survey (the grid name says it): MLLW mostly, LWD on the Great Lakes, LWRP on the Mississippi.
- Terms, https://nauticalcharts.noaa.gov/data/data-licensing.html : "All data acquired by Coast Survey is formally dedicated to the public domain via the Creative Commons Zero 1.0 Universal Public Domain Dedication (CC0-1.0), which removes all copyright from the data so that it may be used by anyone, for any purpose." Surveys by outside contributors (W numbers: Lillian Luckenbach, Lancing, Empire Gem, Hutton, Monitor, Merak, Schurz) are not "acquired by Coast Survey"; their own terms were not checked.
- NCEI asks for: "Cite as: NOAA National Ocean Service, Office of Coast Survey. 2012: NOS Hydrographic Surveys Collection. [indicate subset used]. NOAA National Centers for Environmental Information. Accessed [date] https://doi.org/10.25921/qh2z-7261." and says "These data are NOT to be used for navigation."

## Rijkswaterstaat, Netherlands (4 of the 42)

- WCS 1.0.0, F32 GeoTIFF in EPSG:3857, 1 m, NAP, negative down, CORS `*`, no key, CC0 (data.overheid.nl): `https://geo.rijkswaterstaat.nl/services/ogc/gdr/bodemhoogte_1mtr_historie/ows?service=WCS&version=1.0.0&request=GetCoverage&coverage=bodemhoogte_1mtr_historie:bodemhoogte_1mtr_202602&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=514&height=514&format=image/geotiff`
- Monthly snapshots 202412 to 202602. Extent of 202602: 3.00031, 50.72064, 7.03713, 53.65875.
- Nodata is 3.4e38. A box outside the extent returns an XML exception, not a picture.
- 0.6 s at z15 to z17, 1.3 s at z13, about 30 s at z10: give it a minzoom of 13.

## Other services tried

| Service | Result |
|---|---|
| Canada CHS NONNA, WCS `nonna-geoserver.data.chs-shc.ca` | Raw F32, CORS `*`, but 10 m. Empress of Ireland (48.6253, -68.4090) is a hull-shaped strip. Too coarse |
| Norway Kartverket, `NHM_DTM_TOPOBATHY_25833` ImageServer | Raw 1 m, CORS, but small areas cut at -30 m; only unnamed small boats |
| New Zealand LINZ, `nz-coastal` COGs on S3 | Raw 1 m, CORS `*`, CC BY 4.0, lidar to about -20 m. Rena: reef only. HMNZS Canterbury and Wellington: no data |
| AusSeabed | WCS lists no coverage; ZIP downloads. HMAS Canberra's answers since 2026-12-16: 720 KB, 0.5 m COG inside, very sharp, see [[hostable-datasets]] |
| EMODnet WCS | 115 m |
| UK ADMIRALTY | Keyed pictures and downloads, no raw stream |
| UK Environment Agency multibeam | ZIP downloads; guessed WCS names 404 |
| France Shom / Géoplateforme | WCS address 404; no bathymetry layer in the raster WMS |
| Belgium VLIZ | 5 m sediment-change grids of the Scheldt only; the Flemish agency's endpoint failed |
| Finland Traficom | No WCS coverage |
| Germany BSH | Addresses tried answered 404 or 500 |
| Denmark GEUS, Norway NGU | No answer |
| NOAA coast.noaa.gov DEM mosaics | Token required |
| NOAA NCEI DEM tiles (about 3 m) and BlueTopo (4 to 8 m) | Stream, too coarse; not rendered over a wreck |

Not tested: Sweden, Dataforsyningen (Denmark), USGS ScienceBase, CHERISH and Wessex Archaeology, NOAA Digital Coast lidar. Scapa Flow: only a 4 m academic grid found, no service.

## NOAA wrecks dropped

Screening: 8168 AWOIS and charted wreck points lie on a grid of 2.6 m or finer. A script scored 5724 of them, every named one included, and only the best scores were looked at. The other 2444, all unnamed, were not scored (the run was stopped when the disk filled), apart from those on the lower Mississippi. A good hull may still be missing here.

- In a gap or removed from the grid: USS Arizona, USS Utah (edge only), USS Oriskany, U-85, Lexington, Tecumseh.
- Nothing at the published position: USS Curb, USS Algol, Mohawk, U-853, Mercedes I, USS Turner, G-2, City of Chester, Little Henry, Cynthia W.
- A bump, stripes or debris only: U-1105, USS Texas / San Marcos, Pendleton, Ashkhabad, Naeco, Atlantus (cut by the survey edge), Dorothy Wintermote.
- No grid of 2 m or finer: Andrea Doria, U-166, U-550, U-701, U-869, Dixie Arrow, Gulfamerica, Montebello, Oregon, Conestoga, Macon, Tarpon, Republic, Central America, Ostfriesland, Cythera, YP-389, LV-117, Radford, India Arrow, Accokeek, Muliphen, Princess Kathleen, Princess Sophia, Islander, Selendang Ayu, Jacob Jones, Bass, Equipoise, Allan Jackson, Bluefields, U-576, V. A. Fogg, Eagle 56, Rankin, Wilkes-Barre, Aeolus, San Diego, Benwood.
- Usable reserves, not in the list: unnamed steamer off Smith Point (37.86322, -76.15792), Kassandra Louloudis (35.17095, -75.35816, 2 m), Lake Crystal (41.26662, -71.77321), unnamed hulls in Long Island Sound (41.00060, -73.42288; 41.01140, -73.37013; 0.25 m).
- Dutch: most other UKHO wrecks of 50 m or more with data are sanded over or cleared.
