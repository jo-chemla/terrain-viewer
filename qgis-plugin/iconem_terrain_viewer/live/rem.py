"""River REM (relative elevation model, the app's appMode=rem) under the
Python backend: the terrain minus a trend surface that follows the river's
water level, so the tile reads as metres above the river.

The app's steps (lib/overpass-rivers.ts, lib/river-rem.ts,
lib/river-rem-pipeline.ts, lib/river-rem-protocol.ts) ported to numpy, with
the tile service's regions (tile-server/rem.mjs):

- a tile belongs to a region, its ancestor at zoom 10 (the tile itself at
  zoom 8 and 9; nothing below 8), and a region to a river cell, its ancestor
  at zoom 8;
- the waterways of the river cell grown by a quarter on each side, asked of
  QLever's OpenStreetMap endpoint, then the Overpass mirrors (the same
  queries as the app), kept for the session per box; the river picked once
  per cell, for every region and thread: the main river (the app's score),
  the longest, every river found (all), one by name (named, an unnamed way
  carrying a named river on taking its name, as the app's fillNameGaps), or
  a drawn line (the app's remLine, Google encoded polylines);
- the cell's river clipped to the region grown by a quarter (grown further,
  to the river's nearest point, when the river does not cross it);
- heights read along them from the same elevation source (several readings
  per height, a low quantile kept), the profile cleaned (never rising
  downstream), the staircase of rounded heights read as ramps and smoothed;
- the trend on a grid over the grown box: the level at the nearest place of
  the centerline (a Euclidean distance transform: scipy's when QGIS has it,
  a jump flood in numpy otherwise, refined on the segments), the creases
  blended in proportion to the distance; or inverse-distance weighting, or a
  scan, as the app's other methods;
- the tile: its heights (a rounded DEM's staircase smoothed within half a
  step, as the protocol does) minus the trend read bilinearly.

A region's trend is built once (in the fetch phase, outside the compute
slots) and kept, at most CACHE_REGIONS of them."""
import json
import math
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict

import numpy as np

REGION_ZOOM = 10
MIN_ZOOM = 8
PAD = 0.25
RIVER_ZOOM = 8
MAX_AREA_DEG2 = {"river": 7.0, "all": 4.0}  # lib/overpass-rivers.ts, equal-area square degrees
GRID_DEFAULT = 1024
GRID_MAX = 2048
GRID_SCAN = 256  # IDW and the scan: cells x samples, as the app
INTERP_PTS = 1000
MAX_PTS = 4000
MAX_SAMPLE_TILES = 96
MAX_SAMPLE_ZOOM = 15
MAX_READINGS = 8
RAMP_REACH_M = 5000.0
SMOOTH_RADIUS_M = 300.0
BANK_SHARE = 0.2
BANK_SEARCH_PX = 96
MIN_DISTANCE_M = 1.0
DEQUANTIZE_RADII = (24, 16, 8)
DEQUANTIZE_HALO = 48
CACHE_REGIONS = 16

EARTH_R = 6378137.0
MERCATOR_HALF = math.pi * EARTH_R
DEG = math.pi / 180

QLEVER_OSM_ENDPOINT = "https://qlever.dev/api/osm-planet"
OVERPASS_ENDPOINTS = (
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)
USER_AGENT = "terrain-viewer-qgis-live/0.12"
TIMEOUT_S = 40


class RemBusy(RuntimeError):
    """The OpenStreetMap query servers refused or did not answer."""


# -- coordinates -------------------------------------------------------------------
def merc_x(lng):
    return np.asarray(lng, np.float64) * DEG * EARTH_R


def merc_y(lat):
    lat = np.clip(np.asarray(lat, np.float64), -85.0511, 85.0511)
    return np.log(np.tan(np.pi / 4 + lat * DEG / 2)) * EARTH_R


def lng_of(x, z):
    return x / 2 ** z * 360 - 180


def lat_of(y, z):
    return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / 2 ** z))))


def haversine_m(a, b):
    dlat, dlng = (b[1] - a[1]) * DEG, (b[0] - a[0]) * DEG
    h = math.sin(dlat / 2) ** 2 + math.cos(a[1] * DEG) * math.cos(b[1] * DEG) * math.sin(dlng / 2) ** 2
    return 2 * 6371008.8 * math.asin(min(1.0, math.sqrt(h)))


def line_length_m(line):
    return sum(haversine_m(line[i - 1], line[i]) for i in range(1, len(line)))


# -- regions -------------------------------------------------------------------------
def region_of(z, x, y):
    """The region of a tile, (z, x, y), or None below MIN_ZOOM."""
    if z < MIN_ZOOM:
        return None
    if z <= REGION_ZOOM:
        return (z, x, y)
    up = z - REGION_ZOOM
    return (REGION_ZOOM, x >> up, y >> up)


def tile_box(tile, pad):
    """A tile's box, (west, south, east, north) degrees, grown by `pad` of its
    size on each side."""
    z, x, y = tile
    w, e, n, s = lng_of(x, z), lng_of(x + 1, z), lat_of(y, z), lat_of(y + 1, z)
    dx, dy = (e - w) * pad, (n - s) * pad
    return (w - dx, max(-85.0, s - dy), e + dx, min(85.0, n + dy))


def search_box(region):
    """The region grown by PAD on each side: the box of its trend grid when
    the river crosses it."""
    return tile_box(region, PAD)


def river_cell(region):
    """The river cell of a region, its ancestor at RIVER_ZOOM: the rivers are
    picked once per cell."""
    z, x, y = region
    up = z - RIVER_ZOOM
    return (RIVER_ZOOM, x >> up, y >> up)


def box_fits_query(bbox, kinds):
    """lib/overpass-rivers.ts boxFitsQuery: the box's equal-area square
    degrees within the servers' largest."""
    w, s, e, n = bbox
    area = max(0.0, e - w) * max(0.0, n - s) * max(0.05, math.cos((s + n) / 2 * DEG))
    return area <= MAX_AREA_DEG2["all" if kinds == "all" else "river"]


def cell_box(cell, kinds):
    """The box a cell's waterways are asked for: grown by PAD, less where
    that passes the servers' largest box (tile-server/rem.mjs remCellBox)."""
    for pad in (PAD, 0.1):
        box = tile_box(cell, pad)
        if box_fits_query(box, kinds):
            return box
    return tile_box(cell, 0)


# -- the waterways ---------------------------------------------------------------------
def overpass_query(bbox, kinds):
    w, s, e, n = bbox
    f = '["waterway"~"^(river|stream|canal)$"]' if kinds == "all" else '["waterway"="river"]'
    box = f"{s:.5f},{w:.5f},{n:.5f},{e:.5f}"
    return f"[out:json][timeout:25];way{f}({box});out tags geom({box});"


def qlever_query(bbox, kinds):
    w, s, e, n = (f"{v:.5f}" for v in bbox)
    values = '"river" "stream" "canal"' if kinds == "all" else '"river"'
    return "\n".join([
        "PREFIX osmkey: <https://www.openstreetmap.org/wiki/Key:>",
        "PREFIX osm: <https://www.openstreetmap.org/>",
        "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>",
        "PREFIX osm2rdf: <https://osm2rdf.cs.uni-freiburg.de/rdf#>",
        "PREFIX geo: <http://www.opengis.net/ont/geosparql#>",
        "PREFIX geof: <http://www.opengis.net/def/function/geosparql/>",
        "SELECT ?way ?kind ?name ?facts ?wkt WHERE {",
        f"  VALUES ?kind {{ {values} }}",
        "  ?way osmkey:waterway ?kind .",
        "  ?way rdf:type osm:way .",
        "  ?way geo:hasGeometry/geo:asWKT ?wkt .",
        "  OPTIONAL { ?way osmkey:name ?name }",
        "  OPTIONAL { ?way osm2rdf:facts ?facts }",
        f'  FILTER(geof:sfIntersects(?wkt, "POLYGON(({w} {s},{e} {s},{e} {n},{w} {n},{w} {s}))"^^geo:wktLiteral))',
        "}",
    ])


def parse_wkt_lines(wkt):
    text = (wkt or "").strip().upper()
    if not text.startswith(("LINESTRING", "MULTILINESTRING")):
        return []
    import re
    lines = []
    for part in re.findall(r"\([^()]+\)", wkt):
        line = []
        for pair in part[1:-1].split(","):
            p = pair.split()
            try:
                lng, lat = float(p[0]), float(p[1])
            except (IndexError, ValueError):
                continue
            line.append((lng, lat))
        if len(line) >= 2:
            lines.append(line)
    return lines


def parse_qlever(js):
    """[{id, name, kind, coords, tags}] of a QLever answer."""
    out = []
    for row in (js or {}).get("results", {}).get("bindings", []) or []:
        try:
            wid = int(str((row.get("way") or {}).get("value", "")).split("/")[-1])
        except ValueError:
            wid = 0
        name = (row.get("name") or {}).get("value", "")
        kind = (row.get("kind") or {}).get("value", "river")
        try:
            tags = max(1, int(float((row.get("facts") or {}).get("value", 1))))
        except ValueError:
            tags = 1
        for coords in parse_wkt_lines((row.get("wkt") or {}).get("value", "")):
            out.append({"id": wid, "name": name, "kind": kind, "coords": coords, "tags": tags})
    return out


def parse_overpass(js):
    out = []
    for el in (js or {}).get("elements", []) or []:
        if el.get("type") != "way" or not isinstance(el.get("geometry"), list):
            continue
        tags = el.get("tags") or {}
        piece = []
        for p in el["geometry"] + [None]:
            if p is None:
                if len(piece) >= 2:
                    out.append({"id": el.get("id", 0), "name": tags.get("name", ""), "kind": tags.get("waterway", "river"),
                                "coords": piece, "tags": max(1, len(tags))})
                piece = []
            else:
                piece.append((float(p["lon"]), float(p["lat"])))
    return out


def _post(url, body, accept=None):
    headers = {"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": USER_AGENT}
    if accept:
        headers["Accept"] = accept
    req = urllib.request.Request(url, data=body.encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
        return json.loads(r.read().decode("utf-8"))


def ask_servers(bbox, kinds, post=None):
    """The waterways of a box: QLever, then each Overpass mirror while the
    one before refuses or fails. RemBusy when none answers."""
    post = post or _post
    servers = [(QLEVER_OSM_ENDPOINT, "query=" + urllib.parse.quote(qlever_query(bbox, kinds)),
                "application/sparql-results+json", parse_qlever)]
    data = "data=" + urllib.parse.quote(overpass_query(bbox, kinds))
    servers += [(u, data, None, parse_overpass) for u in OVERPASS_ENDPOINTS]
    last = None
    for url, body, accept, parse in servers:
        try:
            js = post(url, body, accept)
        except (urllib.error.URLError, OSError, ValueError) as e:  # HTTPError is a URLError
            last = e
            continue
        if isinstance(js, dict) and (isinstance(js.get("exception"), str)
                                     or "timed out" in str(js.get("remark", "")) or "out of memory" in str(js.get("remark", ""))):
            last = RuntimeError(js.get("exception") or js.get("remark"))
            continue
        return parse(js)
    raise RemBusy(f"the OpenStreetMap query servers (QLever, Overpass) are busy or did not answer ({last})")


class _Once:
    """A cache with in-flight de-duplication (threads asking for the same
    key wait for the first), failures not kept, `size` entries at most."""

    def __init__(self, size):
        self.size, self.lock, self.items, self.inflight = size, threading.Lock(), OrderedDict(), {}

    def get(self, key, make):
        with self.lock:
            if key in self.items:
                self.items.move_to_end(key)
                return self.items[key]
            ev = self.inflight.get(key)
            owner = ev is None
            if owner:
                ev = self.inflight[key] = [threading.Event(), None, None]
        if not owner:
            ev[0].wait()
            if ev[2] is not None:
                raise ev[2]
            return ev[1]
        try:
            ev[1] = make()
        except Exception as e:  # noqa: BLE001 - handed to the waiters
            ev[2] = e
            raise
        finally:
            with self.lock:
                self.inflight.pop(key, None)
                if ev[2] is None:
                    self.items[key] = ev[1]
                    while len(self.items) > self.size:
                        self.items.popitem(last=False)
            ev[0].set()
        return ev[1]

    def clear(self):
        with self.lock:
            self.items.clear()


WATERWAYS = _Once(64)
CELLS = _Once(64)
TRENDS = _Once(CACHE_REGIONS)
STATS = {"builds": 0, "waterway_queries": 0, "build_ms": 0.0}


def fetch_waterways(bbox, kinds, post=None):
    key = (kinds,) + tuple(round(v, 3) for v in bbox)

    def make():
        STATS["waterway_queries"] += 1
        return ask_servers(bbox, kinds, post)
    return WATERWAYS.get(key, make)


def _node(c):
    return f"{c[0]:.7f},{c[1]:.7f}"


def join_ways(ways):
    """lib/river-rem.ts joinWays: ways sharing an end node joined, heads first."""
    usable = [w for w in ways if len(w) >= 2]
    by_start, ends = {}, set()
    for i, w in enumerate(usable):
        by_start.setdefault(_node(w[0]), []).append(i)
        ends.add(_node(w[-1]))
    used = [False] * len(usable)
    lines = []

    def follow(first):
        line = list(usable[first])
        used[first] = True
        while True:
            nxt = next((i for i in by_start.get(_node(line[-1]), []) if not used[i]), None)
            if nxt is None:
                break
            used[nxt] = True
            line.extend(usable[nxt][1:])
        lines.append(line)
    for i, w in enumerate(usable):
        if not used[i] and _node(w[0]) not in ends:
            follow(i)
    for i in range(len(usable)):
        if not used[i]:
            follow(i)
    return lines


def clip_line(line, bbox):
    """lib/river-rem.ts clipLineToBbox (Liang-Barsky per segment)."""
    w, s, e, n = bbox
    out, cur = [], None
    for i in range(1, len(line)):
        a, b = line[i - 1], line[i]
        dx, dy = b[0] - a[0], b[1] - a[1]
        t0, t1, inside = 0.0, 1.0, True
        for p, q in ((-dx, a[0] - w), (dx, e - a[0]), (-dy, a[1] - s), (dy, n - a[1])):
            if p == 0:
                if q < 0:
                    inside = False
                    break
                continue
            r = q / p
            if p < 0:
                if r > t1:
                    inside = False
                    break
                t0 = max(t0, r)
            else:
                if r < t0:
                    inside = False
                    break
                t1 = min(t1, r)
        if not inside:
            cur = None
            continue
        p0 = a if t0 == 0 else (a[0] + dx * t0, a[1] + dy * t0)
        p1 = b if t1 == 1 else (a[0] + dx * t1, a[1] + dy * t1)
        if cur is None or t0 > 0:
            cur = [p0]
            out.append(cur)
        cur.append(p1)
        if t1 < 1:
            cur = None
    return [l for l in out if len(l) >= 2 and line_length_m(l) > 0]


def fill_name_gaps(ways):
    """lib/river-rem.ts fillNameGaps: an unnamed river way that carries a
    named river on takes its name. Where a river of a name starts (alone at
    that node) and exactly one unnamed river way ends there (alone), that way
    is the same river, and so on upstream; likewise downstream from where it
    ends. A tributary or a distributary meets another way there and is not
    taken. At most 50 ways each way. A new list when a name was given."""
    starting, ending = {}, {}
    for i, w in enumerate(ways):
        if len(w["coords"]) >= 2:
            starting.setdefault(_node(w["coords"][0]), []).append(i)
            ending.setdefault(_node(w["coords"][-1]), []).append(i)
    given = {}

    def free(i):
        return not ways[i]["name"] and ways[i].get("kind", "river") == "river" and i not in given
    for w in ways:
        if not w["name"] or len(w["coords"]) < 2:
            continue
        node, steps = _node(w["coords"][0]), 0
        while steps < 50:
            steps += 1
            ins, outs = ending.get(node, []), starting.get(node, [])
            if len(outs) != 1 or len(ins) != 1 or not free(ins[0]):
                break
            given[ins[0]] = w["name"]
            node = _node(ways[ins[0]]["coords"][0])
        node, steps = _node(w["coords"][-1]), 0
        while steps < 50:
            steps += 1
            ins, outs = ending.get(node, []), starting.get(node, [])
            if len(ins) != 1 or len(outs) != 1 or not free(outs[0]):
                break
            given[outs[0]] = w["name"]
            node = _node(ways[outs[0]]["coords"][-1])
    if not given:
        return ways
    return [dict(w, name=given[i]) if i in given else w for i, w in enumerate(ways)]


def merge_waterways(ways, clip=None):
    """lib/river-rem.ts mergeWaterways: [{name, kind, lines, length_m, tags}],
    longest first; a gap of unnamed ways inside a named river is that river."""
    groups = OrderedDict()
    for w in fill_name_gaps(ways):
        groups.setdefault(f"n:{w['name']}" if w["name"] else f"u:{w['id']}", []).append(w)
    rivers = []
    for g in groups.values():
        lines = join_ways([w["coords"] for w in g])
        if clip:
            lines = [p for l in lines for p in clip_line(l, clip)]
        length = sum(line_length_m(l) for l in lines)
        if length <= 0:
            continue
        kind = "river" if any(w.get("kind", "river") == "river" for w in g) else g[0].get("kind", "river")
        tags = max([1] + [int(w.get("tags", 1) or 1) for w in g])
        rivers.append({"name": g[0]["name"], "kind": kind, "lines": lines, "length_m": length, "tags": tags})
    return sorted(rivers, key=lambda r: -r["length_m"])


def river_score(river):
    """lib/river-rem.ts riverScore: length in view times the tags of its
    best-described way (mappers describe a large river far more)."""
    return river["length_m"] * max(1, river.get("tags", 1))


def choose_river_lines(rivers, choice, name=""):
    """lib/river-rem.ts chooseRiverLines: every waterway (all), the named one,
    the longest, or the main (highest score); named rivers preferred."""
    if not rivers:
        return []
    if choice == "all":
        return [l for r in rivers for l in r["lines"]]
    named = [r for r in rivers if r["name"]]
    if choice == "named":
        r = next((r for r in named if r["name"] == name), None)
        return r["lines"] if r else []
    pool = named or rivers
    if choice == "longest":
        return pool[0]["lines"]
    best = pool[0]
    for r in pool[1:]:
        if river_score(r) > river_score(best):
            best = r
    return best["lines"]


def decode_lines(text):
    """lib/river-rem.ts decodeLines: Google encoded polylines joined by ';'."""
    lines = []
    for part in (text or "").split(";"):
        idx, lat, lng, line = 0, 0, 0, []

        def take():
            nonlocal idx
            result, shift = 0, 0
            while True:
                if idx >= len(part):
                    return None
                byte = ord(part[idx]) - 63
                idx += 1
                if byte < 0 or byte > 63:
                    return None
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            return ~(result >> 1) if result & 1 else result >> 1
        while idx < len(part):
            d_lat = take()
            if d_lat is None:
                break
            d_lng = take()
            if d_lng is None:
                break
            lat += d_lat
            lng += d_lng
            line.append((lng / 1e5, lat / 1e5))
        if len(line) >= 2:
            lines.append(line)
    return lines


# -- sampling ----------------------------------------------------------------------------
def resolve_spacing_m(total_m, spacing_m):
    auto = total_m / (INTERP_PTS - 1)
    wanted = spacing_m if spacing_m > 0 else auto
    return max(wanted, total_m / (MAX_PTS - 1), 0.5)


def resample_line(line, spacing):
    if len(line) < 2:
        return list(line)
    out, carried = [line[0]], 0.0
    for i in range(1, len(line)):
        a, b = line[i - 1], line[i]
        seg = haversine_m(a, b)
        if seg <= 0:
            continue
        at = spacing - carried
        while at <= seg:
            t = at / seg
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            at += spacing
        carried = seg - (at - spacing)
    last = line[-1]
    if haversine_m(out[-1], last) > spacing * 0.25:
        out.append(last)
    elif len(out) > 1:
        out[-1] = last
    else:
        out.append(last)
    return out


def sub_sample(line, k):
    k = max(1, int(k))
    if k == 1:
        return list(line)
    out = []
    for i, here in enumerate(line):
        for j in range(k):
            t = (j + 0.5) / k - 0.5
            other = line[i - 1] if t < 0 and i > 0 else line[i + 1] if t >= 0 and i + 1 < len(line) else None
            share = abs(t)
            out.append((here[0] + (other[0] - here[0]) * share, here[1] + (other[1] - here[1]) * share) if other else here)
    return out


def _tile_xy(lng, lat, z):
    n = 2 ** z
    r = math.radians(max(-85.0511, min(85.0511, lat)))
    return (lng + 180) / 360 * n, (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n


def pick_sample_zoom(points, size, maxzoom, minzoom=0):
    """lib/river-rem-sample.ts pickSampleZoom, on the source's own pyramid."""
    z = max(minzoom, min(maxzoom, MAX_SAMPLE_ZOOM))
    while z > minzoom:
        seen = set()
        for lng, lat in points:
            fx, fy = _tile_xy(lng, lat, z)
            seen.add((int(fx), int(fy)))
        if len(seen) <= MAX_SAMPLE_TILES:
            break
        z -= 1
    return z


def _bilinear(tile, fx, fy):
    h, w = tile.shape
    px = min(w - 1, max(0.0, fx * w - 0.5))
    py = min(h - 1, max(0.0, fy * h - 0.5))
    x0, y0 = int(px), int(py)
    x1, y1 = min(w - 1, x0 + 1), min(h - 1, y0 + 1)
    tx, ty = px - x0, py - y0
    v = (tile[y0, x0] * (1 - tx) + tile[y0, x1] * tx) * (1 - ty) + (tile[y1, x0] * (1 - tx) + tile[y1, x1] * tx) * ty
    return float(v)


def nearest_ground(tile, fx, fy, max_radius=BANK_SEARCH_PX):
    """lib/river-rem-sample.ts nearestGround: the median of the valid pixels
    of the first square ring around a point that has some, and the two
    rings after it; NaN when none is near."""
    h, w = tile.shape
    cx, cy = min(w - 1, max(0, int(fx * w))), min(h - 1, max(0, int(fy * h)))
    x0, x1, y0, y1 = max(0, cx - max_radius), min(w, cx + max_radius + 1), max(0, cy - max_radius), min(h, cy + max_radius + 1)
    win = tile[y0:y1, x0:x1]
    ok = np.isfinite(win)
    if not ok.any():
        return math.nan
    yy, xx = np.mgrid[y0:y1, x0:x1]
    ring = np.maximum(np.abs(xx - cx), np.abs(yy - cy))
    ring = np.where(ok & (ring > 0), ring, 10 ** 6)
    first = ring.min()
    if first >= 10 ** 6:
        return math.nan
    found = np.sort(win[(ring >= first) & (ring <= first + 2)])
    return float(found[len(found) >> 1])


def sample_heights(dem, points, zoom_native, k):
    """Heights at the points through the backend's Dem (256 px tiles: the
    source's zoom plus k), NaN where the source has none; and how many were
    read from a bank."""
    z = zoom_native + k
    where = [_tile_xy(lng, lat, z) for lng, lat in points]
    need = sorted({(int(fx), int(fy)) for fx, fy in where})

    def load(t):
        try:
            return np.asarray(dem.tile(z, t[0], t[1]), np.float32)
        except Exception:  # noqa: BLE001 - a tile the source cannot give
            return None
    # The tiles under the line fetched at once (the source's own pool), not
    # one after the other.
    pool = getattr(dem, "pool", None)
    tiles = dict(zip(need, pool.map(load, need) if pool is not None else map(load, need)))
    out = np.full(len(points), np.nan)
    banks = 0
    for i, (fx, fy) in enumerate(where):
        tx, ty = int(fx), int(fy)
        t = tiles[(tx, ty)]
        if t is None:
            continue
        v = _bilinear(t, fx - tx, fy - ty)
        if not math.isfinite(v):
            v = nearest_ground(t, fx - tx, fy - ty)
            if math.isfinite(v):
                banks += 1
        out[i] = v
    return out, banks, len(tiles)


def reduce_stations(values, k, quantile=0.25):
    """lib/river-rem.ts reduceStations: one height per station, the given
    quantile of its k finite readings (linear between two), NaN when none."""
    k = max(1, int(k))
    count = len(values) // k
    v = np.sort(np.asarray(values[: count * k], np.float64).reshape(count, k), axis=1)  # NaN last
    cnt = np.isfinite(v).sum(axis=1)
    pos = quantile * np.maximum(cnt - 1, 0)
    lo = np.floor(pos).astype(np.intp)
    hi = np.minimum(np.maximum(cnt - 1, 0), lo + 1)
    rows = np.arange(count)
    out = v[rows, lo] + (v[rows, hi] - v[rows, lo]) * (pos - lo)
    return np.where(cnt > 0, out, np.nan)


# -- the profile ------------------------------------------------------------------------
def runs_uphill(e):
    f = e[np.isfinite(e)]
    if len(f) < 2:
        return False
    third = max(1, len(f) // 3)
    return f[-third:].sum() > f[:third].sum()


def clean_profile(e, mode):
    out = np.array(e, np.float64)
    if mode == "none":
        return out
    fin = np.isfinite(out)
    if mode == "min":
        if fin.any():
            v = out[fin]
            out[fin] = np.minimum.accumulate(v)
        return out
    # Pool adjacent violators, non-increasing.
    idx = np.flatnonzero(fin)
    mean, weight, start = [], [], []
    for i in idx:
        mean.append(out[i]); weight.append(1.0); start.append(i)
        while len(mean) > 1 and mean[-1] > mean[-2]:
            w = weight[-1] + weight[-2]
            mean[-2] = (mean[-1] * weight[-1] + mean[-2] * weight[-2]) / w
            weight[-2] = w
            mean.pop(); weight.pop(); start.pop()
    for b in range(len(mean)):
        end = start[b + 1] if b + 1 < len(mean) else len(out)
        seg = slice(start[b], end)
        out[seg] = np.where(fin[seg], mean[b], out[seg])
    return out


def median_filter(v, window=7):
    n = len(v)
    out = np.full(n, np.nan)
    half = max(1, window // 2)
    for i in range(n):
        if not math.isfinite(v[i]):
            continue
        w = v[max(0, i - half): i + half + 1]
        w = np.sort(w[np.isfinite(w)])
        out[i] = w[len(w) >> 1]
    return out


def ramp_profile(levels, max_half=math.inf):
    out = np.array(levels, np.float64)
    at = np.flatnonzero(np.isfinite(out))
    m = len(at)
    if m < 3:
        return out
    kp, kv = [], []
    reach = max(0.0, max_half)

    def push(pos, value):
        if kp and pos <= kp[-1]:
            return
        kp.append(pos); kv.append(value)
    a = 0
    vals = out[at]
    while a < m:
        b, v = a, vals[a]
        while b + 1 < m and abs(vals[b + 1] - v) < 1e-4:
            b += 1
        half = (b - a) / 2
        if a == 0:
            push(0, v)
        if half <= reach:
            push(a + half, v)
        else:
            push(a + reach, v)
            push(b - reach, v)
        if b == m - 1:
            push(m - 1, v)
        a = b + 1
    out[at] = np.interp(np.arange(m), kp, kv)
    return out


def smooth_profile(levels, radius):
    out = np.array(levels, np.float64)
    r = int(radius)
    at = np.flatnonzero(np.isfinite(out))
    m = len(at)
    if r < 1 or m < 3:
        return out
    f = out[at]
    for _ in range(2):
        p = np.concatenate([np.full(r, f[0]), f, np.full(r, f[-1])])
        c = np.concatenate([[0.0], np.cumsum(p)])
        f = (c[2 * r + 1:] - c[: -2 * r - 1]) / (2 * r + 1)
    out[at] = f
    return out


def sinuosity(lines):
    ends, length = [], 0.0
    for l in lines:
        if len(l) < 2:
            continue
        ends += [l[0], l[-1]]
        length += line_length_m(l)
    straight = 0.0
    for i in range(len(ends)):
        for j in range(i + 1, len(ends)):
            straight = max(straight, haversine_m(ends[i], ends[j]))
    return max(1.0, length / straight) if straight > 0 else 1.0


def estimate_neighbors(count, sin):
    factor = 1 + 4 * math.tanh(sin - 1)
    k = int(2 * count / 100 * factor)
    return max(1, min(count, min(INTERP_PTS // 10, max(5, k))))


# -- the trend grid ------------------------------------------------------------------------
class Trend:
    """The trend on a regular Web Mercator grid, row 0 north: data (h, w)."""

    def __init__(self, extent, size):
        x0, y0, x1, y1 = extent
        sx, sy = max(1.0, x1 - x0), max(1.0, y1 - y0)
        self.w = size if sx >= sy else max(16, round(size * sx / sy))
        self.h = size if sy >= sx else max(16, round(size * sy / sx))
        self.x0, self.y0, self.x1, self.y1 = x0, y0, x0 + sx, y0 + sy
        self.data = np.zeros((self.h, self.w), np.float32)
        self.dist = None

    def centres(self):
        cx = self.x0 + np.arange(self.w) * ((self.x1 - self.x0) / (self.w - 1))
        cy = self.y1 - np.arange(self.h) * ((self.y1 - self.y0) / (self.h - 1))
        return cx, cy

    def sample(self, mx, my):
        """Bilinear reads at (mx, my) arrays of the same shape; the edge outside."""
        gx = np.clip((mx - self.x0) / (self.x1 - self.x0) * (self.w - 1), 0, self.w - 1)
        gy = np.clip((self.y1 - my) / (self.y1 - self.y0) * (self.h - 1), 0, self.h - 1)
        x0, y0 = np.floor(gx).astype(np.intp), np.floor(gy).astype(np.intp)
        x1, y1 = np.minimum(self.w - 1, x0 + 1), np.minimum(self.h - 1, y0 + 1)
        fx, fy = gx - x0, gy - y0
        d = self.data
        return ((d[y0, x0] * (1 - fx) + d[y0, x1] * fx) * (1 - fy) + (d[y1, x0] * (1 - fx) + d[y1, x1] * fx) * fy)


def burn_centerline(t, px, py, starts):
    seeds = np.full((t.h, t.w), -1, np.int32)
    sx, sy = (t.w - 1) / (t.x1 - t.x0), (t.h - 1) / (t.y1 - t.y0)
    gx, gy = (px - t.x0) * sx, (t.y1 - py) * sy
    n = len(px)
    cols, rows, labs = [], [], []
    for a in range(n):
        b = a + 1
        if b >= n or starts[b]:
            cols.append(np.array([gx[a]])); rows.append(np.array([gy[a]])); labs.append(np.array([a]))
            continue
        steps = int(math.ceil(max(abs(gx[b] - gx[a]), abs(gy[b] - gy[a])))) + 1
        s = np.arange(steps + 1) / steps
        cols.append(gx[a] + (gx[b] - gx[a]) * s); rows.append(gy[a] + (gy[b] - gy[a]) * s); labs.append(np.full(steps + 1, a))
    c, r, l = np.round(np.concatenate(cols)).astype(np.intp), np.round(np.concatenate(rows)).astype(np.intp), np.concatenate(labs)
    ok = (c >= 0) & (c < t.w) & (r >= 0) & (r < t.h)
    seeds[r[ok], c[ok]] = l[ok]
    return seeds


def _labels_scipy(seeds):
    from scipy.ndimage import distance_transform_edt
    if not (seeds >= 0).any():
        return np.full(seeds.shape, -1, np.int32)
    iy, ix = distance_transform_edt(seeds < 0, return_distances=False, return_indices=True)
    return seeds[iy, ix]


def _labels_jfa(seeds):
    """The nearest seed's label by a jump flood (numpy, no scipy): log2
    passes of the eight neighbours at halving steps, then one at 1."""
    h, w = seeds.shape
    has = seeds >= 0
    if not has.any():
        return np.full(seeds.shape, -1, np.int32)
    yy, xx = np.mgrid[0:h, 0:w]
    sy = np.where(has, yy, -1).astype(np.int32)
    sx = np.where(has, xx, -1).astype(np.int32)
    big = np.float64(1e30)

    def d2(ay, ax):
        return np.where(ay >= 0, (ay - yy).astype(np.float64) ** 2 + (ax - xx).astype(np.float64) ** 2, big)
    best = d2(sy, sx)
    k = 1 << int(math.ceil(math.log2(max(h, w))))
    steps = []
    while k >= 1:
        k //= 2
        if k >= 1:
            steps.append(k)
    steps.append(1)
    for k in steps:
        for dy in (-k, 0, k):
            for dx in (-k, 0, k):
                if (dy == 0 and dx == 0) or abs(dy) >= h or abs(dx) >= w:
                    continue
                cy = np.full_like(sy, -1)
                cx = np.full_like(sx, -1)
                ys = slice(max(0, -dy), h - max(0, dy))
                yd = slice(max(0, dy), h - max(0, -dy))
                xs = slice(max(0, -dx), w - max(0, dx))
                xd = slice(max(0, dx), w - max(0, -dx))
                cy[ys, xs] = sy[yd, xd]
                cx[ys, xs] = sx[yd, xd]
                cand = d2(cy, cx)
                better = cand < best
                sy = np.where(better, cy, sy)
                sx = np.where(better, cx, sx)
                best = np.where(better, cand, best)
    return seeds[np.maximum(sy, 0), np.maximum(sx, 0)]


def label_nearest_seed(seeds):
    try:
        return _labels_scipy(seeds)
    except ImportError:
        return _labels_jfa(seeds)


def refine_reach(t, px, py, starts):
    seg = ~starts[1:].astype(bool)
    if not seg.any():
        return 2
    length = np.hypot(np.diff(px), np.diff(py))[seg].sum()
    if not length > 0:
        return 2
    cell = max((t.x1 - t.x0) / max(1, t.w - 1), (t.y1 - t.y0) / max(1, t.h - 1))
    return max(2, min(64, int(math.ceil(2 * cell * seg.sum() / length)) + 1))


def refine_nearest(t, px, py, pz, starts, labels, reach, rows=64):
    """lib/river-rem.ts refineNearest: the level and the distance at the
    nearest place of the centerline, from the labelled segment and `reach`
    on each side. Vectorised over the cells (a block of rows at a time, so
    the temporaries stay small), a pass per offset."""
    n = len(px)
    cx, cy = t.centres()
    # Per segment a (a to a + 1): its vector, squared length, and whether it
    # is one (not across the start of a line, not of zero length).
    sxs = np.zeros(n); sys_ = np.zeros(n); len2s = np.zeros(n); valid = np.zeros(n, bool)
    if n > 1:
        sxs[:-1], sys_[:-1] = np.diff(px), np.diff(py)
        len2s[:-1] = sxs[:-1] ** 2 + sys_[:-1] ** 2
        valid[:-1] = ~starts[1:].astype(bool) & (len2s[:-1] > 0)
    safe_len2 = np.where(len2s > 0, len2s, 1.0)
    data = np.empty(labels.shape, np.float32)
    dist = np.empty(labels.shape, np.float32)
    for r0 in range(0, labels.shape[0], rows):
        lab = labels[r0:r0 + rows]
        X = cx[None, :]
        Y = cy[r0:r0 + rows, None]
        none = lab < 0
        L = np.where(none, 0, lab)
        dx, dy = px[L] - X, py[L] - Y
        best = dx * dx + dy * dy
        level = pz[L].astype(np.float64)
        for o in range(-reach, reach + 1):
            a = L + o
            ok = (a >= 0) & (a <= n - 2)
            a = np.clip(a, 0, n - 1)
            ok &= valid[a]
            ax, ay, sx, sy = px[a], py[a], sxs[a], sys_[a]
            tt = ((X - ax) * sx + (Y - ay) * sy) / safe_len2[a]
            np.clip(tt, 0, 1, out=tt)
            qx = ax + sx * tt - X
            qy = ay + sy * tt - Y
            d2 = qx * qx + qy * qy
            better = ok & (d2 < best)
            best = np.where(better, d2, best)
            level = np.where(better, pz[a] + (pz[np.minimum(a + 1, n - 1)] - pz[a]) * tt, level)
        data[r0:r0 + rows] = np.where(none, pz[0] if n else np.nan, level)
        dist[r0:r0 + rows] = np.where(none, np.inf, np.sqrt(best))
    t.data, t.dist = data, dist


def fill_idw(t, px, py, pz, power, k):
    cx, cy = t.centres()
    X, Y = np.meshgrid(cx, cy)
    X, Y = X.ravel(), Y.ravel()
    out = np.empty(X.size)
    n = len(px)
    k = max(1, min(n, k))
    for s in range(0, X.size, 1024):
        d2 = (px[None, :] - X[s:s + 1024, None]) ** 2 + (py[None, :] - Y[s:s + 1024, None]) ** 2
        if k < n:
            idx = np.argpartition(d2, k - 1, axis=1)[:, :k]
            d2k = np.take_along_axis(d2, idx, axis=1)
            zk = pz[idx]
        else:
            d2k, zk = d2, np.broadcast_to(pz, d2.shape)
        d2k = np.maximum(d2k, MIN_DISTANCE_M ** 2)
        wgt = d2k ** (-power / 2)
        out[s:s + 1024] = (wgt * zk).sum(1) / wgt.sum(1)
    t.data = out.reshape(t.h, t.w).astype(np.float32)


def fill_scan(t, px, py, pz, starts):
    """lib/river-rem.ts fillNearestRows: the nearest sample by a scan, then
    the two segments that meet at it."""
    cx, cy = t.centres()
    X, Y = np.meshgrid(cx, cy)
    X, Y = X.ravel(), Y.ravel()
    data, dist = np.empty(X.size), np.empty(X.size)
    n = len(px)
    st = starts.astype(bool)
    for s in range(0, X.size, 1024):
        x, y = X[s:s + 1024], Y[s:s + 1024]
        d2 = (px[None, :] - x[:, None]) ** 2 + (py[None, :] - y[:, None]) ** 2
        bi = d2.argmin(1)
        best = d2[np.arange(len(x)), bi]
        level = pz[bi].astype(np.float64)
        for side in (0, 1):
            a = bi - 1 if side == 0 else bi
            b = a + 1
            ok = (a >= 0) & (b < n)
            a, b = np.clip(a, 0, n - 1), np.clip(b, 0, n - 1)
            ok &= ~st[b]
            sx, sy = px[b] - px[a], py[b] - py[a]
            len2 = sx * sx + sy * sy
            ok &= len2 > 0
            tt = np.clip(((x - px[a]) * sx + (y - py[a]) * sy) / np.where(len2 > 0, len2, 1), 0, 1)
            qx, qy = px[a] + sx * tt - x, py[a] + sy * tt - y
            dd = qx * qx + qy * qy
            better = ok & (dd < best)
            best = np.where(better, dd, best)
            level = np.where(better, pz[a] + (pz[b] - pz[a]) * tt, level)
        data[s:s + 1024], dist[s:s + 1024] = level, np.sqrt(best)
    t.data = data.reshape(t.h, t.w).astype(np.float32)
    t.dist = dist.reshape(t.h, t.w).astype(np.float32)


def _box_edge(a, r, axis):
    """A box blur of radius r along an axis, the edges repeated (running sums)."""
    pad = [(0, 0), (0, 0)]
    pad[axis] = (r, r)
    p = np.pad(a.astype(np.float64), pad, mode="edge")
    c = np.cumsum(p, axis=axis)
    zero = np.zeros_like(np.take(c, [0], axis=axis))
    c = np.concatenate([zero, c], axis=axis)
    n = a.shape[axis]
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
    lo = np.take(c, np.arange(0, n), axis=axis)
    return (hi - lo) / (2 * r + 1)


def _box_twice(a, r):
    for _ in range(2):
        a = _box_edge(_box_edge(a, r, 1), r, 0)
    return a


def _blend_full(data, dist, cell_m, amount):
    finite = dist[np.isfinite(dist)]
    farthest = float(finite.max()) if finite.size else 0.0
    wanted = amount * farthest / cell_m
    if not wanted > 0.25:
        return data
    data = data.astype(np.float64)
    current = data.copy()
    s = dist.astype(np.float64) * (amount / cell_m)
    largest = max(data.shape) / 2
    sigma = variance = 0.0
    r = 1
    while True:
        nxt = _box_twice(current, r)
        variance += 2 * ((2 * r + 1) ** 2 - 1) / 12
        next_sigma = math.sqrt(variance)
        last = next_sigma >= wanted or r * 2 > largest
        span = next_sigma - sigma
        mid = (s >= sigma) & (s < next_sigma)
        data = np.where(mid, current + (nxt - current) * ((s - sigma) / span), data)
        if last:
            data = np.where(s >= next_sigma, nxt, data)
            break
        current, sigma, r = nxt, next_sigma, r * 2
    return data


def blend_by_distance(data, dist, cell_m, amount, max_size=512):
    """lib/river-rem.ts blendTrendByDistance."""
    h, w = data.shape
    if not (amount > 0) or not (cell_m > 0) or w < 3 or h < 3:
        return data
    f = int(math.ceil(max(w, h) / max_size))
    if f <= 1:
        return _blend_full(data, dist, cell_m, amount).astype(np.float32)
    rows = np.minimum(h - 1, np.arange(int(math.ceil((h - 1) / f)) + 1) * f)
    cols = np.minimum(w - 1, np.arange(int(math.ceil((w - 1) / f)) + 1) * f)
    coarse = _blend_full(data[np.ix_(rows, cols)], dist[np.ix_(rows, cols)], cell_m * f, amount)
    ch, cw = coarse.shape
    scale = amount / (cell_m * f)
    gy, gx = np.arange(h) / f, np.arange(w) / f
    j0 = np.minimum(ch - 1, np.floor(gy).astype(np.intp)); j1 = np.minimum(ch - 1, j0 + 1); fy = (gy - j0)[:, None]
    i0 = np.minimum(cw - 1, np.floor(gx).astype(np.intp)); i1 = np.minimum(cw - 1, i0 + 1); fx = (gx - i0)[None, :]
    blended = (coarse[j0][:, i0] * (1 - fx) + coarse[j0][:, i1] * fx) * (1 - fy) + (coarse[j1][:, i0] * (1 - fx) + coarse[j1][:, i1] * fx) * fy
    t = dist.astype(np.float64) * scale - 0.5
    out = data.astype(np.float64)
    full = t >= 1
    part = (t > 0) & ~full
    ts = np.clip(t, 0, 1)
    ts = ts * ts * (3 - 2 * ts)
    out = np.where(full, blended, np.where(part, out + (blended - out) * ts, out))
    return out.astype(np.float32)


# -- the settings, the lines, the trend ----------------------------------------------------
def settings(opts):
    """The mode's settings, normalized (the trend's cache key)."""
    river = opts.get("river", "main")
    river = river if river in ("longest", "all", "named", "drawn") else "main"
    interp = opts.get("interp", "edt")
    interp = interp if interp in ("idw", "nearest") else "edt"

    def f(k, d):
        try:
            v = float(opts.get(k, d))
            return v if math.isfinite(v) else d
        except (TypeError, ValueError):
            return d
    power = f("power", 1.0)
    return (("river", river), ("name", str(opts.get("riverName", "")) if river == "named" else ""),
            ("line", str(opts.get("line", "")) if river == "drawn" else ""),
            ("kinds", "all" if opts.get("waterways") == "all" else "river"),
            ("spacing", max(0.0, f("spacing", 0.0))), ("power", power if power > 0 else 1.0),
            ("neighbors", max(0, int(f("neighbors", 0)))),
            ("monotone", opts.get("monotone") if opts.get("monotone") in ("fit", "none") else "min"),
            ("interp", interp), ("blend", 0.0 if interp == "idw" else min(2.0, max(0.0, f("blend", 0.5)))),
            ("grid", max(0, int(f("grid", 0)))),
            ("smooth", str(opts.get("smooth", True)).lower() not in ("false", "0", "no", "off")))


def cell_lines(cell, river, name, kinds, post=None):
    """The river lines picked in a cell (clipped to its box), once for every
    region and thread (CELLS): the same river wherever a tile of the cell
    is drawn. RemBusy when OpenStreetMap does not answer (not kept)."""
    def make():
        box = cell_box(cell, kinds)
        rivers = merge_waterways(fetch_waterways(box, kinds, post), box)
        return choose_river_lines(rivers, river, name)
    return CELLS.get((kinds, river, name, cell), make)


def region_lines(lines, region):
    """tile-server/rem.mjs remRegionLines: the cell's lines clipped to the
    region grown by PAD; when the river does not cross that box, the box
    grown by the distance to its nearest point plus the pad. (lines, box)."""
    box = search_box(region)
    clipped = [p for l in lines for p in clip_line(l, box)]
    if clipped or not lines:
        return clipped, box
    x0, x1 = float(merc_x(box[0])), float(merc_x(box[2]))
    y0, y1 = float(merc_y(box[1])), float(merc_y(box[3]))
    pts = np.array([p for l in lines for p in l], np.float64)
    x, y = merc_x(pts[:, 0]), merc_y(pts[:, 1])
    d = np.hypot(np.maximum(np.maximum(x0 - x, 0), x - x1), np.maximum(np.maximum(y0 - y, 0), y - y1))
    grow = float(d.min()) + PAD * max(x1 - x0, y1 - y0)

    def lng(v):
        return v / EARTH_R / DEG

    def lat(v):
        return (2 * math.atan(math.exp(v / EARTH_R)) - math.pi / 2) / DEG
    box = (lng(x0 - grow), max(-85.0, lat(y0 - grow)), lng(x1 + grow), min(85.0, lat(y1 + grow)))
    return [p for l in lines for p in clip_line(l, box)], box


def river_lines(region, o, post=None):
    if o["river"] == "drawn":
        return decode_lines(o["line"]), search_box(region)
    return region_lines(cell_lines(river_cell(region), o["river"], o["name"], o["kinds"], post), region)


def _scipy():
    try:
        import scipy.ndimage  # noqa: F401
        return True
    except ImportError:
        return False


def build_trend(dem, region, o, post=None):
    """The region's Trend, or None when it has no river (or no heights along it)."""
    import time
    t0 = time.perf_counter()
    lines, box = river_lines(region, o, post)
    t_rivers = time.perf_counter()
    if not lines:
        return None
    total = sum(line_length_m(l) for l in lines)
    spacing = resolve_spacing_m(total, o["spacing"])
    per_line = [resample_line(l, spacing) for l in lines]
    points = [p for l in per_line for p in l]
    spec = getattr(dem, "spec", {}) or {}
    size = int(spec.get("size", 256) or 256)
    k = max(0, round(math.log2(max(size, 256) / 256)))
    maxzoom = int(spec.get("maxzoom", 15) or 15)
    zoom = pick_sample_zoom(points, size, maxzoom, int(spec.get("minzoom", 0) or 0))
    lat = points[0][1] if points else 0.0
    pixel_m = 40075016.686 * math.cos(math.radians(lat)) / (size * 2 ** zoom)
    per = max(1, min(MAX_READINGS, round(spacing / pixel_m)))
    readings = [p for l in per_line for p in sub_sample(l, per)]
    raw, banks_raw, n_tiles = sample_heights(dem, readings, zoom, k)
    t_sample = time.perf_counter()
    elev = reduce_stations(raw, per)
    banks = round(banks_raw / per)
    despike = banks > BANK_SHARE * len(elev)
    cleaning = "fit" if despike and o["monotone"] == "min" else o["monotone"]
    reach = max(2, round(RAMP_REACH_M / spacing))
    radius = max(1, round(SMOOTH_RADIUS_M / spacing))
    xs, ys, zs, starts = [], [], [], []
    off = 0
    drawn = o["river"] == "drawn"
    for line in per_line:
        read = elev[off: off + len(line)]
        off += len(line)
        rawl = median_filter(read, 31) if despike else read
        rev = drawn and runs_uphill(rawl)
        ordered = rawl[::-1].copy() if rev else rawl
        cleaned = clean_profile(ordered, cleaning)
        levels = smooth_profile(ramp_profile(cleaned, reach), radius) if o["smooth"] else cleaned
        first = True
        for i in range(len(line)):
            if not math.isfinite(levels[i]):
                continue
            p = line[len(line) - 1 - i if rev else i]
            xs.append(p[0]); ys.append(p[1]); zs.append(levels[i]); starts.append(1 if first else 0)
            first = False
    if len(xs) < 2:
        return None
    px, py = merc_x(np.array(xs)), merc_y(np.array(ys))
    pz, st = np.array(zs, np.float64), np.array(starts, np.uint8)
    extent = (float(merc_x(box[0])), float(merc_y(box[1])), float(merc_x(box[2])), float(merc_y(box[3])))
    if o["interp"] == "edt":
        default = GRID_DEFAULT if _scipy() else 512  # the numpy jump flood is slower
        size_cells = min(GRID_MAX, max(GRID_SCAN, o["grid"])) if o["grid"] > 0 else default
    else:
        size_cells = GRID_SCAN
    t = Trend(extent, size_cells)
    if o["interp"] == "edt":
        refine_nearest(t, px, py, pz, st, label_nearest_seed(burn_centerline(t, px, py, st)), refine_reach(t, px, py, st))
    elif o["interp"] == "nearest":
        fill_scan(t, px, py, pz, st)
    else:
        neighbors = min(o["neighbors"], len(px)) if o["neighbors"] > 0 else estimate_neighbors(len(px), sinuosity(lines))
        fill_idw(t, px, py, pz, o["power"], neighbors)
    cell = max((t.x1 - t.x0) / (t.w - 1), (t.y1 - t.y0) / (t.h - 1))
    if o["blend"] > 0 and t.dist is not None:
        t.data = blend_by_distance(t.data, t.dist, cell, o["blend"])
    t.dist = None
    t1 = time.perf_counter()
    t.info = {"lines": len(lines), "points": len(xs), "zoom": zoom, "tiles": n_tiles, "banks": banks, "cells": (t.w, t.h),
              "ms": (t1 - t0) * 1000, "rivers_ms": (t_rivers - t0) * 1000, "sample_ms": (t_sample - t_rivers) * 1000,
              "trend_ms": (t1 - t_sample) * 1000}
    STATS["builds"] += 1
    STATS["build_ms"] += t.info["ms"]
    return t


def trend_for(dem, region, opts, post=None):
    o = dict(settings(opts))
    key = (id(dem), getattr(dem, "spec", {}).get("url") if isinstance(getattr(dem, "spec", None), dict) else None,
           tuple(o.items()), region)
    return TRENDS.get(key, lambda: build_trend(dem, region, o, post))


# -- the tile --------------------------------------------------------------------------------
def quantization_step(a, stride=3, min_step=0.05):
    """lib/river-rem.ts quantizationStep: the vertical step of a rounded
    tile, or 0."""
    v = a.ravel()[::stride]
    v = v[np.isfinite(v)]
    q = np.unique(np.round(v.astype(np.float64) * 1024))
    if q.size < 2 or q.size > 2048:
        return 0.0
    step = float(np.diff(q).min())
    if not step >= min_step * 1024:
        return 0.0
    s = (q - q[0]) / step
    if np.abs(s - np.round(s)).max() > 1e-3:
        return 0.0
    return step / 1024


def dequantize(a, step, radii=DEQUANTIZE_RADII):
    """lib/river-rem.ts dequantizeDem: box blurs (edges averaged over what
    is inside), each pulled back within half a step of the rounded height."""
    if not step > 0:
        return a
    half = step / 2
    orig = a.astype(np.float64)
    d = orig.copy()
    h, w = d.shape
    for radius in radii:
        r = max(1, int(radius))
        for axis, n in ((1, w), (0, h)):
            c = np.cumsum(d, axis=axis)
            c = np.concatenate([np.zeros_like(np.take(c, [0], axis=axis)), c], axis=axis)
            i = np.arange(n)
            lo, hi = np.maximum(0, i - r), np.minimum(n - 1, i + r)
            num = np.take(c, hi + 1, axis=axis) - np.take(c, lo, axis=axis)
            cnt = (hi - lo + 1).astype(np.float64)
            d = num / (cnt[None, :] if axis == 1 else cnt[:, None])
        d = np.clip(d, orig - half, orig + half)
    return d


def tile_merc(z, x, y, n=256):
    """Pixel centres of a tile in Web Mercator metres: (mx (n,), my (n,))."""
    k = np.arange(n) + 0.5
    mx = ((x + k / n) / 2 ** z * 2 - 1) * MERCATOR_HALF
    my = (1 - (y + k / n) / 2 ** z * 2) * MERCATOR_HALF
    return mx, my


def heights(grid, n=256):
    """The tile's heights, a rounded DEM's staircase smoothed (read with a
    halo from its neighbours so two tiles agree on their edge)."""
    a = np.asarray(grid(0), np.float64)
    step = quantization_step(a)
    if step > 0:
        try:
            p = np.asarray(grid(DEQUANTIZE_HALO), np.float64)
        except Exception:  # noqa: BLE001 - a halo the source cannot give: the tile as read
            return a
        if np.isfinite(p).all():
            h = DEQUANTIZE_HALO
            return dequantize(p, step)[h:h + n, h:h + n]
    return a


def prefetch(grid, opts):
    """The region's trend and the tile's heights (with their halo), fetched
    outside the compute slots."""
    if opts.get("show") == "elevation":
        grid(0)
        return
    region = region_of(grid.z, grid.x, grid.y)
    if region is not None:
        trend_for(grid.dem, region, opts)
    a = np.asarray(grid(0))
    if quantization_step(a) > 0:
        try:
            grid(DEQUANTIZE_HALO)
        except Exception:  # noqa: BLE001
            pass


def values(grid, opts, n=256, xp=np):
    """Metres above the river over the tile: (n, n) float32, NaN where there
    is no river near (below zoom 8, none in the region) or no data; the
    terrain's own heights with show=elevation."""
    a = heights(grid, n)
    if opts.get("show") == "elevation":
        return xp.asarray(a.astype(np.float32))
    region = region_of(grid.z, grid.x, grid.y)
    dem = getattr(grid, "dem", None)
    t = trend_for(dem, region, opts) if region is not None and dem is not None else None
    if t is None:
        return xp.full((n, n), xp.nan, xp.float32)
    mx, my = tile_merc(grid.z, grid.x, grid.y, n)
    trend = t.sample(np.broadcast_to(mx[None, :], (n, n)), np.broadcast_to(my[:, None], (n, n)))
    return xp.asarray((a - trend).astype(np.float32))
