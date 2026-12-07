---
name: amazon-lidar-access
description: Sustainable Landscapes Brazil lidar and DTMs are Earthdata-login only (no browser endpoint); Walker 2023 sites list source and limits
metadata:
  type: reference
---

Checked 2026-12-08 for the Amazon earthworks overlay and the Brazil lidar footprint (branch feat/amazon-earthworks). Builds on [[kaggle-otz-top5]] items 1 and 2.

- **ORNL DAAC 1644** (LiDAR_Forest_Inventory_Brazil, CMR `C2398128915-ORNL_CLOUD`): 3,154 granules, LAZ only (no DTM), plus the tile inventory CSV/KMZ, all under `data.ornldaac.earthdata.nasa.gov/protected/` (303 to Earthdata login). CMR metadata is public and CORS-open: tile boxes give the footprint (`scripts/build-brazil-lidar-coverage.mjs`, 111 surveys, 38 sites, ~1,070 km²).
- **DTMs** of 1302 (Paragominas, 338 tif), 1514 (Tapajós, 4 tif), 1515 (Manaus, 12 tif): also `/protected/`. No ORNL WMS/OPeNDAP/THREDDS for them; not on OpenTopography or GEE as far as searched.
- **Embrapa Redape** dataverse (doi:10.48432/…, linked from paisagenslidar.cnptia.embrapa.br/webgis): per-survey `*_dtm.tar.xz` downloads with no login, CC BY-NC 4.0. Archives, not streamable; the user declined mirroring into our releases. The paisagenslidar `/geoserver/` paths 404.
- The surveys are forest-ecology plots: 1 of Walker's 2,081 sites falls inside one (ADE at Ducke, DUC_A01), 25 within ~5 km. So "DTMs over known earthworks" barely exist in this dataset anyway.
- **Walker et al. 2023** is PeerJ 11:e15137 (not Science; Peripato 2023 is the Science paper). Data: Zenodo 10.5281/zenodo.7651334 = GitHub RobertSWalker/ancient_amazonia_archaeology v1.0.0 `submit.csv` (type earthwork/ADE/other, x, y, 70 predictors). No source paper per row. R wrote coordinates without trailing zeros, so the decimals of a pair are the max of the two.
