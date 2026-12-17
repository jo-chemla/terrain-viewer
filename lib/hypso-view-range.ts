import type { Map as MapLibreMap } from "maplibre-gl"
import { drawnDemCache, type DemTile } from "./maplibre-internals"
import { DEM_HOLE_M } from "./layer-paints"

/** Follow the view: one peak or one pit does not flatten the ramp. */
export const FOLLOW_QUANTILES: [number, number] = [0.01, 0.99]
/** A link's `hypsoRange=view`: nearly everything in view, so that what the
 *  link is about (a wreck on a flat seabed, a thousandth of the pixels) keeps
 *  its place on the ramp, and a few wild soundings do not. */
export const ARRIVAL_QUANTILES: [number, number] = [0.0005, 0.9998]

// First attempt walked a `tileManager._inViewTiles` field and called
// `.getAllIds()`/`.getTileById()` on it — none of those exist on this
// maplibre-gl version's SourceCache, so it always silently returned null.
//
// Primary path below fixes that the minimal way: terrain.tileManager.
// getRenderableTiles() (maplibre/maplibre-gl-js#5293's pointer) IS the real
// per-tile DEM cache, so this reads the exact min/max baked into every pixel
// of whichever covering tiles have actually finished decoding — tighter than
// any point-sampled grid, since it's derived from the tile's full raster,
// not a handful of query points. Two filters keep it honest: (1) drop tiles
// whose own lng/lat bounds (derived from their OverscaledTileID — standard
// XYZ tile math, no internal API needed) don't actually overlap the map's
// CURRENT bounds, so a tile left over from before the last pan/zoom can't
// sneak in; (2) with `anyZoom` off, among what's left, keep only the finest zoom present (a
// coarser parent is often still standing in for a not-yet-loaded child, and
// its dem spans a much wider footprint than what's on screen). Tiles whose
// `.dem` hasn't decoded yet are simply skipped, same as the original code.
//
// Fallback: that per-tile pipeline can occasionally stay stuck on "loading"
// well after the visible mesh has already updated (confirmed live: `.dem`
// stayed undefined 20+s after a fast zoom, on an otherwise fully interactive
// terrain) — leaving NONE of the in-view tiles usable. Rather than silently
// no-opping in that case, fall back to map.queryTerrainElevation() (the same
// API the Elevation Picker tool already relies on) sampled across a grid —
// it reads whatever's actually drawn on screen right now, with no separate
// tile cache to fall out of sync with.
//
// `anyZoom` is for a view still loading: every decoded tile on screen counts,
// the coarse parents standing in for children included, so the range is right
// to within the coarse tiles' detail from the first tile on. Give quantiles
// with it: a parent's own min and max reach far outside the view.
export function viewElevationRange(
  map: MapLibreMap, quantiles?: [number, number], samplesPerTile = 64, anyZoom = false,
): { min: number; max: number; tilesCount: number } | null {
  const terrain = map.terrain as typeof map.terrain | null | undefined;
  // `map.terrain` only exists once 3D terrain is applied. In 2D there is no
  // Terrain object at all, but the raster-dem SOURCE is still loaded and
  // decoded (the hypsometric layer is drawn from it) — so fall back to that
  // source's own tile cache rather than reporting "no data". Without this,
  // "Set from viewport" and the walkthrough's auto-range were dead in 2D,
  // which is the mode a whole-world view is normally in.
  // MapLibre 6 calls them tile managers (style.tileManagers, keyed by
  // source id); 5 had sourceCaches / _otherSourceCaches. Same object.
  // Whichever raster-dem source is actually drawing holds the decoded DEM
  // (tile.dem): terrainSource under 3D terrain, but in 2D nothing reads
  // terrainSource and the hypsometric/hillshade layers draw from
  // hillshadeSource instead, which is then the only one with tiles. Take
  // the raster-dem tile manager with the most decoded tiles in view. On 6
  // the terrain's own tile manager hands out render tiles without a dem,
  // so it is only a last resort.
  const tileSource = drawnDemCache(map);
  if (!tileSource) return null;

  const bounds = map.getBounds();
  const west = bounds.getWest();
  const east = bounds.getEast();
  const south = bounds.getSouth();
  const north = bounds.getNorth();

  // getRenderableTiles() on the Terrain path; a plain SourceCache exposes
  // the same tiles through getVisibleCoordinates()/getTile().
  const tiles: DemTile[] = tileSource.getRenderableTiles?.()
    ?? (tileSource.getVisibleCoordinates?.() ?? [])
      .map((coord) => tileSource.getTile?.(coord))
      .filter((t): t is DemTile => !!t)
    ?? [];
  const inViewLoaded = tiles.filter((tile): tile is DemTile & { dem: NonNullable<DemTile["dem"]> } => {
    if (!tile.dem) return false;
    const { x, y, z } = tile.tileID.canonical;
    const n = 2 ** z;
    // wrap accounts for a tile referencing a copy of the world other than
    // the primary one (panning across the antimeridian).
    const wrap = tile.tileID.wrap * n;
    const tw = ((x + wrap) / n) * 360 - 180;
    const te = ((x + 1 + wrap) / n) * 360 - 180;
    const tn = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
    const ts = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
    return te > west && tw < east && tn > south && ts < north;
  });

  if (inViewLoaded.length) {
    const maxZ = Math.max(...inViewLoaded.map((t) => t.tileID.canonical.z));
    let min = Infinity;
    let max = -Infinity;
    let count = 0;
    for (const tile of inViewLoaded) {
      if (tile.tileID.canonical.z !== maxZ) continue;
      // dem.min/max are already real (unexaggerated) meters — decoding is
      // agnostic to the Terrain's exaggeration multiplier, which only
      // applies at render time — so no `* terrain.exaggeration` here,
      // matching the real-meters convention lib/elevation-query.ts uses.
      min = Math.min(min, tile.dem.min);
      max = Math.max(max, tile.dem.max);
      count++;
    }
    // Quantiles of the pixels in view (FOLLOW_QUANTILES for the follow-the-view
    // mode, 64 x 64 samples per tile) rather than the tiles' extremes, so
    // one peak or one pit, or relief just outside the view, does not
    // flatten the ramp.
    // A tile with holes (DEM_HOLE_M) is sampled too: its minimum is the hole.
    const asked = quantiles ?? (min <= DEM_HOLE_M + 1 ? [0, 1] : undefined)
    if (asked && count > 0) {
      const samples: number[] = []
      for (const tile of inViewLoaded) {
        if ((!anyZoom && tile.tileID.canonical.z !== maxZ) || typeof tile.dem.get !== "function") continue
        const { x, y, z } = tile.tileID.canonical
        const n = 2 ** z, dim = tile.dem.dim, step = Math.max(1, Math.floor(dim / samplesPerTile))
        const wrap = tile.tileID.wrap * n
        for (let py = 0; py < dim; py += step) {
          const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (py + 0.5) / dim)) / n))) * 180) / Math.PI
          if (lat > north || lat < south) continue
          for (let px = 0; px < dim; px += step) {
            const lng = ((x + wrap + (px + 0.5) / dim) / n) * 360 - 180
            if (lng < west || lng > east) continue
            const v = tile.dem.get(px, py)
            // An exact 0 is the fill of a tile without data there (or the sea).
            if (Number.isFinite(v) && v !== 0 && v > DEM_HOLE_M + 1) samples.push(v)
          }
        }
      }
      if (samples.length >= 20) {
        const sorted = Float32Array.from(samples).sort()
        const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]
        return { min: at(asked[0]), max: at(asked[1]), tilesCount: count };
      }
    }
    if (count > 0 && min > DEM_HOLE_M + 1) return { min, max, tilesCount: count };
  }

  // Fallback: none of the in-view tiles have decoded dem data yet.
  // No Terrain object means no queryTerrainElevation either, so the
  // point-sampling fallback below only applies on the 3D path.
  if (!terrain) return null;
  const exaggeration = terrain.exaggeration || 1;
  const GRID = 9; // 9x9 = 81 sample points spread across the viewport
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const lng = west + ((east - west) * i) / (GRID - 1);
      const lat = south + ((north - south) * j) / (GRID - 1);
      const raw = map.queryTerrainElevation([lng, lat]);
      if (raw === null || raw === undefined) continue;
      const elevation = raw / exaggeration;
      min = Math.min(min, elevation);
      max = Math.max(max, elevation);
      count++;
    }
  }
  if (count === 0) return null;
  // queryTerrainElevation returns an interpolated 0 from the empty
  // placeholder texture while a tile is still in flight, rather than null —
  // a perfectly flat 0m plane across the ENTIRE sampled viewport is not a
  // real terrain reading (real terrain essentially never sits exactly at
  // sea level everywhere on screen), so treat that as "not loaded yet"
  // instead of reporting a bogus 0m-wide range.
  if (min === 0 && max === 0) return null;
  return { min, max, tilesCount: count };
}
