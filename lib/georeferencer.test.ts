// Run with: node scripts/test-lib.mjs lib/georeferencer.test.ts
// Offline: the link shapes measured on wmts.oldmapsonline.org on 2026-12-09
// (the key below is made up).
import test from "node:test"
import assert from "node:assert/strict"
import { getDefaultStore } from "jotai"
import { GEOREFERENCER_KEY_PLACEHOLDER, georeferencerTemplate, maskGeoreferencerKey, parseGeoreferencerLink, rumseyGeoreferencerUrl } from "./georeferencer"
import { fillKeyPlaceholders, maskKeys } from "./key-placeholders"
import { georeferencerKeyAtom } from "./settings-atoms"
import { detectFromUrl } from "./source-url-detect"
import { parseRumseyRecord } from "./rumsey-batch"

const KEY = "abcdEFGHijklMNOPqrst"
const BASE = "https://wmts.oldmapsonline.org/maps/e3292d58-a988-5083-bf0c-b7c633652ec5/2017-02-20T14:25:19.132722Z"

test("a GIS-apps XYZ link (braces percent-encoded): map, version, key", () => {
  const l = parseGeoreferencerLink(`${BASE}/%7Bz%7D/%7Bx%7D/%7By%7D.png?key=${KEY}`)!
  assert.equal(l.mapId, "e3292d58-a988-5083-bf0c-b7c633652ec5")
  assert.equal(l.version, "2017-02-20T14:25:19.132722Z")
  assert.equal(l.kind, "xyz")
  assert.equal(l.key, KEY)
  assert.equal(georeferencerTemplate(l), `${BASE}/{z}/{x}/{y}.png?key=${GEOREFERENCER_KEY_PLACEHOLDER}`)
})

test("a single tile and the capabilities are recognised; other paths are not", () => {
  assert.equal(parseGeoreferencerLink(`${BASE}/14/4742/6220.png?key=${KEY}`)?.kind, "xyz")
  const w = parseGeoreferencerLink(`${BASE}/WMTSCapabilities.xml?key=${KEY}`)!
  assert.equal(w.kind, "wmts")
  assert.equal(georeferencerTemplate(w), `${BASE}/WMTSCapabilities.xml?key=${GEOREFERENCER_KEY_PLACEHOLDER}`)
  assert.equal(parseGeoreferencerLink(`${BASE}/tiles.json?key=${KEY}`), null)
  assert.equal(parseGeoreferencerLink("https://example.com/maps/a/b/{z}/{x}/{y}.png"), null)
  // A link already carrying the placeholder has no key of its own.
  assert.equal(parseGeoreferencerLink(`${BASE}/{z}/{x}/{y}.png?key=${GEOREFERENCER_KEY_PLACEHOLDER}`)?.key, undefined)
})

test("keys never stay in a saved address, and come back from Settings", () => {
  const store = getDefaultStore()
  store.set(georeferencerKeyAtom, "")
  assert.equal(maskGeoreferencerKey(`${BASE}/{z}/{x}/{y}.png?key=${KEY}`), `${BASE}/{z}/{x}/{y}.png?key=${GEOREFERENCER_KEY_PLACEHOLDER}`)
  assert.equal(maskKeys(`${BASE}/{z}/{x}/{y}.png?key=${KEY}`), `${BASE}/{z}/{x}/{y}.png?key=${GEOREFERENCER_KEY_PLACEHOLDER}`)
  assert.equal(maskGeoreferencerKey("https://example.com/t/{z}/{x}/{y}.png?key=abc"), "https://example.com/t/{z}/{x}/{y}.png?key=abc")
  // Pasting a link keeps its key in this browser.
  const d = detectFromUrl(`${BASE}/%7Bz%7D/%7Bx%7D/%7By%7D.png?key=${KEY}`, "basemap")!
  assert.equal(d.type, "tms")
  assert.ok(!d.url.includes(KEY))
  assert.equal(store.get(georeferencerKeyAtom), KEY)
  assert.equal(fillKeyPlaceholders(d.url), `${BASE}/{z}/{x}/{y}.png?key=${KEY}`)
  assert.equal(detectFromUrl(`${BASE}/WMTSCapabilities.xml?key=${KEY}`, "basemap")?.type, "wmts-picker")
  assert.equal(detectFromUrl(`${BASE}/WMTSCapabilities.xml?key=${KEY}`, "terrain")?.type, "unsupported")
  // No Settings field: a link with another key replaces the kept one.
  detectFromUrl(`${BASE}/{z}/{x}/{y}.png?key=other`, "basemap")
  assert.equal(store.get(georeferencerKeyAtom), "other")
  store.set(georeferencerKeyAtom, "")
})

test("a Rumsey record's List No opens its Georeferencer page", () => {
  const r = parseRumseyRecord({ id: "RUMSEY~8~1~25377~1020004", attributes: JSON.stringify({ list_no: "2730.001", georeferencer_status: "georeferenced", pub_date: "1891" }) })!
  assert.equal(r.listNo, "2730.001")
  assert.equal(r.georeferenced, true)
  assert.equal(rumseyGeoreferencerUrl(r.listNo!), "https://davidrumsey.georeferencer.com/id/2730.001")
  assert.equal(parseRumseyRecord({ id: "RUMSEY~8~1~1~2", attributes: JSON.stringify({ list_no: "<script>" }) })!.listNo, undefined)
})
