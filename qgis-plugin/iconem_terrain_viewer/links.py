"""An app link read the way the app reads it, with no tile service: every URL
parameter the link leaves out takes the app's default (assets/app_defaults.json,
from QUERY_STATE_PARSERS in components/TerrainViewer.tsx), so
showTerrainAnalysis=true alone shows the slope (showSlope defaults to true)
and showReliefVisualization=true alone the local relief model (showLrm
defaults to true), and the hillshade is on unless the link says
showHillshade=false.

The Python backend reads links with this; every backend takes the basemap
from it: the Basemap row's choices (the app's built-in basemaps), a link's
basemap (showRasterBasemap=true: the view's), and the XYZ layer of either."""
import re
from urllib.parse import urlencode

from . import assets
from .service import query_dict

# The app's basemap when a link names none it can draw (its default).
DEFAULT_BASEMAP = "esri"


def app_defaults():
    """{parameter: default} of the app's URL parameters."""
    return assets._json("app_defaults.json").get("defaults", {})


def builtin_basemaps():
    """{id: {id, name, url, maxzoom, apiKey?}}: the app's basemaps with a
    fixed address (lib/basemap-sources.ts)."""
    return {b["id"]: b for b in assets._json("app_defaults.json").get("basemaps", [])}


def building_sources():
    """The Library's vector sources the building shadows can read (tiles
    with a height field), as lib/custom-sources.json has them: [{id, name,
    type, url, sourceLayers, heightField, ...}]."""
    return list(assets._json("app_defaults.json").get("buildingSources", []))


def typed(value, default):
    """A link's value as the type of the app's default ("true" -> True,
    "0.8" -> 0.8); as given when it does not read as that type."""
    if isinstance(default, bool):
        s = str(value).strip().lower()
        if s in ("true", "1", "yes", "on"):
            return True
        if s in ("false", "0", "no", "off", ""):
            return False
        return value
    if isinstance(default, (int, float)):
        try:
            f = float(value)
        except (TypeError, ValueError):
            return value
        return int(f) if f.is_integer() and isinstance(default, int) else f
    return value


# Basemap choices that are not entries of a list: the timeline, the vector
# basemap, no basemap.
BASEMAP_KEYWORDS = ("historical", "osm", "none")


def self_describing(source_id):
    """An id that says by itself what it is, so no list has to hold it, as
    the app's lib/unknown-source-ids.ts reads it: an address (https://,
    layer:<id>, a file's path), a catalog item (custom-basemap-cat-...,
    custom-basemap-allmaps-..., cat-stac-...), an embed slot."""
    s = str(source_id)
    return bool(re.match(r"^[a-z][a-z0-9+.-]*:", s, re.I)) or s.startswith(
        ("/", "\\", "custom-basemap-cat-", "custom-basemap-allmaps-", "cat-", "__embed_"))


def unknown_link_sources(query, knows_terrain, knows_basemap):
    """[(parameter, id)]: the sources of view A a link names that nothing
    knows (a Library entry removed or renamed since the link was written, a
    typo, another browser's own source). `knows_terrain(id)` and
    `knows_basemap(id)` say what the panel's lists hold. The app drops such
    an id with a warning; the panel does the same (dock.open_link)."""
    given = query_dict(query) if isinstance(query, str) else dict(query)
    out = []
    for params, knows in ((("terrainSource", "terrainSourceA"), knows_terrain), (("basemapSource", "basemapSourceA"), knows_basemap)):
        for p in params:
            v = str(given.get(p) or "").strip()
            if v and not self_describing(v) and not knows(v):
                out.append((p, v))
    return out


def unknown_source_messages(unknown):
    """One line per unknown id, naming every parameter that carries it, in
    the app's words."""
    by_id = {}
    for p, v in unknown:
        by_id.setdefault(v, []).append(p)
    return [f"Unknown source \"{v}\" in the link ({', '.join(ps)}): ignored" for v, ps in by_id.items()]


def without_parameters(query, names):
    """A link's query without the parameters named."""
    given = query_dict(query) if isinstance(query, str) else dict(query)
    return urlencode({k: v for k, v in given.items() if k not in set(names)}, safe=",{}/:")


def link_state(query):
    """The app's state for a link's query: its defaults, the link's values
    over them (typed as the defaults), the parameters the app does not know
    kept as given. Returns (state, given): `given`, the link's own values."""
    given = query_dict(query) if isinstance(query, str) else dict(query)
    defaults = app_defaults()
    state = dict(defaults)
    for k, v in given.items():
        state[k] = typed(v, defaults[k]) if k in defaults else v
    return state, given


def truthy(v):
    return v is True or str(v).strip().lower() == "true"


def mode_active(mode, state):
    """A mode is on when every switch of it is (showTerrainAnalysis and
    showSlope for the slope): the link's values over the app's defaults."""
    sw = mode.get("switches") or {}
    return bool(sw) and all(truthy(state.get(k, False)) == bool(v) for k, v in sw.items())


def mode_opacity(mode, state):
    """A mode's opacity as the map draws it: its own (slopeOpacity) times its
    group's (terrainAnalysisOpacity, reliefVisualizationOpacity,
    lightingEffectsOpacity), each the link's or the app's default; None when
    the mode has no opacity parameter."""
    own = mode.get("opacityKey")
    keys = [own] if own else []
    for k in (mode.get("switches") or {}):
        if k.startswith("show"):
            g = k[4].lower() + k[5:] + "Opacity"
            if g != own and g in state and g not in keys:
                keys.append(g)
    keys = [k for k in keys if k in state]
    if not keys:
        return None
    value = 1.0
    for k in keys:
        try:
            value *= max(0.0, min(1.0, float(state[k])))
        except (TypeError, ValueError):
            pass
    return value


def local_view(query, modes):
    """A link read with no service, as the service's /view reads it:
    `modes`, {id: mode} of the panel tree. {"active", "opacity", "params",
    "camera"}: the modes on, each mode's opacity (the link's or the app's
    default), the link's own parameters (the switches left out), the camera
    when the link has one."""
    state, given = link_state(query)
    active = [mid for mid, m in modes.items() if mode_active(m, state)]
    opacity = {}
    for mid, m in modes.items():
        o = mode_opacity(m, state)
        if o is not None:
            opacity[mid] = o
    camera = {k: given[k] for k in ("lat", "lng", "zoom") if given.get(k) not in (None, "")}
    params = {k: v for k, v in given.items() if not k.startswith("show")}
    return {"active": active, "opacity": opacity, "params": params, "camera": camera}


def _xyz(url):
    """The app's tile template as QGIS's XYZ provider reads it ({quadkey} is
    {q} there)."""
    return url.replace("{quadkey}", "{q}")


def is_xyz(url):
    return isinstance(url, str) and url.lower().startswith(("http://", "https://")) and all(
        t in url for t in ("{z}", "{x}", "{y}"))


# A link's parameters a dated or user basemap needs, handed to the tile
# service's /basemap-tiles with it.
BASEMAP_PARAMS = ("basemap", "imagery", "historicalActiveSource", "date", "overlay")


# The basemap's two imagery options (the app's Imagery section: "Remove
# terrain shadows" and "Sharpen imagery"), as the app's URL parameters.
# Each switch with the settings that only count while it is on. A tile
# service applies them (its /basemap-tiles); the Python backend does not.
# deshadowBuildings (beta in the app) is not a control here.
IMAGERY_SWITCHES = {
    "deshadow": ("deshadowShow", "deshadowAz", "deshadowAlt", "deshadowMethod", "deshadowStrength", "deshadowSky",
                 "deshadowDetail"),
    "sharpen": ("sharpenAmount", "sharpenRadius"),
}
IMAGERY_PARAMS = tuple(k for sw, ks in IMAGERY_SWITCHES.items() for k in (sw,) + ks)
IMAGERY_CHOICES = {"deshadowShow": ("corrected", "light", "original"), "deshadowMethod": ("c", "ratio", "log", "full")}
# (low, high) of each number, as the app's sliders and the service clamp them.
IMAGERY_RANGES = {"deshadowAz": (0, 359), "deshadowAlt": (5, 85), "deshadowStrength": (0, 2), "deshadowSky": (0.05, 1.5),
                  "deshadowDetail": (0, 4), "sharpenAmount": (0, 3), "sharpenRadius": (0.5, 4)}
# What a corrected basemap's address carries besides the imagery settings.
IMAGERY_EXTRA = ("terrainSource", "terrainSourceA", "mapboxKey", "maptilerKey", "cesiumIonKey", "hereKey", "imageryUrl",
                 "basemapSource")


def imagery_settings(state=None):
    """The imagery options of a link's state (or of anything that names
    some of them), over the app's defaults: every IMAGERY_PARAMS, typed,
    a number inside its range, a choice that is not one left at its
    default."""
    defaults = app_defaults()
    out = {}
    for k in IMAGERY_PARAMS:
        d = defaults.get(k, False if k in IMAGERY_SWITCHES else 0)
        v = (state or {}).get(k, d)
        if isinstance(v, str):
            v = typed(v, d)
        if k in IMAGERY_SWITCHES:
            v = bool(truthy(v))
        elif k in IMAGERY_CHOICES:
            v = v if v in IMAGERY_CHOICES[k] else d
        else:
            try:
                v = float(v)
            except (TypeError, ValueError):
                v = float(d)
            lo, hi = IMAGERY_RANGES[k]
            v = min(max(v, lo), hi)
            if isinstance(d, int) and not isinstance(d, bool) and k in ("deshadowAz", "deshadowAlt", "deshadowDetail"):
                v = int(round(v))
        out[k] = v
    return out


def _fmt(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float):
        return f"{round(v, 4):g}"
    return str(v)


def imagery_query(settings):
    """The imagery options as URL parameters, the app's way: each switch
    that is on, with its settings that differ from the defaults. Empty when
    both are off (the settings of a switch that is off are not said)."""
    if not settings:
        return {}
    defaults = imagery_settings()
    out = {}
    for sw, ks in IMAGERY_SWITCHES.items():
        if not settings.get(sw):
            continue
        out[sw] = "true"
        for k in ks:
            if k in settings and _fmt(settings[k]) != _fmt(defaults[k]):
                out[k] = _fmt(settings[k])
    return out


def imagery_of_url(url):
    """The imagery options a basemap layer's address carries (a tile
    service's /basemap-tiles with deshadow or sharpen), or None."""
    from urllib.parse import parse_qsl, urlsplit
    if "/basemap-tiles/" not in (url or ""):
        return None
    q = dict(parse_qsl(urlsplit(url).query))
    if not (truthy(q.get("deshadow")) or truthy(q.get("sharpen"))):
        return None
    return imagery_settings(q)


def basemap_choices(keys=None):
    """[(id, name)] of the Basemap row's select: the app's built-in basemaps
    (lib/basemap-sources.ts, in its order), a keyed one (Mapbox, MapTiler,
    HERE) only while the panel holds its key (`keys`, the panel's API keys),
    as the app offers it once its key is set."""
    keys = keys or {}
    return [(b["id"], b["name"]) for b in builtin_basemaps().values() if not b.get("apiKey") or keys.get(b["apiKey"])]


def basemap_label(src):
    """The select's label of a basemap that is not one of its choices: a
    link's XYZ address, dated source or keyed basemap."""
    known = builtin_basemaps().get(src)
    if known is not None:
        return known["name"]
    if is_xyz(src):
        host = src.split("//", 1)[1].split("/", 1)[0]
        return f"XYZ tiles ({host})"
    return f"{src} (from a link)"


def link_basemap(query):
    """The basemap a link shows, or None when it shows none
    (showRasterBasemap false, the app's default): {"source", "opacity",
    "params"}. The source is view A's (basemapSourceA, or basemapSource with
    basemapPerView=false), the app's default ESRI World Imagery when the
    link names none, or an XYZ address (basemapUrl, imageryUrl, or as the
    source); `params`, the link's own basemap parameters (a dated source's
    date), for the tile service; `imagery`, its shadow removal and
    sharpening (imagery_settings: the app's deshadow and sharpen
    parameters)."""
    state, given = link_state(query)
    if not truthy(state.get("showRasterBasemap")):
        return None
    src = next((given[k] for k in ("basemapUrl", "imageryUrl") if is_xyz(given.get(k))), None)
    if src is None:
        src = state.get("basemapSourceA") if truthy(state.get("basemapPerView", True)) else state.get("basemapSource")
    try:
        opacity = max(0.0, min(1.0, float(state.get("rasterBasemapOpacity", 1))))
    except (TypeError, ValueError):
        opacity = 1.0
    return {"source": src or DEFAULT_BASEMAP, "opacity": opacity,
            "params": {k: v for k, v in given.items() if k.startswith(BASEMAP_PARAMS)},
            "imagery": imagery_settings(state)}


def basemap_tiles(src, keys=None, service=None, params=None, imagery=None, extra=None):
    """A basemap as an XYZ layer: (name, XYZ template, max zoom, note), or
    None when not even the default is known. A built-in basemap by its own
    address, with any backend (a keyed one with the panel's key, `keys`); an
    XYZ address as it is; a dated or user source through the tile service's
    /basemap-tiles when there is one (`service`, its address; `params`, the
    link's basemap parameters), else the app's default, ESRI World Imagery,
    said in `note`. With a shadow removal or a sharpening on (`imagery`,
    imagery_settings) and a tile service, any basemap goes through the
    service's /basemap-tiles, which corrects it (`extra`: the terrain
    source whose elevations give the light, and the keys it needs);
    without a service the basemap is drawn as served."""
    keys = keys or {}
    src = src or DEFAULT_BASEMAP
    fix = imagery_query(imagery) if service else {}
    if fix and truthy(fix.get("deshadow")):
        fix.update({k: v for k, v in (extra or {}).items() if v})
    tiles = f"{(service or '').rstrip('/')}/basemap-tiles"
    if is_xyz(src):
        if fix:
            return ("Basemap", f"{tiles}/{{z}}/{{x}}/{{y}}.jpg?{urlencode({'imageryUrl': src, **fix}, safe=',{}/:')}", 22, "")
        return ("Basemap", _xyz(src), 22, "")
    known = builtin_basemaps()
    note = ""
    b = known.get(src)
    if b is not None and b.get("apiKey") and not keys.get(b["apiKey"]):
        note = f"{b['name']} needs a {b['apiKey']}: ESRI World Imagery instead"
        b = None
    if b is None and service and src not in known:
        q = dict(params or {})
        q.setdefault("basemapSourceA", src)
        q.update(fix)
        return (f"Basemap ({src})", f"{service.rstrip('/')}/basemap-tiles/{{z}}/{{x}}/{{y}}.jpg?{urlencode(q, safe=',{}')}", 22, "")
    if b is None:
        if not note:
            note = f"basemap \"{src}\" needs a tile service: ESRI World Imagery instead"
        b = known.get(DEFAULT_BASEMAP)
        if b is None:
            return None
    if fix:
        q = dict(fix)
        if b.get("apiKey"):
            q[b["apiKey"]] = keys.get(b["apiKey"], "")
        return (b["name"], f"{tiles}/{b['id']}/{{z}}/{{x}}/{{y}}.jpg?{urlencode(q, safe=',{}/:')}", int(b.get("maxzoom", 19)), note)
    url = _xyz(b["url"])
    if b.get("apiKey"):
        url = url.replace("{API_KEY}", keys.get(b["apiKey"], ""))
    return (b["name"], url, int(b.get("maxzoom", 19)), note)


def estimate_url(service, src, keys=None, params=None, extra=None, bbox=None, zoom=None):
    """The tile service's /deshadow-estimate for a basemap over a box
    ("Estimate from the image": the sun the imagery was taken under, found
    from the image and the elevations): `bbox`, (west, south, east, north)
    in degrees; `zoom`, the map's zoom (512 px tiles); the rest as
    basemap_tiles. None when the basemap is one the service cannot name (a
    keyed one without its key)."""
    keys = keys or {}
    src = src or DEFAULT_BASEMAP
    q = {"bbox": ",".join(f"{v:.5f}" for v in bbox), "zoom": f"{zoom:.2f}"}
    b = builtin_basemaps().get(src)
    if is_xyz(src):
        q["imageryUrl"] = src
    elif b is not None:
        q["basemapSource"] = b["id"]
        if b.get("apiKey"):
            if not keys.get(b["apiKey"]):
                return None
            q[b["apiKey"]] = keys[b["apiKey"]]
    else:
        q.update(params or {})
        q.setdefault("basemapSourceA", src)
    q.update({k: v for k, v in (extra or {}).items() if v})
    return f"{service.rstrip('/')}/deshadow-estimate?{urlencode(q, safe=',{}/:')}"


def estimate_text(answer):
    """One line for the panel from /deshadow-estimate's answer (the
    service's own words, the app's)."""
    if not isinstance(answer, dict):
        return "No answer"
    if answer.get("message"):
        return str(answer["message"])
    if not answer.get("found"):
        return "No sun found in this view: set the two angles by hand"
    return f"Sun at {answer.get('deshadowAz'):g}°, {answer.get('deshadowAlt'):g}° high"


def basemap(query, keys=None, service=None):
    """The basemap a link shows as an XYZ layer (link_basemap then
    basemap_tiles), or None when it shows none."""
    choice = link_basemap(query)
    return None if choice is None else basemap_tiles(choice["source"], keys, service, choice["params"], choice["imagery"])


def basemap_of_url(url):
    """(source, params) of a basemap layer's XYZ address, to read a saved
    project's basemap back into the Basemap row: a built-in's id, a dated
    source relayed by a tile service (its /basemap-tiles query), else the
    address itself."""
    from urllib.parse import parse_qsl, urlsplit
    for b in builtin_basemaps().values():
        if url.startswith(_xyz(b["url"]).split("{API_KEY}")[0]):
            return b["id"], {}
    if "/basemap-tiles/" in url:
        q = dict(parse_qsl(urlsplit(url).query))
        # A corrected basemap (imagery_of_url reads its options): the source
        # is in the path (a built-in's id) or the query (an address), and
        # what the correction added is not the source's own.
        rest = {k: v for k, v in q.items() if k not in IMAGERY_PARAMS and k not in IMAGERY_EXTRA
                and k != "deshadowBuildings" and not re.search(r"key|token", k, re.I)}
        if is_xyz(q.get("imageryUrl")):
            return q["imageryUrl"], {}
        named = urlsplit(url).path.split("/basemap-tiles/", 1)[1].split("/")[0]
        if named in builtin_basemaps():
            return named, {}
        return q.get("basemapSourceA") or q.get("basemapSource") or DEFAULT_BASEMAP, (rest if imagery_of_url(url) else q)
    return url, {}
