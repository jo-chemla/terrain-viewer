---
name: hostable-datasets
description: Open elevation data no site streams, ranked for hosting as small extracts (Irish monuments, UK wreck surveys, Amazon EBA lidar, G-LiHT Kiuic, Danube tells), with the access traps found while checking
metadata:
  type: project
---

Research of 2026-12-16. Built on 2026-12-17: Kiuic and two Amazon earthworks ([[hosted-terrain]]); the user asked for those two only. The ranking, build plans, rejected list and the hull detection answer are in `docs/content/docs/dev/hostable-datasets.mdx`. What a builder needs beyond it:

- **GSI heritage lidar**: index layer 0 of `IE_GSI_LiDAR_Coverage_GSI_DCHG_DP_IE26_ITM`, field `DATA_URL`; OPW_NASC is layer 3, GSI_Phase2 layer 12. Nothing at Loughcrew, Dun Aonghasa, Drombeg. Tara only at 2 m, whatever data.gov.ie says.
- **Northern Ireland lidar**: `https://opendatani.blob.core.windows.net/archaeologylidar/<Name>.zip`, names with spaces. Many zips hold each tile twice, in Irish Grid (`_ING`) and ITM (`_ITM`): take ITM where it exists. Navan is Irish Grid only, tiles `<x>_<y>.asc`, nodata -99. Dundrum mixes .adf.
- **Archive size** on 0.2 m ground, Terrarium lossless WebP, MB per km2 at z18 / z17 / z16: 3.05 / 0.92 / 0.28 at a 1/128 m step, 1.79 / 0.55 / 0.18 at 1/32 m.
- **UKHO**: the metadata list is open (`seabedmappingservice-live.azurewebsites.net/api/featuremetadata`), the download needs a free account: a person does it once.
- **EBA transects (INPE, Zenodo)**: LAZ deflated inside the zips, so a whole LAZ must be read, not a part. The ground class holds canopy under forest: reclassify. NP_T-0414 is the one proved earthwork.
- **Zenodo** answers 403 to Python urllib (curl works) and 429 after a few quick requests; use resolved record ids in file addresses.
- Mapterhorn has no Ireland, north or south, above z12 and no Romania at the Mostistea tells, checked tile by tile.

**How to apply:** build another only if the user asks, as a source folder of `hosted-terrain/`. Never publish a position of an unlisted wreck or earthwork. See [[infomar-fine-grids]], [[fine-bathymetry-wrecks]], [[amazon-lidar-access]].
