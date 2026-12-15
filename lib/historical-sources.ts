import { isEliBasemapId } from "./eli-timeline"
import { isCatalogBasemapId } from "./timeline-catalogs"
import { GRID_LAYOUTS, viewFieldName, type GridLayoutId, type ViewId } from "./grid-layouts"

// Shared registry of basemap ids that are "historical" (date-driven, archival)
// sources (the historical basemap ids; once a beta gate, always on since 2026-10-08)
// (MapSources.tsx) and to resolve the sidebar's single combined "historical"
// basemap entry down to a concrete underlying source id.
// Bing is deliberately NOT included here: it has no browsable archive (just
// one live mosaic) and stays a plain, always-available "Other Basemaps" entry
// alongside Google/HERE/Mapbox/ESRI — see TIMELINE_SOURCE_IDS below for where
// it's still included (its pill still works inside the combined historical
// entry's timeline, it just isn't itself one of the 4 nested sources).
export const HISTORICAL_BASEMAP_IDS = new Set(["wayback", "hls", "ge-historical", "planet", "eox-s2"])

// Superset of HISTORICAL_BASEMAP_IDS that also includes Bing — used only for
// "should the bottom timeline panel/minimap-offset react to this basemap
// selection", since Bing's real (if singular) capture date still deserves a
// spot on the timeline even though it's not one of the nested sources.
export const TIMELINE_SOURCE_IDS = new Set([...HISTORICAL_BASEMAP_IDS, "bing"])

// The sidebar exposes exactly one "Historical Imagery" basemap entry
// (basemapSource === "historical") instead of 4 separate rows. Which concrete
// underlying source (wayback/hls/ge-historical/planet) actually renders for a
// given side is tracked separately (state.historicalActiveSource(A/B),
// TerrainViewer.tsx) — this resolves the two into the concrete id everything
// downstream (RasterBasemapSource, the timeline panel) already expects. Bing
// bypasses this entirely: picking a Bing tick sets basemapSource(A/B) =
// "bing" directly, never "historical".
export function resolveActiveHistoricalSource(rawBasemapSource: string, historicalActiveSource: string): string {
  return rawBasemapSource === "historical" ? historicalActiveSource : rawBasemapSource
}

export function isHistoricalSourceActive(state: {
  basemapPerView?: boolean
  splitStyle?: string
  gridLayout?: GridLayoutId
  appMode?: string
  basemapSource?: string
  [key: string]: unknown
}, isOwnDated: (id: string) => boolean = () => false): boolean {
  // A view on a dated source of the user's (`isOwnDated`) or on a dated ELI layer picked from the timeline (lib/eli-timeline.ts) counts too.
  const isActive = (raw?: unknown) => { const v = typeof raw === "string" ? raw : undefined; return v === "historical" || TIMELINE_SOURCE_IDS.has(v ?? "") || isEliBasemapId(v) || isCatalogBasemapId(v) || (!!v && isOwnDated(v)) }
  const isSplit = state.splitStyle !== "off"
  // Per-view basemap AND split both on ("dual mode", historical-timeline-
  // panel.tsx's own name for this) — the timeline panel's own showFor now
  // requires each view to ACTUALLY be on a historical source (no more
  // proposed/preview pill for a view that isn't), so this checks the same
  // thing here: true the moment ANY currently-active view is historical, not
  // unconditionally. Mirrors TerrainViewer.tsx's own effectiveGridLayout for
  // which views count as "active".
  if (state.basemapPerView && isSplit) {
    // Any non-overlay split uses the grid in BOTH app modes (until 2026-10-08
    // this forced 2x1 outside the historical mode, so a historical basemap on
    // C..H never showed the timeline toggle).
    const layout: GridLayoutId = state.splitStyle === "overlay" ? "2x1" : (state.gridLayout ?? "2x1")
    return GRID_LAYOUTS[layout].grid.flat().some((side) => isActive(state[viewFieldName(side, "basemapSource", true)]))
  }
  // No per-view basemap at all: only the one shared field can ever be active,
  // regardless of split/grid state.
  if (!state.basemapPerView) return isActive(state.basemapSource)
  // Per-view but NOT split: same single-view semantics as the timeline
  // panel's own non-dual-mode showFor, just for view A's own suffixed field.
  return isActive(state[viewFieldName("A", "basemapSource", true)])
}

// ─── Which timeline sources are on ────────────────────────────────────────────
//
// The timeline's source pills (historical-timeline-panel.tsx) edit ONE list:
// the shared `timelineSources` while the views are synced (or single view),
// each view's own `timelineSources<Side>` when they are not (dual mode with
// sync off). Unset or empty means the defaults, every source; ["none"] means
// no pill at all. Whatever costs requests for a source (Wayback's release
// walk above all) asks here, so it reads the same list the pills show: a
// stale per-view list left in the URL from an unsynced session must not keep
// Wayback walking once the shared pill is off.

type TimelineSourcesState = { [key: string]: unknown; timelineSources?: unknown }

/** The source list a view's timeline reads (undefined: the defaults). */
export function timelineSourceListFor(state: TimelineSourcesState, side: ViewId, unsynced: boolean): string[] | undefined {
  const raw = unsynced ? state[viewFieldName(side, "timelineSources", true)] : state.timelineSources
  return Array.isArray(raw) && raw.length ? (raw as string[]) : undefined
}

/** Whether `id` is on in a list (unset = every source on). */
export function timelineSourceOnIn(list: string[] | undefined, id: string): boolean {
  return !list || list.includes(id)
}

/** Whether any of `sides`' timelines has source `id` on. */
export function timelineSourceOn(state: TimelineSourcesState, id: string, sides: readonly ViewId[], unsynced: boolean): boolean {
  return (unsynced ? sides : sides.slice(0, 1)).some((side) => timelineSourceOnIn(timelineSourceListFor(state, side, unsynced), id))
}
