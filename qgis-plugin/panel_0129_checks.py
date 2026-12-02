# Run by test_panel_units.py (exec, in its namespace: `dock`, `canvas`,
# `check`, `spin`). 0.12.9: a backend switch replaces every mode's layers
# (the Python backend's contour lines stayed, drawn, beside the tile
# server's), the boxes kept ticked, the basemap kept; and the canvas drawn
# again when a mode's layer is removed (unticked contours stayed drawn until
# the map moved). No network.
from qgis.core import QgsProject as _P0
from iconem_terrain_viewer.dock import BASEMAP_KEY as _BK
from iconem_terrain_viewer.live.layers import vector_layer as _vl0

canvas.freeze(True)  # first (panel_0128_checks.py ends unfrozen): a project cleared under a canvas drawing crashed QGIS 3.44
spin(50)
_P0.instance().clear()
spin(50)
_saved_backend = dock.backend
dock.set_backend("python", connect=False)
_crow, _srow = dock.rows["contours"], dock.rows["slope"]
_crow.row.set_forms({"vector"})
_srow.row.set_forms({"colour"})
dock.stack.add_layer(_vl0("contours", "Contours (lines)", {}), "contours:vector", _crow.path, "python")
dock.stack.ensure("slope", "Slope", _srow.path, "http://127.0.0.1:9/slope/{z}/{x}/{y}.png", False, backend="python")
dock.stack.ensure(_BK, "ESRI World Imagery", (), "http://127.0.0.1:9/esri/{z}/{x}/{y}.png", False, backend="python")
spin(50)
dock.set_backend("remote", connect=False)
spin(50)
check(dock.stack.find("contours:vector") is None and dock.stack.find("slope") is None,
      "backend switch (Python to a tile server): the Python backend's layers removed, the contour lines with them")
check(_crow.row.checked_forms() == {"vector"} and _srow.row.checked_forms() == {"colour"},
      "backend switch: the boxes stay ticked (the new backend draws them once connected)")
check(dock.stack.find(_BK) is not None, "backend switch: the basemap kept (its row re-points it)")
dock.stack.remove(_BK)

# The canvas drawn again when a mode's layer goes.
_refreshes = []
_orig_refresh = canvas.refresh
canvas.refresh = lambda: _refreshes.append(1)
dock.stack.add_layer(_vl0("contours", "Contours (lines)", {}), "contours:vector", _crow.path, "python")
_refreshes.clear()
dock.remove_layers("contours:vector")
spin(50)
check(len(_refreshes) >= 2 and dock.stack.find("contours:vector") is None,
      f"a mode's layer removed (its box unticked): the canvas drawn again, now and after the tree's bridge ({len(_refreshes)})")
_refreshes.clear()
dock.remove_layers("contours:vector")
spin(50)
check(not _refreshes, "nothing removed: no redraw asked")
canvas.refresh = _orig_refresh
_crow.row.set_forms(set())
_srow.row.set_forms(set())
dock.set_backend(_saved_backend, connect=False)
spin(50)
canvas.freeze(False)
