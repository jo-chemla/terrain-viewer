// API keys never live in a saved source's URL: a source that needs one (a
// Planet scene's tiles, a Copernicus Sentinel Hub layer) stores a
// placeholder, filled with this browser's own key when the tiles are
// requested. A shared link or an exported list then carries no key, and each
// recipient's tiles use their own.
import { getDefaultStore } from "jotai"
import { georeferencerKeyAtom, planetKeyAtom, sentinelHubInstanceIdAtom } from "./settings-atoms"
import { GEOREFERENCER_KEY_PLACEHOLDER, maskGeoreferencerKey } from "./georeferencer"

export const PLANET_KEY_PLACEHOLDER = "{planetKey}"
export const SH_INSTANCE_PLACEHOLDER = "{shInstance}"

const SH_OGC_RE = /(sh\.dataspace\.copernicus\.eu\/ogc\/(?:wms|wmts)\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi

export function fillKeyPlaceholders(url: string): string {
  let out = url
  if (out.includes(PLANET_KEY_PLACEHOLDER)) out = out.split(PLANET_KEY_PLACEHOLDER).join(encodeURIComponent(getDefaultStore().get(planetKeyAtom).trim()))
  if (out.includes(SH_INSTANCE_PLACEHOLDER)) out = out.split(SH_INSTANCE_PLACEHOLDER).join(encodeURIComponent(getDefaultStore().get(sentinelHubInstanceIdAtom).trim()))
  if (out.includes(GEOREFERENCER_KEY_PLACEHOLDER)) out = out.split(GEOREFERENCER_KEY_PLACEHOLDER).join(encodeURIComponent(getDefaultStore().get(georeferencerKeyAtom).trim()))
  return out
}

/** The reverse, for anything about to be saved or shared: a Sentinel Hub
 *  instance id in a sh.dataspace.copernicus.eu OGC URL, and the key of a
 *  Georeferencer tile link, become their placeholders. */
export function maskKeys(url: string): string {
  return maskGeoreferencerKey(url.replace(SH_OGC_RE, `$1${SH_INSTANCE_PLACEHOLDER}`))
}
