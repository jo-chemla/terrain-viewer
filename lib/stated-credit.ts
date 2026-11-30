import type { Map as MaplibreMap } from "maplibre-gl"

// Credits a view states before its MapLibre source exists. A source is
// credited by the vendor only once it is in the style, and a client-read VRT
// mounts only after its whole XML index is fetched and parsed (Copernicus
// GLO-30: 11.7 MB from OpenTopography, 6 to 8 s on a good line, before
// MapLibre has a source to read `attribution` from); a source that fails to
// open never mounts at all. The credit, DOI included, is the source record's
// own (lib/source-credit.ts), so it is stated here from the record as soon as
// the source is chosen and the vendor's copy, the same string, merges with it
// once the source is in. Keyed per map and per slot ("terrain").
//
// Kept apart from the control (components/MapControls/AttributionControlCollapsed.tsx)
// so that MapSources.tsx, which the tile service bundles through
// lib/isoline-measures.ts, imports no maplibre-gl value.
const statedCredits = new WeakMap<MaplibreMap, Map<string, string>>()
const creditListeners = new Set<() => void>()

/** States (or with `undefined` withdraws) a map's credit for `slot` until its
 *  source is in the style. Every mounted attribution control redraws. */
export function setStatedCredit(map: MaplibreMap, slot: string, credit: string | undefined): void {
  let slots = statedCredits.get(map)
  if ((slots?.get(slot)) === credit) return
  if (credit) {
    if (!slots) statedCredits.set(map, slots = new Map())
    slots.set(slot, credit)
  } else {
    slots?.delete(slot)
  }
  for (const l of creditListeners) l()
}

/** The credits a map states now. */
export function statedCreditsOf(map: MaplibreMap): Iterable<string> {
  return statedCredits.get(map)?.values() ?? []
}

/** Calls `listener` on every change; returns the unsubscribe. */
export function onStatedCreditChange(listener: () => void): () => void {
  creditListeners.add(listener)
  return () => { creditListeners.delete(listener) }
}
