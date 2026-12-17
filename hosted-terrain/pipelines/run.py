# One source of hosted-terrain/source-catalog/ to one PMTiles archive of
# Terrarium tiles, with the steps, names and tile rules of Mapterhorn's
# pipelines (https://github.com/mapterhorn/mapterhorn, BSD 3-Clause,
# Copyright (c) 2025, mapterhorn; notice in hosted-terrain/README.md).
#
#   python -I hosted-terrain/pipelines/run.py gliht-kiuic
#
# Needs numpy, rasterio, pillow, pmtiles, and the `pdal` command for a source
# with point clouds. The working folder (.cache/hosted-terrain/<id>) is kept:
# a download already there is not made again.
#
# What is ours, and why (docs/content/docs/dev/hosted-terrain.mdx):
# - There is no other source under ours. Outside the data a tile continues the
#   heights smoothly, so there is never a wall, and the last bit of blue is 1:
#   "no data here". Mapterhorn's rounding leaves that bit at 0 up to zoom 18.
# - A parent pixel is the mean of its children that have data, not of four
#   children with 0 m for the missing ones.
# - Point clouds are gridded first (pointcloud.json).
import argparse, csv, gzip, io, json, math, os, shutil, subprocess, time, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import write as write_pmtiles
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from rasterio.warp import Resampling, transform_bounds

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "hosted-terrain/source-catalog"
X_MAX_3857 = 20037508.342789244
TILE = 512
MIN_ZOOM = 6
LAST_ZOOM = 18  # from zoom 19 the rounding uses the last bit of blue
BLOCK = 8 << 20


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# --- source_download ---------------------------------------------------------

def open_url(url, start=0, end=""):
    # An honest name: Zenodo answers 403 to a script that calls itself Mozilla.
    req = urllib.request.Request(url, headers={"User-Agent": "hosted-terrain-pipeline", "Range": f"bytes={start}-{end}"})
    return urllib.request.urlopen(req, timeout=120)


def retry(do, tries=6):
    for i in range(tries):
        try:
            return do()
        except Exception as e:
            if i == tries - 1 or getattr(e, "code", None) in (401, 403, 404):
                raise
            log(f"  {type(e).__name__}: {e}, again")
            time.sleep(5 * 2 ** i)


class RemoteFile(io.RawIOBase):
    """A file on a server that answers Range, for zipfile to seek in."""

    def __init__(self, url):
        self.url, self.at = url, 0
        with retry(lambda: open_url(url, 0, 0)) as r:
            if r.status != 206:
                raise RuntimeError(f"no Range on {url}")
            self.size = int(r.headers["Content-Range"].split("/")[1])

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.at

    def seek(self, offset, whence=0):
        self.at = offset + (0, self.at, self.size)[whence]
        return self.at

    def readinto(self, b):
        n = min(len(b), self.size - self.at)
        if n <= 0:
            return 0

        def part():
            with open_url(self.url, self.at, self.at + n - 1) as r:
                body = r.read()
            if len(body) != n:
                raise RuntimeError("cut")
            return body
        b[:n] = retry(part)
        self.at += n
        return n


def source_download(source, store):
    """file_list.txt, one address a line. `<zip>#<member>` takes one file out
    of a zip without downloading the rest; a .gz is unpacked."""
    for line in (CATALOG / source / "file_list.txt").read_text("utf8").split():
        url, _, member = line.partition("#")
        path = store / (member or url.rsplit("/", 1)[1]).rsplit("/", 1)[-1].removesuffix(".gz")
        if path.exists():
            continue
        log("download", path.name)
        part = path.with_name(path.name + ".part")

        def get():
            if member:
                with zipfile.ZipFile(io.BufferedReader(RemoteFile(url), BLOCK)) as z, z.open(member) as f, open(part, "wb") as out:
                    shutil.copyfileobj(f, out, BLOCK)
            else:
                with open_url(url) as r, open(part, "wb") as out:
                    shutil.copyfileobj(gzip.GzipFile(fileobj=r) if url.endswith(".gz") else r, out, BLOCK)
        retry(get)
        part.replace(path)
        log(f"  {path.stat().st_size / 1e6:.0f} MB")


# --- ours: point clouds to a ground grid ---------------------------------------

def source_rasterize(source, store):
    """pointcloud.json: for each .laz the windows to keep, in its own
    coordinates, and the PDAL stages that find the ground and grid it."""
    recipe = CATALOG / source / "pointcloud.json"
    if not recipe.exists():
        return
    recipe = json.loads(recipe.read_text("utf8"))
    for name, windows in recipe["windows"].items():
        for i, (left, bottom, right, top) in enumerate(windows):
            out = store / f"{Path(name).stem}-{i}.tif"
            if out.exists():
                continue
            log("ground grid", out.name)
            crop, grid = store / "crop.las", store / "grid.tif"
            m = 60  # points around the window, so that its edge is gridded like its middle
            pdal([str(store / name), {"type": "filters.crop", "bounds": f"([{left - m},{right + m}],[{bottom - m},{top + m}])"},
                  {"type": "writers.las", "filename": str(crop), "forward": "all"}], store, "--stream")
            pdal([str(crop), *recipe["stages"], {"type": "writers.raster", "filename": str(grid), "data_type": "float32", "nodata": -9999}], store)
            with rasterio.open(grid) as src:
                win = src.window(left, bottom, right, top).round_offsets().round_lengths().intersection(rasterio.windows.Window(0, 0, src.width, src.height))
                d = src.read(1, window=win)
                with rasterio.open(out, "w", driver="GTiff", width=d.shape[1], height=d.shape[0], count=1, dtype="float32", crs=src.crs,
                                   transform=src.window_transform(win), nodata=-9999, compress="deflate", predictor=3) as dst:
                    dst.write(d, 1)
            crop.unlink()
            grid.unlink()


def pdal(stages, store, *flags):
    path = store / "pdal.json"
    path.write_text(json.dumps(stages), "utf8")
    subprocess.run(["pdal", "pipeline", *flags, str(path)], check=True)
    path.unlink()


# --- source_bounds, aggregation_covering ----------------------------------------

def source_bounds(store):
    """bounds.csv, their columns, in EPSG:3857."""
    rows = []
    for path in sorted(store.glob("*.tif")):
        with rasterio.open(path) as src:
            if src.crs is None:
                raise ValueError(f"crs not defined on {path}")
            rows.append((path.name, *transform_bounds(src.crs, "EPSG:3857", *src.bounds), src.width, src.height))
    with open(store / "bounds.csv", "w", newline="") as f:
        csv.writer(f).writerows([("filename", "left", "bottom", "right", "top", "width", "height"), *rows])
    return rows


def get_smallest_overzoom(rows):
    """Their zoom rule: the first zoom whose 512 px pixels are smaller than the finest file's."""
    cell = min(min((r - l) / w, (t - b) / h) for _, l, b, r, t, w, h in rows)
    z = 0
    while 2 * X_MAX_3857 / TILE / 2 ** z >= cell:
        z += 1
    if not MIN_ZOOM < z <= LAST_ZOOM:
        raise ValueError(f"zoom {z} for cells of {cell:.2f} m: outside {MIN_ZOOM + 1} to {LAST_ZOOM}")
    return z


# --- aggregation_reproject ------------------------------------------------------

def origin(z, x, y):
    s = 2 * X_MAX_3857 / 2 ** z
    return x * s - X_MAX_3857, X_MAX_3857 - y * s, s


def npy(store, t):
    return store / "{}-{}-{}.npy".format(*t)


def aggregation(rows, z, sources, store):
    """Each file to the Web Mercator grid of the deepest zoom, cubic spline as
    theirs. Where two files overlap the first one is kept. Returns the tiles
    that hold data."""
    tiles = set()
    for name, left, bottom, right, top, _, _ in rows:
        s = 2 * X_MAX_3857 / 2 ** z
        x0, x1 = (int((v + X_MAX_3857) // s) for v in (left, right))
        y0, y1 = (int((X_MAX_3857 - v) // s) for v in (top, bottom))
        ox, oy, _ = origin(z, x0, y0)
        with rasterio.open(sources / name) as src, WarpedVRT(
                src, crs="EPSG:3857", resampling=Resampling.cubic_spline, transform=from_origin(ox, oy, s / TILE, s / TILE),
                width=(x1 - x0 + 1) * TILE, height=(y1 - y0 + 1) * TILE, src_nodata=src.nodata, nodata=-9999, dtype="float32") as vrt:
            for y in range(y0, y1 + 1):
                for x in range(x0, x1 + 1):
                    d = vrt.read(1, window=rasterio.windows.Window((x - x0) * TILE, (y - y0) * TILE, TILE, TILE))
                    d[~np.isfinite(d) | (d < -9000)] = np.nan
                    if np.isnan(d).all():
                        continue
                    t = (z, x, y)
                    if t in tiles:
                        before = np.load(npy(store, t))
                        d = np.where(np.isnan(before), d, before)
                    np.save(npy(store, t), d)
                    tiles.add(t)
    return tiles


# --- downsampling -----------------------------------------------------------------

def downsampling(tiles, store):
    """The zoom above: each pixel the mean of those of its four children that have data."""
    up = {(z - 1, x >> 1, y >> 1) for z, x, y in tiles}
    for z, x, y in up:
        whole = np.full((2 * TILE, 2 * TILE), np.nan, "float32")
        for j in (0, 1):
            for i in (0, 1):
                child = (z + 1, 2 * x + i, 2 * y + j)
                if child in tiles:
                    whole[j * TILE:(j + 1) * TILE, i * TILE:(i + 1) * TILE] = np.load(npy(store, child))
        four = np.stack([whole[0::2, 0::2], whole[0::2, 1::2], whole[1::2, 0::2], whole[1::2, 1::2]])
        ok = np.isfinite(four)
        n = ok.sum(0)
        np.save(npy(store, (z, x, y)), np.where(n > 0, np.where(ok, four, 0).sum(0) / np.maximum(n, 1), np.nan).astype("float32"))
    return up


# --- ours: heights outside the data ---------------------------------------------------

def filled_path(store, t):
    return store / "{}-{}-{}.filled.npy".format(*t)


def fill_nodata(t, store):
    """Outside the data, the heights of the zoom above, interpolated: the
    land goes on smoothly and flattens with distance. Run from the top down."""
    z, x, y = t
    d = np.load(npy(store, t))
    hole = np.isnan(d)
    if hole.any():
        if z == MIN_ZOOM:
            d[hole] = d[~hole].mean()
        else:
            px, py = x >> 1, y >> 1
            big = np.full((TILE + 2, TILE + 2), np.nan, "float32")
            for j in (-1, 0, 1):
                for i in (-1, 0, 1):
                    p = filled_path(store, (z - 1, px + i, py + j))
                    if not p.exists():
                        continue
                    a = np.load(p, mmap_mode="r")
                    here = lambda k: slice(1, TILE + 1) if k == 0 else slice(0, 1) if k < 0 else slice(TILE + 1, TILE + 2)
                    there = lambda k: slice(None) if k == 0 else slice(TILE - 1, TILE) if k < 0 else slice(0, 1)
                    big[here(j), here(i)] = a[there(j), there(i)]
            edge = np.pad(big[1:-1, 1:-1], 1, mode="edge")
            big = np.where(np.isnan(big), edge, big)

            def weights(half):
                p = (half * TILE + np.arange(TILE) + .5) / 2 + .5
                k = np.floor(p).astype(int)
                return k, (p - k).astype("float32")
            (r, fr), (c, fc) = weights(y & 1), weights(x & 1)
            fr = fr[:, None]
            a = big[r][:, c] * (1 - fc) + big[r][:, c + 1] * fc
            b = big[r + 1][:, c] * (1 - fc) + big[r + 1][:, c + 1] * fc
            d = np.where(hole, a * (1 - fr) + b * fr, d)
    np.save(filled_path(store, t), d.astype("float32"))


# --- aggregation_tile, bundle ------------------------------------------------------------

def get_rounded_elevation_data(data, z):
    """Theirs: 1 m steps at low zooms, half as much at each zoom, 1/256 m at zoom 19."""
    factor = min(1, 2 ** (19 - z) / 256)
    return np.round(data / factor) * factor


def encode(d, hole, z):
    v = np.round((get_rounded_elevation_data(d.astype("float64"), z) + 32768) * 256).astype("int64")
    v |= hole  # the mark: nothing measured here
    buf = io.BytesIO()
    Image.fromarray(np.stack([v >> 16, (v >> 8) & 255, v & 255], -1).astype("uint8"), "RGB").save(buf, "WEBP", lossless=True, quality=100, method=6)
    return buf.getvalue()


def decode(body):
    a = np.asarray(Image.open(io.BytesIO(body)).convert("RGB")).astype("int64")
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768, (a[..., 2] & 1).astype(bool)


def bundle(tiles, rows, maxzoom, store, path, metadata):
    west, south, east, north = transform_bounds("EPSG:3857", "EPSG:4326", min(r[1] for r in rows), min(r[2] for r in rows), max(r[3] for r in rows), max(r[4] for r in rows))
    _, l, b, r, t, _, _ = max(rows, key=lambda r: r[5] * r[6])  # the largest file: its middle is the archive's
    lng, _, _, lat = transform_bounds("EPSG:3857", "EPSG:4326", (l + r) / 2, (b + t) / 2, (l + r) / 2, (b + t) / 2)
    sizes = {}
    tiles = sorted(tiles, key=lambda t: zxy_to_tileid(*t))
    with write_pmtiles(str(path)) as writer, ThreadPoolExecutor(os.cpu_count()) as pool:
        for t, body in zip(tiles, pool.map(lambda t: encode(np.load(filled_path(store, t)), np.isnan(np.load(npy(store, t))), t[0]), tiles)):
            sizes.setdefault(t[0], []).append(len(body))
            writer.write_tile(zxy_to_tileid(*t), body)
        writer.finalize({
            "tile_type": TileType.WEBP, "tile_compression": Compression.NONE, "min_zoom": MIN_ZOOM, "max_zoom": maxzoom,
            "min_lon_e7": int(west * 1e7), "min_lat_e7": int(south * 1e7), "max_lon_e7": int(east * 1e7), "max_lat_e7": int(north * 1e7),
            "center_zoom": 12, "center_lon_e7": int(lng * 1e7), "center_lat_e7": int(lat * 1e7),
        }, {"name": metadata["name"], "attribution": f"{metadata['producer']}, {metadata['license']}", "encoding": "terrarium",
            "description": "Heights in metres (Terrarium, 512 px). An odd blue value marks a pixel outside the data."})
    for z, s in sorted(sizes.items()):
        log(f"  zoom {z}: {len(s)} tiles, {sum(s) / 1e6:.2f} MB")


def check(path, tiles, maxzoom, store):
    """Reads the archive back: every tile, heights within the rounding, the mark where there is no data."""
    worst, km2 = 0, 0
    with open(path, "rb") as f:
        n = 0
        for t, body in all_tiles(Reader(MmapSource(f)).get_bytes):
            n += 1
            got, hole = decode(body)
            want = np.load(npy(store, t))
            if t not in tiles or not np.array_equal(hole, np.isnan(want)):
                raise RuntimeError(f"tile {t}: the mark is wrong")
            factor = min(1, 2 ** (19 - t[0]) / 256)
            error = np.abs(got - want)[~hole].max(initial=0)
            if error > factor / 2 + 1e-3:
                raise RuntimeError(f"tile {t}: {error} m off")
            if t[0] == maxzoom:
                worst = max(worst, error)
                _, top, s = origin(*t)
                lat = 2 * math.atan(math.exp((top - s / 2) / 6378137)) - math.pi / 2
                km2 += (~hole).sum() * (s / TILE * math.cos(lat) / 1000) ** 2
    if n != len(tiles):
        raise RuntimeError(f"{n} tiles in the archive, {len(tiles)} made")
    return worst, km2


def main():
    p = argparse.ArgumentParser()
    p.add_argument("source", choices=sorted(d.name for d in CATALOG.iterdir() if d.is_dir()))
    p.add_argument("--work", type=Path, default=ROOT / ".cache/hosted-terrain")
    args = p.parse_args()
    work = args.work / args.source
    sources, store, out = work / "source-store", work / "aggregation-store", work / "bundle-store"
    shutil.rmtree(store, ignore_errors=True)
    for d in (sources, store, out):
        d.mkdir(parents=True, exist_ok=True)
    metadata = json.loads((CATALOG / args.source / "metadata.json").read_text("utf8"))

    source_download(args.source, sources)
    source_rasterize(args.source, sources)
    rows = source_bounds(sources)
    maxzoom = get_smallest_overzoom(rows)
    log(f"{len(rows)} files, zoom {MIN_ZOOM} to {maxzoom}")
    level = aggregation(rows, maxzoom, sources, store)
    tiles = set(level)
    log(f"{len(level)} tiles at zoom {maxzoom}")
    for _ in range(maxzoom - MIN_ZOOM):
        level = downsampling(level, store)
        tiles |= level
    for t in sorted(tiles):
        fill_nodata(t, store)
    path = out / f"{args.source}.pmtiles"
    bundle(tiles, rows, maxzoom, store, path, metadata)
    worst, km2 = check(path, tiles, maxzoom, store)
    log(f"{path.name}: {len(tiles)} tiles, {path.stat().st_size / 1e6:.1f} MB, {km2:.2f} km2 of data, at most {worst * 1000:.0f} mm off the grid")
    for name, *box, _, _ in rows:
        log(f"  {name}: [{', '.join(f'{v:.4f}' for v in transform_bounds('EPSG:3857', 'EPSG:4326', *box))}]")
    shutil.rmtree(store)


if __name__ == "__main__":
    main()
