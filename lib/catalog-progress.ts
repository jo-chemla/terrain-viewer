// The aggregate count a still-loading group of the catalog trees shows
// (historical-catalog-tree.tsx groups, Sources Coverage's Basemaps ·
// Historical header): "17/87" = the records read so far over the records
// expected, summed over every switched-on leaf below it at any depth.
// A leaf still loading with a known total adds done/total; one still loading
// with no total yet adds what it has (its ticks so far) and marks the sum
// open ("17/87+"); a leaf done adds n/n (its tick count); a leaf off, or one
// done with nothing known, adds nothing. Nothing loading: no count at all.
// The Terrain and Basemaps · Static groups hold footprint overlays, each
// fetched in one piece: a leaf counts as one source (footprintLeafProgress),
// so their count reads "3/7", the sources switched on whose footprints are
// in over the sources switched on, beside the spinner while one loads.

/** One switched-on leaf of a tree, as the spinners know it. */
export interface LeafProgress {
  loading: boolean
  /** Records read so far while loading; the leaf's count once done. */
  done?: number
  /** Records expected, when the load knows it. */
  total?: number
}
export interface AggregateProgress { done: number; total: number; /** Some loading leaf has no total yet: the sum is a floor. */ open: boolean }

export function aggregateProgress(leaves: Iterable<LeafProgress>): AggregateProgress | null {
  let anyLoading = false, done = 0, total = 0, open = false
  for (const l of leaves) {
    const d = Math.max(0, l.done ?? 0)
    if (!l.loading) { done += d; total += d; continue }
    anyLoading = true
    if (l.total != null && l.total > 0) { done += Math.min(d, l.total); total += l.total }
    else { done += d; total += d; open = true }
  }
  return anyLoading ? { done, total, open } : null
}

/** "17/87", "17/87+", or "" when nothing is loading. */
export const formatAggregateProgress = (p: AggregateProgress | null): string => (p ? `${p.done}/${p.total}${p.open ? "+" : ""}` : "")

/** A footprint overlay leaf (Terrain, Basemaps · Static): one unit, in once
 *  its footprints are fetched (or failed); off: nothing. */
export function footprintLeafProgress(on: boolean, loading: boolean): LeafProgress | null {
  if (!on) return null
  return loading ? { loading: true, done: 0, total: 1 } : { loading: false, done: 1 }
}
