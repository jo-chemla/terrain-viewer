// The historical timeline's pills, as pure logic: which tick an overlay's
// pill sits on (an overlay id may name the same map as a catalog tick under
// another form), how pills landing on the same place stack, and whether the
// undated items show. Rendered by historical-timeline-panel.tsx.

/** The ids that name the same old map as `id`. An Allmaps map put on a view
 *  from Sources Coverage ("Use" on an Allmaps or Rumsey footprint) is
 *  `custom-basemap-allmaps-<map>`; the same map as a dated tick of the
 *  timeline is `custom-basemap-cat-cat-allmaps--<map>` or
 *  `custom-basemap-cat-cat-rumsey--<map>`. Any other id names itself only. */
export function overlayRefAliases(id: string): string[] {
  const m = /^custom-basemap-allmaps-([0-9a-f]{16})$/.exec(id) ?? /^custom-basemap-cat-cat-(?:allmaps|rumsey)--([0-9a-f]{16})$/.exec(id)
  if (!m) return [id]
  const key = m[1]
  return [id, ...[`custom-basemap-allmaps-${key}`, `custom-basemap-cat-cat-allmaps--${key}`, `custom-basemap-cat-cat-rumsey--${key}`].filter((x) => x !== id)]
}

/** Whether two ids (an overlay's, a tick's ref) name the same item. */
export const sameOverlayItem = (a: string | undefined | null, b: string | undefined | null): boolean =>
  !!a && !!b && (a === b || overlayRefAliases(a).includes(b))

export interface OverlayPill { /** The id in the view's overlayBasemapIds. */ id: string; side: string }

/** Every active overlay with a known date, on its tick: `byRef` keys the
 *  pills by the ref of the tick they sit on (a tick among `ticks` when one
 *  names the same item, whatever the id's form), `extra` holds the ticks
 *  found by `lookup` for overlays whose item is not among `ticks` (kept from
 *  another place, a search hit). An overlay with no tick anywhere (no date
 *  known) gets no pill. `overlays` is in view order. */
export function overlayPillsByTick<T extends { ref?: string }>(
  overlays: Iterable<readonly [side: string, ids: readonly string[]]>,
  ticks: readonly T[],
  lookup: (ref: string) => T | undefined,
): { byRef: Map<string, OverlayPill[]>; extra: T[] } {
  const byRef = new Map<string, OverlayPill[]>()
  const extra: T[] = []
  const tickRefs = new Set(ticks.map((t) => t.ref).filter((r): r is string => !!r))
  const extraRefs = new Set<string>()
  for (const [side, ids] of overlays) {
    for (const id of ids) {
      const aliases = overlayRefAliases(id)
      let ref = aliases.find((a) => tickRefs.has(a) || extraRefs.has(a))
      if (!ref) {
        for (const a of aliases) {
          const t = lookup(a)
          if (t?.ref) { extra.push(t); extraRefs.add(t.ref); ref = t.ref; break }
        }
      }
      if (!ref) continue
      const list = byRef.get(ref) ?? []
      if (!list.some((p) => p.id === id && p.side === side)) list.push({ id, side })
      byRef.set(ref, list)
    }
  }
  return { byRef, extra }
}

/** Where a pill sits on the axis: a percentage of the track, or pinned to
 *  an edge (its date is outside the window: a chevron chip). */
export type PillPos = number | "left" | "right"

/** Pills on the same tick (within `tol` percent) or at the same edge form a
 *  stack: each pill's place in its stack and the stack's size, by key, in
 *  the order given (the first one is the top). */
export function stackPills(pills: readonly { key: string; pos: PillPos }[], tol = 0.05): Map<string, { index: number; count: number }> {
  const stacks: { pos: PillPos; keys: string[] }[] = []
  for (const p of pills) {
    const s = stacks.find((g) => (typeof g.pos === "number" && typeof p.pos === "number" ? Math.abs(g.pos - p.pos) < tol : g.pos === p.pos))
    if (s) s.keys.push(p.key)
    else stacks.push({ pos: p.pos, keys: [p.key] })
  }
  const out = new Map<string, { index: number; count: number }>()
  for (const s of stacks) s.keys.forEach((key, index) => out.set(key, { index, count: s.keys.length }))
  return out
}

/** A stacked pill's vertical offset from the track's middle, px: 16 px
 *  pills 18 px apart, centred on the track; a taller stack than the track
 *  holds (more than two) tightens down to 10 px apart, overlapping a little. */
export function stackOffsetPx(index: number, count: number): number {
  if (count <= 1) return 0
  const step = Math.max(10, Math.min(18, 34 / (count - 1)))
  return Math.round((index - (count - 1) / 2) * step)
}

/** Whether the catalog items with no known date (a Map Warper map with no
 *  year) are listed and drawn: always, unless only the items dated within
 *  the timeline's window are asked for and the "unknown dates" switch is off. */
export const undatedItemsShown = (windowFilter: boolean, showUndated: boolean): boolean => !windowFilter || showUndated
