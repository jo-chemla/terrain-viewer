# Run by test_panel_units.py (exec, in its namespace: `dock`, `canvas`,
# `check`, `spin`). 0.12.10: the app's Raster library as native QGIS layers.
# Which provider and address each kind of entry becomes (XYZ, WMS, ArcGIS,
# GDAL over /vsicurl/, GDAL's PMTiles and WMTS drivers, Allmaps' tiles, the
# tile service for the app's schemes), the refusals, the panel's select and
# its Add. No network: nothing is opened but a layer of the plugin's own
# test, and the TileJSON is answered here.
from urllib.parse import unquote as _unq  # noqa: E402
from qgis.core import QgsProject as _RProject, QgsRasterLayer as _RLayer  # noqa: E402
from iconem_terrain_viewer import raster_library as rl  # noqa: E402

_rentries = {e["id"]: e for e in rl.entries()}
check(len(_rentries) >= 140 and not any("://localhost" in e.get("url", "") for e in _rentries.values()),
      f"Raster library: the plugin carries the app's {len(_rentries)} entries (assets/app_defaults.json), none read through a local proxy")
check(sum(len(es) for _, es in rl.grouped()) == len(_rentries) and [t for t, _ in rl.grouped()][:2] == ["Basemaps", "Overlays"],
      "Raster library: basemaps, overlays, then the relief pictures; every entry in a group")


def _rno_fetch(url):
    raise AssertionError(f"asked {url}")


_rp = {i: rl.plan(e, None, _rno_fetch) for i, e in _rentries.items() if e.get("type") != "tilejson"}
_how = {}
for _i, _p in _rp.items():
    _how[_p.get("how", "-")] = _how.get(_p.get("how", "-"), 0) + 1
check(sum(1 for p in _rp.values() if "why" not in p) >= len(_rp) - 5,
      f"Raster library: QGIS opens nearly every entry natively ({_how})")
_xyz = rl.plan({"id": "a", "name": "A", "type": "tms", "url": "https://t.test/{z}/{x}/{y}.png", "scheme": "tms", "minzoom": 3, "maxzoom": 12})
check(_xyz["provider"] == "wms" and "type=xyz" in _xyz["uri"] and "{-y}" in _xyz["uri"].replace("%7B", "{").replace("%7D", "}")
      and "zmin=3" in _xyz["uri"] and "zmax=12" in _xyz["uri"], "a TMS template: XYZ tiles, rows counted from the bottom ({-y}), its zooms")
_qk = rl.plan({"id": "b", "name": "B", "type": "tms", "url": "https://t.test/a/{quadkey}.jpeg"})
check("why" in _qk or "{q}" in _qk["uri"].replace("%7B", "{").replace("%7D", "}"), "a quadkey template: {q} for QGIS")
_w = rl.plan({"id": "c", "name": "C", "type": "wms", "url": "https://w.test/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=a,b&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png&map=/x.map"})
_wu = _unq(_w["uri"])
check(_w["provider"] == "wms" and "layers=a&layers=b" in _wu and "crs=EPSG:3857" in _wu and "IgnoreGetMapUrl=1" in _wu
      and "type=xyz" not in _wu and "map" in _wu,
      f"a WMS GetMap template: the wms provider, its layers in order, its CRS, a vendor parameter kept, GetMap to the template's host ({_wu})")
_qld = rl.plan(_rentries["aus-qld-dem-hillshade"])
check(_qld["provider"] == "gdal" and _qld["uri"].startswith("<GDAL_WMS><Service name=\"AGS\">")
      and "/ImageServer/exportImage?renderingRule=%7B%22rasterFunction%22%3A%22Hillshade%22%7D</ServerUrl>" in _qld["uri"]
      and "{bbox" not in _qld["uri"] and "<SizeX>134217728</SizeX>" in _qld["uri"],
      "an ImageServer exportImage: GDAL's AGS driver on the template's own exportImage, its renderingRule kept, to its deepest zoom (19)")
_a = rl.plan({"id": "d", "name": "D", "type": "wms", "url": "https://a.test/arcgis/rest/services/X/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&size=256,256&f=image"})
check(_a["provider"] == "arcgismapserver" and "url='https://a.test/arcgis/rest/services/X/MapServer'" in _a["uri"],
      "an ArcGIS MapServer export: the arcgismapserver provider on the MapServer")
_c = rl.plan({"id": "e", "name": "E", "type": "cog", "url": "https://c.test/a.tif"})
check(_c == {"provider": "gdal", "uri": "/vsicurl/https://c.test/a.tif", "name": "E", "how": "GDAL"}, "a COG: GDAL over /vsicurl/")
_pm = rl.plan({"id": "f", "name": "F", "type": "tms", "url": "pmtiles://https://p.test/a.pmtiles/{z}/{x}/{y}"})
_pms = rl.plan({"id": "f", "name": "F", "type": "tms", "url": "pmtiles://https://p.test/a.pmtiles/{z}/{x}/{y}"}, "http://localhost:3400")
check(_pm["archive"] == "https://p.test/a.pmtiles" and _pm["uri"] is None and _pms["how"] == "tile service",
      "a raster PMTiles archive (GDAL's driver reads vector ones only): the tile service, else the plugin's own server")
_g = rl.plan(_rentries["gliht-kiuic1-kmz-grey"])
_gs = rl.plan(_rentries["gliht-kiuic1-kmz-grey"], "http://localhost:3400")
check("why" in _g and _gs["how"] == "tile service" and "/raster-tiles/gliht-kiuic1-kmz-grey/" in _unq(_gs["uri"]),
      "G-LiHT (an app scheme): refused alone, the tile service's /raster-tiles when one is connected")
_ii = rl.plan(_rentries["custom-basemap-cat-cat-allmaps--ac79c53138d6b057"])
check(_ii["how"] == "Allmaps tile server" and "allmaps.xyz" in _ii["uri"], "a IIIF map: Allmaps' tile server as XYZ")
_wm = rl.plan({"id": "g", "name": "G", "type": "wmts", "url": "https://m.test/wmts?SERVICE=WMTS&REQUEST=GetTile&LAYER=L&TILEMATRIXSET=LAMB93&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"})
check(_wm["provider"] == "gdal" and _wm["uri"].startswith("WMTS:https://m.test/wmts?SERVICE=WMTS&REQUEST=GetCapabilities,layer=L,tilematrixset=LAMB93"),
      "a WMTS in another matrix set: GDAL's WMTS driver on its capabilities")
_tj = rl.plan({"id": "j", "name": "J", "type": "tilejson", "url": "https://tj.test/tiles.json"}, None,
              lambda u: b'{"tiles": ["https://tj.test/{z}/{x}/{y}.png"], "maxzoom": 16}')
check(_tj["how"] == "XYZ (TileJSON)" and "tj.test" in _tj["uri"] and "zmax=16" in _tj["uri"], "a TileJSON: XYZ of the tiles it names")
check("why" in rl.plan({"id": "h", "name": "H", "type": "image", "url": "https://x/a.png"}) and
      "why" in rl.plan({"id": "i", "name": "I", "type": "tms", "url": "https://x/{z}/{x}/{y}.png?key={API_KEY}"}),
      "a picture placed by its corners, a keyed source: refused, said why")
check("why" in rl.plan(_rentries["stadia-stamen-watercolor"]), "a domain-locked source (Stadia: 401 off the app's sites): refused, said why")
# The panel: the select lists them; Add puts a layer in the group (an XYZ
# layer is valid without a request).
check(dock.raster_pick.count() >= len(_rentries), "the panel's Raster library select lists every entry")
_RProject.instance().clear()
spin(50)
_first_xyz = next(i for i, e in _rentries.items() if e.get("type") == "tms" and str(e.get("url", "")).startswith("https://") and "{z}" in e["url"])
_added = dock.add_raster(_first_xyz)
_layer = _added[0] if _added else None
_grp = _RProject.instance().layerTreeRoot().findGroup(rl.GROUP)
check(isinstance(_layer, _RLayer) and _layer.isValid() and _layer.providerType() == "wms" and _grp is not None
      and _layer.customProperty(rl.PROP) == _first_xyz, f"Add: {_first_xyz} as a native XYZ layer in \"{rl.GROUP}\"")
check(dock.add_raster(_first_xyz) == _added, "Add again: the layer already there, not a second one")
_RProject.instance().clear()
spin(50)
