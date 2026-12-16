// The web pages that show a STAC catalog, collection or item to a person:
// where the app links instead of the raw JSON. Change the addresses, or which
// of the two is used, here.

export const STAC_BROWSER_URL = "https://terria-catalog.prod.heritagewatch.ai/tools/stac-browser/"
export const STAC_MAP_URL = "https://terria-catalog.prod.heritagewatch.ai/tools/stac-map/"
/** Which one the links open. */
const STAC_VIEWER: "browser" | "map" = "browser"

/** STAC Browser on a STAC JSON address (its path route takes no scheme: https). */
export const stacBrowserUrl = (href: string): string => `${STAC_BROWSER_URL}#/external/${href.replace(/^https?:\/\//i, "")}`
export const stacMapUrl = (href: string): string => `${STAC_MAP_URL}?href=${encodeURIComponent(href)}`
/** The page the app opens for a STAC JSON address. */
export const stacViewerUrl = (href: string): string => ((STAC_VIEWER as string) === "map" ? stacMapUrl(href) : stacBrowserUrl(href))
