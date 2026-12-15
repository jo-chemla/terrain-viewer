// The user's own dated sources on the historical timeline, as pure logic:
// which of them get a tick, what stands on it, and how a catalog pick is kept
// as a source. Tested by lib/own-ticks.test.ts, rendered by
// components/TerrainControlPanel/historical-timeline-panel.tsx.
//
// One picture, one tick: a source kept from a catalog (an OAM upload, a STAC
// scene, an ELI layer), or added by the address of a catalog item's file, has
// the catalog's tick while that catalog is on and lists the item, and a tick
// of its own otherwise (the catalog switched off, the view elsewhere, the
// page opened again). Compared by item (lib/catalog-item-ref.ts), not by id.
import { itemRefOf, tickItemRef } from "./catalog-item-ref.ts"

export interface DatedSource { id: string; name: string; captureDate?: string; transient?: boolean; bounds?: readonly number[]; infoUrl?: string }
export interface OwnTick<M> { source: string; key: number; dateMs: number; label: string; ref: string; meta: M & { date?: string; bounds?: [number, number, number, number]; url?: string; dateSource?: string } }

/** The own ticks of `sources`: one per dated source, less the ones whose item
 *  `listed` (the ticks of the catalogs that are on) has already, and one only
 *  for two sources that are the same item. `known` gives what a catalog said
 *  of the item this session (its outline, resolution, thumbnail). A date that
 *  is no day is no tick. */
export function ownTicksOf<M extends object>(
  sources: readonly DatedSource[],
  listed: Iterable<{ source: string; ref?: string }>,
  ownSource: string,
  known: (itemRef: string) => { meta?: M; bounds?: readonly number[] } | undefined = () => undefined,
): OwnTick<M>[] {
  const taken = new Set<string>()
  for (const t of listed) { const r = tickItemRef(t); if (r) taken.add(r) }
  const out: OwnTick<M>[] = []
  sources.forEach((b, i) => {
    if (b.transient || !b.captureDate || !/^\d{4}-\d{2}-\d{2}$/.test(b.captureDate)) return
    const dateMs = Date.parse(`${b.captureDate}T00:00:00Z`)
    if (!Number.isFinite(dateMs)) return
    const item = itemRefOf(b.id)
    if (taken.has(item)) return
    taken.add(item)
    const k = known(item)
    const bounds = (b.bounds ?? k?.bounds) as [number, number, number, number] | undefined
    // `i`: two sources of one day keep apart (the key is the list's React key).
    out.push({ source: ownSource, key: dateMs + i, dateMs, label: b.name, ref: b.id, meta: { ...(k?.meta ?? ({} as M)), date: b.captureDate, bounds, url: b.infoUrl, dateSource: "capture date of your source" } })
  })
  return out
}

/** A catalog item kept among the user's sources, as an overlay on top: the
 *  entry of a transient pick becomes the user's own, its capture day filled
 *  in when the entry was made before the catalogs gave one. */
export function keptAsOverlay<S extends { id: string; role?: string; stack?: string; transient?: boolean; captureDate?: string }>(list: S[], ref: string, src: S | undefined): S[] {
  if (list.some((b) => b.id === ref)) {
    return list.map((b) => (b.id === ref ? { ...b, role: "overlay", stack: b.stack ?? "top", transient: false, ...(b.captureDate || !src?.captureDate ? {} : { captureDate: src.captureDate }) } : b))
  }
  return src ? [...list, { ...src, role: "overlay", stack: src.stack ?? "top", transient: false }] : list
}
