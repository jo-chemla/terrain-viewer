---
name: kaggle-otz-top5
description: OpenAI to Z Challenge (Kaggle, June 2025) top-5 writeups - data, method, code/licence, what Terrain Viewer could reuse; ranked shortlist
metadata:
  type: reference
---

Read 2026-12-07 from a pasted dump of the five winning writeups. URLs checked with curl that day (status in brackets); nothing large downloaded. Context: our mound detector (LRM with vetoes, or DoG) scored 61 % recall / 36 % precision on Normanton Down at 1 m (DoG 0.5 m) and 81 % recall (LRM) on the Amuq tells at GEM-15; see [[mound-detector-dog-todo]], [[amazon-geoglyphs-page]].

**What the five share:** none had open lidar over most of the Amazon. Four of five ran on 30 m DEMs (NASADEM, SRTM, GLO-30 class) plus Sentinel-2, then had an LLM write the interpretation. Only #3 used real 1 m lidar. No finding was checked in the field.

## 1st: "Amazon Archeological Sites Discovery - a Deep Learning Approach" (zhaoyao0, tianmiao11, yingjiezhang2)
- **Data:** NASADEM 30 m and Sentinel-2 L2A (B2, B3, B4, B8, the least cloudy 2024 scene), both through Google Earth Engine. Open, but not read in a browser as they used them; we already have NASADEM as a VRT. The 4,067 positives come from 6 published lists: Peripato 2023 data S2 (1,181, coordinates to 2 decimals, about 1 km), Walker 2023 PeerJ (1,811), Iriarte 2020 (41), Watling/Coomes 2021 Peru (307), jqjacobs.net geoglyph KML (1,118) and Prümers 2022 (149).
- **Method:** two ResNet18 classifiers on 2 km patches, one on DEM (elevation, Gaussian σ=10, slope, Laplacian, 5x5 local std) and one on S2 RGB+NIR. Both above 70 % validation accuracy. A sliding window with a 1 km stride, keep p>0.8, DBSCAN, at least 2 km from any known site, then a DEM hit and an S2 hit within 2 km are paired: 67 candidates.
- **Published (CC0-1.0):** github.com/tianmiao11/amazon-archaeology-explorer [200]: `02_models/*.pth` (2 x 45 MB weights), `01_samples/positive_samples_metadata.xlsx` (4,607 rows: lat, lon, type, source paper), `docs/data/candidates.geojson` (290 kB) and the matched-cluster CSVs. Explorer site tianmiao11.github.io/amazon-archaeology-explorer [200].
- **Reuse:** the positives sheet is a ready **known-sites list** for the Amazon (rows keep their source's terms: Walker 2023 is PeerJ, CC BY 4.0; Peripato 2023 is a Science supplement whose licence must be checked; jqjacobs.net is "Copyright James Q. Jacobs"). The 67 candidates (CC0) could be a "candidates, unverified" overlay. A 30 m classifier is not worth porting.

## 2nd: GlyphTrack (dorukhanarslan92, ceeluna, pinarersoy, zebubekir)
- **Data:** GEDI L2A ground returns (NASA, open, Earthdata login, HDF5: not browser-readable), a global DEM (GLO-30 class), soil phosphorus, river order distance; Acre only.
- **Method:** a robust regression predicts the DEM's canopy bias from the GEDI ground elevation; the residual (DEM minus predicted) flags bumps and hollows, scored with slope and ruggedness (Pglyph). Separately, a positive-unlabelled LightGBM on 3 km tiles (elevation, soil P, distance to two river orders; AUC about 0.95) gives a district heat map. Mean of the two scores, then GPT triage.
- **Published:** a Kaggle notebook and a PDF on Kaggle; the notebook URL guessed from the names 404s, no GitHub. Licence not stated in the dump.
- **Reuse:** the idea that matters to us is **GEDI as a canopy-bias correction for GLO-30 / GEM-15 DSMs**. GEDI footprints (25 m, sparse tracks) could be shown as a point overlay with "ground minus DSM", which tells a user where a DSM is canopy, not ground. Costly: we would need a pre-cut tile set (the HDF5 granules are not CORS).

## 3rd: Amazonia Archaeology Discovery (Maja Somrak, tuajlajt)
- **Data:** NASA ORNL "LiDAR Forest Inventory Brazil" / Sustainable Landscapes Brazil (about 3,000 km² of 1 m lidar, LAZ plus DTMs, 125 GB; guide page [200]; Earthdata login, not CORS); ORNL ds_id=1514, Tapajós lidar and DTM (1.2 GB) [403 to curl, a bot block]; the Chactun Maya ML-ready set on figshare 22202395 (masks 4.7 MB, lidar visualisations 1.1 GB, S1, S2, CHM; API [200], licence field empty in the API); RAISG shapefiles (raisg.org [200], maps page 500).
- **Method:** semantic segmentation (buildings, platforms, aguadas) trained on the Chactun 0.5 m tiles (slope, SVF, positive openness from RVT, 480 px = 240 m), fine-tuned on hand-labelled Tapajós tiles, inferred on Sustainable Landscapes tiles within 10 km of water and away from roads and clearings (RAISG).
- **Published:** github.com/tuajlajt/amazon_archaeology now 404s (the user has 3 other public repos, none of it). Only the two Kaggle attachments (a lidar dataset comparison PDF and the selected-tile list) remain.
- **Reuse:** the **Sustainable Landscapes Brazil DTMs are the only open 1 m Amazon lidar** and the one source that would make the Amazon geoglyphs page show anything in terrain: a coverage footprint in Coverage overlays, and a titiler/COG mirror of the DTMs over known earthworks, would be the Library addition. Also confirms our viz choice: slope + SVF + positive openness is the input archaeologists' models use.

## 4th: Archaios (CloudJas, cloudjas1)
- **Data:** user-uploaded LAS/LAZ/E57 and field reports; GEE for NDVI and true/false colour. The findings shown are henges, barrows and enclosures (Wessex-like), not Amazon. Live demo [200].
- **Method:** Azure Durable Functions + container jobs turning point clouds into DTM, DSM, hillshade, slope (PDAL-style modules, `src/backend/Archaios.AI.LiDARProcessor`), then Semantic Kernel LLM "agents" (terrain, environment, archaeology) read the rasters and a Neo4j/Cosmos knowledge graph. No numeric detector.
- **Published (MIT):** github.com/Cloud-Jas/Archaios [200], writeup CC0.
- **Reuse:** little. The multi-directional hillshade module and the "agent explains the anomaly" UX overlap what we have (the MCP server, AI assistants). Nothing to port.

## 5th: TerraReveal (Gnosis Poet, gnosispoet)
- **Data:** Sentinel-2, SRTM 30 m, "OpenTopography LiDAR for cross-validation"; Peru (Madre de Dios).
- **Method:** GPT-4.1 / o3 interpretation, a CNN and XGBoost confidence score; 12 "anomalies" with 0.85-0.90 confidence. The two headline coordinates (-11.7123, -69.5678; -11.3567, -69.2134) look synthetic (sequential digits) and nothing in the writeup shows a check.
- **Published (CC0):** terrareveal.com [200], a markdown/PDF report and JSON attachments on Kaggle. No code repo named.
- **Reuse:** none; do not add its sites.

## Shortlist for the app (ranked)
1. **Amazon known-earthworks overlay** from published lists: Walker 2023 (PeerJ, CC BY 4.0) first, Peripato 2023 data S2 once its terms are checked (Science supplement), with the source per point, as a known-sites vector overlay beside the Amazon geoglyphs page. The tianmiao11 sheet shows where each comes from; take the source supplements, not jqjacobs.net (copyrighted).
2. **Sustainable Landscapes Brazil lidar** coverage footprint (Coverage overlays) and a few DTM tiles mirrored as COGs over known earthworks (Library), so at least some geoglyphs show in terrain. Check the ORNL licence (NASA data, normally open) and whether a CORS-free proxy is needed.
3. **Evaluate our detector on Chactun**: its masks (4.7 MB, figshare 22202395) are labelled platforms/buildings at 0.5 m, a third test set for `scripts/eval-mound-detector.mjs` beside Normanton Down and the Amuq. Needs the lidar zip (1.1 GB) once, offline.
4. **"Candidates, unverified" overlay** of the 1st-place 67 points (CC0 GeoJSON, 290 kB), clearly styled as model output, as a demo of checking candidates against terrain and imagery in a split.
5. **GEDI ground-vs-DSM points** (GlyphTrack's idea) as an experimental overlay: shows where GLO-30/GEM-15 is canopy. Highest cost (needs a pre-cut tile set); last.
