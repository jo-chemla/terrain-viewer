# terrain-viewer-live

Terrain Viewer's relief modes in Python, on numpy arrays: slope, aspect, curvatures, TPI, TRI, roughness, sky-view factor, openness, local dominance, local relief model, cast shadows, Phong, hillshade, the app's colour ramps, and a small tile server.

This folder is the Python backend of the Terrain Viewer QGIS plugin (`iconem_terrain_viewer/live`). It is also a package of its own, `terrain_viewer_live`. numpy is the only requirement. QGIS is not needed, except for `layers.py`, which is the plugin's glue.

Not on PyPI. Install it from a clone, or from git:

```sh
pip install "./qgis-plugin/iconem_terrain_viewer/live[images]"
pip install "terrain-viewer-live[images] @ git+https://github.com/Iconem/terrain-viewer#subdirectory=qgis-plugin/iconem_terrain_viewer/live"
```

| Extra | Adds | For |
|---|---|---|
| `images` | Pillow | Reading elevation tiles (PNG, WebP) outside QGIS. Not needed for your own arrays |
| `numba` | numba | The sky-view, openness and shadow kernels compiled (`kernels_numba.py`) |
| `rem` | scipy | River REM's distance transform |

GDAL's Python bindings (`osgeo`) are used when present: contour and iso-line vectors, building shadows, a GeoTIFF or VRT as the elevation source. They are not installed by pip here; inside QGIS they are always there.

## A mode on a numpy array

```python
import numpy as np
from terrain_viewer_live import modes

# Heights in metres, a square array, row by row from the north-west.
n, pixel_m = 256, 5.0
yy, xx = np.mgrid[0:n, 0:n]
dem = (600 - np.hypot(xx - n / 2, yy - n / 2) * 4 + 20 * np.sin(xx / 9)).astype(np.float32)


def run(mode, **settings):
    opts = {**modes.DEFAULTS[mode], **settings}
    halo = modes.halo_of(mode, opts)  # pixels the mode reads past the edge
    grid = modes.PaddedGrid(np.pad(dem, halo, mode="edge"), n=n)
    return modes.values(mode, grid, pixel_m, opts, n=n)


slope = run("slope")                                  # degrees
svf = run("svf", radius=16, precision="precise")      # 0 closed in, 1 open sky
shadow = run("shadows", azimuth=315, altitude=20)     # 1 lit, 0 in shadow
print(slope.shape, round(float(slope.mean()), 1), round(float(svf.min()), 2), float(shadow.min()))
```

`modes.MODES` lists every mode with its unit, its settings and their defaults. On a lone array the edge is repeated outward, so the outer `halo` pixels are approximate. The local relief model, local dominance and the fast sky view read coarser levels of a tile pyramid: give `PaddedGrid` its `ancestors`, or use the tile reader below.

## A ramp to RGBA

```python
import numpy as np
from terrain_viewer_live import ramps

slope = np.linspace(0, 60, 256 * 256, dtype=np.float32).reshape(256, 256)   # degrees
rgba = ramps.colour("slope", slope)                                         # (256, 256, 4) uint8, the app's default ramp
custom = ramps.colour("slope", slope, {"slopeColorRamp": "viridis", "slopeMinDegrees": 0, "slopeMaxDegrees": 45})
print(rgba.shape, rgba.dtype, len(ramps.ramps()), "ramps")
```

The settings have the names of the app's URL parameters (`slopeColorRamp`, `svfMin`, `aspectShiftDegrees`, ...). `ramps.ramps()` is the app's own list. NaN is transparent.

## The tile server alone

```sh
python -m terrain_viewer_live --port 3420
# http://127.0.0.1:3420/slope/12/2130/1454.png          a colour tile
# http://127.0.0.1:3420/svf/12/2130/1454.tif?radius=16  the values, a Float32 TIFF
# http://127.0.0.1:3420/health
```

It reads Mapterhorn's elevation tiles (`?source=aws` for the AWS Terrarium tiles) and answers 256 px Web Mercator tiles on this machine only. From Python:

```python
from terrain_viewer_live.server import LiveServer

srv = LiveServer.instance(port=0)   # 0: any free port
print(srv.xyz_url("hillshade", {"altitude": 30}))
values, timings = srv.values("mapterhorn", "slope", 12, 2130, 1454, {})   # (256, 256) float32, degrees
print(values.shape, sorted(timings))
LiveServer.shutdown()
```

## What is in it

| Module | Holds |
|---|---|
| `modes.py` | The registry (`MODES`) and `values()`: one mode over one tile or array |
| `kernels.py`, `kernels_numba.py` | Hillshade, horizon search (sky view, openness), shadow sweep, local dominance |
| `ramps.py` | The app's colour ramps and their rules, values to RGBA |
| `hillshade.py` | MapLibre's hillshade methods |
| `dem.py` | Terrarium and Terrain-RGB tile pyramids as 256 px float tiles, with a padded grid |
| `gdal_source.py` | Any GDAL raster as the elevation source (needs `osgeo`) |
| `contours.py`, `overlays.py`, `mounds.py` | Contour lines, graticule, plane slicer, the mound detector |
| `rem.py` | River REM |
| `buildings.py`, `pmtiles.py` | Building shadows from vector tiles, a PMTiles reader |
| `server.py` | The localhost tile server |
| `layers.py` | QGIS layers of the above. QGIS only |

How each mode compares with the app's own tiles, and the timings: [QGIS live compute](https://terrain-viewer.iconem.com/docs/dev/qgis-live-compute).

Test, from a clone: `python qgis-plugin/test_live_package.py` installs this folder in a fresh virtual environment and runs the examples above.

MIT.
