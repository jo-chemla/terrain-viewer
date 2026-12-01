# Run by test_panel_units.py, last (it calls dock.cleanup()): nothing of the
# plugin outlives its unloading (2026-12-01).
#
# Why. QGIS 4.2 quitting unloads the plugins, then puts Python's own
# excepthook back (QgsPythonUtilsImpl::exitPython, qgis.utils.uninstallErrorHook)
# and only then tears its canvas, its project and Qt down. An error raised in
# a Qt callback after that is not shown in the message log: PyQt6 calls
# Py_FatalError("Unhandled Python exception"), which turns faulthandler off
# and aborts (0xc0000409 in ucrtbase.dll, an empty qgis-python-crash-info
# file: the user's crashes of 2026-11-30). Before this, QGIS quitting while
# Esri Wayback's dates were being listed left the listing's threads running
# Python into that teardown (seen with a profiler set after exitPython), and
# the panel's requests (/health, plugins.xml) kept closures connected that
# Qt could still call.
import socket as _tsocket  # noqa: E402
import threading as _tthreading  # noqa: E402

_tgate = _tthreading.Event()


def _blocking_fetch(url):
    """A server that answers only once the gate opens (not cut by the Abort:
    only fetch_url's requests are)."""
    _tgate.wait(20)
    return recorded_fetch(url)


historical.reset_cache()
hp.fetch = _blocking_fetch
hp.listed_key = None
hp.choose(["wayback"])
hp.refresh(force=True)
spin(100)
listing = [t for t in _tthreading.enumerate() if t.name == "terrain-viewer-historical" and t.is_alive()]
# /health asked of a server that accepts and never answers.
_hole = _tsocket.socket()
_hole.bind(("127.0.0.1", 0))
_hole.listen(4)
_answered = []
dock.health_result = lambda *a: _answered.append(a)
dock.service_url = lambda: f"http://127.0.0.1:{_hole.getsockname()[1]}"
dock.connected = "remote"
dock.health_reply = None
dock.check_health()
spin(100)
pending = dock.health_reply
_tthreading.Timer(0.5, _tgate.set).start()  # the listing's request answers half a second into cleanup()
dock.cleanup()
spin(200)
_left = [t for t in listing if t.is_alive()]
check(listing and not _left and not getattr(hp, "_workers", []),
      f"cleanup(): the listing stopped and its threads waited for ({len(listing)} running before, {len(_left)} after)")
check(pending is not None and dock.health_reply is None and not _answered,
      "cleanup(): a /health request still out dropped, its callback never run")
_hole.close()
del dock.health_result, dock.service_url
dock.connected = None
