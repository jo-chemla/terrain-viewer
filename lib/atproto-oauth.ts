// Signing in with an AT Protocol account from the browser, and writing a
// view to the account's own repository. The only file that imports the
// atproto client (@atcute/oauth-browser-client): lib/view-sharing.ts loads
// it with a dynamic import, so the app's start does not carry it.
//
// A public OAuth client: no secret, no server of ours. The authorization
// server (the account's PDS, or Bluesky's entryway) reads the client's
// metadata from a static file of this site (public/atproto/<host>.json),
// the tokens are bound to a DPoP key made in this browser, and both stay in
// this origin's localStorage (the library's choice: it works where IndexedDB
// does not, at the price of a key that script on this page can read). A
// public client's session lasts two weeks on the reference server; after
// that, sign in again.
import { configureOAuth, createAuthorizationUrl, finalizeAuthorization, getSession, deleteStoredSession, OAuthUserAgent } from "@atcute/oauth-browser-client"
import { CompositeDidDocumentResolver, CompositeHandleResolver, DohJsonHandleResolver, LocalActorResolver, PlcDidDocumentResolver, WebDidDocumentResolver, XrpcHandleResolver } from "@atcute/identity-resolver"
// The library's branded string types, taken from its own signatures (a DID
// and a handle or DID, checked by parseSignInTarget before they get here).
type SessionDid = Parameters<typeof getSession>[0]
type AccountIdentifier = Extract<Parameters<typeof createAuthorizationUrl>[0]["target"], { type: "account" }>["identifier"]
/** What the repo XRPC calls used here answer (or their error body). */
type XrpcAnswer = { blob?: unknown; uri?: string; cid?: string; message?: string; error?: string } | null
import { BLUESKY_ENTRYWAY, OAUTH_SCOPE, OAUTH_SCOPE_WITH_POST, POST_COLLECTION, VIEW_COLLECTION, handleOfDid, oauthClientConfig, parseSignInTarget, scopeAllowsPost, type BlobRef, type PostRecord, type ViewRecord, type ViewRef } from "./atproto-view"

export interface Account { did: string; handle: string | null }

let configured = false
function configure(): void {
  if (configured) return
  const client = oauthClientConfig(window.location)
  if (!client.ok) throw new Error(client.reason)
  configureOAuth({
    metadata: { client_id: client.client_id, redirect_uri: client.redirect_uri },
    storageName: "tv-atproto-oauth",
    identityResolver: new LocalActorResolver({
      // A browser has no DNS: Bluesky's public API resolves any handle, a
      // DNS-over-HTTPS query runs beside it (whichever answers first).
      handleResolver: new CompositeHandleResolver({
        strategy: "race",
        methods: {
          http: new XrpcHandleResolver({ serviceUrl: "https://public.api.bsky.app" }),
          dns: new DohJsonHandleResolver({ dohUrl: "https://cloudflare-dns.com/dns-query" }),
        },
      }),
      didDocumentResolver: new CompositeDidDocumentResolver({
        methods: { plc: new PlcDidDocumentResolver(), web: new WebDidDocumentResolver() },
      }),
    }),
  })
  configured = true
}

/** Who signs in: `null` for a Bluesky account, chosen on Bluesky's own page
 *  (its account picker or login form: no handle typed here), or what the
 *  "Other server or handle" field holds (lib/atproto-view.ts,
 *  parseSignInTarget). */
export type SignInWho = string | null

/** Prepares a sign-in and returns the address of the authorization page:
 *  the request itself (scope, PKCE, the DPoP key) is pushed to the server
 *  first (PAR), so the address only carries its reference. `returnTo` (a
 *  path and query of this site) comes back from completeSignIn. `withPost`
 *  asks for one more permission, creating a post: only the "Post to Bluesky"
 *  button passes it, so a plain sign-in never holds it. The new grant
 *  replaces the session of the same account. `popup` asks the server for its
 *  compact layout. */
export async function authorizationUrl(who: SignInWho, returnTo: string, withPost = false, popup = false): Promise<URL> {
  configure()
  const options = { scope: withPost ? OAUTH_SCOPE_WITH_POST : OAUTH_SCOPE, state: { returnTo }, ...(popup ? { display: "popup" as const } : {}) }
  // Bluesky's entryway as the server, no account named: no login_hint, its
  // page asks who signs in. The account (sub) is read from the session.
  if (who === null) return createAuthorizationUrl({ target: { type: "pds", serviceUrl: BLUESKY_ENTRYWAY }, ...options })
  const target = parseSignInTarget(who)
  if (!target) throw new Error("Enter a handle (alice.example.com), a DID, or the https address of your server.")
  if (target.kind === "account") return createAuthorizationUrl({ target: { type: "account", identifier: target.identifier as AccountIdentifier }, ...options })
  if (target.kind === "server") return createAuthorizationUrl({ target: { type: "pds", serviceUrl: target.url }, ...options })
  // A bare host name: a handle most of the time, else the server itself.
  try {
    return await createAuthorizationUrl({ target: { type: "account", identifier: target.identifier as AccountIdentifier }, ...options })
  } catch (asHandle) {
    try {
      return await createAuthorizationUrl({ target: { type: "pds", serviceUrl: target.url }, ...options })
    } catch {
      throw asHandle
    }
  }
}

/** The second half, on the page the server redirects to: exchanges the code
 *  for the session, kept by the library in localStorage. */
export async function completeSignIn(hash: string): Promise<{ account: Account; returnTo: string | null }> {
  configure()
  const { session, state } = await finalizeAuthorization(new URLSearchParams(hash.replace(/^#/, "")))
  const did = session.info.sub
  const returnTo = (state as { returnTo?: unknown } | null)?.returnTo
  return { account: { did, handle: await handleOfDid(did) }, returnTo: typeof returnTo === "string" ? returnTo : null }
}

async function agentFor(did: string): Promise<OAuthUserAgent> {
  configure()
  try {
    return new OAuthUserAgent(await getSession(did as SessionDid, { allowStale: false }))
  } catch {
    throw new SessionExpiredError()
  }
}

/** The stored session is gone or can no longer be refreshed. */
export class SessionExpiredError extends Error {
  constructor() {
    super("The sign-in has expired (a browser-only session lasts two weeks). Sign in again.")
    this.name = "SessionExpiredError"
  }
}

export async function signOut(did: string): Promise<void> {
  configure()
  try {
    const agent = new OAuthUserAgent(await getSession(did as SessionDid, { allowStale: true }))
    await agent.signOut()
  } catch {
    deleteStoredSession(did as SessionDid)
  }
}

async function xrpc(agent: OAuthUserAgent, method: string, init: RequestInit): Promise<XrpcAnswer> {
  const res = await agent.handle(`/xrpc/${method}`, init)
  let body: XrpcAnswer = null
  try { body = await res.json() } catch { /* empty or not JSON */ }
  if (res.status === 401) throw new SessionExpiredError()
  if (!res.ok) throw new Error(`${method}: ${body?.message ?? body?.error ?? `HTTP ${res.status}`}`)
  return body
}

export interface SavedView { ref: ViewRef; uri: string; cid?: string; thumbnail?: BlobRef; thumbnailError?: string }

/** Writes one record (and first its thumbnail, a blob the record then
 *  references: a PDS drops a blob no record points at). A thumbnail that
 *  the server refuses does not stop the save. */
export async function saveView(did: string, record: ViewRecord, thumbnail?: Blob | null): Promise<SavedView> {
  const agent = await agentFor(did)
  let blob: BlobRef | undefined
  let thumbnailError: string | undefined
  if (thumbnail) {
    try {
      const out = await xrpc(agent, "com.atproto.repo.uploadBlob", { method: "POST", headers: { "content-type": thumbnail.type || "image/jpeg" }, body: thumbnail })
      blob = out?.blob as BlobRef
    } catch (e) {
      if (e instanceof SessionExpiredError) throw e
      thumbnailError = (e as Error).message
    }
  }
  const out = await xrpc(agent, "com.atproto.repo.createRecord", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo: did, collection: VIEW_COLLECTION, record: blob ? { ...record, thumbnail: blob } : record }),
  })
  const uri = String(out?.uri ?? "")
  const rkey = uri.split("/").pop() ?? ""
  if (!rkey) throw new Error("The server accepted the view but returned no address for it.")
  return { ref: { repo: did, rkey }, uri, cid: out?.cid, thumbnail: blob, thumbnailError }
}

/** Deletes one saved view of the signed-in account. Its picture goes with
 *  it: a PDS drops a blob no record points at any more. */
export async function deleteView(did: string, rkey: string): Promise<void> {
  const agent = await agentFor(did)
  await xrpc(agent, "com.atproto.repo.deleteRecord", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo: did, collection: VIEW_COLLECTION, rkey }),
  })
}

/** Replaces one saved view's record (a rename): same rkey, so its short
 *  link stays. The record keeps its picture's blob reference. */
export async function putView(did: string, rkey: string, record: ViewRecord): Promise<void> {
  const agent = await agentFor(did)
  await xrpc(agent, "com.atproto.repo.putRecord", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo: did, collection: VIEW_COLLECTION, rkey, record }),
  })
}

/** Whether the stored session was granted the permission to create a post
 *  (read from the token the server returned, no network). */
export async function canPost(did: string): Promise<boolean> {
  configure()
  try {
    return scopeAllowsPost((await getSession(did as SessionDid, { allowStale: true })).token.scope)
  } catch { return false }
}

/** Publishes one post to the account's feed. Called by the "Post" button of
 *  the editor and by nothing else. */
export async function createPost(did: string, record: PostRecord): Promise<{ uri: string; rkey: string }> {
  const agent = await agentFor(did)
  if (!scopeAllowsPost(agent.session.token.scope)) throw new Error("This sign-in does not hold the permission to post.")
  const out = await xrpc(agent, "com.atproto.repo.createRecord", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo: did, collection: POST_COLLECTION, record }),
  })
  const uri = String(out?.uri ?? "")
  return { uri, rkey: uri.split("/").pop() ?? "" }
}
