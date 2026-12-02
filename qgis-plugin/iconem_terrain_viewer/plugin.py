import os

from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtGui import QIcon
from qgis.PyQt.QtWidgets import QAction

from .dock import TerrainViewerDock
from . import local_server


class TerrainViewerPlugin:
    def __init__(self, iface):
        self.iface = iface
        self.dock = None
        self.action = None
        self.historical_action = None

    def initGui(self):
        icon = QIcon(os.path.join(os.path.dirname(__file__), "icon.svg"))
        self.action = QAction(icon, "Terrain Viewer", self.iface.mainWindow())
        self.action.setCheckable(True)
        self.action.setObjectName("terrainViewerTerrain")
        self.action.setToolTip("Terrain Viewer: the panel in its Terrain mode (a click while it shows closes it)")
        # 0.12.9: a click opens the panel on its Terrain page, raised. It only
        # toggled the panel (toggled -> setVisible): open on its Historical
        # page, a click closed it, and a panel tabbed behind another stayed
        # behind. The check mark follows the panel (visibilityChanged).
        self.action.triggered.connect(lambda _checked=False: self.terrain_clicked())
        self.iface.addWebToolBarIcon(self.action)
        self.iface.addPluginToWebMenu("Terrain Viewer", self.action)
        # A second button, straight to the panel's Historical mode.
        clock = QIcon(os.path.join(os.path.dirname(__file__), "clock.svg"))
        self.historical_action = QAction(clock, "Terrain Viewer: historical imagery", self.iface.mainWindow())
        self.historical_action.setObjectName("terrainViewerHistorical")
        self.historical_action.setToolTip("Historical imagery: the Terrain Viewer panel in its Historical mode (dated "
                                          "imagery on QGIS's Temporal Controller)")
        self.historical_action.triggered.connect(lambda _checked=False: self.open_mode("historical"))
        self.iface.addWebToolBarIcon(self.historical_action)
        self.iface.addPluginToWebMenu("Terrain Viewer", self.historical_action)

    def unload(self):
        """QGIS calls it when it quits, and when the plugin is disabled,
        reloaded or updated. Nothing of the plugin runs after it (2026-12-01):
        the panel first (its listings stopped and their threads waited for,
        its requests dropped, its signals disconnected), then the local tile
        service and the Python backend's server, then the buttons. QGIS
        quitting puts Python's own excepthook back once the plugins are
        unloaded, and an error in a Qt callback after that is a Python fatal
        error that ends QGIS (PyQt6), so no callback may outlive this."""
        import sys
        if self.dock:
            try:
                self.dock.visibilityChanged.disconnect(self.action.setChecked)
            except (TypeError, RuntimeError, AttributeError):
                pass
            self.dock.cleanup()
            self.iface.removeDockWidget(self.dock)
            self.dock.deleteLater()
            self.dock = None
        # The local tile service, if this session started it.
        local_server.stop_instance()
        # The local compute's server thread, if it ran (live/ is only
        # imported when its box was checked).
        live = sys.modules.get(__package__ + ".live.server")
        if live is not None:
            live.LiveServer.shutdown()
        for name in ("action", "historical_action"):
            action = getattr(self, name)
            if action:
                for signal in (action.toggled, action.triggered):
                    try:
                        signal.disconnect()
                    except (TypeError, RuntimeError):
                        pass
                self.iface.removePluginWebMenu("Terrain Viewer", action)
                self.iface.removeWebToolBarIcon(action)
                action.deleteLater()  # a reload made new ones: these were left in the main window
                setattr(self, name, None)

    def panel_shown(self):
        """The panel on screen: open, and not a tab behind another panel."""
        return self.dock is not None and self.dock.isVisible() and not self.dock.visibleRegion().isEmpty()

    def terrain_clicked(self):
        """The Terrain Viewer button: the panel opened (or raised) on its
        Terrain page; a click while that page is on screen closes it."""
        if self.panel_shown() and self.dock.mode == "terrain":
            self.toggle(False)
        else:
            self.open_mode("terrain")

    def open_mode(self, mode):
        """The panel shown in one of the app's modes ("terrain",
        "historical"): made if it was not, shown, raised if it was a tab
        behind another panel, on that mode's page."""
        self.toggle(True)
        self.dock.set_mode(mode)
        self.dock.raise_()

    def toggle(self, on):
        """The panel shown (made the first time) or hidden; the button's
        check mark follows it."""
        if self.dock is None:
            bridge = self.iface.layerTreeCanvasBridge() if hasattr(self.iface, "layerTreeCanvasBridge") else None
            self.dock = TerrainViewerDock(self.iface.mapCanvas(), self.iface.mainWindow(), self.iface.messageBar(), bridge)
            self.iface.addDockWidget(Qt.DockWidgetArea.RightDockWidgetArea, self.dock)
            self.dock.visibilityChanged.connect(self.action.setChecked)
            # The panel opening connects to the address (or starts the Python
            # backend), but never starts the packaged tile server: only
            # Connect does.
            self.dock.connect_service(start_bundled=False)
        self.dock.setVisible(on)
        self.action.setChecked(on)
