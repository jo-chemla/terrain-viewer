// What every file the app writes says about itself: the address of the view
// that made it, the credits and licences of the data in it, the software.
// One builder for the snapshots (EXIF, PNG text), the GeoTIFFs (TIFF tags)
// and the videos (container tags); lib/image-metadata.ts,
// lib/float-geotiff.ts and lib/video-tags.ts only write it.
//
// The credits come in as the map's attribution line shows them
// (lib/source-credit.ts); the licence is looked up from the same records as
// the docs' Attribution page (lib/attribution-list.ts).
import { getDefaultStore } from "jotai"
import { attributionRows } from "./attribution-list"
import customSources from "./custom-sources.json"
import { sourceCredit, type CreditedSource } from "./source-credit"
import {
  cesiumIonKeyAtom, customBasemapSourcesAtom, customTerrainSourcesAtom, customVectorSourcesAtom, georeferencerKeyAtom, hereKeyAtom,
  mapboxKeyAtom, maptilerKeyAtom, meteoFranceKeyAtom, planetAccessTokenAtom, planetKeyAtom, protomapsKeyAtom, sentinelHubInstanceIdAtom,
} from "./settings-atoms"

export interface FileOrigin {
  /** The link that reopens the view, without any key. */
  url: string
  /** What the file is, then the link. Never starts with "{": the app reads a
   *  JSON description as a capture date (lib/capture-date.ts). */
  description: string
  /** Data credits with their licences, then the software's. */
  copyright: string
  software: string
}

const SOFTWARE = "Terrain Viewer (https://terrain-viewer.iconem.com)"
const MAKER = "Terrain Viewer (Iconem CTO, Jonathan Chemla)"

// ─── The link ────────────────────────────────────────────────────────────────

const REMOVED = "KEY_REMOVED"
// The address holds other addresses (a source by URL, a drawing's), encoded
// once or twice: every separator is matched plain and percent-encoded.
const enc = (hex: string) => `%(?:25)*(?:${hex})`
const VALUE = `(?:(?!${enc("26|2C|22|23|20|3D|7C|5D|7D")})[^&#,"\\s=|])+`
const SECRET_NAME = "(?:[\\w.-]*(?:key|token|secret|password|passwd|signature|credential|accesskeyid|accessid|key-pair-id)|sig|api|auth|authorization|pwd|ticket|gkt|policy)"
const SECRET_PARAM = new RegExp(`((?:[?&]|${enc("3F|26")})${SECRET_NAME}(?:=|${enc("3D")}))(?!\\{|${enc("7B")})${VALUE}`, "gi")
const USER_INFO = new RegExp(`((?::|${enc("3A")})(?:/|${enc("2F")}){2})[^/?&@%=\\s]+(?::|${enc("3A")})(?:(?!${enc("2F|40")})[^/?&@\\s])+(?:@|${enc("40")})`, "gi")
// A Sentinel Hub instance id sits in the path (lib/key-placeholders.ts).
const SENTINEL_HUB = new RegExp(`(dataspace\\.copernicus\\.eu(?:/|${enc("2F")})ogc(?:/|${enc("2F")})wm(?:t)?s(?:/|${enc("2F")}))[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}`, "gi")

/** An address of the app with no secret in it: key, token and signature
 *  parameters of any address inside it, passwords, and every occurrence of
 *  `secrets` (the keys this browser stores). Placeholders ({planetKey}) stay. */
export function keylessUrl(href: string, secrets: readonly string[] = []): string {
  let out = href
  for (const s of secrets) {
    const secret = s.trim()
    // A short value would match ordinary text.
    if (secret.length < 8) continue
    for (const form of new Set([secret, encodeURIComponent(secret), encodeURIComponent(encodeURIComponent(secret))])) out = out.split(form).join(REMOVED)
  }
  return out.replace(SECRET_PARAM, `$1${REMOVED}`).replace(USER_INFO, "$1").replace(SENTINEL_HUB, `$1${REMOVED}`)
}

// ─── The credits ─────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©" }
/** A map credit (HTML) as the text the attribution box shows. */
export function creditText(html: string): string {
  return html.replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec, hex, name) => (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name.toLowerCase()] ?? m))
    .replace(/\s+/g, " ").trim()
}

export interface Licence { name?: string; url?: string }
export type LicensedSource = CreditedSource & { licenseName?: string; licence?: string; licenceUrl?: string }

const licenceKey = (l: Licence) => l.name ?? l.url ?? ""
const withoutDoi = (text: string) => text.replace(/ · doi:\S+$/, "")

type LicenceIndex = Map<string, Licence | null>
/** `null`: sources of one credit under different licences, so none is said. */
function add(index: LicenceIndex, credit: string | undefined, licence: Licence): void {
  if (!credit) return
  const text = withoutDoi(creditText(credit))
  const known = index.get(text)
  if (known === undefined) index.set(text, licence)
  else if (known && licenceKey(known) !== licenceKey(licence)) index.set(text, null)
}

const LIB = customSources as unknown as Record<string, LicensedSource[]>
let builtIn: LicenceIndex | null = null
function builtInLicences(): LicenceIndex {
  if (builtIn) return builtIn
  builtIn = new Map()
  for (const r of attributionRows()) add(builtIn, r.credit, { name: r.licence, url: r.licenceUrl })
  // The map's line is the short credit where there is one.
  for (const list of ["SAMPLE_TERRAIN_SOURCES", "SAMPLE_BASEMAPS_SOURCES", "SAMPLE_VECTOR_SOURCES"])
    for (const s of LIB[list]) if (s.shortAttribution || s.attribution) add(builtIn, sourceCredit(s), { name: s.licenseName, url: s.licenseUrl })
  return builtIn
}

/** A credit as the map shows it, or with the licence of the very source it is
 *  for: two products of one agency can share a credit and not a licence. */
export type Credit = string | undefined | { credit: string; licence: Licence }

/** Each credit as text, once, followed by its licence when one is on record. */
export function creditsWithLicences(credits: readonly Credit[], own: readonly LicensedSource[] = []): string[] {
  const index: LicenceIndex = new Map()
  for (const s of own) add(index, sourceCredit(s), { name: s.licenseName ?? s.licence, url: s.licenseUrl ?? s.licenceUrl })
  const exact: LicenceIndex = new Map()
  for (const c of credits) if (typeof c === "object" && licenceKey(c.licence)) add(exact, c.credit, c.licence)
  const licenceOf = (text: string) => {
    const said = exact.get(text)
    if (said) return said
    const mine = index.get(text)
    return mine && licenceKey(mine) ? mine : builtInLicences().get(text)
  }
  const withLicence = (text: string): string => {
    const key = withoutDoi(text)
    const l = licenceOf(key)
    // A difference of two sources joins their credits with "; ".
    if (l === undefined && key.includes("; ")) return text.split("; ").map(withLicence).join("; ")
    if (!l) return text
    const said = [l.name && !text.toLowerCase().includes(l.name.toLowerCase()) ? l.name : "", l.url].filter(Boolean).join(", ")
    return said ? `${text} (licence: ${said})` : text
  }
  return [...new Set(credits.map((c) => creditText((typeof c === "object" ? c.credit : c) ?? "")).filter(Boolean))].map(withLicence)
}

/** The origin of a file. `what`: what it is, in words. */
export function fileOrigin({ what, href, credits, own = [], secrets = [], made = "Rendered" }: {
  what: string; href: string; credits: readonly Credit[]; own?: readonly LicensedSource[]; secrets?: readonly string[]
  /** "Exported" for data the app passes on as it is. */
  made?: "Rendered" | "Exported"
}): FileOrigin {
  const url = keylessUrl(href, secrets)
  const lines = creditsWithLicences(credits, own)
  return {
    url,
    description: `${what}: ${url}`,
    copyright: lines.length ? `Map data: ${lines.join(" | ")}. ${made} with ${MAKER}.` : `${made} with ${MAKER}. Data credits: see the sources of the linked view.`,
    software: SOFTWARE,
  }
}

const KEY_ATOMS = [
  mapboxKeyAtom, maptilerKeyAtom, hereKeyAtom, planetKeyAtom, planetAccessTokenAtom, protomapsKeyAtom, cesiumIonKeyAtom, meteoFranceKeyAtom, georeferencerKeyAtom, sentinelHubInstanceIdAtom,
]

/** The origin of a file made from the view on screen, now. */
export function viewOrigin(what: string, credits: readonly Credit[], made?: "Rendered" | "Exported", href = window.location.href): FileOrigin {
  const store = getDefaultStore()
  return fileOrigin({
    what, href, credits, made,
    own: [...store.get(customTerrainSourcesAtom), ...store.get(customBasemapSourcesAtom), ...store.get(customVectorSourcesAtom)] as LicensedSource[],
    secrets: KEY_ATOMS.map((a) => String(store.get(a) ?? "")),
  })
}
