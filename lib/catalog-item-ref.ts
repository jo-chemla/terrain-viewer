// One id per catalog item, whatever path put it on a view.
//
// An Allmaps map is `custom-basemap-cat-cat-allmaps--<map>` everywhere: the
// Allmaps and David Rumsey catalogs' ticks, "Use" on an Allmaps or Rumsey
// footprint in Sources Coverage, and the links. (Until 2026-12-14 "Use" made
// `custom-basemap-allmaps-<map>` and the Rumsey catalog
// `custom-basemap-cat-cat-rumsey--<map>`, so the same map had three ids and
// the timeline needed an alias table to give it its pill.)
//
// A catalog item can also sit on a view under its own address: a basemap set
// by a raw COG URL (`basemapSourceA=https://…/scene.tif`) is the same item as
// the catalog tick whose basemap reads that file. The catalogs note each
// item's address here as they register it; `catalogItemRef` turns either
// form into the tick's ref. Pure (no imports), so the timeline's pill logic
// and its test can use it.

/** The one id of an Allmaps map (a 16-hex annotation id). */
export const allmapsItemId = (mapId: string): string => `custom-basemap-cat-cat-allmaps--${mapId}`

/** The forms an Allmaps map had before 2026-12-14, rewritten to the one id
 *  (old links keep opening, nothing else reads them). */
const OLD_ALLMAPS_ID = /^custom-basemap-(?:allmaps-|cat-cat-rumsey--)([0-9a-f]{16})$/

const refByUrl = new Map<string, string>()
/** An address as compared: no surrounding spaces, no trailing slash, https. */
const urlKey = (url: string): string => url.trim().replace(/^http:\/\//i, "https://").replace(/\/+$/, "")
const looksLikeUrl = (s: string): boolean => /^https?:\/\//i.test(s.trim())

/** A catalog registers an item: its ref and the address its basemap reads. */
export function noteCatalogItemUrl(ref: string, url: string | undefined): void {
  if (url && looksLikeUrl(url) && !url.includes("{")) refByUrl.set(urlKey(url), ref)
}

/** The ref of the catalog item `id` names: an old Allmaps form rewritten,
 *  a raw address that a registered item reads replaced by that item's ref,
 *  any other id itself. */
export function catalogItemRef(id: string): string {
  const m = OLD_ALLMAPS_ID.exec(id)
  if (m) return allmapsItemId(m[1])
  if (looksLikeUrl(id)) return refByUrl.get(urlKey(id)) ?? id
  return id
}

/** Whether two ids (an overlay's or a basemap's, a tick's ref) name the same item. */
export const sameCatalogItem = (a: string | undefined | null, b: string | undefined | null): boolean =>
  !!a && !!b && (a === b || catalogItemRef(a) === catalogItemRef(b))

/** For tests: forget the registered addresses. */
export const clearCatalogItemUrls = (): void => refByUrl.clear()
