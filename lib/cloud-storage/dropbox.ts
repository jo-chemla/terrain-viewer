// Dropbox as a place to save views: two files per view (the JSON record and
// its JPEG picture) in the app's own folder of the user's Dropbox
// (Apps/<app name>/), written from the browser with the user's token. No
// SDK and no server: OAuth 2 with PKCE (a public client, the app key is not
// a secret), then the HTTP API, which answers the page's origin (CORS).
//
// Adapted from kepler.gl's demo-app Dropbox provider (MIT, © contributors to
// the kepler.gl project: examples/demo-app/src/cloud-providers/dropbox):
// the shared-link reuse, the thumbnail batch, the JSON + picture pair. It
// used the dropbox SDK and the implicit grant through a popup page; this
// uses PKCE with a redirect and plain fetch.
//
// The app registration (only the owner of the deployment can make it) is
// described in docs/content/docs/features/cloud-storage.mdx.
import type { ViewRecord } from "../atproto-view"
import { modePageHref, searchNamingMode } from "../mode-share-url"
import type { CloudProvider, CloudUser, SavedViewItem, UploadViewInput, UploadViewResult } from "./provider"
import {
  THUMBNAIL_EXT, VIEW_FILE_EXT, asciiJson, baseOfViewFile, buildViewFile, cloudViewLink, codeChallenge, dropboxSharedLinkToRef, makeCodeVerifier,
  oauthRedirectUri, parseViewFile, providerUnavailableReason, renamedBaseName, titleFromBaseName, viewFileBaseName,
} from "./view-file"

const APP_KEY: string = import.meta.env.VITE_DROPBOX_APP_KEY ?? ""
const AUTH_KEY = "tv-dropbox-auth"
const PKCE_KEY = "tv-dropbox-pkce"
const PKCE_MAX_AGE_MS = 30 * 60_000
const STATE_PREFIX = "dbx."
const API = "https://api.dropboxapi.com/2"
const CONTENT = "https://content.dropboxapi.com/2"

interface StoredAuth { access_token: string; refresh_token?: string; expires_at: number; account_id: string; name?: string; email?: string }

function readAuth(): StoredAuth | null {
  try {
    const v = JSON.parse(localStorage.getItem(AUTH_KEY) ?? "null")
    return v && typeof v.access_token === "string" && typeof v.account_id === "string" ? v : null
  } catch { return null }
}
function writeAuth(a: StoredAuth | null): void {
  try { if (a) localStorage.setItem(AUTH_KEY, JSON.stringify(a)); else localStorage.removeItem(AUTH_KEY) } catch { /* storage blocked */ }
}

export class DropboxSessionExpired extends Error {
  constructor() { super("The Dropbox sign-in has expired: sign in again."); this.name = "DropboxSessionExpired" }
}

// ── signing in: authorize → back to the site's root with ?code&state ─────

/** True when the page was opened by Dropbox's redirect (the state is ours). */
export function isDropboxCallback(search: string = window.location.search): boolean {
  const p = new URLSearchParams(search)
  return (p.get("state") ?? "").startsWith(STATE_PREFIX) && (p.has("code") || p.has("error"))
}

async function startLogin(): Promise<never> {
  const verifier = makeCodeVerifier()
  const state = `${STATE_PREFIX}${makeCodeVerifier(16)}`
  const returnTo = `${window.location.pathname}${window.location.search}`
  try { localStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, returnTo, at: Date.now() })) } catch {
    throw new Error("This browser blocks local storage, which the sign-in needs.")
  }
  const url = new URL("https://www.dropbox.com/oauth2/authorize")
  url.searchParams.set("client_id", APP_KEY)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("redirect_uri", oauthRedirectUri(window.location))
  url.searchParams.set("code_challenge", await codeChallenge(verifier))
  url.searchParams.set("code_challenge_method", "S256")
  url.searchParams.set("token_access_type", "offline")
  url.searchParams.set("state", state)
  window.location.assign(url.toString())
  return new Promise<never>(() => {})
}

async function tokenRequest(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in?: number; account_id?: string }> {
  const res = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", body: new URLSearchParams({ ...body, client_id: APP_KEY }) })
  const json = await res.json().catch(() => null)
  if (!res.ok || typeof json?.access_token !== "string") throw new Error(json?.error_description || json?.error || `Dropbox refused the sign-in (${res.status}).`)
  return json
}

/** Run before the app starts on Dropbox's redirect: trades the code for a
 *  token and puts the address back to where the user was. */
export async function completeDropboxSignIn(): Promise<{ user: CloudUser | null; error?: string }> {
  const params = new URLSearchParams(window.location.search)
  // The code is single use: out of the address bar before anything else.
  window.history.replaceState(window.history.state, "", window.location.pathname)
  let stored: { verifier?: string; state?: string; returnTo?: string; at?: number } | null = null
  try { stored = JSON.parse(localStorage.getItem(PKCE_KEY) ?? "null"); localStorage.removeItem(PKCE_KEY) } catch { /* storage blocked */ }
  const back = stored?.returnTo
  if (back && back.startsWith("/") && !back.startsWith("//")) window.history.replaceState(window.history.state, "", back)
  if (params.has("error")) return { user: null, error: params.get("error_description") || (params.get("error") === "access_denied" ? "Access was refused." : params.get("error") ?? "Refused") }
  if (!stored?.verifier || stored.state !== params.get("state") || Date.now() - Number(stored.at) > PKCE_MAX_AGE_MS) {
    return { user: null, error: "The sign-in could not be matched with this browser's request (it took too long, or started in another browser). Try again." }
  }
  try {
    const t = await tokenRequest({ code: params.get("code") ?? "", grant_type: "authorization_code", redirect_uri: oauthRedirectUri(window.location), code_verifier: stored.verifier })
    const auth: StoredAuth = { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in ?? 14_400) * 1000, account_id: t.account_id ?? "" }
    writeAuth(auth)
    try {
      const me = await rpc<{ account_id: string; name?: { display_name?: string }; email?: string }>("users/get_current_account", null)
      writeAuth({ ...auth, account_id: me.account_id, name: me.name?.display_name, email: me.email })
    } catch { /* a name is for display only */ }
    return { user: dropbox.getUser() }
  } catch (e) {
    return { user: null, error: (e as Error)?.message ?? "Sign-in failed" }
  }
}

async function accessToken(): Promise<string> {
  const a = readAuth()
  if (!a) throw new Error("Sign in to Dropbox first.")
  if (Date.now() < a.expires_at - 60_000) return a.access_token
  if (!a.refresh_token) { writeAuth(null); throw new DropboxSessionExpired() }
  try {
    const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: a.refresh_token })
    writeAuth({ ...a, access_token: t.access_token, expires_at: Date.now() + (t.expires_in ?? 14_400) * 1000 })
    return t.access_token
  } catch {
    writeAuth(null)
    throw new DropboxSessionExpired()
  }
}

// ── the HTTP API ──────────────────────────────────────────────────────────

async function failure(res: Response): Promise<Error> {
  if (res.status === 401) { writeAuth(null); return new DropboxSessionExpired() }
  const text = await res.text().catch(() => "")
  let summary = text
  try { summary = JSON.parse(text)?.error_summary ?? text } catch { /* plain text */ }
  const err = new Error(`Dropbox: ${String(summary || res.statusText).slice(0, 200)} (${res.status})`)
  ;(err as Error & { summary?: string }).summary = String(summary)
  return err
}

/** An RPC endpoint (JSON in, JSON out). */
async function rpc<T>(path: string, arg: unknown): Promise<T> {
  const res = await fetch(`${API}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await accessToken()}`, ...(arg === null ? {} : { "content-type": "application/json" }) },
    body: arg === null ? undefined : JSON.stringify(arg),
  })
  if (!res.ok) throw await failure(res)
  return res.json() as Promise<T>
}

/** A content endpoint: the argument in a header, the bytes in the body. */
async function content(path: string, arg: unknown, body?: Blob | string): Promise<Response> {
  const res = await fetch(`${CONTENT}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await accessToken()}`, "dropbox-api-arg": asciiJson(arg), ...(body !== undefined ? { "content-type": "application/octet-stream" } : {}) },
    body,
  })
  if (!res.ok) throw await failure(res)
  return res
}

interface FileMetadata { ".tag": string; name: string; path_lower: string; path_display?: string; id: string; client_modified?: string }
interface DropboxLoad { path: string; thumbPath?: string }

async function upload(path: string, body: Blob | string): Promise<FileMetadata> {
  const res = await content("files/upload", { path, mode: "add", autorename: true, mute: true }, body)
  return res.json()
}

const thumbCache = new Map<string, string>()

export const dropbox: CloudProvider = {
  name: "dropbox",
  displayName: "Dropbox",
  storageMessage: "Two files (the view and its picture) in the app's own folder of your Dropbox, Apps/<app name>/. Private until you copy a link: the link shares the view's file with anyone who has it.",
  shareMakesPublic: true,
  unavailableReason: () => providerUnavailableReason("dropbox", import.meta.env),
  hasSharingUrl: () => true,
  getUser() {
    const a = readAuth()
    return a ? { id: a.account_id, name: a.name ?? a.email ?? "Dropbox account", email: a.email } : null
  },
  login: () => startLogin(),
  async logout() {
    const a = readAuth()
    writeAuth(null)
    thumbCache.forEach((u) => URL.revokeObjectURL(u))
    thumbCache.clear()
    if (a && Date.now() < a.expires_at) {
      try { await fetch(`${API}/auth/token/revoke`, { method: "POST", headers: { authorization: `Bearer ${a.access_token}` } }) } catch { /* the local session is gone either way */ }
    }
  },
  async uploadView(input: UploadViewInput): Promise<UploadViewResult> {
    const now = new Date()
    const { record, text } = buildViewFile(searchNamingMode(input.pageHref), {
      title: input.title, createdAt: now, site: window.location.host,
      appVersion: typeof __BUILD_COMMIT__ === "string" ? __BUILD_COMMIT__ : undefined,
    })
    const base = viewFileBaseName(record.title, now)
    let thumbnailError: string | undefined
    let thumbPath: string | undefined
    if (input.thumbnail) {
      try { thumbPath = (await upload(`/${base}${THUMBNAIL_EXT}`, input.thumbnail)).path_lower } catch (e) { thumbnailError = (e as Error)?.message ?? "the picture could not be uploaded" }
    }
    const meta = await upload(`/${base}${VIEW_FILE_EXT}`, text)
    return { item: itemOf(meta, record, thumbPath), thumbnailError }
  },
  async listViews(): Promise<SavedViewItem[]> {
    const entries: FileMetadata[] = []
    let page = await rpc<{ entries: FileMetadata[]; cursor: string; has_more: boolean }>("files/list_folder", { path: "", limit: 2000 })
    entries.push(...page.entries)
    while (page.has_more) {
      page = await rpc("files/list_folder/continue", { cursor: page.cursor })
      entries.push(...page.entries)
    }
    const thumbs = new Map<string, string>()
    for (const e of entries) if (e[".tag"] === "file" && e.name.toLowerCase().endsWith(THUMBNAIL_EXT)) thumbs.set(e.name.slice(0, -THUMBNAIL_EXT.length).toLowerCase(), e.path_lower)
    const items: SavedViewItem[] = []
    for (const e of entries) {
      const base = e[".tag"] === "file" ? baseOfViewFile(e.name) : null
      if (base === null) continue
      const thumbPath = thumbs.get(base.toLowerCase())
      items.push({
        id: e.id,
        title: titleFromBaseName(base),
        createdAt: e.client_modified,
        hasThumbnail: !!thumbPath,
        thumbnailUrl: thumbPath ? thumbCache.get(thumbPath) : undefined,
        loadParams: { path: e.path_lower, thumbPath } satisfies DropboxLoad,
      })
    }
    return items.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
  },
  async getThumbnail(item) {
    const { thumbPath } = item.loadParams as DropboxLoad
    if (!thumbPath) return undefined
    const cached = thumbCache.get(thumbPath)
    if (cached) return cached
    const res = await content("files/get_thumbnail_v2", { resource: { ".tag": "path", path: thumbPath }, format: "jpeg", size: "w256h256", mode: "fitone_bestfit" })
    const url = URL.createObjectURL(await res.blob())
    thumbCache.set(thumbPath, url)
    return url
  },
  async downloadView(item): Promise<ViewRecord> {
    const res = await content("files/download", { path: (item.loadParams as DropboxLoad).path })
    return parseViewFile(await res.text())
  },
  async deleteView(item) {
    const { path, thumbPath } = item.loadParams as DropboxLoad
    await rpc("files/delete_v2", { path })
    if (thumbPath) {
      try { await rpc("files/delete_v2", { path: thumbPath }) } catch { /* the view is gone: an orphan picture is harmless */ }
      const u = thumbCache.get(thumbPath)
      if (u) { URL.revokeObjectURL(u); thumbCache.delete(thumbPath) }
    }
  },
  async renameView(item, title) {
    // The list reads the title from the file name: the record's title is
    // rewritten (same file, so its id and shared link stay), then both files
    // are moved to the new name, the time stamp kept. A shared link follows
    // the file across a move.
    const { path, thumbPath } = item.loadParams as DropboxLoad
    const record = await this.downloadView(item)
    const next: ViewRecord = { ...record, title: title.trim().slice(0, 300) || "Untitled view" }
    await content("files/upload", { path, mode: { ".tag": "overwrite" }, mute: true }, `${JSON.stringify(next, null, 2)}\n`)
    const slash = path.lastIndexOf("/")
    const dir = path.slice(0, slash)
    const base = renamedBaseName(baseOfViewFile(path.slice(slash + 1)) ?? "", next.title)
    let newPath = path
    let newName = `${base}${VIEW_FILE_EXT}`
    if (`${dir}/${newName}` !== path) {
      const moved = await rpc<{ metadata: FileMetadata }>("files/move_v2", { from_path: path, to_path: `${dir}/${newName}`, autorename: true })
      newPath = moved.metadata.path_lower
      newName = moved.metadata.name
    }
    const newBase = baseOfViewFile(newName) ?? base
    let newThumb = thumbPath
    if (thumbPath && thumbPath !== `${dir}/${newBase}${THUMBNAIL_EXT}`.toLowerCase()) {
      try {
        newThumb = (await rpc<{ metadata: FileMetadata }>("files/move_v2", { from_path: thumbPath, to_path: `${dir}/${newBase}${THUMBNAIL_EXT}`, autorename: true })).metadata.path_lower
        const u = thumbCache.get(thumbPath)
        if (u) { thumbCache.delete(thumbPath); thumbCache.set(newThumb, u) }
      } catch { /* the picture keeps its old name: the next list shows none */ }
    }
    return { title: titleFromBaseName(newBase), loadParams: { path: newPath, thumbPath: newThumb } satisfies DropboxLoad }
  },
  async getShareUrl(item) {
    const { path } = item.loadParams as DropboxLoad
    // An existing link first (kepler.gl's order): creating one twice is an error.
    const listed = await rpc<{ links?: { url: string }[] }>("sharing/list_shared_links", { path, direct_only: true })
    let url = listed.links?.[0]?.url
    if (!url) url = (await rpc<{ url: string }>("sharing/create_shared_link_with_settings", { path })).url
    const ref = dropboxSharedLinkToRef(url)
    if (!ref) throw new Error("Dropbox answered with a link this app cannot read.")
    // The mode's page, as AT Protocol short links: its link preview is that mode's.
    let mode: string | undefined
    try { const r = await this.downloadView(item); mode = typeof r.params.appMode === "string" ? r.params.appMode : undefined } catch { /* the root page then */ }
    return cloudViewLink(modePageHref(window.location.href, mode), ref)
  },
  getManagementUrl: () => "https://www.dropbox.com/home/Apps",
}

function itemOf(meta: FileMetadata, record: ViewRecord, thumbPath?: string): SavedViewItem {
  return {
    id: meta.id, title: record.title, createdAt: record.createdAt,
    appMode: typeof record.params.appMode === "string" ? record.params.appMode : undefined,
    hasThumbnail: !!thumbPath, loadParams: { path: meta.path_lower, thumbPath } satisfies DropboxLoad,
  }
}
