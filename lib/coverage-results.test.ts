// node scripts/test-lib.mjs lib/coverage-results.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { filterCoverage, isCoverageFiltered, sortCoverage, coverageGroups, hitDate, yearInText, coverageResultsKind, coverageResultsDefaults, coverageMostlyPictured, hasPicture, brokenThumbs, NO_COVERAGE_FILTER, NO_COVERAGE_OVERLAP, COVERAGE_OVERLAP_DEFAULT, COVERAGE_SESSION_DEFAULT, NO_COVERAGE_SESSION, coverageSessionFilterAtom, effectiveCoverageFilter, type CoverageHit } from "./coverage-results"
import { createStore } from "jotai"
import { mapWarperPreview, mapWarperViewQuery, mapWarperItems, type UndatedCatalogItem } from "./timeline-catalogs"

const stats = (iou: number, cover: number, inView: number) => ({ iou, cover, inView, atCentre: true })
const hits: CoverageHit[] = [
  { label: "Plan de Paris", detail: "Allmaps", gsdM: 2, stats: stats(0.5, 0.9, 0.3), dateMs: Date.UTC(1739, 0, 1), thumb: "a.jpg", group: { key: "allmaps", label: "Old maps (Allmaps)" } },
  { label: "France 1:50k", detail: "QMS", gsdM: 10, stats: stats(0.1, 1, 0.01), group: { key: "qms", label: "NextGIS QMS" }, overlay: "qms:1", useAs: "basemap" },
  { label: "Europe", detail: "MapWarper", gsdM: Infinity, stats: stats(0.01, 1, 0.001), dateMs: Date.UTC(1682, 0, 1), thumb: "e.png", group: { key: "catalog:cat-mapwarper", label: "Map Warper" }, overlay: "x", useAs: "basemap", needsKey: true },
  { label: "Paris 1900", detail: "Allmaps", gsdM: 1, stats: stats(0.7, 0.4, 0.8), dateMs: Date.UTC(1900, 0, 1), group: { key: "allmaps", label: "Old maps (Allmaps)" } },
]

test("orders: best match, view coverage, footprint in view, dates with undated last, resolution, name", () => {
  const labels = (s: Parameters<typeof sortCoverage>[1]) => sortCoverage(hits, s).map((h) => h.label)
  assert.deepEqual(labels("match"), ["Paris 1900", "Plan de Paris", "France 1:50k", "Europe"])
  assert.deepEqual(labels("cover"), ["France 1:50k", "Europe", "Plan de Paris", "Paris 1900"])
  assert.deepEqual(labels("inView"), ["Paris 1900", "Plan de Paris", "France 1:50k", "Europe"])
  assert.deepEqual(labels("date-asc"), ["Europe", "Plan de Paris", "Paris 1900", "France 1:50k"])
  assert.deepEqual(labels("date-desc"), ["Paris 1900", "Plan de Paris", "Europe", "France 1:50k"])
  assert.deepEqual(labels("gsd"), ["Paris 1900", "Plan de Paris", "France 1:50k", "Europe"])
  assert.deepEqual(labels("name"), ["Europe", "France 1:50k", "Paris 1900", "Plan de Paris"])
})

test("filters: source, dated, with a picture, usable, every word in name, detail or source", () => {
  const f = (o: Partial<typeof NO_COVERAGE_FILTER>) => filterCoverage(hits, { ...NO_COVERAGE_FILTER, ...o }).map((h) => h.label)
  assert.equal(f({}).length, 4)
  assert.deepEqual(f({ groups: ["allmaps"] }), ["Plan de Paris", "Paris 1900"])
  // Several sources at once (the combobox).
  assert.deepEqual(f({ groups: ["allmaps", "qms"] }), ["Plan de Paris", "France 1:50k", "Paris 1900"])
  // The former single value still filters; "all" and an empty list keep everything.
  assert.deepEqual(f({ group: "allmaps" }), ["Plan de Paris", "Paris 1900"])
  assert.equal(f({ group: "all" }).length, 4)
  assert.equal(f({ groups: [] }).length, 4)
  assert.equal(isCoverageFiltered({ ...NO_COVERAGE_FILTER, groups: ["qms"] }), true)
  assert.equal(isCoverageFiltered({ ...NO_COVERAGE_FILTER, group: "all" }), false)
  assert.deepEqual(f({ dated: true }), ["Plan de Paris", "Europe", "Paris 1900"])
  assert.deepEqual(f({ withPicture: true }), ["Plan de Paris", "Europe"])
  assert.deepEqual(f({ usable: true }), ["France 1:50k"])
  assert.deepEqual(f({ text: "paris allmaps" }), ["Plan de Paris", "Paris 1900"])
  assert.deepEqual(f({ text: "warper" }), ["Europe"])
  assert.deepEqual(coverageGroups(hits).map((g) => [g.key, g.count]), [["allmaps", 2], ["qms", 1], ["catalog:cat-mapwarper", 1]])
})

test("overlap filters: least share of the view covered, least share of the footprint in view", () => {
  const f = (o: Partial<typeof NO_COVERAGE_FILTER>) => filterCoverage(hits, { ...NO_COVERAGE_FILTER, ...o }).map((h) => h.label)
  // covers at least half the view: the two big maps and Plan de Paris (0.9)
  assert.deepEqual(f({ minCover: 0.5 }), ["Plan de Paris", "France 1:50k", "Europe"])
  // the city zoom case: at least 5 % of the source in view drops France (1 %) and Europe (0.1 %)
  assert.deepEqual(f({ minInView: 0.05 }), ["Plan de Paris", "Paris 1900"])
  assert.deepEqual(f({ minInView: 0.01 }), ["Plan de Paris", "France 1:50k", "Paris 1900"])
  // both together, and the bound is inclusive
  assert.deepEqual(f({ minCover: 0.4, minInView: 0.3 }), ["Plan de Paris", "Paris 1900"])
  // a hit without stats stays, a minimum set or not
  const bare: CoverageHit = { label: "No footprint", detail: "", gsdM: 1, group: { key: "x", label: "X" } }
  assert.equal(filterCoverage([bare], NO_COVERAGE_FILTER).length, 1)
  assert.equal(filterCoverage([bare], { ...NO_COVERAGE_FILTER, minInView: 0.01 }).length, 1)
  assert.equal(isCoverageFiltered(NO_COVERAGE_FILTER), false)
  assert.equal(isCoverageFiltered({ ...NO_COVERAGE_FILTER, minCover: 0.1 }), true)
})

test("overlap defaults: In view >= 5 % for the session, off without stats", () => {
  assert.deepEqual(COVERAGE_OVERLAP_DEFAULT, { minCover: 0, minInView: 0.05 })
  // the session atom starts there, holds a pick, and a fresh store (a reload) starts over
  const store = createStore()
  assert.deepEqual(store.get(coverageSessionFilterAtom), COVERAGE_SESSION_DEFAULT)
  assert.deepEqual(COVERAGE_SESSION_DEFAULT, { dated: false, withPicture: false, usable: false, ...COVERAGE_OVERLAP_DEFAULT })
  store.set(coverageSessionFilterAtom, { ...COVERAGE_SESSION_DEFAULT, minCover: 0.25, minInView: 0 })
  assert.deepEqual(store.get(coverageSessionFilterAtom), { ...COVERAGE_SESSION_DEFAULT, minCover: 0.25, minInView: 0 })
  assert.deepEqual(createStore().get(coverageSessionFilterAtom), COVERAGE_SESSION_DEFAULT)
  // the list's own fields plus the session's minimums; none when no hit has stats
  const local = { ...NO_COVERAGE_FILTER, text: "paris" }
  assert.deepEqual(effectiveCoverageFilter(local, COVERAGE_SESSION_DEFAULT, true), { ...local, minInView: 0.05 })
  assert.deepEqual(effectiveCoverageFilter(local, COVERAGE_SESSION_DEFAULT, false), { ...local, ...NO_COVERAGE_OVERLAP })
  // the default drops the country- and continent-wide maps of the city click
  assert.deepEqual(filterCoverage(hits, effectiveCoverageFilter(NO_COVERAGE_FILTER, COVERAGE_SESSION_DEFAULT, true)).map((h) => h.label), ["Plan de Paris", "Paris 1900"])
})

test("switches: Dated, With picture and Usable stick for the session like the minimums", () => {
  const store = createStore()
  store.set(coverageSessionFilterAtom, { ...COVERAGE_SESSION_DEFAULT, dated: true, usable: true })
  // a new click: the list's words and source start over, the session's switches stay
  const session = store.get(coverageSessionFilterAtom)
  const f = effectiveCoverageFilter(NO_COVERAGE_FILTER, session, true)
  assert.equal(f.text, "")
  assert.deepEqual(f.groups, [])
  assert.equal(f.dated, true)
  assert.equal(f.usable, true)
  assert.equal(f.withPicture, false)
  // they apply even when the list has no overlap stats (only the minimums go)
  const noStats = effectiveCoverageFilter(NO_COVERAGE_FILTER, session, false)
  assert.equal(noStats.dated, true)
  assert.equal(noStats.minInView, 0)
  // a reload starts over; Clear filters sets every session field off
  assert.deepEqual(createStore().get(coverageSessionFilterAtom), COVERAGE_SESSION_DEFAULT)
  assert.equal(isCoverageFiltered(effectiveCoverageFilter(NO_COVERAGE_FILTER, NO_COVERAGE_SESSION, true)), false)
})

test("dates: catalog ms, a year property, a year in the label (approximate), none", () => {
  assert.deepEqual(hitDate({ dateMs: 5, approximate: true }, "x"), { dateMs: 5, dateApprox: true })
  assert.deepEqual(hitDate({ year: "2019" }, "x"), { dateMs: Date.UTC(2019, 0, 1) })
  assert.deepEqual(hitDate({}, "Plan de Paris [1739?]"), { dateMs: Date.UTC(1739, 0, 1), dateApprox: true })
  assert.deepEqual(hitDate({}, "Sheet 4521, 1:25000"), {})
  assert.equal(yearInText("Carte 3000 et 1820", 2026), 1820)
})

test("Map Warper preview: the unwarped image (its pixels), the warped WMS without a size; Wikimaps: Commons at 1280 px or the original", () => {
  const mw = mapWarperPreview("https://mapwarper.net", { id: "1", attributes: { bbox: "-10,40,10,50" } })!
  const q = new URL(mw).searchParams
  assert.equal(new URL(mw).pathname, "/maps/wms/1")
  assert.equal(q.get("SRS"), "EPSG:3857")
  assert.equal(Math.max(Number(q.get("WIDTH")), Number(q.get("HEIGHT"))), 1600)
  const un = new URL(mapWarperPreview("https://mapwarper.net", { id: "43748", attributes: { bbox: "12.31,45.41,12.37,45.45", width: 6727, height: 3222 } })!)
  assert.equal(un.pathname, "/maps/wms/43748")
  assert.equal(un.searchParams.get("STATUS"), "unwarped")
  assert.equal(un.searchParams.get("BBOX"), "0,0,6727,3222")
  assert.deepEqual([un.searchParams.get("WIDTH"), un.searchParams.get("HEIGHT")], ["1600", "766"])
  const small = new URL(mapWarperPreview("https://mapwarper.net", { id: "9", attributes: { width: 678, height: 530 } })!)
  assert.deepEqual([small.searchParams.get("WIDTH"), small.searchParams.get("HEIGHT")], ["678", "530"])
  const thumb = "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c5/A%2C_1991.png/120px-A%2C_1991.png?utm_source=x"
  const image = "https://upload.wikimedia.org/wikipedia/commons/c/c5/A%2C_1991.png?utm_source=y"
  assert.equal(mapWarperPreview("https://warper.wmflabs.org", { id: "2", attributes: { width: 2248, thumb_url: thumb, image_url: image } }),
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c5/A%2C_1991.png/1280px-A%2C_1991.png")
  assert.equal(mapWarperPreview("https://warper.wmflabs.org", { id: "2", attributes: { width: 900, thumb_url: thumb, image_url: image } }),
    "https://upload.wikimedia.org/wikipedia/commons/c/c5/A%2C_1991.png")
  assert.equal(mapWarperPreview("https://warper.wmflabs.org", { id: "3", attributes: { width: 900, thumb_url: "https://t/thumb/a/ab/B.tif/lossy-page1-120px-B.tif.jpg", image_url: "https://u/a/ab/B.tif" } }),
    "https://t/thumb/a/ab/B.tif/lossy-page1-1280px-B.tif.jpg")
})

test("defaults: old maps oldest first; terrain finest first; a pick this session wins", () => {
  const old = (key: string): CoverageHit => ({ label: key, detail: "", gsdM: 1, group: { key, label: key } })
  assert.equal(coverageResultsKind([old("allmaps"), old("catalog:cat-mapwarper"), old("qms")]), "oldMaps")
  assert.equal(coverageResultsKind([old("allmaps"), old("qms")]), "other")
  assert.equal(coverageResultsKind([old("mapterhorn"), { ...old("eli"), useAs: "terrain" }, old("qms")]), "terrain")
  assert.equal(coverageResultsKind([]), "other")
  const stored = { sort: "match" as const }
  assert.deepEqual(coverageResultsDefaults("oldMaps", {}, stored), { view: "grid", large: true, sort: "date-asc" })
  assert.deepEqual(coverageResultsDefaults("terrain", {}, stored, false), { view: "list", large: false, sort: "gsd" })
  assert.deepEqual(coverageResultsDefaults("other", {}, stored, false), { view: "list", large: false, sort: "match" })
  assert.deepEqual(coverageResultsDefaults("oldMaps", { pictured: { view: "list", large: false }, sort: "name" }, stored), { view: "list", large: false, sort: "name" })
})

test("defaults: mostly pictures opens large AND as cards, whatever the list holds; otherwise compact rows", () => {
  const map = (thumb?: string): CoverageHit => ({ label: "m", detail: "", gsdM: 1, thumb, group: { key: "allmaps", label: "Allmaps" } })
  assert.equal(coverageMostlyPictured([map("a.jpg"), map("b.jpg"), map()]), true)
  assert.equal(coverageMostlyPictured([map("a.jpg"), map()]), false) // half is not most
  assert.equal(coverageMostlyPictured([map(), map(), map("a.jpg")]), false)
  assert.equal(coverageMostlyPictured([]), false)
  // A thumbnail that failed to load is no picture: not counted, filtered out.
  brokenThumbs.add("gone.jpg")
  assert.equal(hasPicture(map("gone.jpg")), false)
  assert.equal(coverageMostlyPictured([map("gone.jpg"), map("gone.jpg"), map("a.jpg")]), false)
  assert.equal(filterCoverage([map("gone.jpg"), map("a.jpg")], { ...NO_COVERAGE_FILTER, withPicture: true }).length, 1)
  // A picture still on its way (an ELI layer's tile) counts until it is known; a broken one does not.
  const eli = [map(), map(), map()]
  assert.equal(coverageMostlyPictured(eli), false)
  assert.equal(coverageMostlyPictured(eli, () => true), true)
  assert.equal(coverageMostlyPictured([map("gone.jpg"), map("gone.jpg"), map()], () => true), false)
  brokenThumbs.clear()
  const stored = { sort: "match" as const }
  // The size and the layout go together, by the pictures alone: old maps, ELI orthophotos (other), terrain.
  for (const kind of ["oldMaps", "other", "terrain"] as const) {
    const sort = kind === "oldMaps" ? "date-asc" : kind === "terrain" ? "gsd" : "match"
    assert.deepEqual(coverageResultsDefaults(kind, {}, stored, true), { view: "grid", large: true, sort })
    assert.deepEqual(coverageResultsDefaults(kind, {}, stored, false), { view: "list", large: false, sort })
  }
  // A pick this session (the list / grid switch, Enlarge) wins, each on its
  // own, for lists of the same majority only.
  assert.deepEqual(coverageResultsDefaults("oldMaps", { plain: { view: "grid", large: true } }, stored, false), { view: "grid", large: true, sort: "date-asc" })
  assert.deepEqual(coverageResultsDefaults("other", { pictured: { view: "list" } }, stored, true), { view: "list", large: true, sort: "match" })
  assert.deepEqual(coverageResultsDefaults("other", { pictured: { large: false } }, stored, true), { view: "grid", large: false, sort: "match" })
  // A switch made on a gallery of pictures leaves a list of terrain sources
  // (no pictures) opening compact AND as rows, and the other way round.
  assert.deepEqual(coverageResultsDefaults("terrain", { pictured: { view: "grid", large: true } }, stored, false), { view: "list", large: false, sort: "gsd" })
  assert.deepEqual(coverageResultsDefaults("terrain", { pictured: { view: "list", large: false } }, stored, false), { view: "list", large: false, sort: "gsd" })
  assert.deepEqual(coverageResultsDefaults("oldMaps", { plain: { view: "list", large: false } }, stored, true), { view: "grid", large: true, sort: "date-asc" })
})

test("Map Warper: the view's own box with intersect, sized by the API; undated maps kept apart from the ticks", () => {
  const q = new URL(mapWarperViewQuery("https://mapwarper.net", [12.32, 45.43, 12.34, 45.44], 2))
  assert.equal(q.pathname, "/api/v1/maps")
  assert.equal(q.searchParams.get("bbox"), "12.32000,45.43000,12.34000,45.44000")
  assert.equal(q.searchParams.get("operation"), "intersect")
  // Every row ties on status, so the API's size order decides (see the function).
  assert.equal(q.searchParams.get("sort_key"), "status")
  assert.equal(q.searchParams.get("show_warped"), "1")
  assert.deepEqual([q.searchParams.get("per_page"), q.searchParams.get("page")], ["100", "2"])
  // Venice: one dated plan, the two undated Ughi copies, a map warped to nowhere, one outside the view.
  const rec = (id: number, title: string, bbox: string, date_depicted = "") => ({ id, attributes: { title, bbox, status: "warped", date_depicted }, links: { thumb: `/uploads/${id}/thumb/x.png` } })
  const data = [
    rec(28859, "Venice 1729", "12.300,45.420,12.364,45.453"),
    rec(76801, "Venice Ughi Map", "12.302,45.421,12.362,45.453"),
    rec(68016, "Iconongraphic Representation of the Illustrious City of Venice", "12.298,45.418,12.367,45.455"),
    rec(110479, "Decathlon", "-10208.404,-5883.113,15466.79,3964.132"),
    rec(1, "Paris", "2.2,48.8,2.4,48.9", "1900"),
  ]
  const undated: UndatedCatalogItem[] = []
  const ticks = mapWarperItems("cat-mapwarper", data, [12.32, 45.43, 12.34, 45.44], undefined, undefined, undated)
  assert.deepEqual(ticks.map((t) => t.label), ["MapWarper · Venice 1729 · c. 1729"])
  assert.deepEqual(undated.map((u) => u.ref), ["custom-basemap-cat-cat-mapwarper--76801", "custom-basemap-cat-cat-mapwarper--68016"])
  assert.equal(undated[0].label, "MapWarper · Venice Ughi Map")
  assert.equal(undated[0].meta?.thumb, "https://mapwarper.net/uploads/76801/thumb/x.png")
  assert.deepEqual(undated[0].bounds, [12.302, 45.421, 12.362, 45.453])
  // Without the list (the timeline alone), the undated maps are dropped as before.
  assert.equal(mapWarperItems("cat-mapwarper", data, [12.32, 45.43, 12.34, 45.44]).length, 1)
})
