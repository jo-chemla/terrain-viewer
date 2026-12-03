"""The app's Raster library as native QGIS layers, for real (network): every
entry made into its layer (raster_library.py) and drawn at the middle of its
extent, in headless QGIS.

  QT_QPA_PLATFORM=offscreen python-qgis test_rasters_live.py [an entry id ...]

With TERRAIN_VIEWER_SERVICE=http://localhost:3400 the entries QGIS has no
reader of (G-LiHT, the World Mercator and geographic grids) go through that
tile service's /raster-tiles; without it they are listed as refused.

For each entry: the provider and how (XYZ, WMS, ArcGIS, GDAL...), the layer
valid, a 256 x 256 px picture at the middle of its bounds (the world's middle
when it has none) at a zoom in its range, which must show something; how long
it took. A source that does not answer is a failure: run it again before
concluding, the Library's hosts are many and some are slow.

Where the middle of an entry's extent has no data (a world overlay at 0, 0,
a hillshade of mountains in a flat middle, sparse LiDAR strips), PLACES
gives a place where the app draws it. With a tile service, a tile QGIS left
empty is asked of the service too: empty there as well, the source is down
or empty there ("SRC", not counted as a QGIS failure); drawn there, QGIS
failed.
"""
import math
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from qgis.core import QgsApplication  # noqa: E402

app = QgsApplication([], True)
app.initQgis()
from qgis.core import QgsCoordinateReferenceSystem, QgsMapRendererParallelJob, QgsMapSettings, QgsRectangle  # noqa: E402
from qgis.PyQt.QtCore import QEventLoop, QSize  # noqa: E402
from qgis.PyQt.QtGui import QColor  # noqa: E402
from iconem_terrain_viewer import raster_library as rl  # noqa: E402

WORLD = 20037508.342789244
service = os.environ.get("TERRAIN_VIEWER_SERVICE") or None
failures, refused, kept, upstream = [], [], [], []

# Places with data (lat, lon, 256 px tile zoom), checked against the tile
# service's /raster-tiles (2026-12-02), where the middle of the extent has none.
PLACES = {
    "custom-basemap-strava-heatmap": (45.92, 6.87, 11),
    "stadia-stamen-watercolor": (48.85, 2.35, 10),
    "waymarked-trails-hiking": (45.92, 6.87, 11),
    "openweathermap-radar": (50.0, 10.0, 5),
    "eea-corine-land-cover-2018": (48.85, 2.35, 10),
    "maya-lidar-chactun-ld": (18.77, -89.54, 14),
    "maya-lidar-mredd-transects-blend": (20.025, -89.7913, 14),
    "maya-lidar-gliht-campeche-qroo-blend": (19.8132, -90.7416, 15),
    "usa-usgs-3dep-hillshade-multidirectional": (39.6, -105.6, 10),
    "usa-usgs-3dep-slope-map": (39.6, -105.6, 10),
    "usa-usgs-3dep-hillshade-tinted": (39.6, -105.6, 10),
    "can-nrcan-hrdem-dtm-hillshade": (45.42, -75.70, 10),
    "can-nrcan-hrdem-dtm-slope": (45.42, -75.70, 10),
    "irl-gsi-dchg-dp-lidar-dtm-hillshade": (53.69, -6.45, 12),
    "irl-gsi-opw-lidar-dtm-hillshade-2m": (52.66, -8.63, 12),
    "nor-kartverket-dtm-multiskyggerelieff": (60.39, 5.32, 10),
    "aut-oo-dgm-hillshade": (48.3, 14.29, 12),
    "fra-ign-slopes-mountain": (45.92, 6.87, 12),
    "prt-dgt-sombreado-litoral-2015": (38.7, -9.2, 12),
    "aus-qld-dem-hillshade": (-27.47, 153.02, 12),
}


def service_draws(entry_id, lat, lon, z):
    """Whether the tile service draws the entry's tile there (None without one)."""
    if not service:
        return None
    n = 2 ** z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    try:
        with urllib.request.urlopen(f"{service.rstrip('/')}/raster-tiles/{entry_id}/{z}/{x}/{y}.png", timeout=60) as r:
            return r.status == 200
    except Exception:  # noqa: BLE001 - 404 (nothing there), 502 (the source down)
        return False


def draw(layer, lat, lon, z):
    """The layer around a place at a 256 px tile zoom, 256 x 256 px over
    magenta: (the share of pixels drawn, seconds)."""
    x = lon * WORLD / 180
    y = math.log(math.tan((90 + max(-85, min(85, lat))) * math.pi / 360)) * WORLD / math.pi
    half = WORLD / 2 ** z
    ms = QgsMapSettings()
    ms.setDestinationCrs(QgsCoordinateReferenceSystem("EPSG:3857"))
    ms.setOutputSize(QSize(256, 256))
    ms.setExtent(QgsRectangle(x - half, y - half, x + half, y + half))
    ms.setLayers([layer])
    ms.setBackgroundColor(QColor(255, 0, 255))
    job = QgsMapRendererParallelJob(ms)
    loop = QEventLoop()
    job.finished.connect(loop.quit)
    t0 = time.perf_counter()
    job.start()
    loop.exec()
    img = job.renderedImage()
    px = [img.pixel(i, j) & 0xFFFFFF for i in range(0, 256, 4) for j in range(0, 256, 4)]
    return sum(1 for p in px if p != 0xFF00FF) / len(px), time.perf_counter() - t0


want = set(sys.argv[1:])
for e in rl.entries():
    if want and e["id"] not in want:
        continue
    p = rl.plan(e, service)
    if "why" in p:
        refused.append(f"{e['id']}: {p['why']}")
        print(f"  --   {e['id']}: {p['why']}", flush=True)
        continue
    layer, problem = rl.make_layer(e, service)
    if layer is None:
        failures.append(problem)
        print(f"  FAIL {problem}", flush=True)
        continue
    kept.append(layer)  # freed at the end: a layer freed while its requests run can take QGIS down
    b = e.get("bounds")
    if not b and layer.providerType() == "gdal":  # a COG with no bounds in the Library: its own extent
        from qgis.core import QgsCoordinateTransform, QgsProject
        ext = QgsCoordinateTransform(layer.crs(), QgsCoordinateReferenceSystem("EPSG:4326"), QgsProject.instance()).transformBoundingBox(layer.extent())
        b = [ext.xMinimum(), ext.yMinimum(), ext.xMaximum(), ext.yMaximum()]
    b = b or [-10, -10, 10, 10]
    lat, lon = (b[1] + b[3]) / 2, (b[0] + b[2]) / 2
    lo, hi = int(e.get("minzoom") or 0), int(e.get("maxzoom") if e.get("maxzoom") is not None else 18)
    # A zoom that frames the extent, within the entry's range.
    span = max(1e-6, max(b[2] - b[0], b[3] - b[1]))
    z = max(lo, min(hi, int(math.log2(360 / span)) + 1))
    if e["id"] in PLACES:
        lat, lon, z = PLACES[e["id"]]
    drawn, secs = draw(layer, lat, lon, z)
    ok = drawn > 0.02
    src = None if ok else service_draws(e["id"], lat, lon, z)
    tag = "ok  " if ok else "SRC " if src is False else "FAIL"
    print(f"  {tag} {e['id']} [{p['how']}, {layer.providerType()}] z{z}: {drawn:.0%} drawn, {secs:.1f} s", flush=True)
    if not ok:
        what = f"{e['id']} [{p['how']}]: nothing drawn at z{z} ({lat:.3f}, {lon:.3f})"
        if src is False:
            upstream.append(what + ", nor by the tile service")
        else:
            failures.append(what + (", which the tile service draws" if src else ""))

print(f"{len(refused)} refused (no reader here{'' if service else ', no tile service'})")
if upstream:
    print("EMPTY IN THE TILE SERVICE TOO (the source, not QGIS):", *upstream, sep=chr(10) + "  ")
print("FAILURES:" if failures else "OK", *failures, sep="\n  ")
layer = None
kept.clear()
import test_teardown  # noqa: E402 - the process ended as QGIS ends
test_teardown.leave(app, 1 if failures else 0)
