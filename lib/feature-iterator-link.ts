// Which drawing layer a link starts the Feature Iterator on.
//
// A link (?scrollTo=featureIterator, ?iteratorLayer=, ?iteratorIndex=,
// ?iteratorFeature=) starts the iterator once, when its layer has features.
// The layer is the one ?iteratorLayer= names, else the link's own
// ?drawingUrl= layer: never a layer this browser kept from an earlier visit.
// Before 2026-12-09 the pick ran as soon as any layer had features, so a
// remembered drawing (present at once) won over the link's CSV still being
// fetched, and the Crater candidates link iterated over the wrong layer.

export interface IteratorLinkLayer {
  id: string
  name: string
  /** Set on a layer fed by a ?drawingUrl= address. */
  sourceUrl?: string
}

/** The ?drawingUrl= addresses the page was opened with, in link order (a
 *  nuqs list, parsed as parseAsArrayOf does: split on commas, a comma inside
 *  an item written %2C in the decoded value). Read
 *  once at load: the app later writes the remembered linked layers' addresses
 *  into the same parameter. */
export function linkDrawingUrls(params: URLSearchParams): string[] {
  const raw = params.get("drawingUrl")
  if (!raw) return []
  return raw.split(",").map((s) => s.replaceAll("%2C", ",").trim()).filter(Boolean)
}

/** The layer to start on, or undefined to wait (its features not loaded yet).
 *  `iteratorLayer` matches a layer's id, its drawingUrl or its name (any case),
 *  a remembered layer included. Without it, the first of the link's drawingUrl
 *  layers (in link order) that has features; a link with no drawingUrl takes
 *  the first layer with any. */
export function pickLinkIteratorLayer<L extends IteratorLinkLayer>(
  layers: readonly L[],
  hasFeatures: (layer: L) => boolean,
  link: { iteratorLayer?: string | null; drawingUrls: readonly string[] },
): L | undefined {
  const wanted = link.iteratorLayer?.trim()
  if (wanted) {
    const named = layers.find((l) => l.id === wanted || l.sourceUrl === wanted || l.name.trim().toLowerCase() === wanted.toLowerCase())
    return named && hasFeatures(named) ? named : undefined
  }
  if (link.drawingUrls.length > 0) {
    for (const url of link.drawingUrls) {
      const layer = layers.find((l) => l.sourceUrl === url)
      if (layer && hasFeatures(layer)) return layer
    }
    return undefined
  }
  return layers.find(hasFeatures)
}
