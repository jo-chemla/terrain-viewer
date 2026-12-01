// Google Drive as a place to save views: two files per view (the JSON record
// and its JPEG picture) in a "Terrain Viewer" folder of the user's Drive,
// written from the browser. No server: Google Identity Services' token
// client (a popup, a one-hour token, the drive.file scope: the app sees only
// the files it created), then the Drive v3 HTTP API, which answers the
// page's origin (CORS).
//
// Adapted from kepler.gl's demo-app Google Drive provider (MIT, © contributors
// to the kepler.gl project: examples/demo-app/src/cloud-providers/google-drive):
// the token client, the drive.file scope, the JSON + picture pair fetched
// with the token, the "anyone with the link" permission.
//
// A link anyone opens needs a Google API key in the build as well
// (VITE_GOOGLE_DRIVE_API_KEY, else VITE_GOOGLE_API_KEY): Drive serves a public file to a page only
// through its API, with a key. Without one the files stay private and the
// list is the only way back to them.
import type { ViewRecord } from "../atproto-view"
import { modePageHref, searchNamingMode } from "../mode-share-url"
import type { CloudProvider, CloudUser, SavedViewItem, UploadViewInput, UploadViewResult } from "./provider"
import { THUMBNAIL_EXT, VIEW_FILE_EXT, baseOfViewFile, buildViewFile, cloudViewLink, driveApiKey, parseViewFile, providerUnavailableReason, renamedBaseName, viewFileBaseName } from "./view-file"

const CLIENT_ID: string = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ""
const PUBLIC_API_KEY: string = driveApiKey(import.meta.env)
const SCOPE = "https://www.googleapis.com/auth/drive.file"
const AUTH_KEY = "tv-gdrive-auth"
const FOLDER_NAME = "Terrain Viewer"
const DRIVE = "https://www.googleapis.com/drive/v3"
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart"
const FOLDER_MIME = "application/vnd.google-apps.folder"

interface StoredAuth { token: string; expires_at: number; user?: { id: string; name: string; email?: string }; folderId?: string }

function readAuth(): StoredAuth | null {
  try {
    const v = JSON.parse(localStorage.getItem(AUTH_KEY) ?? "null")
    return v && typeof v.token === "string" ? v : null
  } catch { return null }
}
function writeAuth(a: StoredAuth | null): void {
  try { if (a) localStorage.setItem(AUTH_KEY, JSON.stringify(a)); else localStorage.removeItem(AUTH_KEY) } catch { /* storage blocked */ }
}

// ── Google Identity Services ─────────────────────────────────────────────

interface TokenResponse { access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }
interface TokenClient { requestAccessToken(overrides?: { prompt?: string; login_hint?: string }): void; callback: (r: TokenResponse) => void }
interface Gis { accounts: { oauth2: { initTokenClient(c: { client_id: string; scope: string; callback: (r: TokenResponse) => void; error_callback?: (e: { type?: string; message?: string }) => void }): TokenClient; revoke(token: string, done?: () => void): void; hasGrantedAllScopes(r: TokenResponse, ...s: string[]): boolean } } }

let gisPromise: Promise<Gis> | null = null
/** Loads Google's script. Called when the Drive tab shows, so that the
 *  click on Sign in opens the popup in the click itself (a popup opened
 *  after an await is blocked). */
export function preloadGoogleIdentity(): Promise<Gis> {
  const w = window as unknown as { google?: Gis }
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google)
  gisPromise ??= new Promise<Gis>((resolve, reject) => {
    const s = document.createElement("script")
    s.src = "https://accounts.google.com/gsi/client"
    s.async = true
    s.onload = () => (w.google?.accounts?.oauth2 ? resolve(w.google) : reject(new Error("Google's sign-in script loaded without its API.")))
    s.onerror = () => { gisPromise = null; reject(new Error("Google's sign-in script could not be loaded (blocked by an extension, or offline).")) }
    document.head.appendChild(s)
  })
  return gisPromise
}

let tokenClient: TokenClient | null = null
let pending: { resolve: (r: TokenResponse) => void; reject: (e: Error) => void } | null = null

function requestToken(gis: Gis, prompt: "" | "consent" | "select_account", hint?: string): Promise<TokenResponse> {
  tokenClient ??= gis.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPE,
    callback: (r) => { const p = pending; pending = null; if (!p) return; if (r.error || !r.access_token) p.reject(new Error(r.error_description || r.error || "Google refused the sign-in.")); else p.resolve(r) },
    error_callback: (e) => { const p = pending; pending = null; p?.reject(new Error(e.type === "popup_closed" ? "The Google window was closed before the sign-in finished." : e.type === "popup_failed_to_open" ? "The browser blocked Google's sign-in window: allow popups for this site, then try again." : e.message || "Google sign-in failed.")) },
  })
  return new Promise<TokenResponse>((resolve, reject) => {
    pending?.reject(new Error("Replaced by a newer sign-in."))
    pending = { resolve, reject }
    tokenClient!.requestAccessToken({ prompt, ...(hint ? { login_hint: hint } : {}) })
  })
}

function saveToken(r: TokenResponse, prev: StoredAuth | null): StoredAuth {
  const a: StoredAuth = { ...(prev ?? {}), token: r.access_token!, expires_at: Date.now() + (r.expires_in ?? 3600) * 1000 }
  writeAuth(a)
  return a
}

/** A valid token: the stored one, or a new one asked silently (Google may
 *  still show its window for a moment; the actions that call this are
 *  clicks, so the window is allowed). */
async function accessToken(): Promise<string> {
  const a = readAuth()
  if (!a) throw new Error("Sign in to Google Drive first.")
  if (Date.now() < a.expires_at - 60_000) return a.token
  const r = await requestToken(await preloadGoogleIdentity(), "", a.user?.email)
  return saveToken(r, a).token
}

// ── the HTTP API ──────────────────────────────────────────────────────────

async function drive(url: string, init: RequestInit = {}): Promise<Response> {
  const go = async (token: string) => fetch(url, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` } })
  let res = await go(await accessToken())
  if (res.status === 401) {
    // Revoked or expired early: one silent retry with a new token.
    const a = readAuth()
    if (a) { writeAuth({ ...a, expires_at: 0 }); res = await go(await accessToken()) }
  }
  if (!res.ok) {
    let message = res.statusText
    try { message = (await res.json())?.error?.message ?? message } catch { /* not JSON */ }
    throw new Error(`Google Drive: ${String(message).slice(0, 200)} (${res.status})`)
  }
  return res
}

const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")

async function folderId(): Promise<string> {
  const a = readAuth()
  if (a?.folderId) return a.folderId
  const found = await (await drive(`${DRIVE}/files?${new URLSearchParams({ q: `mimeType='${FOLDER_MIME}' and name='${q(FOLDER_NAME)}' and trashed=false`, fields: "files(id)", spaces: "drive" })}`)).json()
  let id: string | undefined = found.files?.[0]?.id
  if (!id) id = (await (await drive(`${DRIVE}/files?fields=id`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }) })).json()).id
  if (!id) throw new Error("Google Drive did not create the folder.")
  const now = readAuth()
  if (now) writeAuth({ ...now, folderId: id })
  return id
}

interface DriveFile { id: string; name: string; createdTime?: string; appProperties?: Record<string, string> }
interface DriveLoad { id: string; thumbId?: string }

async function uploadFile(meta: Record<string, unknown>, body: Blob | string, mime: string): Promise<DriveFile> {
  const form = new FormData()
  form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }))
  form.append("file", typeof body === "string" ? new Blob([body], { type: mime }) : body)
  // Drive takes multipart/related; a FormData body is multipart/form-data,
  // which the upload endpoint accepts as well.
  return (await drive(`${UPLOAD}&fields=id,name,createdTime,appProperties`, { method: "POST", body: form })).json()
}

const thumbCache = new Map<string, string>()

/** appProperties: 124 bytes per key and value together. */
const shortProp = (s: string) => { let out = s.slice(0, 100); while (new TextEncoder().encode(out).length > 100) out = out.slice(0, -1); return out }

export const googleDrive: CloudProvider = {
  name: "gdrive",
  displayName: "Google Drive",
  storageMessage: `Two files (the view and its picture) in a "${FOLDER_NAME}" folder of your Google Drive. The app sees only the files it created.${PUBLIC_API_KEY ? " Private until you copy a link: the link shares the view's file with anyone who has it." : " They stay private: this copy of the app makes no public links to Drive files."}`,
  shareMakesPublic: true,
  unavailableReason: () => providerUnavailableReason("gdrive", import.meta.env),
  hasSharingUrl: () => !!PUBLIC_API_KEY,
  getUser() {
    const a = readAuth()
    return a?.user ? { id: a.user.id, name: a.user.name, email: a.user.email } : a ? { id: "", name: "Google account" } : null
  },
  async login(): Promise<CloudUser | null> {
    const gis = await preloadGoogleIdentity()
    const r = await requestToken(gis, "select_account")
    if (!gis.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) throw new Error("The access to Drive files was not granted: tick the Drive box in Google's window.")
    saveToken(r, null)
    try {
      const about = await (await drive(`${DRIVE}/about?fields=user(displayName,emailAddress,permissionId)`)).json()
      const a = readAuth()
      if (a) writeAuth({ ...a, user: { id: about.user?.permissionId ?? "", name: about.user?.displayName ?? about.user?.emailAddress ?? "Google account", email: about.user?.emailAddress } })
    } catch { /* a name is for display only */ }
    return this.getUser()
  },
  async logout() {
    const a = readAuth()
    writeAuth(null)
    thumbCache.forEach((u) => URL.revokeObjectURL(u))
    thumbCache.clear()
    if (a && Date.now() < a.expires_at) {
      try { (await preloadGoogleIdentity()).accounts.oauth2.revoke(a.token) } catch { /* the local session is gone either way */ }
    }
  },
  async uploadView(input: UploadViewInput): Promise<UploadViewResult> {
    const now = new Date()
    const { record, text } = buildViewFile(searchNamingMode(input.pageHref), {
      title: input.title, createdAt: now, site: window.location.host,
      appVersion: typeof __BUILD_COMMIT__ === "string" ? __BUILD_COMMIT__ : undefined,
    })
    const parent = await folderId()
    const base = viewFileBaseName(record.title, now)
    let thumbId: string | undefined
    let thumbnailError: string | undefined
    if (input.thumbnail) {
      try { thumbId = (await uploadFile({ name: `${base}${THUMBNAIL_EXT}`, parents: [parent], mimeType: "image/jpeg" }, input.thumbnail, "image/jpeg")).id } catch (e) { thumbnailError = (e as Error)?.message ?? "the picture could not be uploaded" }
    }
    const mode = typeof record.params.appMode === "string" ? record.params.appMode : undefined
    const appProperties: Record<string, string> = { tvView: "1", title: shortProp(record.title), ...(mode ? { appMode: mode } : {}), ...(thumbId ? { thumb: thumbId } : {}) }
    const file = await uploadFile({ name: `${base}${VIEW_FILE_EXT}`, parents: [parent], mimeType: "application/json", appProperties }, text, "application/json")
    return { item: itemOf(file), thumbnailError }
  },
  async listViews(): Promise<SavedViewItem[]> {
    const parent = await folderId()
    const files: DriveFile[] = []
    let pageToken: string | undefined
    do {
      const params = new URLSearchParams({
        q: `'${q(parent)}' in parents and trashed=false and appProperties has { key='tvView' and value='1' }`,
        fields: "nextPageToken,files(id,name,createdTime,appProperties)", orderBy: "createdTime desc", pageSize: "200", spaces: "drive",
        ...(pageToken ? { pageToken } : {}),
      })
      const page = await (await drive(`${DRIVE}/files?${params}`)).json()
      files.push(...(page.files ?? []))
      pageToken = page.nextPageToken
    } while (pageToken)
    return files.map(itemOf)
  },
  async getThumbnail(item) {
    const { thumbId } = item.loadParams as DriveLoad
    if (!thumbId) return undefined
    const cached = thumbCache.get(thumbId)
    if (cached) return cached
    const url = URL.createObjectURL(await (await drive(`${DRIVE}/files/${encodeURIComponent(thumbId)}?alt=media`)).blob())
    thumbCache.set(thumbId, url)
    return url
  },
  async downloadView(item): Promise<ViewRecord> {
    return parseViewFile(await (await drive(`${DRIVE}/files/${encodeURIComponent((item.loadParams as DriveLoad).id)}?alt=media`)).text())
  },
  async deleteView(item) {
    const { id, thumbId } = item.loadParams as DriveLoad
    await drive(`${DRIVE}/files/${encodeURIComponent(id)}`, { method: "DELETE" })
    if (thumbId) {
      try { await drive(`${DRIVE}/files/${encodeURIComponent(thumbId)}`, { method: "DELETE" }) } catch { /* an orphan picture is harmless */ }
      const u = thumbCache.get(thumbId)
      if (u) { URL.revokeObjectURL(u); thumbCache.delete(thumbId) }
    }
  },
  async renameView(item, title) {
    // The record's title, the appProperties title the list reads, and both
    // file names (time stamp kept), on the same file ids: links stay.
    const { id, thumbId } = item.loadParams as DriveLoad
    const record = await this.downloadView(item)
    const next: ViewRecord = { ...record, title: title.trim().slice(0, 300) || "Untitled view" }
    const old: DriveFile = await (await drive(`${DRIVE}/files/${encodeURIComponent(id)}?fields=id,name`)).json()
    const base = renamedBaseName(baseOfViewFile(old.name) ?? "", next.title)
    const form = new FormData()
    form.append("metadata", new Blob([JSON.stringify({ name: `${base}${VIEW_FILE_EXT}`, appProperties: { title: shortProp(next.title) } })], { type: "application/json" }))
    form.append("file", new Blob([`${JSON.stringify(next, null, 2)}\n`], { type: "application/json" }))
    const file: DriveFile = await (await drive(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id,name,createdTime,appProperties`, { method: "PATCH", body: form })).json()
    if (thumbId) {
      try {
        await drive(`${DRIVE}/files/${encodeURIComponent(thumbId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `${base}${THUMBNAIL_EXT}` }) })
      } catch { /* the picture is found by its id: its name is cosmetic */ }
    }
    return { title: itemOf(file).title }
  },
  async getShareUrl(item) {
    if (!PUBLIC_API_KEY) throw new Error("This copy of the app makes no public links to Drive files (no VITE_GOOGLE_DRIVE_API_KEY nor VITE_GOOGLE_API_KEY in its build).")
    const { id } = item.loadParams as DriveLoad
    await drive(`${DRIVE}/files/${encodeURIComponent(id)}/permissions?fields=id`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "reader", type: "anyone", allowFileDiscovery: false }) })
    return cloudViewLink(modePageHref(window.location.href, item.appMode), { provider: "gdrive", id })
  },
  getManagementUrl() {
    const f = readAuth()?.folderId
    return f ? `https://drive.google.com/drive/folders/${f}` : "https://drive.google.com/drive/my-drive"
  },
}

function itemOf(f: DriveFile): SavedViewItem {
  const p = f.appProperties ?? {}
  return {
    id: f.id,
    title: p.title || f.name.replace(new RegExp(`${VIEW_FILE_EXT.replace(/\./g, "\\.")}$`, "i"), ""),
    createdAt: f.createdTime,
    appMode: p.appMode,
    hasThumbnail: !!p.thumb,
    thumbnailUrl: p.thumb ? thumbCache.get(p.thumb) : undefined,
    loadParams: { id: f.id, thumbId: p.thumb } satisfies DriveLoad,
  }
}
