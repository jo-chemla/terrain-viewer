"""The plugin's Python backend as a library (iconem_terrain_viewer/live/pyproject.toml):
  python test_live_package.py [--offline] [--keep]
No QGIS: any Python 3.9 or later with venv and pip.
1. A fresh virtual environment in a temporary folder; `pip install` of the
   folder with its `images` extra (numpy and Pillow from PyPI or pip's cache).
2. The installed version is the plugin's (metadata.txt); the colour ramps
   came with it; every module but layers.py (the QGIS glue) imports with no
   `qgis` module loaded.
3. Every ```python block of the folder's README.md runs there, from an
   empty folder (the block that reads a tile is skipped with --offline).
4. `python -m terrain_viewer_live` serves /health and, unless --offline, a
   colour tile and a values tile computed from Mapterhorn.
The environment and pip's build folders are removed at the end (--keep: left)."""
import configparser
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
LIVE = os.path.join(HERE, "iconem_terrain_viewer", "live")
OFFLINE = "--offline" in sys.argv
KEEP = "--keep" in sys.argv
MODULES = ["buildings", "contours", "dem", "gdal_source", "hillshade", "kernels", "kernels_numba", "modes", "mounds",
           "overlays", "pmtiles", "ramps", "rem", "server", "textures", "__main__"]

meta = configparser.ConfigParser(interpolation=None)
meta.read(os.path.join(HERE, "iconem_terrain_viewer", "metadata.txt"), encoding="utf-8")
VERSION = meta["general"]["version"]

# Every module of the folder is either in the list or the QGIS glue.
on_disk = sorted(f[:-3] for f in os.listdir(LIVE) if f.endswith(".py") and f not in ("__init__.py", "setup.py"))
assert on_disk == sorted(MODULES + ["layers"]), f"live/ changed: {on_disk}"

tmp = tempfile.mkdtemp(prefix="tv-live-pkg-")
venv = os.path.join(tmp, "venv")
py = os.path.join(venv, "Scripts", "python.exe") if os.name == "nt" else os.path.join(venv, "bin", "python")
work = os.path.join(tmp, "empty")
os.makedirs(work)
env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME")}
server = None


def run(args, **kw):
    r = subprocess.run(args, cwd=work, env=env, capture_output=True, text=True, **kw)
    assert r.returncode == 0, f"{' '.join(args[:4])}...\n{r.stdout}\n{r.stderr}"
    return r.stdout


def get(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read()


try:
    t0 = time.time()
    subprocess.run([sys.executable, "-m", "venv", venv], check=True)
    run([py, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", f"{LIVE}[images]"])
    print(f"1. installed in a fresh venv ({time.time() - t0:.0f} s)")

    out = run([py, "-c", "; ".join([
        "import sys, importlib, importlib.metadata as m",
        f"[importlib.import_module('terrain_viewer_live.' + n) for n in {MODULES!r} if n != '__main__']",
        "import terrain_viewer_live.ramps as r, terrain_viewer_live as p",
        "print(m.version('terrain-viewer-live'), len(r.ramps()), 'qgis' in sys.modules, m.requires('terrain-viewer-live'))",
    ])]).split(None, 3)
    assert out[0] == VERSION, f"version {out[0]}, the plugin's is {VERSION}"
    assert int(out[1]) > 100, f"only {out[1]} colour ramps: _assets/colorramp_stops.json did not come with the package"
    assert out[2] == "False", "a module imported qgis"
    required = [d for d in eval(out[3]) if "extra ==" not in d]  # noqa: S307 - our own package's metadata
    assert len(required) == 1 and required[0].startswith("numpy"), f"requirements: {required}"
    print(f"2. version {out[0]}, {out[1]} ramps, {len(MODULES) - 1} modules import without qgis, requires {required}")

    readme = open(os.path.join(LIVE, "README.md"), encoding="utf-8").read()
    blocks = re.findall(r"```python\n(.*?)```", readme, re.S)
    assert len(blocks) >= 3, "the README lost its examples"
    for i, code in enumerate(blocks):
        if OFFLINE and "srv.values(" in code:
            print(f"3.{i + 1} skipped (--offline)")
            continue
        path = os.path.join(work, f"example{i + 1}.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write(code)
        print(f"3.{i + 1} {run([py, path]).strip().splitlines()[-1]}")

    server = subprocess.Popen([py, "-m", "terrain_viewer_live", "--port", "0"], cwd=work, env=env, stdout=subprocess.PIPE, text=True)
    line = server.stdout.readline()
    port = int(re.search(r"127\.0\.0\.1:(\d+)", line).group(1))
    assert get(f"http://127.0.0.1:{port}/health") == b'{"ok":true}'
    if OFFLINE:
        print(f"4. the server answers /health on port {port} (tiles skipped: --offline)")
    else:
        png = get(f"http://127.0.0.1:{port}/slope/12/2130/1454.png")
        assert png[:8] == b"\x89PNG\r\n\x1a\n" and png[16:24] == (256).to_bytes(4, "big") * 2, "not a 256 px PNG"
        tif = get(f"http://127.0.0.1:{port}/svf/12/2130/1454.tif?radius=16")
        assert tif[:4] in (b"II*\x00", b"MM\x00*") and len(tif) > 256 * 256 * 4, "not a Float32 TIFF tile"
        print(f"4. the server on port {port}: slope.png {len(png)} bytes, svf.tif {len(tif)} bytes")
    print("ok")
finally:
    if server is not None:
        server.kill()
        server.wait()
    if not KEEP:
        shutil.rmtree(tmp, ignore_errors=True)
        # pip builds in the source folder.
        for name in os.listdir(LIVE):
            if name == "build" or name.endswith(".egg-info"):
                shutil.rmtree(os.path.join(LIVE, name), ignore_errors=True)
