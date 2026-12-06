// Run with: node scripts/test-lib.mjs lib/source-tile-urls.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import customSources from "./custom-sources.json"
import { sourceTileUrls, shownTileUrls, isPlainTileAddress, ownTileUrl, type TileUrlRef, type SourceLike } from "./source-tile-urls"
import { ALL_DATED_IMAGERY_SOURCES } from "./dated-imagery"
import { BUILTIN_BASEMAP_SOURCES } from "./basemap-sources"
import { BUILTIN_TERRAIN_SOURCES } from "./terrain-sources"

const base = "http://localhost:3400"
const by = (ref: TileUrlRef) => Object.fromEntries(sourceTileUrls(ref, base).map((r) => [r.id, r]))

test("every source kind answers both rows, with an address or a reason", () => {
  const refs: TileUrlRef[] = [
    ...(customSources.SAMPLE_BASEMAPS_SOURCES as SourceLike[]).map((source) => ({ kind: "raster" as const, source })),
    ...(customSources.SAMPLE_TERRAIN_SOURCES as SourceLike[]).map((source) => ({ kind: "terrain" as const, source })),
    ...(customSources.SAMPLE_VECTOR_SOURCES as SourceLike[]).map((source) => ({ kind: "vector" as const, source })),
    ...BUILTIN_TERRAIN_SOURCES.map((source) => ({ kind: "terrain" as const, source })),
    ...BUILTIN_BASEMAP_SOURCES.map((b) => ({ kind: "basemap" as const, id: b.id })),
    ...ALL_DATED_IMAGERY_SOURCES.map((s) => ({ kind: "dated" as const, id: s.id, dateMs: Date.UTC(2020, 5, 15) })),
  ]
  assert.ok(refs.length > 300)
  for (const ref of refs) {
    const rows = sourceTileUrls(ref, base)
    assert.equal(rows.length, 2)
    for (const r of rows) {
      assert.ok(r.note.length > 0, `${JSON.stringify(ref).slice(0, 120)}: ${r.id} has a note`)
      if (r.value) assert.match(r.value, /^https?:\/\//, `${JSON.stringify(ref).slice(0, 120)}: ${r.value}`)
    }
  }
})

test("a Library raster: its own address and /raster-tiles by id", () => {
  const s = (customSources.SAMPLE_BASEMAPS_SOURCES as SourceLike[]).find((x) => x.id === "custom-basemap-ign-ortho")!
  const r = by({ kind: "raster", source: s })
  assert.equal(r.own.value, s.url)
  assert.equal(r.service.value, `${base}/raster-tiles/custom-basemap-ign-ortho/{z}/{x}/{y}.png`)
})

test("a user's raster: the service takes it as custom; TMS rows; keyed; local", () => {
  const r = by({ kind: "raster", source: { id: "mine", type: "tms", scheme: "tms", url: "https://x.org/{z}/{x}/{y}.png" } })
  assert.equal(r.own.value, "https://x.org/{z}/{x}/{-y}.png")
  assert.match(r.service.value!, /\/raster-tiles\/custom\/\{z\}\/\{x\}\/\{y\}\.png\?url=https%3A%2F%2Fx\.org.*&type=xyz&scheme=tms$/)
  const k = by({ kind: "raster", source: { id: "k", type: "tms", url: "https://x.org/{z}/{x}/{y}.png?key={API_KEY}" } })
  assert.match(k.own.note, /Keyed/)
  assert.equal(k.service.value, null)
  const l = by({ kind: "raster", source: { id: "l", type: "cog-local", url: "local://abc" } })
  assert.equal(l.own.value, null)
  assert.equal(l.service.value, null)
  assert.match(l.own.note, /this computer/)
})

test("schemes: PMTiles, EPSG grids, IIIF, the app's own", () => {
  assert.equal(ownTileUrl({ type: "tms", url: "pmtiles://https://a.org/x.pmtiles" }, "raster").value, "https://a.org/x.pmtiles")
  assert.equal(ownTileUrl({ type: "tms", url: "epsg3395://https://a.org/{z}/{x}/{y}.png" }, "raster").value, "https://a.org/{z}/{x}/{y}.png")
  assert.match(ownTileUrl({ type: "iiif", url: "https://annotations.allmaps.org/maps/abc" }, "raster").value!, /^https:\/\/allmaps\.xyz\//)
  const gem = ownTileUrl({ type: "vrt", url: "gem15://dtm" }, "terrain")
  assert.equal(gem.value, null)
  assert.match(gem.note, /gem15/)
  assert.match(by({ kind: "raster", source: { id: "g", type: "tms", url: "gliht://camp/{z}/{x}/{y}" } }).service.value!, /type=gliht/)
})

test("terrain: by id from the service, a user's in the query, a WMS without https", () => {
  const m = by({ kind: "terrain", source: BUILTIN_TERRAIN_SOURCES.find((s) => s.id === "mapterhorn")! })
  assert.equal(m.service.value, `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=elevation&encoding=terrarium`)
  const c = by({ kind: "terrain", source: { id: "custom-1", type: "cog", url: "https://a.org/dem.tif" } })
  assert.equal(c.own.value, "https://a.org/dem.tif")
  assert.match(c.service.value!, /terrain-tiles\/custom\/.*terrainSource=%7B/)
  assert.equal(ownTileUrl({ type: "wms-raw", url: "data.geopf.fr/wms-r?SERVICE=WMS&BBOX={bbox-epsg-3857}" }, "terrain").value, "https://data.geopf.fr/wms-r?SERVICE=WMS&BBOX={bbox-epsg-3857}")
  const ion = by({ kind: "terrain", source: BUILTIN_TERRAIN_SOURCES.find((s) => s.id === "cesium")! })
  assert.equal(ion.own.value, null)
})

test("dated: imageryDate on the service; Planet keyed; GE and STAC by the app", () => {
  const d = Date.UTC(2021, 2, 4)
  const hls = by({ kind: "dated", id: "hls", dateMs: d })
  assert.match(hls.own.value!, /^https:\/\//)
  assert.equal(hls.service.value, `${base}/raster-tiles/hls/{z}/{x}/{y}.png?imageryDate=2021-03-04`)
  const ge = by({ kind: "dated", id: "ge-historical", dateMs: d })
  assert.equal(ge.own.value, null)
  assert.equal(ge.service.value, `${base}/basemap-tiles/ge-historical/{z}/{x}/{y}.jpg?imageryDate=2021-03-04`)
  const planet = by({ kind: "dated", id: "planet", dateMs: d })
  assert.match(planet.own.value!, /global_monthly_2021_03_mosaic.*\{PLANET_API_KEY\}/)
  assert.equal(planet.service.value, null)
  const bing = by({ kind: "dated", id: "bing" })
  assert.match(bing.own.value!, /\{quadkey\}/)
  assert.equal(bing.service.value, `${base}/raster-tiles/bing/{z}/{x}/{y}.png`)
  const oam = by({ kind: "dated", id: "stac-oam", dateMs: d })
  assert.equal(oam.own.value, null)
  assert.equal(oam.service.value, `${base}/raster-tiles/stac-oam/{z}/{x}/{y}.png?imageryDate=2021-03-04`)
  assert.match(by({ kind: "dated", id: "wayback", dateMs: d }).own.value!, /\{release\}/)
  assert.match(by({ kind: "dated", id: "eox-s2", dateMs: d }).own.value!, /s2cloudless-2021_3857/)
})

test("vector: its own address; the service says it does not serve them", () => {
  const v = by({ kind: "vector", source: { id: "v", type: "mvt", url: "https://a.org/{z}/{x}/{y}.pbf" } })
  assert.equal(v.own.value, "https://a.org/{z}/{x}/{y}.pbf")
  assert.equal(v.service.value, null)
})

test("built-in basemaps: /basemap-tiles by id", () => {
  const e = by({ kind: "basemap", id: "esri" })
  assert.match(e.own.value!, /World_Imagery/)
  assert.equal(e.service.value, `${base}/basemap-tiles/esri/{z}/{x}/{y}.jpg`)
  assert.match(by({ kind: "basemap", id: "mapbox" }).service.note, /mapboxKey/)
})

test("a domain-locked source: its address with the reason; not from the tile service", () => {
  const s = (customSources.SAMPLE_BASEMAPS_SOURCES as SourceLike[]).find((x) => x.id === "stadia-stamen-watercolor")!
  const r = by({ kind: "raster", source: s })
  assert.equal(r.own.value, s.url)
  assert.match(r.own.note, /Domain-locked/)
  assert.equal(r.service.value, null)
  assert.match(r.service.note, /Domain-locked/)
})

// Jonathan, 2026-12-04: "The sources that are already url template (rather
// than say COG), i would not show in (i) the Tile service url field, only the
// Tile URL. WMS bbox-epsg-3857 i would keep for wms, also not show tile
// service."
test("shown rows: the tile service only when the source is not already a tile address", () => {
  const shown = (ref: TileUrlRef) => shownTileUrls(ref, base).map((r) => r.id)
  const raster = (source: SourceLike) => shown({ kind: "raster", source })
  const terrain = (source: SourceLike) => shown({ kind: "terrain", source })
  // Plain tile addresses: the Tile URL alone.
  assert.deepEqual(raster({ id: "a", type: "tms", url: "https://x.org/{z}/{x}/{y}.png" }), ["own"])
  assert.deepEqual(raster({ id: "a", type: "tms", scheme: "tms", url: "https://x.org/{z}/{x}/{y}.png" }), ["own"])
  assert.deepEqual(raster({ id: "a", type: "tms", url: "https://x.org/{z}/{x}/{y}.png?key={API_KEY}" }), ["own"])
  assert.deepEqual(raster({ id: "a", type: "wmts", url: "https://x.org/wmts?SERVICE=WMTS&REQUEST=GetTile&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}" }), ["own"])
  const wms = { id: "a", type: "wms", url: "https://x.org/wms?SERVICE=WMS&REQUEST=GetMap&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256" }
  assert.deepEqual(raster(wms), ["own"])
  assert.match(shownTileUrls({ kind: "raster", source: wms }, base)[0].value!, /\{bbox-epsg-3857\}/)
  assert.deepEqual(terrain({ id: "t", type: "terrarium", url: "https://x.org/{z}/{x}/{y}.png" }), ["own"])
  assert.deepEqual(terrain(BUILTIN_TERRAIN_SOURCES.find((s) => s.id === "mapterhorn")!), ["own"])
  assert.deepEqual(shown({ kind: "vector", source: { id: "v", type: "mvt", url: "https://a.org/{z}/{x}/{y}.pbf" } }), ["own"])
  assert.deepEqual(shown({ kind: "basemap", id: "esri" }), ["own"])
  assert.deepEqual(shown({ kind: "basemap", id: "bing" }), ["own"])
  assert.deepEqual(shown({ kind: "dated", id: "hls", dateMs: Date.UTC(2021, 2, 4) }), ["own"])
  assert.deepEqual(shown({ kind: "dated", id: "eox-s2", dateMs: Date.UTC(2021, 2, 4) }), ["own"])
  assert.deepEqual(raster({ id: "i", type: "iiif", url: "https://annotations.allmaps.org/maps/abc" }), ["own"])
  // Jonathan, 2026-12-06: a terrain WMS of raw heights neither, QGIS ingests WMS natively.
  assert.deepEqual(terrain({ id: "w", type: "wms-raw", url: "https://x.org/ImageServer/exportImage?bbox={bbox-epsg-3857}&format=tiff" }), ["own"])
  const rawWms = (customSources.SAMPLE_TERRAIN_SOURCES as SourceLike[]).filter((s) => s.type === "wms-raw")
  assert.ok(rawWms.length >= 20, `wms-raw entries in the Library (${rawWms.length})`)
  for (const s of rawWms) assert.deepEqual(terrain(s), ["own"], s.id)
  // Not a tile address a map client reads: both rows.
  const both = ["own", "service"]
  assert.deepEqual(raster({ id: "c", type: "cog", url: "https://a.org/ortho.tif" }), both)
  assert.deepEqual(terrain({ id: "c", type: "cog", url: "https://a.org/dem.tif" }), both)
  assert.deepEqual(terrain({ id: "c", type: "vrt", url: "vrt:///vsicurl/https://a.org/dem.vrt" }), both)
  assert.deepEqual(terrain({ id: "g", type: "vrt", url: "gem15://dtm" }), both)
  assert.deepEqual(terrain({ id: "d", type: "dem-diff", url: "diff://a/b" }), both)
  assert.deepEqual(terrain({ id: "l", type: "lerc", url: "https://x.org/ImageServer/tile/{z}/{y}/{x}" }), both)
  assert.deepEqual(raster({ id: "p", type: "tms", url: "pmtiles://https://a.org/x.pmtiles" }), both)
  assert.deepEqual(raster({ id: "e", type: "tms", url: "epsg3395://https://a.org/{z}/{x}/{y}.png" }), both)
  assert.deepEqual(raster({ id: "j", type: "tilejson", url: "https://a.org/tiles.json" }), both)
  assert.deepEqual(raster({ id: "l", type: "cog-local", url: "local://abc" }), both)
  assert.deepEqual(shown({ kind: "dated", id: "wayback", dateMs: Date.UTC(2021, 2, 4) }), both) // {release} is resolved by the service
  assert.deepEqual(shown({ kind: "dated", id: "ge-historical", dateMs: Date.UTC(2021, 2, 4) }), both)
  assert.deepEqual(shown({ kind: "dated", id: "stac-oam", dateMs: Date.UTC(2021, 2, 4) }), both)
  assert.equal(isPlainTileAddress(null), false)
  assert.equal(isPlainTileAddress("https://x.org/{z}/{x}/{y}.png"), true)
  assert.equal(isPlainTileAddress("https://x.org/{time}/{z}/{x}/{y}.png"), false)
})
