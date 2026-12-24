"""The tile server alone, without QGIS:

  python -m terrain_viewer_live [--port 3420] [--source mapterhorn|aws]

It prints the tile addresses and serves until Ctrl+C. Outside QGIS the
elevation tiles are decoded by Pillow or GDAL (dem.image_rgb)."""
import argparse
import time


def main(argv=None):
    from . import modes
    from .dem import SOURCES
    from .server import LiveServer

    ap = argparse.ArgumentParser(prog="terrain-viewer-live", description="Terrain Viewer's modes as XYZ tiles on localhost, computed with numpy.")
    ap.add_argument("--port", type=int, default=None, help="default 3420, or a free one when taken")
    ap.add_argument("--source", default="mapterhorn", choices=sorted(SOURCES), help="the elevation tiles read")
    args = ap.parse_args(argv)
    srv = LiveServer.instance(port=args.port)
    print(f"Terrain Viewer live tiles on http://127.0.0.1:{srv.port}/", flush=True)
    print("  colour tiles: " + srv.xyz_url("slope", source=args.source).replace("/slope/", "/{mode}/"), flush=True)
    print("  values:       " + srv.xyz_url("slope", source=args.source).split("?")[0].replace("/slope/", "/{mode}/").replace(".png", ".tif"), flush=True)
    print("  modes: " + ", ".join(modes.PYTHON_MODES), flush=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        pass
    finally:
        LiveServer.shutdown()


if __name__ == "__main__":
    main()
