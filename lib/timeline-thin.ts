// Which ticks the timeline draws when more of them stand in the window than
// the axis has pixels: one mark per pixel and kind (catalog, dashed or not,
// dated or provisional), the one that would be on top anyway. What goes is
// hidden under a mark of the same look; the arrows, the scrubbing, the
// outlines and the counts keep every tick. So the axis holds at most its
// width in marks per kind, whatever a catalog lists.

/** Fewer ticks than this are all drawn. */
const THIN_FROM = 300

/** `ticks` in drawing order (the last on top), each at `pctOf` percent of a
 *  track `widthPx` wide. The list itself when nothing has to go. */
export function thinTicks<T>(ticks: readonly T[], pctOf: (t: T) => number, widthPx: number, kindOf: (t: T) => string): readonly T[] {
  if (ticks.length <= THIN_FROM || !(widthPx > 0)) return ticks
  const taken = new Set<string>()
  const out: T[] = []
  for (let i = ticks.length - 1; i >= 0; i--) {
    const k = `${Math.round((pctOf(ticks[i]) / 100) * widthPx)}|${kindOf(ticks[i])}`
    if (taken.has(k)) continue
    taken.add(k)
    out.push(ticks[i])
  }
  return out.length === ticks.length ? ticks : out.reverse()
}

/** How long the partial lists of a loading catalog wait before the panel and
 *  the map take them, ms: 100 for a few hundred ticks, up to a second for
 *  thousands, whose footprints the map has to tile again each time. */
export const partialFlushMs = (ticks: number): number => Math.max(100, Math.min(1000, ticks / 4))
