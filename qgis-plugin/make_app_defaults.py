"""iconem_terrain_viewer/assets/app_defaults.json: what the panel needs to read an
app link the way the app reads it, with no tile service (the Python backend):

- defaults: every URL parameter of the app with its default, from
  docs/src/generated/url-params.json (scanned from QUERY_STATE_PARSERS in
  components/TerrainViewer.tsx by docs/scripts/build-url-params.mjs: run
  `pnpm run url-params` first when the app's parameters changed). A link
  that leaves a parameter out means its default: showTerrainAnalysis=true
  alone shows the slope, since showSlope defaults to true.
- basemaps: the app's built-in basemaps with a fixed tile address
  (lib/basemap-sources.ts): the choices of the panel's Basemap row (a keyed
  one, `apiKey`, offered once the panel holds that key), which a link's
  showRasterBasemap=true also drives.
- buildingSources: the Library's vector sources the building shadows can
  read (lib/custom-sources.json SAMPLE_VECTOR_SOURCES: tiles with a height
  field, lib/building-tiles.ts isBuildingSource), with what a reader needs:
  the choices of the panel's "Buildings from", and what the Python backend
  reads them with. A tile service lists the same at /building-sources.
- vectorSources: the whole Vector library (SAMPLE_VECTOR_SOURCES), which
  the panel's "Vector library" adds as QGIS layers of their own, styled by
  category (iconem_terrain_viewer/vector_library.py).
- rasterSources: the Raster library (SAMPLE_BASEMAPS_SOURCES: basemaps and
  overlays), which the panel's "Raster library" adds as native QGIS layers
  (iconem_terrain_viewer/raster_library.py).

No service needed:

    python make_app_defaults.py

Run it when the app's URL parameters or built-in basemaps change, then
commit iconem_terrain_viewer/assets/app_defaults.json."""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(HERE, "iconem_terrain_viewer", "assets", "app_defaults.json")


def defaults():
    with open(os.path.join(ROOT, "docs", "src", "generated", "url-params.json"), encoding="utf-8") as f:
        params = json.load(f)["params"]
    out = {p["key"]: p["default"] for p in params if "default" in p and isinstance(p["default"], (bool, int, float, str))}
    # A default the URL reference names by its constant: the text constants the
    # panel shows in a field are given their value (the others stay names, as
    # the panel never shows them: hand-drawn ramp stops, a matcap id).
    for key, value in out.items():
        if value in TEXT_CONSTANTS:
            out[key] = text_constant(*TEXT_CONSTANTS[value], value)
    return out


# Constant name -> (file, what a wrong read would give away).
TEXT_CONSTANTS = {"LRM_METRIC_DEFAULT_SCALES": ("lib/lrm-protocol.ts", r"[\d.,]+"),
                  "LRM_METRIC_DEFAULT_WEIGHTS": ("lib/lrm-protocol.ts", r"[\d.,]+")}


def text_constant(path, shape, name):
    with open(os.path.join(ROOT, *path.split("/")), encoding="utf-8") as f:
        m = re.search(r"export const " + name + r'\s*=\s*"(' + shape + r')"', f.read())
    if not m:
        raise SystemExit(f"{name} is not a text constant of {path} any more")
    return m.group(1)


def basemaps():
    with open(os.path.join(ROOT, "lib", "basemap-sources.ts"), encoding="utf-8") as f:
        text = f.read()
    out = []
    for line in text.splitlines():
        if not re.match(r"\s*\{\s*id:", line):
            continue
        entry = {k: v for k, v in re.findall(r'(\w+):\s*"([^"]*)"', line)}
        z = re.search(r"maxzoom:\s*(\d+)", line)
        out.append({"id": entry["id"], "name": entry.get("name", entry["id"]), "url": entry["url"],
                    "maxzoom": int(z.group(1)) if z else 19, **({"apiKey": entry["apiKey"]} if "apiKey" in entry else {})})
    return out


BUILDING_FIELDS = ("id", "name", "shortName", "type", "url", "resolver", "fallbackRelease", "minzoom", "maxzoom", "sourceLayers",
                   "partLayers", "hasPartsField", "heightField", "floorsField", "minHeightField")


def building_sources():
    with open(os.path.join(ROOT, "lib", "custom-sources.json"), encoding="utf-8") as f:
        entries = json.load(f).get("SAMPLE_VECTOR_SOURCES", [])
    return [{k: e[k] for k in BUILDING_FIELDS if k in e} for e in entries
            if e.get("heightField") and e.get("type") != "style" and e.get("sourceLayers")
            and e.get("libraryGroup") == "buildings" and "filter" not in e]


VECTOR_FIELDS = ("id", "name", "shortName", "type", "url", "format", "resolver", "fallbackRelease", "minzoom", "maxzoom", "bounds",
                 "sourceLayers", "geometries", "companions", "color", "outline", "polygonFill", "categories", "categoryLabel",
                 "styleLayerTypes", "libraryGroup", "description", "infoUrl", "attribution", "shortAttribution", "licenseName",
                 "licenseUrl", "citation", "doi", "sample")


def vector_sources():
    """The whole Vector library, with what QGIS needs to add an entry as a
    layer of its own (iconem_terrain_viewer/vector_library.py): its address and
    kind, its layers and geometries, its categories and colors, its
    attribution and licence. An entry whose colors come from values joined
    at view time (`join`: the day's avalanche danger per region) is left out:
    the plugin has no such join, and would draw its regions in one color.
    So is an entry with a MapLibre `filter` (OpenStreetMap buildings with
    roof shapes: Overture's archive cut down to its OSM features): the plugin
    applies none, and would draw every feature under the entry's name."""
    with open(os.path.join(ROOT, "lib", "custom-sources.json"), encoding="utf-8") as f:
        entries = json.load(f).get("SAMPLE_VECTOR_SOURCES", [])
    return [{k: e[k] for k in VECTOR_FIELDS if k in e} for e in entries if "join" not in e and "filter" not in e]


RASTER_FIELDS = ("id", "name", "shortName", "type", "url", "role", "scheme", "minzoom", "maxzoom", "bounds", "tileSize", "apiKey", "domainLocked",
                 "opacity", "oldMap", "categorical", "libraryGroup", "description", "infoUrl", "attribution", "shortAttribution",
                 "licenseName", "licenseUrl", "citation", "doi")


# Schemes the app resolves at view time (lib/rainviewer.ts, lib/meteofrance.ts: a
# frame list, or a keyed WMS in EPSG:4326 read with a header): no address QGIS can open.
VIEW_TIME_SCHEMES = ("rainviewer://", "meteofrance://")


def raster_sources():
    """The Raster library (basemaps and overlays), with what QGIS needs to
    add an entry as a native layer (iconem_terrain_viewer/raster_library.py).
    The development entries read through a local proxy are left out, and so
    are the entries the app resolves at view time through a scheme of its own
    (`rainviewer://`: the latest radar frame, read from a frame list), which
    QGIS cannot follow."""
    with open(os.path.join(ROOT, "lib", "custom-sources.json"), encoding="utf-8") as f:
        entries = json.load(f).get("SAMPLE_BASEMAPS_SOURCES", [])
    # A picture placed by its corners is drawn by the app alone: QGIS has no layer for it.
    entries = [e for e in entries if e.get("type") != "image"]
    return [{k: e[k] for k in RASTER_FIELDS if k in e} for e in entries
            if "://localhost" not in str(e.get("url", "")) and not str(e.get("url", "")).startswith(VIEW_TIME_SCHEMES)]


def main():
    data = {"defaults": defaults(), "basemaps": basemaps(), "buildingSources": building_sources(),
            "vectorSources": vector_sources(), "rasterSources": raster_sources()}
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, indent=1, sort_keys=False)
        f.write("\n")
    print(f"wrote {OUT}: {len(data['defaults'])} parameters, {len(data['basemaps'])} basemaps, "
          f"{len(data['buildingSources'])} building sources, {len(data['vectorSources'])} vector sources, "
          f"{len(data['rasterSources'])} raster sources")


if __name__ == "__main__":
    main()
