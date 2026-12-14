// The camera's zoom limits for the synced map views (one pair for all of
// them, applied to each map by TerrainViewer's applySafeZoomBounds).
//
// Only what the views are built on limits the camera: each view's terrain
// and, where that view draws it, its raster basemap. Overlays (raster
// overlays, vector overlays, coverage) never do: they are drawn over a base
// and simply stop refining past their own maxzoom.
//
// The rule is permissive: the highest maxzoom among those sources, plus one
// level of overzoom. A view on a coarse source (GEM-15 tops out at z13) no
// longer caps a split whose other views can still refine; it is resampled
// past its own maxzoom. A built-in source (the Worldwide Default terrain
// pyramids, the built-in and dated basemaps) counts as unlimited
// (MAX_MAP_ZOOM), as it always did, so the camera is capped only when every
// view's terrain and every drawn basemap is a library or user source.
//
//   node scripts/test-lib.mjs lib/map-zoom-limits.test.ts

/** The ceiling when no source limits the camera (MapLibre's own default). */
export const MAX_MAP_ZOOM = 22
/** Levels past the highest source maxzoom the camera may still go. */
export const OVERZOOM_LEVELS = 1

export type SourceZoomRange = { minzoom: number; maxzoom: number }

export type ViewZoomInput = {
  /** The view's terrain range, when it is a library or user source (undefined: built-in, unlimited). */
  terrain?: SourceZoomRange
  /** Whether the view's terrain counts at all (false in historical mode, which draws none). */
  terrainCounts: boolean
  /** Whether some terrain visualization is drawn in this view (the 3D mesh,
   *  hillshade, any relief mode). Only then does the terrain's minzoom count
   *  for the lowest zoom; defaults to terrainCounts. */
  terrainVisible?: boolean
  /** The view's raster basemap range, when it is a library or user source. */
  basemap?: SourceZoomRange
  /** Whether this view draws its raster basemap (Raster Basemap on for it, or historical mode). */
  basemapVisible: boolean
}

/** `overlayMinZooms`: the minzoom of every visible overlay of any view
 *  (raster and vector overlays, drawings; 0 when unknown). They never cap
 *  the highest zoom, but they lower the lowest one: the lowest zoom is the
 *  minimum over everything visible, never the maximum (2026-12-14). */
export function mapZoomLimits(views: ViewZoomInput[], overlayMinZooms: number[] = []): { minZoom: number; maxZoom: number } {
  const maxs: number[] = []
  const mins: number[] = [...overlayMinZooms]
  for (const v of views) {
    if (v.terrainCounts) {
      maxs.push(v.terrain ? v.terrain.maxzoom : MAX_MAP_ZOOM)
      if (v.terrainVisible ?? true) mins.push(v.terrain ? v.terrain.minzoom : 0)
    }
    if (v.basemapVisible) {
      maxs.push(v.basemap ? v.basemap.maxzoom : MAX_MAP_ZOOM)
      mins.push(v.basemap ? v.basemap.minzoom : 0)
    }
  }
  const finite = (xs: number[]) => xs.filter((x) => Number.isFinite(x))
  const mx = finite(maxs)
  const mn = finite(mins)
  const maxZoom = mx.length ? Math.min(MAX_MAP_ZOOM, Math.max(...mx) + OVERZOOM_LEVELS) : MAX_MAP_ZOOM
  // Likewise permissive at the other end: the lowest minzoom of them.
  const minZoom = mn.length ? Math.max(0, Math.min(...mn, maxZoom)) : 0
  return { minZoom, maxZoom }
}
