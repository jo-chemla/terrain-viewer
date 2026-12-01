// Saved views behind short links: the one door the app goes through.
//
//   signIn(who)               a popup on the authorization page (Bluesky's if who is null)
//   signOut()
//   session()                 who is signed in, from local storage (no network)
//   saveView(search, opts)    one record in the account's repository → a ref
//   loadView(ref)             anyone, no account: the record a ref points at
//   listViews(account?)       anyone, no account: an account's saved views
//   deleteView(ref)           one of the signed-in account's own
//   canPost() / allowPosting() / postView()   the opt-in "Post to Bluesky"
//
// Today the provider is the AT Protocol (lib/atproto-view.ts for the format
// and the public read, lib/atproto-oauth.ts for signing in and writing, the
// latter loaded on demand). Another provider would be another pair of files
// behind these same five functions.
import { buildPostRecord, buildViewRecord, listViews as listAtprotoViews, loadView as loadAtprotoView, oauthClientConfig, parsePendingSignIn, signInPopupFeatures, viewLink, type BlobRef, type ListedView, type LoadedView, type ViewRecord, type ViewRef } from "./atproto-view"
import { modePageHref, searchNamingMode } from "./mode-share-url"

export { parseViewRef, formatViewRef, viewLink, expandedViewUrl, maskedParamKeys, ViewLoadError, VIEW_PARAM } from "./atproto-view"
export { POST_MAX_GRAPHEMES, graphemeLength } from "./atproto-view"
export type { ViewRef, LoadedView, ListedView } from "./atproto-view"

export interface ViewSession { did: string; handle: string | null }

const ACCOUNT_KEY = "tv-atproto-account"
/** Set once a sign-in completes, read once by the Share button as it
 *  mounts: the dialog opens itself where the user left. */
export const REOPEN_SHARE_KEY = "tv-atproto-reopen-share"

// Where the user was when the sign-in started: restored on the way back
// whether the sign-in succeeded, was refused or was cancelled (the library
// only hands its own state back on success). In localStorage with a time
// rather than sessionStorage, so a way back that lands in another tab, or
// in a tab the authorization page isolated, still finds it.
const RETURN_TO_KEY = "tv-atproto-return-to"
const RETURN_TO_MAX_AGE_MS = 30 * 60_000

const oauth = () => import("./atproto-oauth")

/** Null when this copy of the app can sign in; otherwise why not. */
export function signInUnavailableReason(): string | null {
  const c = oauthClientConfig(window.location)
  return c.ok ? null : c.reason
}

/** Who is signed in, as remembered by this browser. The tokens themselves
 *  are checked when a view is saved. */
export function session(): ViewSession | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY)
    const v = raw ? JSON.parse(raw) : null
    return v && typeof v.did === "string" ? { did: v.did, handle: typeof v.handle === "string" ? v.handle : null } : null
  } catch { return null }
}

function remember(s: ViewSession | null): void {
  try { if (s) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(s)); else localStorage.removeItem(ACCOUNT_KEY) } catch { /* storage blocked */ }
}

// The popup and the app tab talk through this channel (and, as a second
// path, the storage event of ACCOUNT_KEY): Bluesky's authorization page
// sends Cross-Origin-Opener-Policy: same-origin, which cuts the popup off
// from window.opener for good and makes `popup.closed` read true while the
// popup is still open, so neither can be relied on.
const SIGN_IN_CHANNEL = "tv-atproto-sign-in"
const POPUP_NAME = "tv-atproto-sign-in"
interface SignInMessage { id: string; session: ViewSession | null; error?: string }

/** How a sign-in ends in this tab: the account, or `cancelled` (refused on
 *  the authorization page, the popup closed before it left about:blank, or
 *  the caller's signal). */
export type SignInOutcome = { session: ViewSession } | { cancelled: true }

/** Opens the window synchronously, on the click: a window opened after an
 *  await is blocked by most browsers. It shows one line of text until the
 *  authorization address is ready. Null when blocked. */
function openSignInWindow(): Window | null {
  let popup: Window | null = null
  try {
    popup = window.open("", POPUP_NAME, signInPopupFeatures({ x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight }))
  } catch { popup = null }
  if (!popup) return null
  try {
    popup.document.title = "Sign in…"
    popup.document.body.style.cssText = "font:14px system-ui,sans-serif;color:#666;display:grid;place-items:center;height:100vh;margin:0"
    popup.document.body.textContent = "Opening the sign-in page…"
  } catch { /* a window of that name already on another origin */ }
  return popup
}

/** Signs in. `who` null: a Bluesky account, picked on Bluesky's own page (no
 *  handle typed here). Otherwise a handle, a DID or a server address
 *  (parseSignInTarget). The authorization page opens in a popup and the
 *  session comes back to this tab. When the popup is blocked, this tab
 *  leaves for the authorization page and the current address is restored on
 *  the way back: the promise then never settles. Call it from the click,
 *  before any await of the caller, or the popup is blocked. */
export async function signIn(who: string | null, withPost = false, signal?: AbortSignal): Promise<SignInOutcome> {
  const popup = openSignInWindow() // first, while the click still counts
  const returnTo = `${window.location.pathname}${window.location.search}`
  const id = popup ? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` : null
  try { localStorage.setItem(RETURN_TO_KEY, JSON.stringify({ to: returnTo, at: Date.now(), ...(id ? { popup: id } : {}) })) } catch { /* storage blocked */ }
  const forget = () => { try { if (parsePendingSignIn(localStorage.getItem(RETURN_TO_KEY), Date.now())?.popup === id) localStorage.removeItem(RETURN_TO_KEY) } catch { /* storage blocked */ } }
  let url: URL
  try {
    const { authorizationUrl } = await oauth()
    url = await authorizationUrl(who, returnTo, withPost, !!popup)
  } catch (e) {
    try { popup?.close() } catch { /* already gone */ }
    forget()
    throw e
  }
  if (popup && id) {
    // Still on about:blank, so `closed` can be trusted here.
    if (popup.closed) { forget(); return { cancelled: true } }
    const outcome = waitForPopup(id, signal, forget)
    popup.location.replace(url.href)
    try { popup.focus() } catch { /* not ours to focus */ }
    return outcome
  }
  // No popup. The library's own advice: let the browser write the pending
  // state to storage before the page goes away.
  await new Promise((r) => setTimeout(r, 200))
  window.location.assign(url)
  return new Promise<never>(() => {})
}

function waitForPopup(id: string, signal: AbortSignal | undefined, forget: () => void): Promise<SignInOutcome> {
  return new Promise<SignInOutcome>((resolve, reject) => {
    let channel: BroadcastChannel | null = null
    const before = localStorage.getItem(ACCOUNT_KEY)
    const done = (fn: () => void) => {
      channel?.close()
      window.removeEventListener("storage", onStorage)
      signal?.removeEventListener("abort", onAbort)
      fn()
    }
    const onMessage = (m: SignInMessage) => {
      if (!m || m.id !== id) return
      if (m.session) done(() => resolve({ session: m.session! }))
      else if (m.error) done(() => reject(new Error(m.error)))
      else done(() => resolve({ cancelled: true }))
    }
    // The second path, for a browser without BroadcastChannel: the popup
    // writes the account before it posts.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ACCOUNT_KEY || e.newValue === before) return
      const now = session()
      if (now) done(() => resolve({ session: now }))
    }
    const onAbort = () => { forget(); done(() => resolve({ cancelled: true })) }
    try {
      channel = new BroadcastChannel(SIGN_IN_CHANNEL)
      channel.onmessage = (e) => onMessage(e.data as SignInMessage)
    } catch { channel = null }
    window.addEventListener("storage", onStorage)
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener("abort", onAbort)
  })
}

/** True when the page was opened by an authorization server's redirect. */
export function isSignInCallback(): boolean {
  if (!window.location.hash.includes("state=")) return false
  const p = new URLSearchParams(window.location.hash.slice(1))
  return p.has("state") && (p.has("code") || p.has("error")) && p.has("iss")
}

/** Run before the app starts on a callback page: finishes the sign-in. In
 *  the app tab (after a redirect), puts the address back to where the user
 *  was. In a sign-in popup (`popup` true), hands the result to the app tab
 *  instead: the caller then shows a closing note, not the app. */
export async function completeSignIn(): Promise<{ session: ViewSession | null; error?: string; popup: boolean }> {
  const hash = window.location.hash
  // The code is single use: out of the address bar before anything else.
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`)
  const restore = (to: string | null) => { if (to && to.startsWith("/") && !to.startsWith("//")) window.history.replaceState(window.history.state, "", to) }
  let pending: { to: string; popup: string | null } | null = null
  try {
    pending = parsePendingSignIn(localStorage.getItem(RETURN_TO_KEY), Date.now())
    localStorage.removeItem(RETURN_TO_KEY)
  } catch { /* storage blocked */ }
  const popupId = pending?.popup ?? null
  if (!popupId) restore(pending?.to ?? null)
  let result: { session: ViewSession | null; error?: string }
  try {
    const { completeSignIn: finish } = await oauth()
    const { account, returnTo } = await finish(hash)
    remember(account)
    if (!pending && !popupId) restore(returnTo)
    // This document's own sessionStorage: read by the Share button as it mounts.
    if (!popupId) { try { sessionStorage.setItem(REOPEN_SHARE_KEY, "1") } catch { /* storage blocked */ } }
    result = { session: account }
  } catch (e) {
    // A refusal on the authorization page is a cancel, not an error.
    result = new URLSearchParams(hash.replace(/^#/, "")).get("error") === "access_denied"
      ? { session: null }
      : { session: null, error: (e as Error)?.message ?? "Sign-in failed" }
  }
  if (popupId) {
    try {
      const channel = new BroadcastChannel(SIGN_IN_CHANNEL)
      channel.postMessage({ id: popupId, ...result } satisfies SignInMessage)
      channel.close()
    } catch { /* the storage event of ACCOUNT_KEY still carries a success */ }
  }
  return { ...result, popup: !!popupId }
}

export async function signOut(): Promise<void> {
  const s = session()
  remember(null)
  try { localStorage.removeItem("tv-atproto-post-draft") } catch { /* storage blocked */ }
  if (!s) return
  try { await (await oauth()).signOut(s.did) } catch { /* the local session is gone either way */ }
}

export interface SaveViewOptions {
  title?: string
  /** A picture of the view (JPEG or PNG), stored as a blob of the record. */
  thumbnail?: Blob | null
  /** The address of the view (the Share dialog's): its query string is the
   *  record, its mode decides the page the short link sits on. Defaults to
   *  this page. */
  pageHref?: string
}

export interface SaveViewResult { ref: ViewRef; link: string; uri: string; title: string; hasThumbnail: boolean; thumbnail?: BlobRef; thumbnailError?: string }

/** The short link of a view: on the page of the mode it was saved in, so
 *  that the link's preview is that mode's (/rem/?view=…). The record itself
 *  names the mode, so the link opens right from any page. */
export function linkForView(ref: ViewRef, record: Pick<ViewRecord, "params">, rootHref: string = window.location.href): string {
  const mode = record.params?.appMode
  return viewLink(modePageHref(rootHref, typeof mode === "string" ? mode : undefined), ref)
}

/** Saves a view (the query string of a link to it) to the signed-in
 *  account and returns its short link. */
export async function saveView(opts: SaveViewOptions = {}): Promise<SaveViewResult> {
  const s = session()
  if (!s) throw new Error("Sign in first.")
  const pageHref = opts.pageHref ?? window.location.href
  // The mode is part of the view: named in the record even where the
  // address leaves it out (terrain, the default) or says it by its path.
  const record = buildViewRecord(searchNamingMode(pageHref), {
    title: opts.title,
    appVersion: typeof __BUILD_COMMIT__ === "string" ? __BUILD_COMMIT__ : undefined,
    site: window.location.host,
  })
  const mod = await oauth()
  try {
    const saved = await mod.saveView(s.did, record, opts.thumbnail)
    return { ref: saved.ref, link: linkForView(saved.ref, record, pageHref), uri: saved.uri, title: record.title, hasThumbnail: !!saved.thumbnail, thumbnail: saved.thumbnail, thumbnailError: saved.thumbnailError }
  } catch (e) {
    if (e instanceof mod.SessionExpiredError) remember(null)
    throw e
  }
}

/** The view a short link points at. No account, no server of ours. */
export function loadView(ref: ViewRef): Promise<LoadedView> {
  return loadAtprotoView(ref)
}

export interface SavedViewList { did: string; views: (ListedView & { link: string })[]; cursor?: string }

/** The saved views of an account (a handle or a DID; the signed-in one when
 *  none is given), newest first. A public read: no sign-in is used, so the
 *  list of anyone's views can be read the same way. */
export async function listViews(account?: string, cursor?: string): Promise<SavedViewList> {
  const repo = account ?? session()?.did
  if (!repo) throw new Error("Sign in first, or name an account.")
  const list = await listAtprotoViews(repo, { cursor })
  return { did: list.did, cursor: list.cursor, views: list.views.map((v) => ({ ...v, link: linkForView(v.ref, v.record) })) }
}

/** Deletes one of the signed-in account's saved views. Its short link then
 *  answers "this view no longer exists". */
export async function deleteView(ref: ViewRef): Promise<void> {
  const s = session()
  if (!s) throw new Error("Sign in first.")
  if (ref.repo !== s.did) throw new Error("This view belongs to another account.")
  const mod = await oauth()
  try {
    await mod.deleteView(s.did, ref.rkey)
  } catch (e) {
    if (e instanceof mod.SessionExpiredError) remember(null)
    throw e
  }
}

/** Renames one of the signed-in account's saved views (com.atproto.repo.putRecord
 *  on the same rkey: the short link stays). Returns the title as saved. */
export async function renameView(ref: ViewRef, title: string): Promise<string> {
  const s = session()
  if (!s) throw new Error("Sign in first.")
  if (ref.repo !== s.did) throw new Error("This view belongs to another account.")
  const { record } = await loadAtprotoView(ref)
  const next: ViewRecord = { ...record, title: title.trim().slice(0, 300) || "Untitled view" }
  const mod = await oauth()
  try {
    await mod.putView(s.did, ref.rkey, next)
  } catch (e) {
    if (e instanceof mod.SessionExpiredError) remember(null)
    throw e
  }
  return next.title
}

// ── "Post to Bluesky": opt-in, one more permission asked on the click ─────

/** A view waiting to be posted, kept across the trip to the authorization
 *  server: on the way back the editor opens on it. Nothing is posted until
 *  the user presses Post in that editor. */
export interface PostDraft { link: string; title: string; thumbnail?: BlobRef; /** An https address of the picture, for the editor. */ previewUrl?: string; did: string }
const POST_DRAFT_KEY = "tv-atproto-post-draft"

export function pendingPostDraft(): PostDraft | null {
  try {
    const v = JSON.parse(localStorage.getItem(POST_DRAFT_KEY) ?? "null")
    if (!v || typeof v.link !== "string" || typeof v.did !== "string" || Date.now() - Number(v.at) > RETURN_TO_MAX_AGE_MS) return null
    return v.did === session()?.did ? { link: v.link, title: String(v.title ?? ""), thumbnail: v.thumbnail, previewUrl: typeof v.previewUrl === "string" && v.previewUrl.startsWith("https://") ? v.previewUrl : undefined, did: v.did } : null
  } catch { return null }
}
export function clearPostDraft(): void {
  try { localStorage.removeItem(POST_DRAFT_KEY) } catch { /* storage blocked */ }
}

/** Whether the current sign-in may create a post. */
export async function canPost(): Promise<boolean> {
  const s = session()
  return s ? (await oauth()).canPost(s.did) : false
}

/** Asks the account's server for the permission to create posts, on top
 *  of what the sign-in already holds: in a popup, or in this tab when the
 *  popup is blocked (then `draft` comes back after the redirect). Call it
 *  from the click. */
export async function allowPosting(draft: Omit<PostDraft, "did">): Promise<SignInOutcome> {
  const s = session()
  if (!s) throw new Error("Sign in first.")
  // Kept for a redirect (popup blocked): the editor reopens on it.
  try { localStorage.setItem(POST_DRAFT_KEY, JSON.stringify({ ...draft, did: s.did, at: Date.now() })) } catch { /* storage blocked */ }
  try {
    const out = await signIn(s.did, true)
    clearPostDraft() // came back in this tab: the editor is still open
    return out
  } catch (e) {
    clearPostDraft()
    throw e
  }
}

/** Publishes the view as a post of the signed-in account: the text the user
 *  wrote, and a card (title, description, the view's picture) that the post
 *  itself carries. */
export async function postView(opts: { text: string; link: string; title: string; description?: string; thumbnail?: BlobRef }): Promise<{ uri: string; url: string }> {
  const s = session()
  if (!s) throw new Error("Sign in first.")
  const record = buildPostRecord({ text: opts.text, link: opts.link, title: opts.title, description: opts.description, thumb: opts.thumbnail })
  const mod = await oauth()
  try {
    const out = await mod.createPost(s.did, record)
    clearPostDraft()
    return { uri: out.uri, url: `https://bsky.app/profile/${s.did}/post/${out.rkey}` }
  } catch (e) {
    if (e instanceof mod.SessionExpiredError) remember(null)
    throw e
  }
}
