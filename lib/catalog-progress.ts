// The item count every group and section header of Sources Coverage shows
// on its right (historical-catalog-tree.tsx groups, the Terrain, Basemaps ·
// Static and Basemaps · Historical sections, the static groups): how many
// items (records, footprints, maps) the switched-on leaves below it hold,
// summed at any depth.
//
// While a leaf is still loading the count reads "17/87": the records read so
// far over the records expected. A leaf loading with a known total adds
// done/total; one loading with no total yet (a footprint file in flight, a
// catalog that has not said how many) adds what it has and marks the sum
// open ("17/87+"). A leaf done adds its count to both sides. Once nothing
// loads the count is the plain total, "87". A leaf off, in error, or whose
// count is unknown (Mapterhorn's vector tiles) adds nothing; no leaf on: no
// count at all.

/** One switched-on leaf of a tree, as the spinners know it. */
export interface LeafProgress {
  loading: boolean
  /** Records read so far while loading; the leaf's count once done. */
  done?: number
  /** Records expected, when the load knows it. */
  total?: number
}
export interface AggregateProgress { done: number; total: number; /** Some loading leaf has no total yet: the sum is a floor. */ open: boolean }
export interface ItemCount extends AggregateProgress { /** Some leaf below is still loading. */ loading: boolean }

/** The items below a header: null when no leaf is on. */
export function aggregateItems(leaves: Iterable<LeafProgress | null | undefined>): ItemCount | null {
  let any = false, loading = false, done = 0, total = 0, open = false
  for (const l of leaves) {
    if (!l) continue
    any = true
    const d = Math.max(0, l.done ?? 0)
    if (!l.loading) { done += d; total += d; continue }
    loading = true
    if (l.total != null && l.total > 0) { done += Math.min(d, l.total); total += l.total }
    else { done += d; total += d; open = true }
  }
  return any ? { done, total, open, loading } : null
}

/** The same sum, only while something loads (null otherwise). */
export function aggregateProgress(leaves: Iterable<LeafProgress>): AggregateProgress | null {
  const c = aggregateItems(leaves)
  return c?.loading ? { done: c.done, total: c.total, open: c.open } : null
}

/** "17/87", "17/87+", or "" when nothing is loading. */
export const formatAggregateProgress = (p: AggregateProgress | null): string => (p ? `${p.done}/${p.total}${p.open ? "+" : ""}` : "")

/** "17/87" or "17/87+" while loading, "87" once done, "" with no leaf on. */
export const formatItemCount = (c: ItemCount | null): string => (!c ? "" : c.loading ? formatAggregateProgress(c) : String(c.total))

/** A footprint overlay leaf (Terrain, Basemaps · Static, the old-maps and
 *  QMS footprint rows): fetched in one piece, so while loading it has no
 *  total (the sum turns open); done, its feature count. Off: nothing; a
 *  leaf with no countable features (vector tiles): loading or nothing. */
export function footprintLeafItems(on: boolean, loading: boolean, count?: number): LeafProgress | null {
  if (!on) return null
  if (loading) return { loading: true, done: 0 }
  return count == null ? null : { loading: false, done: count }
}
