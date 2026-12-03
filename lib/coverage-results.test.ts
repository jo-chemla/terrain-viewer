// node scripts/test-lib.mjs lib/coverage-results.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { filterCoverage, sortCoverage, coverageGroups, hitDate, yearInText, NO_COVERAGE_FILTER, type CoverageHit } from "./coverage-results"
import { mapWarperPreview } from "./timeline-catalogs"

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
  assert.deepEqual(f({ group: "allmaps" }), ["Plan de Paris", "Paris 1900"])
  assert.deepEqual(f({ dated: true }), ["Plan de Paris", "Europe", "Paris 1900"])
  assert.deepEqual(f({ withPicture: true }), ["Plan de Paris", "Europe"])
  assert.deepEqual(f({ usable: true }), ["France 1:50k"])
  assert.deepEqual(f({ text: "paris allmaps" }), ["Plan de Paris", "Paris 1900"])
  assert.deepEqual(f({ text: "warper" }), ["Europe"])
  assert.deepEqual(coverageGroups(hits).map((g) => [g.key, g.count]), [["allmaps", 2], ["qms", 1], ["catalog:cat-mapwarper", 1]])
})

test("dates: catalog ms, a year property, a year in the label (approximate), none", () => {
  assert.deepEqual(hitDate({ dateMs: 5, approximate: true }, "x"), { dateMs: 5, dateApprox: true })
  assert.deepEqual(hitDate({ year: "2019" }, "x"), { dateMs: Date.UTC(2019, 0, 1) })
  assert.deepEqual(hitDate({}, "Plan de Paris [1739?]"), { dateMs: Date.UTC(1739, 0, 1), dateApprox: true })
  assert.deepEqual(hitDate({}, "Sheet 4521, 1:25000"), {})
  assert.equal(yearInText("Carte 3000 et 1820", 2026), 1820)
})

test("Map Warper preview: the WMS render over the extent; Wikimaps: Commons at 1280 px or the original", () => {
  const mw = mapWarperPreview("https://mapwarper.net", { id: "1", attributes: { bbox: "-10,40,10,50" } })!
  const q = new URL(mw).searchParams
  assert.equal(new URL(mw).pathname, "/maps/wms/1")
  assert.equal(q.get("SRS"), "EPSG:3857")
  assert.equal(Math.max(Number(q.get("WIDTH")), Number(q.get("HEIGHT"))), 1600)
  const thumb = "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c5/A%2C_1991.png/120px-A%2C_1991.png?utm_source=x"
  const image = "https://upload.wikimedia.org/wikipedia/commons/c/c5/A%2C_1991.png?utm_source=y"
  assert.equal(mapWarperPreview("https://warper.wmflabs.org", { id: "2", attributes: { width: 2248, thumb_url: thumb, image_url: image } }),
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c5/A%2C_1991.png/1280px-A%2C_1991.png")
  assert.equal(mapWarperPreview("https://warper.wmflabs.org", { id: "2", attributes: { width: 900, thumb_url: thumb, image_url: image } }),
    "https://upload.wikimedia.org/wikipedia/commons/c/c5/A%2C_1991.png")
  assert.equal(mapWarperPreview("https://warper.wmflabs.org", { id: "3", attributes: { width: 900, thumb_url: "https://t/thumb/a/ab/B.tif/lossy-page1-120px-B.tif.jpg", image_url: "https://u/a/ab/B.tif" } }),
    "https://t/thumb/a/ab/B.tif/lossy-page1-1280px-B.tif.jpg")
})
