// The historical timeline's pills, as pure logic: which tick an overlay's
// pill sits on (its id, or the raw address of a catalog item, matched by
// lib/catalog-item-ref.ts), how pills landing on the same place stack, and
// whether the undated items show. Rendered by historical-timeline-panel.tsx.
import { itemRefOf, sameCatalogItem, tickItemRef } from "./catalog-item-ref.ts"

/** Whether two ids (an overlay's, a tick's ref) name the same item: one id
 *  per item (lib/catalog-item-ref.ts), a raw address matching its item. */
export const sameOverlayItem = sameCatalogItem

export interface OverlayPill { /** The id in the view's overlayBasemapIds. */ id: string; side: string }

/** Every active overlay with a known date, on its tick: `byRef` keys the
 *  pills by the ref of the tick they sit on (a tick among `ticks` when one
 *  names the same item, whatever the id's form), `extra` holds the ticks
 *  found by `lookup` for overlays whose item is not among `ticks` (kept from
 *  another place, a search hit). An overlay with no tick anywhere (no date
 *  known) gets no pill. `overlays` is in view order. */
export function overlayPillsByTick<T extends { source?: string; ref?: string }>(
  overlays: Iterable<readonly [side: string, ids: readonly string[]]>,
  ticks: readonly T[],
  lookup: (ref: string) => T | undefined,
): { byRef: Map<string, OverlayPill[]>; extra: T[] } {
  const byRef = new Map<string, OverlayPill[]>()
  const extra: T[] = []
  // The ticks by the item they stand for: a source of the user's, an ELI
  // layer and a catalog's item each name it their own way.
  const refOfItem = new Map<string, string>()
  const wanted = [...overlays]
  // Read on every render of the timeline, its ticks by the thousand.
  if (!wanted.some(([, ids]) => ids.length)) return { byRef, extra }
  for (const t of ticks) { const item = tickItemRef(t); if (item && !refOfItem.has(item)) refOfItem.set(item, t.ref!) }
  for (const [side, ids] of wanted) {
    for (const id of ids) {
      const own = itemRefOf(id)
      let ref = refOfItem.get(own)
      if (!ref) {
        const t = lookup(own)
        if (t?.ref) { extra.push(t); refOfItem.set(own, t.ref); ref = t.ref }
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

/** An overlay pill's height, px (20 px wide: 2 px of padding each side, so
 *  the icon and letter breathe); a basemap handle is a 16 px disc. */
export const OVERLAY_PILL_PX = 18
export const HANDLE_PX = 16
/** The gap between two stacked pills, px: none, their background-coloured
 *  borders already part them (1 px until 2026-12-14). */
export const STACK_GAP_PX = 0
/** How tall a stack may grow before its pills overlap, px (the track and a
 *  little above and below it). */
const STACK_MAX_PX = 56

/** Pills on the same tick (within `tol` percent) or at the same edge form a
 *  stack: each pill's place in its stack, the stack's size, and its vertical
 *  offset from the track's middle in px, by key, in the order given (the
 *  first one is the top). Pills are `size` px tall (default 16) and touch
 *  (STACK_GAP_PX), the stack centred on the track; a stack taller than 56 px
 *  tightens, its pills overlapping a little. */
export function stackPills(pills: readonly { key: string; pos: PillPos; size?: number }[], tol = 0.05): Map<string, { index: number; count: number; offset: number }> {
  const stacks: { pos: PillPos; items: { key: string; size: number }[] }[] = []
  for (const p of pills) {
    const item = { key: p.key, size: p.size ?? HANDLE_PX }
    const s = stacks.find((g) => (typeof g.pos === "number" && typeof p.pos === "number" ? Math.abs(g.pos - p.pos) < tol : g.pos === p.pos))
    if (s) s.items.push(item)
    else stacks.push({ pos: p.pos, items: [item] })
  }
  const out = new Map<string, { index: number; count: number; offset: number }>()
  for (const s of stacks) {
    const n = s.items.length
    const natural = s.items.reduce((h, it) => h + it.size, 0) + STACK_GAP_PX * (n - 1)
    // Squeeze the gaps (negative: overlap) when the stack would be too tall.
    const gap = n > 1 && natural > STACK_MAX_PX ? STACK_GAP_PX - (natural - STACK_MAX_PX) / (n - 1) : STACK_GAP_PX
    const total = natural + (gap - STACK_GAP_PX) * (n - 1)
    let top = -total / 2
    s.items.forEach((it, index) => {
      out.set(it.key, { index, count: n, offset: n === 1 ? 0 : top + it.size / 2 })
      top += it.size + gap
    })
  }
  return out
}

/** Whether the catalog items with no known date (a Map Warper map with no
 *  year) are listed and drawn: always, unless only the items dated within
 *  the timeline's window are asked for and the "unknown dates" switch is off. */
export const undatedItemsShown = (windowFilter: boolean, showUndated: boolean): boolean => !windowFilter || showUndated

/** The steps of the overlap filters, the timeline's and the coverage
 *  list's: any, at least 5, 25, 50, 90 %. 5 % (the coverage list's In view
 *  default) is the step that drops a country-wide map over a city. */
export const TIMELINE_OVERLAP_STEPS = [0, 0.05, 0.25, 0.5, 0.9] as const

/** Whether an item passes the timeline's overlap minimums: `stats` are its
 *  two shares (lib/coverage-in-view.ts itemOverlapStats; undefined: the item
 *  has no extent, a provider's date or a worldwide mosaic, and always
 *  passes; null: it is out of the view). */
export function passesOverlap(stats: { cover: number; inView: number } | null | undefined, minCover: number, minInView: number): boolean {
  if (stats === undefined || (minCover <= 0 && minInView <= 0)) return true
  if (!stats) return false
  // A hair under the step still passes (63.9999 % reads as 64 %).
  return stats.cover >= minCover - 1e-6 && stats.inView >= minInView - 1e-6
}

/** The tick a historical view with no date yet lands on (the timeline's
 *  "first landing"): the newest tick of its source, unless the view is on a
 *  catalog item, by its id or by the raw address of the file the item reads
 *  (`basemapSourceA=https://…/scene.tif`), or by a source of the user's
 *  reading that file (lib/catalog-item-ref.ts itemRefOf). That view's item is its tick, and
 *  a jump would swap its imagery: until 2026-12-14 the Eyes on Heritage
 *  Cairo link (two Planet scenes by their COG addresses, no dates) had both
 *  views rewritten to the catalog's newest scene once the catalog loaded and
 *  matched the addresses. `isItem` tells the id of one item (a catalog's, an ELI
 *  layer, a dated source of the user's). */
export function firstLandingTick<T>(viewSourceId: string, isItem: (ref: string) => boolean, pool: readonly T[]): T | null {
  const ref = itemRefOf(viewSourceId)
  if (ref !== viewSourceId || isItem(ref)) return null
  return pool.length ? pool[pool.length - 1] : null
}
