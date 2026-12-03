"""The app's Raster library (lib/custom-sources.json SAMPLE_BASEMAPS_SOURCES,
carried by assets/app_defaults.json as `rasterSources`): its basemaps and
overlays as native QGIS layers, read by QGIS itself, with no service in
between, each with its attribution and its opacity.

| Entry | The QGIS layer |
|---|---|
| tms / xyz template ({z}/{x}/{y}, {-y}, {quadkey}; scheme "tms") | XYZ tiles (the wms provider's type=xyz) |
| wmts GetTile template on the Web Mercator grid (or a tms entry the app draws as XYZ) | XYZ tiles, its TileMatrix/TileRow/TileCol as z/y/x |
| wmts in another matrix set | GDAL's WMTS driver on the capabilities (the LAYER and TILEMATRIXSET of the address) |
| wms GetMap template | A WMS layer (the wms provider: its layers, styles, format and CRS; GetMap sent to the template's host, not the one the capabilities advertise) |
| ArcGIS MapServer/export | The arcgismapserver provider on the service |
| ArcGIS ImageServer/exportImage | GDAL's WMS driver, ArcGIS mini-driver (AGS), on the template's own exportImage: its renderingRule, mosaicRule, noData kept |
| cog, vrt | GDAL over /vsicurl/ |
| pmtiles (raster) | XYZ tiles of the tile service when one is connected, else of the plugin's own 127.0.0.1 server (GDAL's PMTiles driver reads vector archives only) |
| tilejson | XYZ tiles of the address it names (one request when added) |
| iiif (a Georeference Annotation) | XYZ tiles of Allmaps' tile server (allmaps.xyz) |
| gliht://, epsg3395://, epsg4326:// grids | XYZ tiles of the connected tile service's /raster-tiles/{id}/..., when one is connected |

Not added: a picture placed by its corners or a local file (the browser's
alone), a source that needs an API key.

The plan (which provider, which address) is plain Python, tested offline;
the layers need QGIS. As for the Vector library, nothing is live: a layer
added is the project's."""
import json
import re
import urllib.parse
import urllib.request

from . import assets

GROUP = "Raster overlays (library)"
PROP = "terrain_viewer/raster_overlay"  # on a layer: the Library id it shows
GROUP_TITLES = (("relief", "Relief, elevation pictures"), ("snow-weather", "Snow, avalanche and weather"))
ALLMAPS_TILES = "https://allmaps.xyz/{z}/{x}/{y}.png?url="
USER_AGENT = "terrain-viewer-qgis"


def entries():
    """The Library's raster sources, in list order."""
    return list(assets._json("app_defaults.json").get("rasterSources", []))


def grouped(items=None):
    """[(title, [entry])]: basemaps, overlays, then the app's library groups."""
    items = entries() if items is None else items
    known = dict(GROUP_TITLES)
    out = [(title, [e for e in items if e.get("libraryGroup") == gid]) for gid, title in GROUP_TITLES]
    rest = [e for e in items if e.get("libraryGroup") not in known]
    base = [e for e in rest if e.get("role") != "overlay"]
    over = [e for e in rest if e.get("role") == "overlay"]
    return [(t, es) for t, es in [("Basemaps", base), ("Overlays", over)] + out if es]


def label(entry):
    return entry.get("shortName") or entry.get("name") or entry.get("id")


def _get(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def _https(url):
    """A Library address may leave out https:// (as its WMS entries can)."""
    return url if re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I) else "https://" + url


def xyz_template(url, scheme=None):
    """An app tile template as QGIS's XYZ provider reads it: {quadkey} is {q},
    a TMS row is {-y}, a subdomain the first of a, b, c."""
    t = url.replace("{quadkey}", "{q}").replace("{s}", "a")
    if scheme == "tms" and "{-y}" not in t:
        t = t.replace("{y}", "{-y}")
    return t


def is_template(url):
    return "{z}" in url and "{x}" in url and ("{y}" in url or "{-y}" in url or "{q}" in url)


def _query(url):
    """(address before ?, {lowercase key: (key, value)}) of a URL."""
    base, _, qs = url.partition("?")
    return base, {k.lower(): (k, v) for k, v in urllib.parse.parse_qsl(qs, keep_blank_values=True)}


WMS_KEYS = {"service", "request", "version", "layers", "styles", "format", "transparent", "crs", "srs", "bbox", "width", "height"}


def wms_uri(url):
    """A WMS GetMap template as the wms provider's address: its layers,
    styles, format and CRS; any other parameter kept on the url."""
    base, q = _query(url)
    get = lambda k, d="": q.get(k, (k, d))[1]  # noqa: E731
    layers = [x for x in get("layers").split(",") if x]
    if not layers:
        return None
    styles = get("styles").split(",") if get("styles") else []
    crs = get("crs") or get("srs") or "EPSG:3857"
    if crs.upper() == "CRS:84":
        crs = "EPSG:4326"
    extra = [(k, v) for lk, (k, v) in q.items() if lk not in WMS_KEYS and "{" not in v]
    service = base + ("?" + urllib.parse.urlencode(extra) if extra else "")
    # IgnoreGetMapUrl: GetMap goes to the template's own address. A server
    # may advertise another host in its capabilities that the app never
    # asks: Lantmäteriet's minkarta.lantmateriet.se names
    # maps.lantmateriet.se/hojdmodell/wms/v1.1/, which answers 401 without
    # an account, so QGIS drew nothing (2026-12-02).
    parts = [("IgnoreGetFeatureInfoUrl", "1"), ("IgnoreGetMapUrl", "1"), ("contextualWMSLegend", "0"), ("crs", crs), ("dpiMode", "7"),
             ("format", get("format") or "image/png")]
    parts += [("layers", name) for name in layers]
    parts += [("styles", styles[i] if i < len(styles) else "") for i in range(len(layers))]
    parts += [("url", service)]
    return encode(parts)


AGS_DROPPED = {"bbox", "bboxsr", "imagesr", "size", "format", "transparent", "f", "layers", "dpi"}


def _xml(text):
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def ags_xml(url, zmax=22):
    """An ArcGIS ImageServer/exportImage template as a GDAL WMS dataset
    (the AGS mini-driver): the template's own parameters but the box,
    size, CRS and format, which the driver adds per block (imageSR and
    bboxSR 3857, 256 px blocks, the Web Mercator world at the entry's
    deepest zoom, GDAL's overviews above). The arcgismapserver provider
    reads an ImageServer's tile cache instead (an elevation service's
    cache is LERC elevation, "Returned image is flawed") and drops a
    renderingRule, so a hillshade function never applied (2026-12-02)."""
    base, q = _query(url)
    fmt = q.get("format", ("", "png"))[1] or "png"
    transparent = q.get("transparent", ("", "true"))[1] or "true"
    layers = q.get("layers", ("", ""))[1]
    # A renderingRule is JSON (braces); only a template's placeholders go.
    keep = [(k, v) for lk, (k, v) in q.items() if lk not in AGS_DROPPED and not re.fullmatch(r"\{[\w-]+\}", v)]
    server = base + "?" + urllib.parse.urlencode(keep, quote_via=urllib.parse.quote)
    size = 256 * 2 ** max(0, min(22, int(zmax)))
    w = 20037508.342789244
    return ("<GDAL_WMS>"
            f'<Service name="AGS"><ServerUrl>{_xml(server)}</ServerUrl><BBoxOrder>xyXY</BBoxOrder><SRS>3857</SRS><CRS>EPSG:3857</CRS>'
            f"<ImageFormat>{_xml(fmt)}</ImageFormat><Transparent>{_xml(transparent)}</Transparent>"
            + (f"<Layers>{_xml(layers)}</Layers>" if layers else "") + "</Service>"
            f"<DataWindow><UpperLeftX>{-w}</UpperLeftX><UpperLeftY>{w}</UpperLeftY><LowerRightX>{w}</LowerRightX><LowerRightY>{-w}</LowerRightY>"
            f"<SizeX>{size}</SizeX><SizeY>{size}</SizeY></DataWindow>"
            "<Projection>EPSG:3857</Projection><BandsCount>4</BandsCount><BlockSizeX>256</BlockSizeX><BlockSizeY>256</BlockSizeY>"
            f"<MaxConnections>4</MaxConnections><Timeout>30</Timeout><UserAgent>{USER_AGENT}</UserAgent>"
            "<ZeroBlockHttpCodes>204,404</ZeroBlockHttpCodes><ZeroBlockOnServerException>true</ZeroBlockOnServerException>"
            "</GDAL_WMS>")


def encode(parts):
    """[(key, value)] as a provider address, encoded by QGIS
    (QgsDataSourceUri: a url's own & kept) when QGIS is there."""
    try:
        from qgis.core import QgsDataSourceUri
    except ImportError:
        return "&".join(f"{k}={urllib.parse.quote(str(v), safe=':/{}?=,')}" for k, v in parts)
    uri = QgsDataSourceUri()
    # A key given again (layers, styles) is a multimap entry, which QGIS
    # lists newest first: set in reverse, they come out in their order.
    keys = {}
    for k, v in parts:
        keys.setdefault(k, []).append(str(v))
    for k, vs in keys.items():
        for v in reversed(vs):
            uri.setParam(k, v)
    return bytes(uri.encodedUri()).decode("utf-8")


def plan(entry, service=None, fetch=_get):
    """The QGIS layer an entry becomes: {"provider", "uri", "name", "how"},
    or {"why"} when QGIS cannot open it here. `service`: the connected tile
    service's address, for what QGIS has no reader of (the app's schemes,
    the grids that are not Web Mercator). `fetch(url) -> bytes`: a
    TileJSON."""
    name = entry.get("name") or entry.get("id")
    url = str(entry.get("url") or "").strip()
    typ = entry.get("type")
    zmin, zmax = int(entry.get("minzoom") or 0), int(entry.get("maxzoom") if entry.get("maxzoom") is not None else 22)
    via_service = ({"provider": "wms", "uri": xyz_uri(f"{service.rstrip('/')}/raster-tiles/{urllib.parse.quote(entry['id'], safe='')}/{{z}}/{{x}}/{{y}}.png", zmin, zmax),
                    "name": name, "how": "tile service"} if service and entry.get("id") else None)
    if typ in ("image", "image-local", "cog-local"):
        return {"why": "a picture placed by its corners or a local file is drawn by the app alone"}
    if entry.get("apiKey") or re.search(r"\{API_KEY\}|\{key\}|\$\{", url):
        return {"why": "this source needs an API key"}
    if entry.get("domainLocked"):
        return {"why": "the provider authorizes the app's own sites by domain (401 in QGIS)"}
    if typ == "iiif":
        if not url.startswith(("http://", "https://")):
            return {"why": "a IIIF map is given by its annotation's address"}
        return {"provider": "wms", "uri": xyz_uri(ALLMAPS_TILES + urllib.parse.quote(url, safe=""), zmin, zmax), "name": name,
                "how": "Allmaps tile server"}
    m = re.match(r"^(pmtiles|epsg3395|epsg4326|gliht)://(.*)$", url, re.I)
    scheme = m.group(1).lower() if m else None
    if scheme == "pmtiles":
        # GDAL's PMTiles driver reads vector archives only ("Tile type PNG
        # not handled by the driver", GDAL 3.13): a raster archive is read
        # by the tile service, else by the plugin's own 127.0.0.1 server
        # (live/pmtiles.py, the Vector library's route for Overture), drawn
        # while the panel is open.
        archive = re.sub(r"/\{z\}/\{x\}/\{y\}$", "", m.group(2))
        if via_service:
            return via_service
        if archive.startswith("https://"):
            return {"provider": "wms", "uri": None, "archive": archive, "zmin": zmin, "zmax": zmax, "name": name, "how": "plugin server (PMTiles)"}
        return {"why": "a PMTiles archive over https only"}
    if scheme in ("epsg3395", "epsg4326", "gliht"):
        what = {"gliht": "NASA G-LiHT's KMZs (the app's gliht:// scheme)", "epsg3395": "tiles cut in World Mercator",
                "epsg4326": "tiles on the geographic grid"}[scheme]
        return via_service or {"why": f"{what}: QGIS reads them through a tile service (connect one)"}
    if re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I) and not url.lower().startswith(("http://", "https://")):
        return {"why": "the address is not http(s)"}
    url = _https(url)
    low = url.lower()
    if typ == "cog" or re.search(r"\.(tiff?|vrt)(\?|$)", low):
        return {"provider": "gdal", "uri": "/vsicurl/" + url, "name": name, "how": "GDAL"}
    if typ == "tilejson" or (low.endswith(".json") and not is_template(url)):
        tj = json.loads(fetch(url))
        tiles = (tj.get("tiles") or [None])[0]
        if not tiles:
            return {"why": "the TileJSON lists no tiles"}
        return {"provider": "wms", "uri": xyz_uri(xyz_template(tiles, tj.get("scheme")), tj.get("minzoom", zmin), tj.get("maxzoom", zmax)),
                "name": name, "how": "XYZ (TileJSON)"}
    arc = re.search(r"^(.*?/(MapServer|ImageServer))/(export|exportImage)\b", url, re.I)
    if arc and arc.group(2).lower() == "imageserver":
        return {"provider": "gdal", "uri": ags_xml(url, zmax), "name": name, "how": "ArcGIS (GDAL AGS)"}
    if arc:
        fmt = "PNG32"
        # The layer the export names (layers=show:1), else all of them.
        shown = re.search(r"[?&]layers=show:(\d+)", url, re.I)
        lyr = shown.group(1) if shown else ""
        return {"provider": "arcgismapserver", "uri": f"crs='EPSG:3857' format='{fmt}' layer='{lyr}' url='{arc.group(1)}'", "name": name,
                "how": "ArcGIS"}
    # A template the app draws as XYZ (a WMTS GetTile among them) is XYZ here too.
    if typ in ("tms", "xyz") and is_template(url):
        return {"provider": "wms", "uri": xyz_uri(xyz_template(url, entry.get("scheme")), zmin, zmax), "name": name,
                "how": "XYZ (WMTS)" if "wmts" in low else "XYZ"}
    if typ == "wmts" or re.search(r"[?&]service=wmts\b", low):
        t = re.sub(r"\{TileMatrix\}", "{z}", url, flags=re.I)
        t = re.sub(r"\{TileRow\}", "{y}", t, flags=re.I)
        t = re.sub(r"\{TileCol\}", "{x}", t, flags=re.I)
        if is_template(t) and re.search(r"TILEMATRIXSET=(PM(_\d+_\d+)?|GoogleMapsCompatible|WebMercatorQuad|EPSG:3857|3857)(&|$)", t, re.I):
            return {"provider": "wms", "uri": xyz_uri(xyz_template(t), zmin, zmax), "name": name, "how": "XYZ (WMTS)"}
        # Any other matrix set: GDAL's WMTS driver on the capabilities, the
        # layer and matrix set the address names.
        base, q = _query(url)
        layer = q.get("layer", ("", ""))[1]
        if layer and "{" not in base:
            tms = q.get("tilematrixset", ("", ""))[1]
            caps = f"{base}?SERVICE=WMTS&REQUEST=GetCapabilities"
            return {"provider": "gdal", "uri": f"WMTS:{caps},layer={layer}" + (f",tilematrixset={tms}" if tms else ""), "name": name,
                    "how": "GDAL WMTS"}
        return via_service or {"why": "a WMTS outside the Web Mercator grid: open it from QGIS's WMS/WMTS browser"}
    if typ == "wms" or re.search(r"[?&](service=wms|request=getmap)\b|\{bbox-epsg-3857\}", low):
        if re.search(r"[?&]service=wcs\b|[?&]request=getcoverage\b", low):
            return via_service or {"why": "a WCS coverage: Raw elevation inputs open those"}
        uri = wms_uri(url)
        return {"provider": "wms", "uri": uri, "name": name, "how": "WMS"} if uri else (via_service or {"why": "a WMS address with no LAYERS"})
    if is_template(url):
        return {"provider": "wms", "uri": xyz_uri(xyz_template(url, entry.get("scheme")), zmin, zmax), "name": name, "how": "XYZ"}
    return via_service or {"why": f"an address QGIS does not open as it is ({typ})"}


def xyz_uri(template, zmin=0, zmax=22):
    """The wms provider's XYZ address."""
    return encode([("type", "xyz"), ("url", template), ("zmin", int(zmin)), ("zmax", int(zmax))])


def make_layer(entry, service=None, fetch=_get):
    """(layer, problem): the entry as a QGIS raster layer, or None and why."""
    from qgis.core import QgsRasterLayer
    from .vector_library import credit
    try:
        p = plan(entry, service, fetch)
    except Exception as e:  # noqa: BLE001 - a TileJSON that does not answer
        return None, f"{label(entry)}: {e}"
    if "why" in p:
        return None, f"{label(entry)}: {p['why']}"
    uri = p["uri"]
    if uri is None and p.get("archive"):  # the plugin's own server: its address now
        from .live.server import LiveServer
        uri = xyz_uri(LiveServer.instance().pmtiles_url(p["archive"]).replace(".pbf?", ".png?"), p["zmin"], p["zmax"])
    layer = QgsRasterLayer(uri, p["name"], p["provider"])
    if not layer.isValid():
        return None, f"{label(entry)}: QGIS did not open it ({p['how']}: {layer.error().summary()[:200]})"
    layer.setCustomProperty(PROP, entry["id"])
    if entry.get("opacity") is not None and layer.renderer() is not None:
        layer.renderer().setOpacity(max(0.0, min(1.0, float(entry["opacity"]) / 100.0)))
    credit(layer, entry)
    return layer, None


def add(entry, project=None, before_insert=None, service=None, fetch=_get):
    """The entry added to the project, in the group "Raster overlays
    (library)" at the top of the layer tree (an overlay above, a basemap
    at the group's bottom). Returns ([layer], [problem]); an entry already
    there is only made visible."""
    from qgis.core import QgsProject, QgsLayerTreeGroup
    project = project or QgsProject.instance()
    tree = project.layerTreeRoot()
    have = [lyr for lyr in project.mapLayers().values() if lyr.customProperty(PROP) == entry["id"]]
    if have:
        for lyr in have:
            node = tree.findLayer(lyr.id())
            while node is not None and hasattr(node, "setItemVisibilityChecked"):
                node.setItemVisibilityChecked(True)
                node = node.parent()
        return have, []
    layer, problem = make_layer(entry, service, fetch)
    if layer is None:
        return [], [problem]
    if before_insert is not None:
        before_insert()
    group = next((c for c in tree.children() if isinstance(c, QgsLayerTreeGroup) and c.name() == GROUP), None)
    if group is None:
        group = tree.insertGroup(0, GROUP)
    project.addMapLayer(layer, False)
    if entry.get("role") == "overlay":
        group.insertLayer(0, layer)
    else:
        group.addLayer(layer)
    return [layer], []
