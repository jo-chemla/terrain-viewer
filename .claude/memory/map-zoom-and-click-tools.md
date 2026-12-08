---
name: map-zoom-and-click-tools
description: Camera zoom limits (lib/map-zoom-limits.ts, overlays never limit) and the exclusive map click tools (lib/map-click-tools.ts, Terra Draw "static" mode), 2026-12-08
type: project
---

**Zoom limits** (`lib/map-zoom-limits.ts`, wired in TerrainViewer's `effectiveMinZoom/effectiveMaxZoom`): maxZoom = min(22, 1 + max over every active view's terrain maxzoom and every *drawn* raster basemap's maxzoom). Built-in terrain/basemaps count as 22 (unlimited), library/user sources by their reported range (`zoomRanges`/`basemapZoomRanges`). Overlays never enter; a hidden basemap neither; terrain is ignored in historical mode. Before 2026-12-08 it was the *smallest* per-view cap (+2), so GEM-15 in one view capped a whole split at 15. Map Bounds (`maxBoundsMode`) is unchanged; it never read overlays.

**Exclusive click tools** (`lib/map-click-tools.ts`): Elevation Picker, Sun Shadow pick, Georef points, Drawing (Select + modes). The arbiter is an effect in `useTerraDraw` (always mounted; TerraDrawControls is not): the last tool switched on wins, and while one is on Terra Draw sits in its built-in `"static"` mode (draws, ignores the pointer). Each section turns itself off on the *transition* of `drawClaimsClicks(mode)` to true (not on mount). Code that tests `activeDrawMode !== "select"` must also exclude `"static"` (crosshair class, Escape, drawBlockedReason). Popups use `anyClickToolActive`.

**Why:** users were blocked zooming by overlay/coarse sources; picker and editing drawings fought over clicks.
**How to apply:** a new click-capturing tool joins `CLICK_TOOLS`, the arbiter effect and the popups' guards.
