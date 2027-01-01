# Run by test_panel_units.py (exec, in its namespace: `dock`, `canvas`,
# `check`, `spin`). 0.12.11: the River REM (the app's appMode=rem) as a row
# of the panel, under the Python backend computed by live/rem.py. Offline: a
# valley whose floor rises 0.5 m a kilometre away from a straight river (its
# water falling 1 m a kilometre downstream) as a fake elevation source, and
# OpenStreetMap's answer stubbed. The same valley as tile-server/test.mjs.
import math as _m
import urllib.error as _ue

import numpy as _np

from iconem_terrain_viewer import python_backend as _pyb
from iconem_terrain_viewer.live import modes as _modes, ramps as _ramps, rem as _rem

# -- the row, and the Python backend's names for its settings ------------------
_reg = _pyb.registry()
check("rem" in dock.rows, "River REM: a row of the panel (its own section, the layer tree's Relief Visualization group)")
_rrow = dock.rows.get("rem")
_rkeys = set(_rrow.settings) if _rrow is not None else set()
check({"remRiver", "remRiverName", "remMax", "remColorRamp", "remStretch"} <= _rkeys and not ({"remShowLine", "remContours"} & _rkeys),
      f"River REM: the service's settings, not the map's display ones ({len(_rkeys)})")
check(_pyb.py_mode("rem", None, _reg) == "rem" and _pyb.py_forms("rem", {"colour", "values"}, _reg) == {"colour", "values"},
      "River REM: computed by the Python backend, Color and Values")
_py, _o = _pyb.py_opts("rem", {"remRiver": "named", "remRiverName": "Loire", "remMax": 5, "remColorRamp": "rem-magma",
                               "remInterp": "jfa", "remBlend": 0.5, "remWaterways": "all"}, None, _reg)
check(_py == "rem" and _o == {"river": "named", "riverName": "Loire", "remMax": "5", "remColorRamp": "rem-magma", "waterways": "all"},
      f"River REM: the panel's settings in live/'s names, the GPU's jump flood and the defaults left out ({_o})")
check(not _pyb.unsupported_settings("rem", list(_rkeys), _reg), "River REM: no setting greyed under the Python backend")

# -- the pieces ----------------------------------------------------------------------
check(_rem.region_of(13, 4168, 2888) == (10, 521, 361) and _rem.region_of(9, 260, 180) == (9, 260, 180)
      and _rem.region_of(7, 65, 45) is None, "River REM: a tile's region (zoom 10, the tile at 8 and 9, none below)")
_box = _rem.search_box((10, 521, 361))
check(_box[0] < _rem.lng_of(521, 10) and _box[2] > _rem.lng_of(522, 10), "River REM: the rivers asked for the region grown")
_dec = _rem.decode_lines("_p~iF~ps|U_ulLnnqC_mqNvxq`@")
check(len(_dec) == 1 and _np.allclose(_dec[0], [(-120.2, 38.5), (-120.95, 40.7), (-126.453, 43.252)]),
      "River REM: a drawn line read from the app's remLine (Google's polyline example)")
_j = _rem.join_ways([[(0, 0), (1, 0)], [(2, 0), (3, 0)], [(1, 0), (2, 0)]])
check(_j == [[(0, 0), (1, 0), (2, 0), (3, 0)]], f"River REM: ways joined end to start ({_j})")
# lib/river-rem.ts fillNameGaps: the unnamed way between two reaches of the
# Red River takes its name; a tributary meeting at a confluence does not.
_ways = [{"id": 1, "name": "", "kind": "river", "coords": [(0, 0), (1, 0)], "tags": 2},
         {"id": 2, "name": "Red", "kind": "river", "coords": [(1, 0), (2, 0)], "tags": 9},
         {"id": 3, "name": "", "kind": "river", "coords": [(5, 5), (2, 0)], "tags": 2},
         {"id": 4, "name": "", "kind": "river", "coords": [(2, 0), (3, 0)], "tags": 2}]
_filled = _rem.fill_name_gaps(_ways)
check([w["name"] for w in _filled] == ["Red", "Red", "", ""],
      f"River REM: an unnamed way carrying a named river takes its name, not past a confluence ({[w['name'] for w in _filled]})")
_rv = _rem.merge_waterways(_filled)
_red = next(r for r in _rv if r["name"] == "Red")
check(_red["tags"] == 9 and _red["lines"] == [[(0, 0), (1, 0), (2, 0)]] and _rem.choose_river_lines(_rv, "main") == _red["lines"]
      and _rem.choose_river_lines(_rv, "longest") == _red["lines"],
      "River REM: the named river joined across the gap, picked over a longer unnamed way (named rivers first)")
_c = _rem.clip_line([(-1.0, 0.5), (2.0, 0.5)], (0.0, 0.0, 1.0, 1.0))
check(len(_c) == 1 and _np.allclose(_c[0], [(0.0, 0.5), (1.0, 0.5)]), "River REM: a line clipped to the box")
check(list(_rem.clean_profile(_np.array([5.0, 4.0, 6.0, _np.nan, 3.0]), "min"))[:3] == [5.0, 4.0, 4.0],
      "River REM: the levels never rise downstream (running minimum)")
_fit = _rem.clean_profile(_np.array([5.0, 4.0, 6.0, 3.0]), "fit")
check(_np.allclose(_fit, [5.0, 5.0, 5.0, 3.0]), f"River REM: the monotone fit pools a rise ({list(_fit)})")
_stair = _np.repeat([10.0, 9.0, 8.0], 10)
_ramp = _rem.ramp_profile(_stair)
check(_np.all(_np.diff(_ramp) <= 1e-9) and _ramp[0] == 10.0 and _ramp[-1] == 8.0 and len(_np.unique(_np.round(_ramp, 4))) > 10,
      "River REM: a staircase read as a ramp")
_q = _np.round(_np.linspace(0, 20, 256 * 256).reshape(256, 256) * 2) / 2
check(abs(_rem.quantization_step(_q) - 0.5) < 1e-9 and _rem.quantization_step(_q + _np.random.default_rng(1).random(_q.shape) * 0.01) == 0,
      "River REM: a rounded DEM's step found, a float one has none")
_dq = _rem.dequantize(_np.pad(_q, 48, mode="edge"), 0.5)[48:-48, 48:-48]
check(_np.abs(_dq - _q).max() <= 0.25 + 1e-9 and len(_np.unique(_np.round(_dq, 3))) > 200,
      "River REM: the staircase smoothed within half a step")
_paint = _ramps.mode_paint("rem", {"remColorRamp": "rem-magma"})
# lib/river-rem.test.ts: the same three stops under the ramp.
_below, _paint = _paint[:3], _paint[3:]
check([round(v, 6) for v, _ in _below] == [-5.0, -0.8, -0.4] and _below[0][1] == (107, 86, 58, 1)
      and _below[1][1] == (201, 180, 138, 1) and _below[2][1] == _paint[0][1]
      and [round(v, 6) for v, _ in _ramps.rem_below_stops(-2, 10, None)] == [-7.0, -2.8, -2.4]
      and [round(v, 6) for v, _ in _ramps.rem_below_stops(0, 2, None)] == [-1.0, -0.4, -0.2],
      "River REM: ground below the river in sand tones, the water keeping the ramp's first colour")
check(_paint is not None and len(_paint) == 33 and abs(_paint[0][0]) < 1e-9 and abs(_paint[-1][0] - 10) < 1e-6
      and _paint[0][1][:3] == (252, 253, 191) and _paint[16][0] < 2.5,
      f"River REM: the ramp over 0..10 m on the log stretch, most of it in the first metres (half way at {_paint[16][0]:.2f} m)")
_inv = _ramps.mode_paint("rem", {"remColorRamp": "rem-magma", "remInvertColorRamp": "true", "show": "elevation", "remElevMin": 100, "remElevMax": 200})
check(_inv[0][0] == 100 and _inv[0][1][:3] == (0, 0, 4), "River REM: inverted, and the Elevation display over its own range")

# -- a valley, end to end ----------------------------------------------------------
_Z, _LNG, _LAT = 13, 3.333, 46.565
_n = 2 ** _Z
_TX = int((_LNG + 180) / 360 * _n)
_r = _m.radians(_LAT)
_TY = int((1 - _m.log(_m.tan(_r) + 1 / _m.cos(_r)) / _m.pi) / 2 * _n)
_RIVER = _rem.lng_of(_TX + 0.5, _Z)
_OTHER = _RIVER + 0.1
_KM = 111.32 * _m.cos(_m.radians(_LAT))


def _ground(lng, lat):
    water = 100 + (lat - _LAT) * 111.32
    near = lng < (_RIVER + _OTHER) / 2
    return water + _np.where(near, 0.5 * _np.abs(lng - _RIVER) * _KM, 5 + 0.5 * _np.abs(lng - _OTHER) * _KM)


class _FakeDem:
    spec = {"size": 256, "maxzoom": 14, "url": "fake://valley"}

    def tile(self, z, x, y):
        k = _np.arange(256) + 0.5
        lng = (x + k / 256) / 2 ** z * 360 - 180
        lat = _np.degrees(_np.arctan(_np.sinh(_np.pi * (1 - 2 * (y + k / 256) / 2 ** z))))
        return _ground(lng[None, :], lat[:, None]).astype(_np.float32)


class _Grid:
    def __init__(self, dem, z, x, y):
        self.dem, self.z, self.x, self.y = dem, z, x, y

    def __call__(self, halo):
        t = self.dem.tile(self.z, self.x, self.y)
        return t if halo == 0 else _np.pad(t, halo, mode="edge")


_asked = {"n": 0, "busy": False}


def _way(i, name, lng, half, facts):
    # The Teststream the longer, the Other the better described: the main river.
    return {"way": {"value": f"https://www.openstreetmap.org/way/{i}"}, "kind": {"value": "river"}, "name": {"value": name},
            "facts": {"value": str(facts)}, "wkt": {"value": f"LINESTRING({lng} {_LAT + half},{lng} {_LAT},{lng} {_LAT - half})"}}


def _post(url, body, accept=None):
    _asked["n"] += 1
    if _asked["busy"]:
        raise _ue.HTTPError(url, 429, "Too Many Requests", None, None)
    return {"results": {"bindings": [_way(1, "Teststream", _RIVER, 0.6, 12), _way(2, "Other", _OTHER, 0.4, 20)]}}


_real_post = _rem._post
_rem._post = _post
_rem.WATERWAYS.clear()
_rem.CELLS.clear()
_rem.TRENDS.clear()
try:
    import time as _t
    _dem = _FakeDem()
    check(_modes.DEFAULTS["rem"]["river"] == "main", "River REM: the main river by default, as the app")
    _o = dict(_modes.DEFAULTS["rem"], river="all")
    _g = _Grid(_dem, _Z, _TX, _TY)
    _t0 = _t.perf_counter()
    _modes.prefetch("rem", _g, _o)
    _ms = (_t.perf_counter() - _t0) * 1000
    _v = _modes.values("rem", _g, 1.0, _o)
    _one = int(round(128 + (1 / _KM) / (_rem.lng_of(_TX + 1, _Z) - _rem.lng_of(_TX, _Z)) * 256))
    check(_v.shape == (256, 256) and abs(float(_v[128, 128])) < 0.15, f"River REM: 0 m at the river ({_v[128, 128]:.3f})")
    check(abs(float(_v[128, _one]) - 0.5) < 0.15, f"River REM: 0.5 m a kilometre out ({_v[128, _one]:.3f})")
    check(abs(float(_v[10, _one] - _v[245, _one])) < 0.1, "River REM: the water's fall downstream taken out")
    check(_asked["n"] == 1, "River REM: one waterway query for the river cell")
    _modes.values("rem", _Grid(_dem, _Z, _TX + 1, _TY), 1.0, _o)
    check(_asked["n"] == 1 and _rem.STATS["builds"] == 1, "River REM: a neighbour in the region reuses its trend")
    _named = _modes.values("rem", _g, 1.0, dict(_o, river="named", riverName="Other"))
    check(abs(float(_named[128, 128]) + 5) < 0.3, f"River REM: a named river alone shapes the trend ({_named[128, 128]:.2f} m)")
    check(_np.isnan(_modes.values("rem", _g, 1.0, dict(_o, river="named", riverName="Nope"))).all(),
          "River REM: no such river, nothing drawn")
    # The main and the longest river, picked once per river cell (zoom 8):
    # the region west (520), which neither river crosses, reads the main one too.
    _mo = dict(_o, river="main")
    _main = _modes.values("rem", _g, 1.0, _mo)
    check(abs(float(_main[128, 128]) + 5) < 0.3, f"River REM: the main river, the Other ({_main[128, 128]:.2f} m)")
    _long = _modes.values("rem", _g, 1.0, dict(_o, river="longest"))
    check(abs(float(_long[128, 128])) < 0.15, f"River REM: the longest river, the Teststream ({_long[128, 128]:.2f} m)")
    _west = _modes.values("rem", _Grid(_dem, _Z, _TX - 8, _TY), 1.0, _mo)
    _want = 0.5 * abs(_rem.lng_of(_TX - 8 + 0.5, _Z) - _RIVER) * _KM - 5
    check(abs(float(_west[128, 128]) - _want) < 0.5,
          f"River REM: a region the river does not cross reads the cell's main river ({_west[128, 128]:.2f} m, {_want:.2f} wanted)")
    check(_rem.river_cell((10, 521, 361)) == (8, 130, 90) and _asked["n"] == 1,
          "River REM: one river cell, one waterway query, whatever the river picked")
    check(_np.isnan(_modes.values("rem", _Grid(_dem, 7, _TX >> 6, _TY >> 6), 1.0, _o)).all(), "River REM: nothing below zoom 8")
    _abs = _modes.values("rem", _g, 1.0, dict(_o, show="elevation"))
    check(abs(float(_abs[128, 128]) - float(_dem.tile(_Z, _TX, _TY)[128, 128])) < 1e-3, "River REM: the Elevation display, the terrain's heights")
    for _method in ("idw", "nearest"):
        _vm = _modes.values("rem", _g, 1.0, dict(_o, interp=_method))
        check(abs(float(_vm[128, 128])) < 0.3 and _np.isfinite(_vm).all(), f"River REM: the {_method} trend ({_vm[128, 128]:.2f} m at the river)")
    # The jump flood (no scipy) labels as the distance transform does.
    _seeds = _np.full((300, 200), -1, _np.int32)
    _rng = _np.random.default_rng(3)
    for _i in range(40):
        _seeds[_rng.integers(0, 300), _rng.integers(0, 200)] = _i
    _a, _b = _rem._labels_jfa(_seeds), _rem.label_nearest_seed(_seeds)
    _yy, _xx = _np.mgrid[0:300, 0:200]
    _pos = {int(_seeds[y, x]): (y, x) for y, x in zip(*_np.nonzero(_seeds >= 0))}
    _da = _np.array([[_m.hypot(y - _pos[l][0], x - _pos[l][1]) for x, l in enumerate(row)] for y, row in enumerate(_a)])
    _db = _np.array([[_m.hypot(y - _pos[l][0], x - _pos[l][1]) for x, l in enumerate(row)] for y, row in enumerate(_b)])
    check(_np.mean(_a == _b) > 0.98 and _np.abs(_da - _db).max() < 1.5,
          f"River REM: the numpy jump flood labels as the distance transform ({_np.mean(_a == _b):.3f} the same)")
    # A busy OpenStreetMap: an error, not a cached empty region; asked again after.
    _asked["busy"] = True
    _busy = None
    try:
        _modes.values("rem", _g, 1.0, dict(_o, waterways="all"))
    except _rem.RemBusy as _e:
        _busy = _e
    check(_busy is not None and "busy" in str(_busy), "River REM: busy servers reported")
    _asked["busy"] = False
    check(_np.isfinite(_modes.values("rem", _g, 1.0, dict(_o, waterways="all"))).any(), "River REM: asked again once they answer")
    # Coloured as the tile service draws it: the river the ramp's first colour.
    _col = _modes.colour("rem", _v, dict(_o, remColorRamp="rem-magma"))
    check(_col.shape == (256, 256, 4) and abs(int(_col[128, 128, 0]) - 252) < 6 and abs(int(_col[128, 128, 2]) - 191) < 12
          and _col[128, 128, 3] == 255, f"River REM: drawn with rem-magma, the river #fcfdbf ({tuple(_col[128, 128])})")
    print(f"  River REM: first tile of a region {_ms:.0f} ms (the fake source computes its tiles in Python)")
finally:
    _rem._post = _real_post
    _rem.WATERWAYS.clear()
    _rem.CELLS.clear()
    _rem.TRENDS.clear()
