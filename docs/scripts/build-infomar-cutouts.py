# INFOMAR's own survey grids (2 to 8 m) around the Irish shipwrecks, as one
# PMTiles archive of Terrarium tiles the app reads as a terrain source.
#
# The surveys are only published as zips holding one large GeoTIFF each, which
# no browser (and no GDAL without downloading everything) can read in place.
# So, ONE SURVEY AT A TIME: download the zip, take out the TIFF, cut a 600 m
# square around each wreck it covers, check from the pixels that the wreck
# itself is covered, delete zip and TIFF, go to the next.
#
#   python -I docs/scripts/build-infomar-cutouts.py --wrecks famous,under3m
#   python -I docs/scripts/build-infomar-cutouts.py --wrecks 155,247 --work .cache/infomar-cutouts
#
# --wrecks  lists done in the order given: famous (ten known wrecks), under3m
#           (a grid under 3 m), all (every wreck with a GeoTIFF), or GSI
#           numbers. Nothing: only rebuild the archive from the cut-outs on disk.
# --work    the working folder. Kept between runs, the script resumes there:
#             cutouts/<ref>.tif   float32 cut-out on the survey's own grid, metres
#                                 from LAT, negative down, nodata -9999
#             report.json         what each wreck gave, refusals included
#             base/               the 10 m tiles already fetched
#             out/                infomar-wrecks.pmtiles and infomar-cutouts.json
# --retry   try again the wrecks the report refused.
#
# Needs: pip install numpy rasterio scipy pillow pmtiles inflate64
# The run that counts is .github/workflows/infomar-cutouts.yml; formats, sizes
# and what to do after a run: docs/content/docs/dev/dataset-indexes.mdx.
#
# The archive. Zoom 7 to 16 (1.4 m pixels on the ground there; one finest zoom
# for all, the app has one per source). A tile is complete or absent: where a
# tile holds more than the cut-out, the rest is INFOMAR's streamed 10 m grid,
# so there is no wall at 0 m beside a wreck. Where a tile is absent the app
# draws the coarser one above it, which is that 10 m grid again
# (lib/pmtiles-readers.ts).
import argparse, io, json, math, shutil, struct, sys, time, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

import inflate64
import numpy as np
import rasterio
from PIL import Image
from pmtiles.reader import MmapSource, Reader
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import write as write_pmtiles
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject, transform
from rasterio.windows import Window, from_bounds as window_from_bounds
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
GRIDS = json.loads((ROOT / "docs/scripts/infomar-fine-grids.json").read_text("utf8"))
WRECKS = {str(w["ref"]): w for w in reversed(json.loads((ROOT / "docs/src/generated/infomar-wrecks.json").read_text("utf8"))["wrecks"])}

# Lusitania, Carpathia, Laurentic, Leinster, HMS Vanguard, Kowloon Bridge,
# Minnehaha, Hesperian, Aud, U-260. (Justicia, Audacious and the Empress of
# Britain have no grid finer than 10 m.)
FAMOUS = ["155", "624", "307", "153", "247", "353", "366", "542", "516", "354"]

SIDE = 600.0  # metres on the ground
NODATA = -9999.0
MIN_ZOOM, CONTEXT_ZOOM, MAX_ZOOM = 7, 13, 16
CONTEXT = 2400.0  # side of the square that gets zoom 13 tiles of the 10 m grid
MERC = 20037508.342789244
STEP, COARSE_STEP = 128, 16  # depths stored to 1/128 m (8 mm), 1/16 m up to CONTEXT_ZOOM
GB = 1e9
CREDIT = "Contains Irish Public Sector Data (Geological Survey Ireland & Marine Institute, INFOMAR), CC BY 4.0"
BASE = ("https://gsi.geodata.gov.ie/imagehost/rest/services/Marine/IE_GSI_MI_Bathymetry_10m_Inshore_IE_WGS84_LAT_GRID/ImageServer/exportImage"
        "?bbox={bbox}&bboxSR=3857&imageSR=3857&size=256,256&format=tiff&pixelType=F32&noData=-9999&noDataInterpretation=esriNoDataMatchAny"
        "&interpolation=RSP_BilinearInterpolation&f=image")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def get(url, tries=5):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=90) as r:
                return r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 ** i)


def download(url, path, keep_free):
    """To disk, taking up where a cut connection left it."""
    size = None
    for i in range(8):
        have = path.stat().st_size if path.exists() else 0
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Range": f"bytes={have}-"})
            with urllib.request.urlopen(req, timeout=90) as r:
                if have and r.status != 206:
                    path.unlink()
                    have = 0
                size = have + int(r.headers["Content-Length"])
                if size - have + keep_free > shutil.disk_usage(path.parent).free:
                    raise DoesNotFit(f"zip of {size / GB:.1f} GB does not fit on the disk")
                with open(path, "ab") as f:
                    shutil.copyfileobj(r, f, 1 << 20)
            if path.stat().st_size == size:
                return size
        except DoesNotFit:
            raise
        except Exception as e:
            if size and path.exists() and path.stat().st_size == size:
                return size
            if i == 7:
                raise
            log(f"  download cut ({e}), again")
            time.sleep(5 * (i + 1))
    raise RuntimeError("download never completed")


class DoesNotFit(Exception):
    pass


def unpack(z, member, path):
    """One member of an open zip to a file. Some surveys are deflate64 (method
    9), which zipfile does not read; its bytes go in by 4 kB, because a run of
    nodata unpacks to a thousand times its size."""
    with open(path, "wb") as out:
        if member.compress_type != 9:
            with z.open(member) as f:
                shutil.copyfileobj(f, out, 1 << 22)
        else:
            f, inflater, left = z.fp, inflate64.Inflater(), member.compress_size
            f.seek(member.header_offset + 26)
            f.seek(sum(struct.unpack("<HH", f.read(4))), 1)
            while left and not inflater.eof:
                part = f.read(min(4096, left))
                left -= len(part)
                out.write(inflater.inflate(part))
    if path.stat().st_size != member.file_size:
        raise RuntimeError(f"{member.filename} unpacked to {path.stat().st_size} bytes, not {member.file_size}")


# --- from a survey to its cut-outs -----------------------------------------

def crs_of(src, name):
    if src.crs:
        return src.crs
    n = name.upper()
    return rasterio.crs.CRS.from_epsg(32629 if "U29N" in n else 32630 if "U30N" in n else 4326)


def cut(src, crs, ref, out):
    """One wreck out of an open survey grid. Returns its report line."""
    w = WRECKS[ref]
    (cx,), (cy,) = transform("EPSG:4326", crs, [w["lng"]], [w["lat"]])
    geographic = crs.is_geographic
    mx = 111320 * math.cos(math.radians(w["lat"])) if geographic else 1.0  # metres in one unit
    my = 111320 if geographic else 1.0
    half = SIDE / 2
    win = window_from_bounds(cx - half / mx, cy - half / my, cx + half / mx, cy + half / my, src.transform)
    win = Window(math.floor(win.col_off), math.floor(win.row_off), math.ceil(win.width), math.ceil(win.height))
    d = src.read(1, window=win, boundless=True, fill_value=NODATA).astype("float32")
    bad = ~np.isfinite(d) | (d == 0) | (d < -6000) | (d > 200)
    if src.nodata is not None and np.isfinite(src.nodata):
        bad |= d == np.float32(src.nodata)
    d[bad] = NODATA
    cell = abs(src.transform.a) * mx
    # The wreck itself: a disc as wide as the hull is long, 50 m at least.
    radius = max(25.0, min(w.get("length") or 0, 300) / 2)
    tr = src.window_transform(win)
    rows, cols = np.indices(d.shape)
    dx = (tr.c + (cols + 0.5) * tr.a - cx) * mx
    dy = (tr.f + (rows + 0.5) * tr.e - cy) * my
    disc = dx * dx + dy * dy <= radius * radius
    hull = float((~bad)[disc].mean()) if disc.any() else 0.0
    line = {"cell": round(cell, 2), "hull": round(hull, 3), "square": round(float((~bad).mean()), 3)}
    if hull < 0.7:
        return {**line, "refused": "the survey has a gap at the wreck"}
    line["depth"] = [round(float(v), 1) for v in np.percentile(d[~bad], [0, 50, 100])]
    with rasterio.open(out, "w", driver="GTiff", width=d.shape[1], height=d.shape[0], count=1, dtype="float32", crs=crs,
                       transform=tr, nodata=NODATA, compress="deflate", predictor=3, tiled=False) as dst:
        dst.write(d, 1)
        dst.update_tags(SOURCE=GRIDS["wrecks"][ref]["survey"], CREDIT=CREDIT, VERTICAL="metres from Lowest Astronomical Tide, negative down")
    return line


def run_surveys(refs, work, report, retry):
    surveys, skipped = {}, []
    for ref in refs:
        g = GRIDS["wrecks"].get(ref)
        if not g or "file" not in g or ref not in WRECKS:
            skipped.append(ref)
            continue
        if ref in report and not (retry and "refused" in report[ref]) and ("refused" in report[ref] or (work / f"cutouts/{ref}.tif").exists()):
            continue
        surveys.setdefault(g["zip"], {}).setdefault(g["file"], []).append(ref)
    if skipped:
        log("no GeoTIFF finer than 10 m for:", ", ".join(skipped))
    tmp = work / "survey"
    for n, (zip_name, files) in enumerate(surveys.items(), 1):
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        refs_here = [r for f in files.values() for r in f]
        log(f"survey {n}/{len(surveys)} {zip_name.split('/')[-1]}: {len(refs_here)} wrecks")
        try:
            size = download(GRIDS["base"] + zip_name, tmp / "survey.zip", 1 * GB)
            with zipfile.ZipFile(tmp / "survey.zip") as z:
                for file, group in files.items():
                    member = next((m for m in z.infolist() if m.filename.replace("\\", "/").split("/")[-1].lower() == file.split("/")[-1].lower()), None)
                    if member is None:
                        raise RuntimeError(f"{file} is not in the zip")
                    if member.file_size + 1 * GB > shutil.disk_usage(tmp).free:
                        raise DoesNotFit(f"{file} is {member.file_size / GB:.1f} GB once unpacked, the disk has {shutil.disk_usage(tmp).free / GB:.1f} GB free")
                    unpack(z, member, tmp / "survey.tif")
                    with rasterio.open(tmp / "survey.tif") as src:
                        crs = crs_of(src, file)
                        for ref in group:
                            report[ref] = {"survey": GRIDS["wrecks"][ref]["survey"], **cut(src, crs, ref, work / f"cutouts/{ref}.tif")}
                            log(f"  {ref} {WRECKS[ref].get('name', '')}: {report[ref]}")
                    (tmp / "survey.tif").unlink()
            log(f"  zip of {size / 1e6:.0f} MB done")
        except DoesNotFit as e:
            for ref in refs_here:
                report.setdefault(ref, {"survey": GRIDS["wrecks"][ref]["survey"], "refused": str(e)})
            log("  SKIPPED:", e)
        except Exception as e:  # one bad survey does not cost the others; it is not in the report, so the next run tries again
            log(f"  FAILED, left for the next run: {type(e).__name__}: {e}")
        (work / "report.json").write_text(json.dumps(report, indent=1), "utf8")
        shutil.rmtree(tmp, ignore_errors=True)


# --- from the cut-outs to the archive ---------------------------------------

def tile_bounds(z, x, y):
    s = 2 * MERC / 2 ** z
    return -MERC + x * s, MERC - (y + 1) * s, -MERC + (x + 1) * s, MERC - y * s


def tiles_over(z, w, s, e, n):
    k = 2 ** z / (2 * MERC)
    return {(z, x, y) for x in range(int((w + MERC) * k), int((e + MERC) * k) + 1) for y in range(int((MERC - n) * k), int((MERC - s) * k) + 1)}


def base_tile(work, t):
    """INFOMAR's streamed 10 m grid on one tile, NaN where it has nothing."""
    path = work / "base" / "{}-{}-{}.tif".format(*t)
    if not path.exists():
        body = get(BASE.format(bbox=",".join(f"{v:.4f}" for v in tile_bounds(*t))))
        if body[:2] not in (b"II", b"MM"):
            raise RuntimeError(f"not a TIFF for {t}: {body[:200]!r}")
        path.write_bytes(body)
    with rasterio.open(path) as src:
        d = src.read(1).astype("float32")
    d[~np.isfinite(d) | (d < -9000) | (d == 0)] = np.nan
    return d


def fine_tile(c, t):
    """A cut-out on one tile, NaN outside it."""
    w, s, e, n = tile_bounds(*t)
    size = (e - w) / 256
    d = np.full((256, 256), np.nan, "float32")
    # Only the pixels around the cut-out: averaging over a whole zoom 13 tile takes GDAL 13 s.
    box = c.box(SIDE * 1.2)
    x0, x1 = max(0, math.floor((box[0] - w) / size)), min(256, math.ceil((box[2] - w) / size))
    y0, y1 = max(0, math.floor((n - box[3]) / size)), min(256, math.ceil((n - box[1]) / size))
    if x0 < x1 and y0 < y1:
        part = np.full((y1 - y0, x1 - x0), np.nan, "float32")
        reproject(c.depths, part, src_transform=c.transform, src_crs=c.crs, src_nodata=NODATA, dst_nodata=np.nan,
                  dst_transform=from_origin(w + x0 * size, n - y0 * size, size, size), dst_crs="EPSG:3857",
                  resampling=Resampling.average if size / c.k > c.cell else Resampling.bilinear)
        d[y0:y1, x0:x1] = part
    return d


def encode(d, step):
    v = np.round((np.nan_to_num(d, nan=0.0) + 32768) * step).astype("int64") * (256 // step)
    rgb = np.stack([v >> 16, (v >> 8) & 255, v & 255], -1).astype("uint8")
    buf = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buf, "WEBP", lossless=True, quality=100, method=4)
    return buf.getvalue()


def decode(body):
    a = np.asarray(Image.open(io.BytesIO(body)).convert("RGB")).astype("float64")
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


class Cutout:
    def __init__(self, ref, path, cell):
        self.ref, self.cell = ref, cell
        with rasterio.open(path) as src:
            self.depths, self.transform, self.crs = src.read(1), src.transform, src.crs
        w = WRECKS[ref]
        k = 1 / math.cos(math.radians(w["lat"]))
        self.x = math.radians(w["lng"]) * 6378137
        self.y = math.log(math.tan(math.pi / 4 + math.radians(w["lat"]) / 2)) * 6378137
        self.k = k

    def box(self, side):
        h = side / 2 * self.k
        return self.x - h, self.y - h, self.x + h, self.y + h


def hull(c):
    """Where the wreck lies in its cut-out and how long it is: the inventory's
    position can be off by half a hull. The seabed (a median over more than a
    hull's length) is taken off, then the raised patch that is both large and
    near the inventory's position is kept. None when nothing stands out, or
    when it looks like a sand wave or a rock: too far, too long, too short."""
    w = WRECKS[c.ref]
    known = w.get("length")
    cell_x, cell_y = (c.transform.a, -c.transform.e) if c.crs.is_projected else (
        c.transform.a * 111320 * math.cos(math.radians(w["lat"])), -c.transform.e * 110574)
    ok = np.isfinite(c.depths) & (c.depths > -9000)
    if ok.mean() < .2:
        return None
    x, y = transform("EPSG:4326", c.crs, [w["lng"]], [w["lat"]])
    col0, row0 = ~c.transform * (x[0], y[0])
    d = np.where(ok, c.depths, np.median(c.depths[ok])).astype("float64")
    win = max(3, int(min(1.6 * (known or 60), 220) / cell_x) | 1)
    k = max(1, round(win / 41))
    bed = ndimage.median_filter(d[::k, ::k], size=max(3, win // k))
    bed = ndimage.zoom(bed, (d.shape[0] / bed.shape[0], d.shape[1] / bed.shape[1]), order=1)
    h = ndimage.gaussian_filter(np.where(ok, d - bed, 0), .7)
    rows, cols = np.indices(h.shape)
    far = np.hypot((cols + .5 - col0) * cell_x, (rows + .5 - row0) * cell_y)
    noise = np.median(np.abs(h[ok] - np.median(h[ok]))) * 1.48
    high = h > max(.5, 4 * noise, .2 * h[far < 160].max(initial=0))
    joined = ndimage.binary_closing(np.pad(high, 4), iterations=max(1, round(8 / cell_x)))[4:-4, 4:-4] | high
    patches, n = ndimage.label(joined, np.ones((3, 3)))
    if not n:
        return None
    best = 1 + int(np.argmax(ndimage.sum(np.clip(h, 0, None) * np.exp(-(far / 70) ** 2), patches, np.arange(1, n + 1))))
    rows, cols = np.nonzero(patches == best)
    if len(rows) * cell_x * cell_y < 60:
        return None
    at = np.vstack([cols * cell_x, rows * cell_y])
    axes = np.linalg.eigh(np.cov(at))[1]
    along = axes.T @ at
    mid = axes @ ((along.min(1) + along.max(1)) / 2) / [cell_x, cell_y] + .5
    length = float(np.ptp(along[1])) + cell_x
    shift = math.hypot((mid[0] - col0) * cell_x, (mid[1] - row0) * cell_y)
    if length > (1.9 * known if known else 280) or shift > (110 if known and length > .5 * known else 60):
        return None
    lng, lat = transform(c.crs, "EPSG:4326", *([v] for v in c.transform * tuple(mid)))
    return {"at": [round(lat[0], 5), round(lng[0], 5)], "length": round(length)}


def build(work, report):
    cutouts = [Cutout(p.stem, p, report[p.stem]["cell"]) for p in sorted((work / "cutouts").glob("*.tif"), key=lambda p: int(p.stem))
               if "refused" not in report.get(p.stem, {"refused": 1})]
    if not cutouts:
        log("no cut-out on disk, no archive")
        return
    (work / "base").mkdir(exist_ok=True)
    fine, tiles = {}, set()
    for c in cutouts:
        for z in range(MIN_ZOOM, CONTEXT_ZOOM + 1):
            tiles |= tiles_over(z, *c.box(CONTEXT))
        for z in range(CONTEXT_ZOOM, MAX_ZOOM + 1):
            for t in tiles_over(z, *c.box(SIDE)):
                fine.setdefault(t, []).append(c)
                tiles.add(t)
    tiles = sorted(tiles, key=lambda t: zxy_to_tileid(*t))
    log(f"{len(cutouts)} cut-outs, {len(tiles)} tiles; fetching the 10 m grid under them")
    with ThreadPoolExecutor(4) as pool:
        for i, _ in enumerate(pool.map(lambda t: base_tile(work, t) is None, tiles), 1):
            if i % 250 == 0:
                log(f"  {i}/{len(tiles)}")

    out = work / "out"
    out.mkdir(exist_ok=True)
    path = out / "infomar-wrecks.pmtiles"
    gaps, size_of_zoom = {}, {}
    boxes = [c.box(CONTEXT) for c in cutouts]
    deg = lambda x, y: (math.degrees(x / 6378137), math.degrees(2 * math.atan(math.exp(y / 6378137)) - math.pi / 2))
    west, south = deg(min(b[0] for b in boxes), min(b[1] for b in boxes))
    east, north = deg(max(b[2] for b in boxes), max(b[3] for b in boxes))
    with write_pmtiles(str(path)) as writer:
        for t in tiles:
            d = base_tile(work, t)
            # The finest grid last, so it is on top where two squares overlap.
            for c in sorted(fine.get(t, []), key=lambda c: -c.cell):
                f = fine_tile(c, t)
                both = np.isfinite(f) & np.isfinite(d)
                if t[0] == MAX_ZOOM and both.any():
                    gaps.setdefault(c.ref, []).append(np.median((f - d)[both]))
                d = np.where(np.isfinite(f), f, d)
            body = encode(d, STEP if t[0] > CONTEXT_ZOOM else COARSE_STEP)
            size_of_zoom[t[0]] = size_of_zoom.get(t[0], 0) + len(body)
            writer.write_tile(zxy_to_tileid(*t), body)
        writer.finalize({
            "tile_type": TileType.WEBP, "tile_compression": Compression.NONE,
            "min_zoom": MIN_ZOOM, "max_zoom": MAX_ZOOM,
            "min_lon_e7": int(west * 1e7), "min_lat_e7": int(south * 1e7), "max_lon_e7": int(east * 1e7), "max_lat_e7": int(north * 1e7),
            "center_zoom": 9, "center_lon_e7": int((west + east) / 2 * 1e7), "center_lat_e7": int((south + north) / 2 * 1e7),
        }, {"name": "INFOMAR wreck cut-outs", "attribution": CREDIT, "encoding": "terrarium",
            "description": f"INFOMAR survey grids on 600 m squares around {len(cutouts)} shipwrecks, its 10 m grid around them. Metres from Lowest Astronomical Tide, negative down. Not for navigation."})

    # What was written, read back: the deepest tile at each wreck against its cut-out.
    with open(path, "rb") as f:
        reader = Reader(MmapSource(f))
        for c in cutouts:
            t = next(iter(tiles_over(MAX_ZOOM, c.x, c.y, c.x, c.y)))
            got = decode(reader.get(*t))
            want = fine_tile(c, t)
            ok = np.isfinite(want)
            if not ok.any() or np.abs(got - want)[ok].max() > 1 / STEP:
                if not any(o is not c for o in fine[t]):
                    raise RuntimeError(f"wreck {c.ref}: the archive does not hold its cut-out")

    rows = {}
    for c in cutouts:
        r = report[c.ref]
        # Metres between the survey grid and the 10 m one: a datum or a sign gone wrong would show here.
        off = round(float(np.median(gaps[c.ref])), 2) if c.ref in gaps else None
        rows[c.ref] = {"cell": r["cell"], "survey": r["survey"], **(hull(c) or {})}
        r["offset"] = off
        if off is not None and abs(off) > 2:
            log(f"LOOK AT wreck {c.ref}: {off} m from the 10 m grid")
    manifest = {"built": date.today().isoformat(), "bounds": [round(v, 3) for v in (west, south, east, north)], "wrecks": rows}
    text = json.dumps(manifest).replace('"wrecks": {', '"wrecks": {\n').replace("}, ", "},\n").replace("}}}", "}\n}}\n")
    (out / "infomar-cutouts.json").write_text(text, "utf8", newline="\n")
    (work / "report.json").write_text(json.dumps(report, indent=1), "utf8")
    log(f"{path} {path.stat().st_size / 1e6:.2f} MB; by zoom, kB:", {z: round(s / 1e3) for z, s in sorted(size_of_zoom.items())})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wrecks", default="")
    ap.add_argument("--work", default=str(ROOT / ".cache/infomar-cutouts"))
    ap.add_argument("--retry", action="store_true")
    ap.add_argument("--no-archive", action="store_true")
    a = ap.parse_args()
    work = Path(a.work)
    (work / "cutouts").mkdir(parents=True, exist_ok=True)
    report = json.loads((work / "report.json").read_text("utf8")) if (work / "report.json").exists() else {}
    has = {r: g for r, g in GRIDS["wrecks"].items() if "file" in g}
    lists = {"famous": FAMOUS, "under3m": [r for r, g in has.items() if g["cell"] < 3], "all": list(has)}
    refs = []
    for part in filter(None, a.wrecks.replace(" ", ",").split(",")):
        if part not in lists and not part.isdigit():
            sys.exit(f"unknown list {part!r}: famous, under3m, all or GSI numbers")
        refs += [r for r in lists.get(part, [part]) if r not in refs]
    with rasterio.Env(GDAL_CACHEMAX=256):
        run_surveys(refs, work, report, a.retry)
        if not a.no_archive:
            build(work, report)
    refused = {r: report[r]["refused"] for r in refs if "refused" in report.get(r, {})}
    missing = [r for r in refs if r not in report and r in has]
    log(f"{sum(r in report and 'refused' not in report[r] for r in refs)} of {len(refs)} wrecks asked for have a cut-out")
    for r, why in refused.items():
        log(f"  {r} {WRECKS[r].get('name', 'unnamed')}: {why}")
    if missing:
        log("FAILED, run again:", ", ".join(missing))
        sys.exit(2)


if __name__ == "__main__":
    main()
