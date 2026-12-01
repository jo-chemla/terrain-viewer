// Run with: node scripts/test-lib.mjs lib/cloud-storage/view-file.test.ts
// Offline: the public read is given a stub fetch.
import test from "node:test"
import assert from "node:assert/strict"
import { VIEW_COLLECTION, VIEW_SCHEMA_VERSION } from "../atproto-view.ts"
import {
  asciiJson, baseOfViewFile, buildViewFile, cloudViewDownloadUrl, cloudViewLink, codeChallenge, driveApiKey, dropboxSharedLinkToRef, formatCloudViewRef, loadSharedCloudView,
  makeCodeVerifier, oauthRedirectUri, parseCloudViewRef, parseViewFile, providerUnavailableReason, renamedBaseName, titleFromBaseName, viewFileBaseName, ViewFileError, VIEW_FILE_EXT,
} from "./view-file.ts"

// ── the file ─────────────────────────────────────────────────────────────

test("a view file is the AT Protocol record as JSON: credentials masked, one-shot parameters dropped", () => {
  const { record, text } = buildViewFile("?appMode=rem&lat=45.1&view=at/x/y&mapboxKey=abc&tiles=https://t.example.com/{z}?api_key=SECRET", { title: "  Rhône delta ", createdAt: new Date("2026-11-29T10:00:00Z") })
  assert.equal(record.$type, VIEW_COLLECTION)
  assert.equal(record.title, "Rhône delta")
  assert.equal(record.createdAt, "2026-11-29T10:00:00.000Z")
  assert.equal(record.params.appMode, "rem")
  assert.equal(record.params.view, undefined)
  assert.equal(record.params.mapboxKey, undefined)
  assert.equal(record.params.tiles, "https://t.example.com/{z}?api_key={key}")
  assert.deepEqual(parseViewFile(text), record)
})

test("parseViewFile refuses what is not a view, and a newer schema", () => {
  assert.throws(() => parseViewFile("not json"), ViewFileError)
  assert.throws(() => parseViewFile(JSON.stringify({ hello: 1 })), ViewFileError)
  assert.throws(() => parseViewFile(JSON.stringify({ $type: VIEW_COLLECTION, params: { a: 1 } })), ViewFileError)
  const newer = { $type: VIEW_COLLECTION, title: "x", createdAt: "", schemaVersion: VIEW_SCHEMA_VERSION + 1, params: {} }
  assert.throws(() => parseViewFile(JSON.stringify(newer)), /newer version/)
})

test("file names: the title kept readable, unsafe characters out, a UTC time stamp, and back", () => {
  const at = new Date("2026-11-29T09:05:07Z")
  assert.equal(viewFileBaseName("Rhône / delta: 2024?", at), "Rhône delta 2024 20261129-090507")
  assert.equal(viewFileBaseName("   ", at), "Untitled view 20261129-090507")
  assert.equal(viewFileBaseName("a#b%c", at), "a b c 20261129-090507")
  assert.equal(viewFileBaseName("x".repeat(200), at).length, 80 + 16)
  assert.equal(titleFromBaseName("Rhône delta 2024 20261129-090507"), "Rhône delta 2024")
  assert.equal(titleFromBaseName("Rhône delta 20261129-090507 (1)"), "Rhône delta")
  // A rename keeps the time stamp: the list's order and the pair of files stay.
  assert.equal(renamedBaseName("rhône delta 20261129-090507", "Delta: summer"), "Delta summer 20261129-090507")
  assert.equal(renamedBaseName("rhône delta 20261129-090507 (1)", "Delta"), "Delta 20261129-090507")
  assert.equal(renamedBaseName("no stamp", "Delta", at), "Delta 20261129-090507")
  assert.equal(baseOfViewFile(`abc${VIEW_FILE_EXT}`), "abc")
  assert.equal(baseOfViewFile("abc.TVVIEW.JSON"), "abc")
  assert.equal(baseOfViewFile("abc.jpg"), null)
})

// ── references ───────────────────────────────────────────────────────────

test("Dropbox shared links become references, both forms, and back", () => {
  const scl = dropboxSharedLinkToRef("https://www.dropbox.com/scl/fi/k3x9abcd12/Rh%C3%B4ne%20delta%2020261129-090507.tvview.json?rlkey=q1w2e3r4t5&st=zzz&dl=0")
  assert.deepEqual(scl, { provider: "dropbox", kind: "scl", id: "k3x9abcd12", rlkey: "q1w2e3r4t5", name: "Rh%C3%B4ne%20delta%2020261129-090507.tvview.json" })
  assert.equal(formatCloudViewRef(scl!), "dropbox/k3x9abcd12/q1w2e3r4t5/Rh%C3%B4ne%20delta%2020261129-090507.tvview.json")
  assert.deepEqual(parseCloudViewRef(formatCloudViewRef(scl!)), scl)
  const s = dropboxSharedLinkToRef("https://www.dropbox.com/s/bxwwdb81z0jg7pb/keplergl.json?dl=0")
  assert.deepEqual(s, { provider: "dropbox", kind: "s", id: "bxwwdb81z0jg7pb", name: "keplergl.json" })
  assert.deepEqual(parseCloudViewRef(formatCloudViewRef(s!)), s)
})

test("folder links, other hosts and malformed references are refused", () => {
  assert.equal(dropboxSharedLinkToRef("https://www.dropbox.com/scl/fo/abc/def?rlkey=x"), null)
  assert.equal(dropboxSharedLinkToRef("https://evil.example.com/scl/fi/abc/x.json?rlkey=y"), null)
  assert.equal(dropboxSharedLinkToRef("https://www.dropbox.com/scl/fi/abc/x.json"), null) // no rlkey
  assert.equal(parseCloudViewRef("dropbox/abc/key/../x"), null)
  assert.equal(parseCloudViewRef("dropbox/a b/key/x.json"), null)
  assert.equal(parseCloudViewRef("gdrive/short"), null)
  assert.equal(parseCloudViewRef("gdrive/1AbC-dEf_GhIjKlMn/extra"), null)
  assert.equal(parseCloudViewRef("at/alice.bsky.social/3m7abc"), null)
  assert.deepEqual(parseCloudViewRef("gdrive/1AbC-dEf_GhIjKlMn"), { provider: "gdrive", id: "1AbC-dEf_GhIjKlMn" })
})

test("download addresses: Dropbox's CORS-open host; Drive only with an API key", () => {
  const scl = parseCloudViewRef("dropbox/k3x9abcd12/q1w2e3r4t5/a.tvview.json")!
  assert.equal(cloudViewDownloadUrl(scl), "https://dl.dropboxusercontent.com/scl/fi/k3x9abcd12/a.tvview.json?rlkey=q1w2e3r4t5&dl=1")
  assert.equal(cloudViewDownloadUrl(parseCloudViewRef("dropbox/s/abc/a.json")!), "https://dl.dropboxusercontent.com/s/abc/a.json?dl=1")
  const g = parseCloudViewRef("gdrive/1AbC-dEf_GhIjKlMn")!
  assert.equal(cloudViewDownloadUrl(g), null)
  assert.equal(cloudViewDownloadUrl(g, { driveApiKey: "AIza x" }), "https://www.googleapis.com/drive/v3/files/1AbC-dEf_GhIjKlMn?alt=media&key=AIza%20x")
})

test("the short link sits on the given page, with ?view= alone", () => {
  assert.equal(cloudViewLink("https://terrain-viewer.iconem.com/rem/?lat=1#x", { provider: "gdrive", id: "1AbC-dEf_GhIjKlMn" }), "https://terrain-viewer.iconem.com/rem/?view=gdrive/1AbC-dEf_GhIjKlMn")
})

// ── the public read ──────────────────────────────────────────────────────

const stub = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch

test("loadSharedCloudView reads the record, and says why when it cannot", async () => {
  const ref = parseCloudViewRef("dropbox/k3x9abcd12/q1w2e3r4t5/a.tvview.json")!
  const { record, text } = buildViewFile("?appMode=historical&zoom=12", { title: "Shared" })
  assert.deepEqual(await loadSharedCloudView(ref, { fetch: stub(200, text) }), record)
  await assert.rejects(loadSharedCloudView(ref, { fetch: stub(404, "") }), /no longer exists on Dropbox/)
  await assert.rejects(loadSharedCloudView(ref, { fetch: stub(403, "") }), /no longer shares it/)
  await assert.rejects(loadSharedCloudView(ref, { fetch: stub(200, "<html>") }), ViewFileError)
  await assert.rejects(loadSharedCloudView(ref, { fetch: (async () => { throw new TypeError("offline") }) as unknown as typeof fetch }), /did not answer/)
  await assert.rejects(loadSharedCloudView({ provider: "gdrive", id: "1AbC-dEf_GhIjKlMn" }, { fetch: stub(200, text) }), /without a Google API key/)
  await assert.rejects(loadSharedCloudView({ provider: "gdrive", id: "1AbC-dEf_GhIjKlMn" }, { driveApiKey: "k", fetch: stub(403, "") }), /must allow the Google Drive API and this site's address/)
})

test("public Drive links read with the Drive key, else the general Google key", () => {
  assert.equal(driveApiKey({ VITE_GOOGLE_DRIVE_API_KEY: "drive", VITE_GOOGLE_API_KEY: "general" }), "drive")
  assert.equal(driveApiKey({ VITE_GOOGLE_DRIVE_API_KEY: "", VITE_GOOGLE_API_KEY: "general" }), "general")
  assert.equal(driveApiKey({}), "")
})

// ── sign-in helpers ──────────────────────────────────────────────────────

test("PKCE: the RFC 7636 example, and verifiers of the allowed length and alphabet", async () => {
  assert.equal(await codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  const v = makeCodeVerifier()
  assert.match(v, /^[A-Za-z0-9_-]{43,128}$/)
  assert.notEqual(makeCodeVerifier(), v)
})

test("Dropbox-API-Arg is ASCII, and still the same JSON", () => {
  const arg = { path: "/Rhône délta.json" }
  const s = asciiJson(arg)
  assert.match(s, /^[\x20-\x7e]*$/)
  assert.deepEqual(JSON.parse(s), arg)
})

test("a provider is off until its public id is in the build", () => {
  assert.match(providerUnavailableReason("dropbox", {})!, /VITE_DROPBOX_APP_KEY/)
  assert.equal(providerUnavailableReason("dropbox", { VITE_DROPBOX_APP_KEY: "abc" }), null)
  assert.match(providerUnavailableReason("gdrive", { VITE_GOOGLE_CLIENT_ID: "" })!, /VITE_GOOGLE_CLIENT_ID/)
  assert.equal(providerUnavailableReason("gdrive", { VITE_GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com" }), null)
  assert.equal(oauthRedirectUri({ origin: "https://historical-satellite.iconem.com" }), "https://historical-satellite.iconem.com/")
})
