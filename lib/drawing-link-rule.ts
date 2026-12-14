// Which remembered drawing layers a page shows when it opens.
//
// Drawing layers are remembered in this browser: drawn and imported ones
// with their features (OPFS), linked ones (?drawingUrl=) as a row whose
// address is fetched again. Before 2026-12-14 every remembered linked layer
// was put back into the drawingUrl list on every load, so a layer from an
// earlier link (the crater detections) came back on every other link, a
// docs page's included.
//
// The rule, once per page load:
// - A page opened from a link that carries its own state (any query, and not
//   a reload or a back/forward step): the layers that link's drawingUrl names
//   are on; every other remembered layer stays in the list, switched off
//   (hidden), and a linked one is not fetched until it is switched on.
// - A reload, a back/forward step, or the bare address: the layers as they
//   were left, the linked ones that are on fetched again.
// The untouched, empty default layer ("Layer 1" as created) is left alone:
// hiding it would only block the next drawing.
// Pure, for lib/drawing-link-rule.test.ts.

export interface RememberedLayer {
  id: string
  name: string
  hidden?: boolean
  sourceUrl?: string
}

/** Whether the page was opened from a link carrying its own state: a query,
 *  on a fresh navigation (`performance`'s navigation type "navigate";
 *  "reload" and "back_forward" keep what the page had). */
export function openedFromLink(search: string, navigationType: string | undefined): boolean {
  const query = search.startsWith("?") ? search.slice(1) : search
  return query.length > 0 && navigationType !== "reload" && navigationType !== "back_forward"
}

/** The layers after the rule, and the linked addresses to fetch again (the
 *  remembered linked layers that are on and that the link does not name). */
export function applyDrawingLinkRule<L extends RememberedLayer>(
  layers: readonly L[],
  opts: { fromLink: boolean; linkUrls: readonly string[]; isUntouchedDefault?: (layer: L) => boolean },
): { layers: L[]; restoreUrls: string[]; changed: boolean } {
  let changed = false
  const out = layers.map((l) => {
    if (!opts.fromLink || opts.isUntouchedDefault?.(l)) return l
    const named = !!l.sourceUrl && opts.linkUrls.includes(l.sourceUrl)
    if (named === !l.hidden) return l
    changed = true
    const next = { ...l }
    if (named) delete next.hidden
    else next.hidden = true
    return next
  })
  const restoreUrls = out
    .filter((l) => l.sourceUrl && !l.hidden && !opts.linkUrls.includes(l.sourceUrl))
    .map((l) => l.sourceUrl as string)
  return { layers: out, restoreUrls, changed }
}
