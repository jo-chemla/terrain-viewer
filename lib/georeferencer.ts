// Klokan's Georeferencer (now part of Old Maps Online): what a browser can
// and cannot reach, measured 2026-12-09 (details in
// docs/content/docs/features/historical-sources.mdx and
// .claude/memory/allmaps-overlays.md).
//
// - The site, its API (`/api/v1/...`) and the search sit behind a Cloudflare
//   challenge with no CORS header, and the API's georeferences
//   (`/api/v1/georeferences/<id>`) arrive as an encrypted string that the
//   public viewer decodes in its own script: no client can read the control
//   points, and we do not decode them.
// - The documented link API needs no key: `https://<institution>.georeferencer.com/id/<custom-id>`
//   opens a map's viewer page (`/reviewed`, `/link`, `/state?callback=` for
//   JSONP status). For David Rumsey the custom id is the catalog's List No
//   (`2730.001`), not the LUNA id.
// - The tiles are CORS-open (`Access-Control-Allow-Origin: *`) at
//   `https://wmts.oldmapsonline.org/maps/<mapId>/<version>/{z}/{x}/{y}.png?key=<key>`
//   (and `.../WMTSCapabilities.xml?key=`), where the key is the signed-in
//   user's map key: the viewer's 3D mode and the "Map links for GIS apps"
//   panel hand it out only after sign-in (a free Old Maps Online account). A
//   MapTiler Cloud key is refused ("Invalid map key").
//
// So this app takes a Georeferencer tile link pasted from that panel, keeps
// the key in Settings (georeferencerKeyAtom) and saves a placeholder in its
// place, like the Planet and Sentinel Hub keys (lib/key-placeholders.ts).

export const GEOREFERENCER_KEY_PLACEHOLDER = "{georeferencerKey}"

/** A Georeferencer tile link: the map, the georeference's version (its
 *  timestamp) and what follows (a z/x/y template or the capabilities). */
export interface GeoreferencerLink {
  mapId: string
  version: string
  kind: "xyz" | "wmts"
  /** The key the link carried, when it was not already the placeholder. */
  key?: string
}

const TILE_RE = /^https?:\/\/wmts\.oldmapsonline\.org\/maps\/([^/?#]+)\/([^/?#]+)\/([^?#]*)(\?[^#]*)?/i

/** Reads a wmts.oldmapsonline.org link; braces may come percent-encoded. */
export function parseGeoreferencerLink(raw: string): GeoreferencerLink | null {
  const url = raw.trim().replace(/%7B/gi, "{").replace(/%7D/gi, "}")
  const m = TILE_RE.exec(url)
  if (!m) return null
  const [, mapId, version, rest, query = ""] = m
  const kind = /WMTSCapabilities\.xml$/i.test(rest) ? "wmts" : /\{z\}\/\{x\}\/\{y\}/.test(rest) || /^\d+\/\d+\/\d+\.\w+$/.test(rest) ? "xyz" : null
  if (!kind) return null
  const key = new URLSearchParams(query.slice(1)).get("key") ?? undefined
  return { mapId: decodeURIComponent(mapId), version: decodeURIComponent(version), kind, ...(key && key !== GEOREFERENCER_KEY_PLACEHOLDER ? { key } : {}) }
}

/** The link to save: the z/x/y template (a single tile's address becomes
 *  the template) or the capabilities, with the key placeholder. */
export function georeferencerTemplate(link: GeoreferencerLink): string {
  const base = `https://wmts.oldmapsonline.org/maps/${link.mapId}/${link.version}`
  return link.kind === "wmts"
    ? `${base}/WMTSCapabilities.xml?key=${GEOREFERENCER_KEY_PLACEHOLDER}`
    : `${base}/{z}/{x}/{y}.png?key=${GEOREFERENCER_KEY_PLACEHOLDER}`
}

/** Any key in a wmts.oldmapsonline.org address becomes the placeholder. */
export function maskGeoreferencerKey(url: string): string {
  return /^https?:\/\/wmts\.oldmapsonline\.org\//i.test(url) ? url.replace(/([?&]key=)[^&#]*/i, `$1${GEOREFERENCER_KEY_PLACEHOLDER}`) : url
}

/** A David Rumsey map's page on Georeferencer, by its catalog List No
 *  (Georeferencer's custom id for the collection; the LUNA id is not
 *  known there). Opens the viewer; signed in, its "Map links for GIS apps"
 *  give the tile link this app takes. */
export const rumseyGeoreferencerUrl = (listNo: string): string => `https://davidrumsey.georeferencer.com/id/${encodeURIComponent(listNo.trim())}`
