# How well does the hull detection of build-infomar-cutouts.py do when it is NOT
# told where the wreck is? Reads the 452 cut-outs (infomar-cutouts.tar of the
# release infomar-wrecks, unpacked), hides position and length, and counts how
# often the highest-scoring patch is the hull found with them, and how many
# other patches pass for a hull. Prints totals only, never a position.
#
#   python -I docs/scripts/test-hull-blind.py <folder of the .tif files>
#
# Needs: pip install numpy rasterio scipy. About a minute.
# Results and limits: docs/content/docs/dev/hostable-datasets.mdx.
import json, math, sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from rasterio.warp import transform
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
WRECKS = json.loads((ROOT / "docs/src/generated/infomar-wrecks.json").read_text("utf8"))["wrecks"]
HULLS = json.loads((ROOT / "docs/src/generated/infomar-cutouts.json").read_text("utf8"))["wrecks"]
WINDOW = 96  # metres, the bed median; hull() uses the same when it has no length


def patches(path):
    """The raised patches of one cut-out, best first, as hull() makes them but
    with nothing from the inventory. Metres east and south of the corner."""
    with rasterio.open(path) as src:
        z, tr, crs = src.read(1), src.transform, src.crs
        lat = src.lnglat()[1]
    cx, cy = (tr.a, -tr.e) if crs.is_projected else (tr.a * 111320 * math.cos(math.radians(lat)), -tr.e * 110574)
    ok = np.isfinite(z) & (z > -9000)
    d = np.where(ok, z, np.median(z[ok])).astype("float64")
    win = max(3, int(WINDOW / cx) | 1)
    k = max(1, round(win / 41))
    bed = ndimage.median_filter(d[::k, ::k], size=max(3, win // k))
    bed = ndimage.zoom(bed, (d.shape[0] / bed.shape[0], d.shape[1] / bed.shape[1]), order=1)
    h = ndimage.gaussian_filter(np.where(ok, d - bed, 0), .7)
    noise = np.median(np.abs(h[ok] - np.median(h[ok]))) * 1.48
    high = h > max(.5, 4 * noise)
    joined = ndimage.binary_closing(np.pad(high, 4), iterations=max(1, round(8 / cx)))[4:-4, 4:-4] | high
    labels, n = ndimage.label(joined, np.ones((3, 3)))
    gy, gx = np.gradient(d, cy, cx)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    found = []
    for i, box in enumerate(ndimage.find_objects(labels), 1):
        mask = labels[box] == i
        rows, cols = np.nonzero(mask)
        if len(rows) * cx * cy < 60:
            continue
        at = np.vstack([(cols + box[1].start + .5) * cx, (rows + box[0].start + .5) * cy])
        axes = np.linalg.eigh(np.cov(at))[1]
        along = axes.T @ at
        size = np.ptp(along, axis=1) + cx
        x, y = axes @ ((along.min(1) + along.max(1)) / 2)
        edge = mask & ~ndimage.binary_erosion(mask)
        top = h[box][mask]
        found.append({"x": x, "y": y, "score": float(np.clip(top, 0, None).sum() * cx * cy), "top": float(top.max()),
                      "length": float(size[1]), "ratio": float(size[1] / size[0]), "slope": float(np.percentile(slope[box][edge], 90))})
    found.sort(key=lambda p: -p["score"])
    known = {}  # every inventory wreck on this square, in the same metres
    xs, ys = transform("EPSG:4326", crs, [w["lng"] for w in WRECKS], [w["lat"] for w in WRECKS])
    for w, x, y in zip(WRECKS, xs, ys):
        col, row = ~tr * (x, y)
        if -50 < col < z.shape[1] + 50 and -50 < row < z.shape[0] + 50:
            known[str(w["ref"])] = (col * cx, row * cy, w.get("length") or 60)
    hull = HULLS[path.stem]
    if "at" in hull:
        (x,), (y,) = transform("EPSG:4326", crs, [hull["at"][1]], [hull["at"][0]])
        col, row = ~tr * (x, y)
        known[path.stem] = (col * cx, row * cy, hull["length"])
    return path.stem, found, known, float(ok.sum() * cx * cy / 1e6), cx


def shaped(p):
    """The size and shape limits of the NOAA audit (Pinho 2026), seabed roughness aside."""
    return p["top"] >= 1.5 and 15 <= p["length"] <= 160 and 1.9 <= p["ratio"] <= 9 and p["slope"] >= 12


def same(p, k):
    return math.hypot(p["x"] - k[0], p["y"] - k[1]) <= max(25, k[2] / 2)


def main():
    files = sorted(Path(sys.argv[1]).glob("*.tif"))
    with ProcessPoolExecutor(4) as pool:
        results = list(pool.map(patches, files))
    area = sum(r[3] for r in results)
    truth = [r for r in results if "at" in HULLS[r[0]]]
    print(f"{len(results)} squares, {area:.0f} km2; hull known on {len(truth)}")
    for name, keep in (("any raised patch", lambda p: True), ("with size and shape limits", shaped)):
        rank, alarms, clean = Counter(), 0, 0
        for ref, found, known, _, _ in results:
            kept = [p for p in found if keep(p)]
            wrong = sum(not any(same(p, k) for k in known.values()) for p in kept)
            alarms += wrong
            clean += not wrong
            if "at" in HULLS[ref]:
                rank[next((i for i, p in enumerate(kept, 1) if same(p, known[ref])), 0)] += 1
        n = len(truth)
        print(f"{name}: hull first {rank[1]} ({rank[1] / n:.0%}), in the first three {sum(rank[i] for i in (1, 2, 3)) / n:.0%}, "
              f"anywhere {1 - rank[0] / n:.0%}; other patches {alarms}, {alarms / area:.1f} per km2, none on {clean / len(results):.0%} of squares")


if __name__ == "__main__":
    main()
