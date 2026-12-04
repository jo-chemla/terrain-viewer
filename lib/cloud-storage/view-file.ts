// The provider-independent half of saving views to cloud storage (Dropbox,
// Google Drive): the file a view becomes, the names of its two files, the
// short-link references of a shared file (?view=dropbox/… and
// ?view=gdrive/…) and the public read behind them, and the PKCE pair of an
// OAuth sign-in. No dependency, plain fetch: tested offline by
// lib/cloud-storage/view-file.test.ts.
//
// A view file is the same record an AT Protocol saved view is
// (lib/atproto-view.ts: buildViewRecord), as JSON, so the masking of
// credentials, the schema version and the reading back are the ones the
// AT Protocol path already has. The picture is a sibling file.
import { VIEW_PARAM, VIEW_SCHEMA_VERSION, buildViewRecord, isViewRecord, type ViewRecord } from "../atproto-view"

export const VIEW_FILE_EXT = ".tvview.json"
export const THUMBNAIL_EXT = ".jpg"

// ── the file ─────────────────────────────────────────────────────────────

export interface ViewFileOptions { title?: string; createdAt?: Date; appVersion?: string; site?: string }

/** The JSON text of a view, from the query string of a link to it (which
 *  names the mode: lib/mode-share-url.ts searchNamingMode). */
export function buildViewFile(search: string | URLSearchParams, opts: ViewFileOptions = {}): { record: ViewRecord; text: string } {
  const record = buildViewRecord(search, opts)
  return { record, text: `${JSON.stringify(record, null, 2)}\n` }
}

/** Why a view file could not be opened: `message` for the reader, `kind` for
 *  the caller that words a link's failure (lib/unknown-source-ids.ts). */
export type ViewFileErrorKind = "not-found" | "network" | "unreadable" | "newer" | "refused" | "unavailable"
export class ViewFileError extends Error {
  kind: ViewFileErrorKind
  constructor(message: string, kind: ViewFileErrorKind = "unreadable") { super(message); this.name = "ViewFileError"; this.kind = kind }
}

/** A downloaded file's text as a view record. Throws a ViewFileError that
 *  says why not. A file is somebody else's data: the record is checked as an
 *  AT Protocol one is, and expandedViewUrl filters it again. */
export function parseViewFile(text: string): ViewRecord {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new ViewFileError("The file is not a Terrain Viewer view (not JSON).") }
  if (!isViewRecord(value)) throw new ViewFileError("The file is not a Terrain Viewer view.")
  if (typeof value.schemaVersion === "number" && value.schemaVersion > VIEW_SCHEMA_VERSION) {
    throw new ViewFileError("This view was saved by a newer version of the app. Reload the page to get the current version, then open it again.", "newer")
  }
  return value
}

/** The base name of a view's two files: the title, with the characters
 *  that some file system or a URL path refuses replaced by spaces, then the
 *  time (UTC), so two views of the same title never collide and a list can
 *  show titles without opening each file (titleFromBaseName). */
export function viewFileBaseName(title: string, at: Date = new Date()): string {
  const clean = cleanFileTitle(title)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${clean} ${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}-${p(at.getUTCHours())}${p(at.getUTCMinutes())}${p(at.getUTCSeconds())}`
}

/** The base name of a view renamed to `title`: the new title, the old time
 *  stamp kept (the " (1)" of a taken name dropped). A base name with no
 *  time stamp gets the current time. */
export function renamedBaseName(oldBase: string, title: string, at: Date = new Date()): string {
  const stamp = / (\d{8}-\d{6})(?: \(\d+\))?$/.exec(oldBase)?.[1]
  return stamp ? `${cleanFileTitle(title)} ${stamp}` : viewFileBaseName(title, at)
}

/** A title as the first part of a file name: the characters that some file
 *  system or a URL path refuses replaced by spaces, 80 characters at most. */
function cleanFileTitle(title: string): string {
  return title.normalize("NFC").replace(/[\\/:*?"<>|#%\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim() || "Untitled view"
}

/** The title a base name was made from: its time stamp dropped, and the
 *  " (1)" a storage adds to a name that was taken. */
export function titleFromBaseName(base: string): string {
  return base.replace(/ \d{8}-\d{6}(?: \(\d+\))?$/, "").trim() || "Untitled view"
}

/** "abc.tvview.json" → "abc", or null when the name is not a view file. */
export function baseOfViewFile(name: string): string | null {
  return name.toLowerCase().endsWith(VIEW_FILE_EXT) ? name.slice(0, -VIEW_FILE_EXT.length) : null
}

// ── short links to a shared file ─────────────────────────────────────────

/** A view file shared by its owner, as a short link names it. */
export type CloudViewRef =
  | { provider: "dropbox"; kind: "scl"; id: string; rlkey: string; name: string }
  | { provider: "dropbox"; kind: "s"; id: string; name: string }
  | { provider: "gdrive"; id: string }

const DBX_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const DBX_RLKEY_RE = /^[A-Za-z0-9]{1,64}$/
// A file name as a shared link spells it: percent-encoded (spaces, accents).
const DBX_NAME_RE = /^[A-Za-z0-9._~%()!'*-]{1,600}$/
const GDRIVE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/

/** The value of ?view= for a cloud file, or null when it is none (an
 *  at/… reference is lib/atproto-view.ts's). */
export function parseCloudViewRef(value: string | null | undefined): CloudViewRef | null {
  if (!value) return null
  const parts = value.trim().split("/")
  if (parts[0] === "gdrive") return parts.length === 2 && GDRIVE_ID_RE.test(parts[1]) ? { provider: "gdrive", id: parts[1] } : null
  if (parts[0] !== "dropbox") return null
  if (parts.length === 4 && parts[1] === "s" && DBX_ID_RE.test(parts[2]) && DBX_NAME_RE.test(parts[3])) return { provider: "dropbox", kind: "s", id: parts[2], name: parts[3] }
  if (parts.length === 4 && DBX_ID_RE.test(parts[1]) && DBX_RLKEY_RE.test(parts[2]) && DBX_NAME_RE.test(parts[3])) return { provider: "dropbox", kind: "scl", id: parts[1], rlkey: parts[2], name: parts[3] }
  return null
}

export function formatCloudViewRef(ref: CloudViewRef): string {
  if (ref.provider === "gdrive") return `gdrive/${ref.id}`
  return ref.kind === "s" ? `dropbox/s/${ref.id}/${ref.name}` : `dropbox/${ref.id}/${ref.rlkey}/${ref.name}`
}

/** A Dropbox shared link (what sharing/create_shared_link_with_settings
 *  answers) as a reference: https://www.dropbox.com/scl/fi/<id>/<name>?rlkey=…
 *  or the older /s/<id>/<name>. Null for a folder link or anything else. */
export function dropboxSharedLinkToRef(link: string): CloudViewRef | null {
  let url: URL
  try { url = new URL(link) } catch { return null }
  if (!/^(www\.)?dropbox\.com$|^dl\.dropboxusercontent\.com$/.test(url.hostname)) return null
  const seg = url.pathname.split("/").filter(Boolean)
  if (seg[0] === "scl" && seg[1] === "fi" && seg.length === 4) {
    return parseCloudViewRef(`dropbox/${seg[2]}/${url.searchParams.get("rlkey") ?? ""}/${seg[3]}`)
  }
  if (seg[0] === "s" && seg.length === 3) return parseCloudViewRef(`dropbox/s/${seg[1]}/${seg[2]}`)
  return null
}

/** Where anyone reads a shared file, from the browser. Dropbox's download
 *  host answers with Access-Control-Allow-Origin: *. Google Drive's API reads
 *  a file shared with "anyone with the link" with an API key and allows the
 *  page's origin; without a key there is no CORS-open address, so null. */
export function cloudViewDownloadUrl(ref: CloudViewRef, opts: { driveApiKey?: string } = {}): string | null {
  if (ref.provider === "gdrive") {
    return opts.driveApiKey ? `https://www.googleapis.com/drive/v3/files/${ref.id}?alt=media&key=${encodeURIComponent(opts.driveApiKey)}` : null
  }
  return ref.kind === "s"
    ? `https://dl.dropboxusercontent.com/s/${ref.id}/${ref.name}?dl=1`
    : `https://dl.dropboxusercontent.com/scl/fi/${ref.id}/${ref.name}?rlkey=${ref.rlkey}&dl=1`
}

/** The short link: `pageHref`'s page with ?view= and nothing else. */
export function cloudViewLink(pageHref: string, ref: CloudViewRef): string {
  const url = new URL(pageHref)
  return `${url.origin}${url.pathname}?${VIEW_PARAM}=${formatCloudViewRef(ref)}`
}

export const providerLabel = (ref: CloudViewRef): string => (ref.provider === "gdrive" ? "Google Drive" : "Dropbox")

/** The view a short link to a shared file points at: one public download,
 *  no account. Throws a ViewFileError that says why not. */
export async function loadSharedCloudView(ref: CloudViewRef, opts: { driveApiKey?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<ViewRecord> {
  const url = cloudViewDownloadUrl(ref, opts)
  const label = providerLabel(ref)
  if (!url) throw new ViewFileError(`This copy of the app cannot open ${label} links: it was built without a Google API key for public Drive files.`, "unavailable")
  const f = opts.fetch ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000)
  let res: Response
  try {
    res = await f(url, { signal: controller.signal })
  } catch {
    throw new ViewFileError(`${label} did not answer. Check the connection and try the link again.`, "network")
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 404 || res.status === 410) throw new ViewFileError(`This view no longer exists on ${label}: its owner deleted it, or stopped sharing it.`, "not-found")
  if (ref.provider === "gdrive" && res.status === 403) throw new ViewFileError(`Google Drive refused the read (403): this copy of the app's Google API key must allow the Google Drive API and this site's address (${typeof location === "undefined" ? "its website restrictions" : location.origin}). Or the owner stopped sharing the view.`, "refused")
  if (res.status === 401 || res.status === 403) throw new ViewFileError(`${label} refused to hand this view over: its owner no longer shares it publicly.`, "refused")
  if (!res.ok) throw new ViewFileError(`${label} answered with an error (${res.status}).`, "network")
  return parseViewFile(await res.text())
}

// ── OAuth 2 PKCE (RFC 7636) ──────────────────────────────────────────────

export function base64Url(bytes: Uint8Array): string {
  let s = ""
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** A code verifier: 43 to 128 characters of the unreserved set. */
export function makeCodeVerifier(byteLength = 48): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return base64Url(bytes)
}

/** S256: base64url(SHA-256(verifier)). */
export async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

/** A JSON value as an HTTP header may carry it: Dropbox-API-Arg must be
 *  ASCII, so anything beyond is escaped the way JSON allows (\uXXXX). */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
}

// ── where a provider can sign in ─────────────────────────────────────────

/** Why a provider is off in this build, or null when its public id is set.
 *  The ids are public by design (an OAuth client id, a Dropbox app key):
 *  they come from the build's .env, never from the repository. */
export function providerUnavailableReason(provider: "dropbox" | "gdrive", env: Record<string, string | undefined>): string | null {
  if (provider === "dropbox") return env.VITE_DROPBOX_APP_KEY ? null : "Not configured in this copy of the app: it was built without a Dropbox app key (VITE_DROPBOX_APP_KEY)."
  return env.VITE_GOOGLE_CLIENT_ID ? null : "Not configured in this copy of the app: it was built without a Google OAuth client id (VITE_GOOGLE_CLIENT_ID)."
}

/** The API key public Drive links are read with: VITE_GOOGLE_DRIVE_API_KEY,
 *  else the app's general VITE_GOOGLE_API_KEY (which must then allow the
 *  Google Drive API as well), else none. */
export function driveApiKey(env: Record<string, string | undefined>): string {
  return env.VITE_GOOGLE_DRIVE_API_KEY || env.VITE_GOOGLE_API_KEY || ""
}

/** The OAuth redirect address of this page: the site's root, where the app
 *  finishes the sign-in before it starts. It is what an app registration
 *  lists (https://terrain-viewer.iconem.com/, http://localhost:5173/, …). */
export function oauthRedirectUri(loc: { origin: string }): string {
  return `${loc.origin}/`
}
