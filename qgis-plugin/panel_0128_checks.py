# Run by test_panel_units.py (exec, in its namespace: `dock`, `canvas`,
# `check`, `spin`). 0.12.8: the source select filtered by typing, the nDSM's
# subtrahend a select of the same list, the nDSM under the Python backend,
# the Vector library's list of entries with a visibility box each, and a
# form kept ticked when its layer changes kind across a backend switch.
# No network.
import numpy as _np

from qgis.core import QgsProject as _P, QgsVectorTileLayer as _VT
from qgis.PyQt.QtCore import Qt as _Qt
from iconem_terrain_viewer import python_backend as _pyb, vector_library as _vl
from iconem_terrain_viewer.live import modes as _modes, ramps as _ramps
from iconem_terrain_viewer.dock import combo_value as _combo_value

_P.instance().clear()
spin(50)
canvas.freeze(True)  # nothing drawn (as panel_overlay_checks.py): no tile asked of a test address

# -- the source select, filtered by typing ------------------------------------
_c = dock.source.completer()
check(_c is not None and _c.filterMode() == _Qt.MatchFlag.MatchContains
      and _c.caseSensitivity() == _Qt.CaseSensitivity.CaseInsensitive and _c.model() is dock.source.model(),
      "source: typing filters the list (any part of a name, any case)")
_c.setCompletionPrefix("lidar hd")
_hits = [_c.completionModel().index(i, 0).data() for i in range(_c.completionCount())]
check(len(_hits) >= 3 and all("lidar hd" in h.lower() for h in _hits), f"source: 'lidar hd' leaves {len(_hits)} items, each with it")
dock.set_source("mapterhorn")
_before = dock.current_source()
dock.source.setEditText("zzqq")
dock._source_typed()
check(dock.current_source() == _before == "mapterhorn", "source: a filter left half typed goes back to the source picked")
dock.source.setEditText("amphipolis")
dock._source_typed()
check(dock.current_source() == "custom-1763032004272", f"source: a filter that leaves one item picks it ({dock.current_source()})")
dock.source.setEditText("https://example.com/dem/{z}/{x}/{y}.png")
dock._source_typed()
check(dock.current_source() == "https://example.com/dem/{z}/{x}/{y}.png", "source: an address typed is taken as typed")
_n = dock.source.count()
dock.source.lineEdit().returnPressed.emit()
check(dock.source.count() == _n, "source: Enter adds nothing to the list")
dock.set_source("mapterhorn")

# -- the nDSM's subtrahend: the source list ------------------------------------
_sub = dock.rows["ndsm"].settings["ndsmSubtrahend"]
_w = _sub.widget
_src_data = [dock.source.itemData(i) for i in range(dock.source.count())]
_sub_data = [_w.itemData(i) for i in range(_w.count())]
check(_sub_data[0] == "" and _sub_data[1:] == _src_data and _w.completer() is not None and _sub.get() == "",
      f"nDSM: the subtrahend is a select of the source list ({_w.count() - 1} items), none by default, filtered by typing")
_sub.set("custom-ign-lidarhd-dtm-wms-raw")
check(_sub.get() == "custom-ign-lidarhd-dtm-wms-raw" and "DTM" in _w.currentText(), f"nDSM: a subtrahend picked by id ({_w.currentText()})")
_sub.set("my-own-id")
check(_sub.get() == "my-own-id", "nDSM: an id typed is kept as typed")
dock.fill_sources()
check(_sub.get() == "my-own-id" and _w.count() == dock.source.count() + 1, "nDSM: kept when the source list is refilled")
_sub.set("")

# -- the nDSM under the Python backend -----------------------------------------
_reg = _pyb.registry()
check(_pyb.py_mode("ndsm", None, _reg) == "ndsm" and _pyb.py_forms("ndsm", {"colour", "values"}, _reg) == {"colour", "values"},
      "nDSM: computed by the Python backend, Color and Values")
_py, _o = _pyb.py_opts("ndsm", {"ndsmSubtrahend": "x", "ndsmInvert": True, "ndsmOffset": 1.5, "ndsmColorRamp": "diverging-blue-transparent-red",
                                "ndsmMin": -10, "ndsmMax": 10, "ndsmSymmetric": True}, None, _reg)
check(_o == {"subtrahend": "x", "invert": True, "offset": 1.5, "ndsmMin": "-10", "ndsmMax": "10"},
      f"nDSM: the panel's settings in live/'s names, the default ramp left out ({_o})")
check(not _pyb.unsupported_settings("ndsm", list(dock.rows["ndsm"].settings), _reg),
      "nDSM: no setting greyed under the Python backend")
_a = _np.full((256, 256), 120.0, _np.float32)
_b = _np.full((256, 256), 100.0, _np.float32)
_a[0, 0] = _np.nan
_b[0, 1] = -20000.0


class _G:
    def __init__(self, v):
        self.v = v

    def __call__(self, halo):
        return self.v


_g = _G(_a)
_g.subtrahend = _G(_b)
_v = _modes.values("ndsm", _g, 1.0, dict(_modes.DEFAULTS["ndsm"]))
check(_v[5, 5] == 20.0 and _np.isnan(_v[0, 0]) and _np.isnan(_v[0, 1]), "nDSM: the source minus the subtrahend, NaN where either has no data")
_v2 = _modes.values("ndsm", _g, 1.0, {"subtrahend": "s", "invert": True, "offset": 2.0})
check(_v2[5, 5] == -18.0, "nDSM: inverted, plus the offset (100 - 120 + 2)")
check(_np.isnan(_modes.values("ndsm", _G(_a), 1.0, {})).all(), "nDSM: nothing without a subtrahend")
_v3 = _modes.values("ndsm", _g, 1.0, {"subtrahend": "s", "offset": -19.5, "deadband": 1.0})
check(_np.isnan(_v3[5, 5]), "nDSM: a difference under the Min. change is not drawn (0.5 m < 1 m)")
_col = _ramps.colour("ndsm", _np.array([[-25.0, 0.0, 25.0, _np.nan]], _np.float32), {})
check(_col[0, 1, 3] == 0 and _col[0, 3, 3] == 0 and _col[0, 0, 2] > _col[0, 0, 0] and _col[0, 2, 0] > _col[0, 2, 2]
      and _col[0, 0, 3] == 255 and _col[0, 2, 3] == 255,
      f"nDSM: the app's look, blue at -25 m, clear at 0, red at +25 m ({_col.tolist()})")

# -- a form kept when its layer changes kind (a backend switch) ----------------
from iconem_terrain_viewer.live.layers import vector_layer as _vector_layer  # noqa: E402
_row = dock.rows["contours"]
_row.row.set_forms({"vector"})
dock.stack.add_layer(_vector_layer("contours", "Contours (lines)", {}), "contours:vector", _row.path, "python")
_lay = dock.stack.ensure("contours:vector", "Contours (vector tiles)", _row.path,
                         "http://127.0.0.1:9/terrain-tiles/{z}/{x}/{y}.pbf?modes=contours", True, "contours", {}, backend="service")
spin(50)
check(isinstance(_lay, _VT) and dock.stack.find("contours:vector") is _lay and _row.row.checked_forms() == {"vector"},
      "backend switch: the Python backend's lines replaced by vector tiles, the Vector box stays ticked")
_P.instance().removeMapLayers([_lay.id()])
spin(50)
check(_row.row.checked_forms() == set(), "backend switch: a layer removed by hand still unticks its form")

# -- the Vector library's list ---------------------------------------------------
_added = dock.add_overlay("ign-ocsge-usage")
spin(50)
_r = dock.overlay_rows.get("ign-ocsge-usage")
_node = _P.instance().layerTreeRoot().findLayer(_added[0].id()) if _added else None
check(_r is not None and _r.check.isChecked(),
      f"Vector library: the entry added is listed, ticked ({_r.check.text() if _r else None})")
_r.check.setChecked(False)
spin(50)
check(_node is not None and not _node.isVisible() and _P.instance().mapLayer(_added[0].id()) is not None,
      "Vector library: unticked, its layer is hidden and stays in the project")
_r.check.setChecked(True)
spin(50)
check(_node.isVisible(), "Vector library: ticked again, shown")
_node.setItemVisibilityChecked(False)
spin(50)
check(not _r.check.isChecked(), "Vector library: hidden in the layer tree, the box follows")
dock.remove_overlay("ign-ocsge-usage")
spin(50)
check("ign-ocsge-usage" not in dock.overlay_rows and not [lyr for lyr in _P.instance().mapLayers().values() if lyr.customProperty(_vl.PROP)]
      and _P.instance().layerTreeRoot().findGroup(_vl.GROUP) is None,
      "Vector library: its remove button takes its layers and the empty group away, and its row")
_P.instance().clear()
spin(50)
canvas.freeze(False)
