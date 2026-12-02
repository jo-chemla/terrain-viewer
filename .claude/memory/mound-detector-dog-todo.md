---
name: mound-detector-dog-todo
description: TODO (decided 2026-12-02) — a second mound detector after megalith-lidar: DoG with user parameters, or their trained weights on our live DoG tiles
type: project
---

megalith-lidar (glassontin.github.io/megalith-lidar) detects mounds from a difference of Gaussians of 1 m terrain (σ 16 m − 4 m for 8–45 m mounds, 64 − 16 m for enclosures), then three U-Nets trained on ~20,000 English scheduled-monument polygons, thresholds calibrated to a false-positive rate.

Two options to try later:
1. A second mound detector mode: the DoG at two scales with user parameters (σ pair, threshold), no learning.
2. Reuse their trained weights (if published and small) with onnxruntime-web on our live DoG tiles; needs their input normalisation and ~1 m terrain, so only lidar sources.

Vegetation filter: DSM − DTM marks hedges and tree clumps; useful because lidar DTMs keep filtering residue and coarse sources (Copernicus GLO-30 in Mapterhorn at low zoom) are surface models.

**Why:** the user wants a parametric, non-learnt variant first, weights reuse as an experiment.
**How to apply:** start from `lib/*mound*` / blobness protocols; compare against their published candidates at SK1990260747.
