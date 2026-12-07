---
name: mound-detector-dog-todo
description: Second mound detector (2026-12-06) — scale-space DoG built as tellsMethod=dog; megalith-lidar's U-Net not reusable (weights unpublished); what is still open
type: project
---

megalith-lidar (glassontin.github.io/megalith-lidar, AGPL-3.0) detects mounds from a difference of Gaussians of 1 m terrain (σ 16 m − 4 m for 8–45 m mounds, 64 − 16 m for enclosures), then three ResNet-34 U-Nets trained on ~20,000 English scheduled-monument polygons, thresholds calibrated to a false-positive rate.

Done 2026-12-06 (branch feat/dog-mound-detector): option 1, a parametric scale-space DoG, as `tellsMethod=dog` of the existing tells:// detector. Kernel `lib/dog-blobs.ts` (sampled Gaussian ladder at k = 2^(1/4), σ = d / 2√2, 2R reads as height, 26-neighbour extrema with a tie-break, SIFT edge ratio, grid decimated so σ ≤ 8 px). Tests: `lib/dog-blobs.test.ts`, `lib/tells-dog.test.ts`. Docs: visualization-modes "Two methods".

Option 2 (their weights in onnxruntime-web) is blocked: as of 2026-12-06 no checkpoint is published (repo and releases hold only candidates GeoJSON and an APK). It would also need their 6 channels at 1 m including DSM − DTM, 256 m BNG windows, ~95 MB float32 per period. Re-check only if they publish weights.

Gotchas learned: Young–van Vliet recursive Gaussian with the published q(σ) is 8–11 % wide, and a variance-calibrated version mixed with a sampled kernel shifted scales by a whole step — use sampled kernels plus decimation. Synthetic mounds centred between pixels tie, so a strict-maximum test finds nothing without a tie-break. nuqs defaults must be literals or plain CONSTANT names: build-url-params.mjs and the tile service cannot resolve `OBJ.member`.

Scored 2026-12-07 (branch feat/mound-detector-evaluation): `scripts/eval-mound-detector.mjs` runs tells:// through tile-server/dem.mjs over Normanton Down (Mapterhorn = EA 1 m; the EA WCS itself 429s a grid run for over an hour), Ede/Veluwe (AHN, thin reference) and the Amuq plain (GEM-15, z13) against OSM-Overpass mounds plus the Known mounds overlays (lib/known-mounds.ts). DoG Min Height default moved 0.3 → 0.5 m (Normanton F1 0.31 → 0.46, Veluwe FP/km² 81 → 33 at equal recall). LRM defaults find nothing on 1 m barrows but 81 % of Amuq tells: kept. Gotchas: radiusToLevels makes LRM radius ≤ 4 px one level; the HW.ai OSM export has no archaeological_site tag (unnamed barrows unfilterable), Wikidata `cls` carries superclasses. Results in docs visualization-modes "Measured against known mounds".

Still open: the QGIS plugin's SETTING_ALIAS (python_backend.py moundDetector) has no tellsMethod/tellDog* entries; DSM − DTM vegetation veto; a Veluwe-like area with a dense reference (RCE monuments) for a real lidar precision outside England.

**Why:** the user wanted a parametric, non-learnt variant first, weights reuse as an experiment.
**How to apply:** extend lib/dog-blobs.ts, not tells-protocol's LRM path; compare against megalith-lidar's candidates at SK1990260747 and Normanton Down barrows (51.1705, -1.8300).
