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
"""
import math
import os
import sys
import time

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
failures, refused, kept = [], [], []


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
    drawn, secs = draw(layer, lat, lon, z)
    ok = drawn > 0.02
    print(f"  {'ok  ' if ok else 'FAIL'} {e['id']} [{p['how']}, {layer.providerType()}] z{z}: {drawn:.0%} drawn, {secs:.1f} s", flush=True)
    if not ok:
        failures.append(f"{e['id']} [{p['how']}]: nothing drawn at z{z} ({lat:.3f}, {lon:.3f})")

print(f"{len(refused)} refused (no reader here{'' if service else ', no tile service'})")
print("FAILURES:" if failures else "OK", *failures, sep="\n  ")
layer = None
kept.clear()
import test_teardown  # noqa: E402 - the process ended as QGIS ends
test_teardown.leave(app, 1 if failures else 0)
