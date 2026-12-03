// Run with: node scripts/test-lib.mjs lib/library-id-aliases.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { LIBRARY_ID_ALIASES, resolveLibraryId, rewriteAliasedLibraryIds, setAliasNoticeHandler, type AliasRewrite } from "./library-id-aliases"
import { migrateLegacyUrlKeys } from "./url-keys"
import lib from "./custom-sources.json"

const ALL_IDS = new Set([...lib.SAMPLE_TERRAIN_SOURCES, ...lib.SAMPLE_BASEMAPS_SOURCES, ...lib.SAMPLE_VECTOR_SOURCES].map((s) => s.id))

test("every alias points to an entry of the Library, and no alias is a live id", () => {
  for (const [from, alias] of Object.entries(LIBRARY_ID_ALIASES)) {
    assert.ok(ALL_IDS.has(resolveLibraryId(from)), `${from} -> ${alias.to}: no such Library entry`)
    assert.ok(!ALL_IDS.has(from), `${from} is still a Library id: the alias would hide it`)
  }
})

test("the removed ids resolve to their replacements; other ids are left alone", () => {
  assert.equal(resolveLibraryId("openweathermap-radar"), "nasa-gibs-imerg-precipitation-30min")
  assert.equal(resolveLibraryId("aut-oo-dgm-hillshade"), "aut-basemap-gelaende")
  assert.equal(resolveLibraryId("mapterhorn"), "mapterhorn")
})

test("a link's single and list parameters are rewritten; addresses and other parameters are not", () => {
  const p = new URLSearchParams({
    basemapSourceB: "aut-oo-dgm-hillshade",
    overlayBasemapIds: "foo,openweathermap-radar, bar",
    addSources: "openweathermap-radar",
    basemapUrl: "https://example.org/{z}/{x}/{y}.png?layers=openweathermap-radar,x",
    title: "openweathermap-radar",
  })
  const changes = rewriteAliasedLibraryIds(p)
  assert.equal(p.get("basemapSourceB"), "aut-basemap-gelaende")
  assert.equal(p.get("overlayBasemapIds"), "foo,nasa-gibs-imerg-precipitation-30min,bar")
  assert.equal(p.get("addSources"), "nasa-gibs-imerg-precipitation-30min")
  assert.equal(p.get("basemapUrl"), "https://example.org/{z}/{x}/{y}.png?layers=openweathermap-radar,x")
  assert.equal(p.get("title"), "openweathermap-radar")
  assert.equal(changes.length, 3)
})

test("migrateLegacyUrlKeys (the address bar, bookmarks, saved views) applies the aliases, and each notice is shown once", () => {
  const seen: AliasRewrite[] = []
  setAliasNoticeHandler((r) => seen.push(r))
  const p = new URLSearchParams("basemapSourceA=openweathermap-radar&sourceB=foo")
  assert.equal(migrateLegacyUrlKeys(p), true)
  assert.equal(p.get("basemapSourceA"), "nasa-gibs-imerg-precipitation-30min")
  assert.equal(p.get("terrainSourceB"), "foo")
  migrateLegacyUrlKeys(new URLSearchParams("basemapSource=openweathermap-radar"))
  assert.equal(seen.filter((r) => r.from === "openweathermap-radar").length, 1)
  assert.equal(migrateLegacyUrlKeys(new URLSearchParams("basemapSourceA=nasa-gibs-imerg-precipitation-30min")), false)
  setAliasNoticeHandler(null)
})
