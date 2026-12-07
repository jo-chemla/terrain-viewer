// Run with: node scripts/test-lib.mjs lib/unknown-source-ids.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { findUnknownSourceIds, isKnownSourceId, isSelfDescribingSourceId, unknownSourceMessages } from "./unknown-source-ids"
import lib from "./custom-sources.json"

const find = (query: string, lists = {}) => findUnknownSourceIds(new URLSearchParams(query), lists)

test("built-ins, Library entries, dated sources and basemap keywords are known", () => {
  for (const id of ["mapterhorn", "aws", lib.SAMPLE_TERRAIN_SOURCES[0].id]) assert.ok(isKnownSourceId("terrain", id), id)
  for (const id of ["esri", "google", "historical", "osm", "none", "wayback", "ge-historical", "bing", lib.SAMPLE_BASEMAPS_SOURCES[0].id]) assert.ok(isKnownSourceId("raster", id), id)
  assert.ok(isKnownSourceId("vector", lib.SAMPLE_VECTOR_SOURCES[0].id))
  assert.ok(!isKnownSourceId("terrain", "esri-typo"))
  // A terrain id is not a basemap id.
  assert.ok(!isKnownSourceId("raster", "mapterhorn"))
})

test("an id that describes itself is never unknown", () => {
  for (const id of [
    "https://example.org/dem.tif", "https://tiles.example.org/{z}/{x}/{y}.png", "cog://https://example.org/a.tif", "pmtiles://https://example.org/a.pmtiles", "/vector/unesco.geojson",
    "custom-basemap-cat-cat-oam--abc123", "custom-basemap-allmaps-974a52da721c5461", "cat-stac-maxar", "cat-stac-whatever--scene-1", "__embed_terrain__", "__embed_basemap__",
  ]) {
    assert.ok(isSelfDescribingSourceId(id), id)
    for (const kind of ["terrain", "raster", "vector"] as const) assert.ok(isKnownSourceId(kind, id), `${kind} ${id}`)
  }
  assert.ok(!isSelfDescribingSourceId("openweathermap-radar"))
})

test("a link with only known ids: nothing to drop", () => {
  const r = find(`terrainSourceA=mapterhorn&terrainSourceB=${lib.SAMPLE_TERRAIN_SOURCES[0].id}&basemapSourceA=esri&basemapSource=none&overlayBasemapIds=${lib.SAMPLE_BASEMAPS_SOURCES[0].id}&vectorOverlayIds=${lib.SAMPLE_VECTOR_SOURCES[0].id}&lat=1&title=xyz`)
  assert.deepEqual(r, { unknown: [], overrides: {} })
})

test("unknown ids are found per parameter, in every view, and dropped", () => {
  const r = find(`terrainSourceA=gone-dem&terrainSourceC=mapterhorn&basemapSourceB=openweathermap-radar&basemapSource=esri&overlayBasemapIds=${lib.SAMPLE_BASEMAPS_SOURCES[0].id},aut-oo-dgm-hillshade&overlayBasemapIdsD=nope&vectorOverlayIdsB=no-such-vector,${lib.SAMPLE_VECTOR_SOURCES[0].id}`)
  assert.deepEqual(r.unknown.map((u) => `${u.param}=${u.id}:${u.kind}`), [
    "terrainSourceA=gone-dem:terrain", "basemapSourceB=openweathermap-radar:raster",
    "overlayBasemapIds=aut-oo-dgm-hillshade:raster", "overlayBasemapIdsD=nope:raster", "vectorOverlayIdsB=no-such-vector:vector",
  ])
  // null: the field's default, the parameter leaves the address; a list keeps its known ids.
  assert.deepEqual(r.overrides, {
    sourceA: null, basemapSourceB: null,
    overlayBasemapIds: [lib.SAMPLE_BASEMAPS_SOURCES[0].id], overlayBasemapIdsD: null, vectorOverlayIdsB: [lib.SAMPLE_VECTOR_SOURCES[0].id],
  })
})

test("the legacy spelling (sourceB) is read when the current one is absent", () => {
  const r = find("sourceB=gone-dem")
  assert.deepEqual(r.unknown, [{ param: "sourceB", stateKey: "sourceB", id: "gone-dem", kind: "terrain" }])
  assert.deepEqual(find("sourceB=gone-dem&terrainSourceB=aws").unknown, [])
})

test("this browser's own sources and a project's are known; an address in a list is kept", () => {
  const lists = { terrain: [{ id: "custom-terrain-17" }], raster: [{ id: "custom-basemap-42" }], vector: [{ id: "my-footprints" }] }
  const q = "terrainSourceA=custom-terrain-17&basemapSourceA=custom-basemap-42&overlayBasemapIds=https://example.org/a%252Cb.tif,custom-basemap-42&vectorOverlayIds=my-footprints"
  assert.deepEqual(find(q, lists).unknown, [])
  assert.deepEqual(find(q).unknown.map((u) => u.id), ["custom-terrain-17", "custom-basemap-42", "custom-basemap-42", "my-footprints"])
  // The address stays; only the unknown id leaves the list.
  assert.deepEqual(find(q).overrides.overlayBasemapIds, ["https://example.org/a,b.tif"])
})

test("one message per unknown id, naming every parameter that carries it", () => {
  const { unknown } = find("basemapSourceA=xyz&basemapSourceB=xyz&overlayBasemapIds=xyz,abc&terrainSourceA=xyz")
  assert.deepEqual(unknownSourceMessages(unknown), [
    { id: "xyz", key: "unknown-source-xyz", message: 'Unknown source "xyz" in the link (terrainSourceA, basemapSourceA, basemapSourceB, overlayBasemapIds): ignored', body: "The view uses its default instead." },
    { id: "abc", key: "unknown-source-abc", message: 'Unknown source "abc" in the link (overlayBasemapIds): ignored', body: "The view uses its default instead." },
  ])
  assert.deepEqual(unknownSourceMessages([]), [])
})

// ── the other parameters, bookmarks, ?project= and ?view= ───────────────────
import { stripUnknownIds, savedViewMessage, savedViewProblemOf } from "./unknown-source-ids"
import { ViewLoadError } from "./atproto-view"
import { ViewFileError } from "./cloud-storage/view-file"
import { stacCatalogId } from "./timeline-catalogs"
import projects from "./projects.json"

const names = (query: string, lists = {}) => find(query, lists).unknown.map((u) => `${u.param}=${u.id}:${u.kind}`)

test("?project=: a preset of projects.json never warns, anything else does", () => {
  for (const id of Object.keys(projects)) assert.deepEqual(find(`project=${id}`), { unknown: [], overrides: {} }, id)
  const r = find("project=nope&lat=1")
  assert.deepEqual(r.unknown, [{ param: "project", stateKey: "project", id: "nope", kind: "project" }])
  assert.deepEqual(r.overrides, { project: null })
  // An address is no project, and an empty value is no value.
  assert.deepEqual(names("project=https://example.org/p.json"), ["project=https://example.org/p.json:project"])
  assert.deepEqual(names("project="), [])
  assert.deepEqual(unknownSourceMessages(r.unknown), [{ id: "nope", key: "unknown-project-nope", message: 'Unknown project "nope" in the link: ignored', body: "The link opens without a preset." }])
})

test("historical and timeline parameters: providers, dated series, catalogs and catalog items are known", () => {
  const stac = stacCatalogId({ endpoint: "https://stac.example.org/v1", kind: "api", collection: "ortho" })
  assert.deepEqual(names(
    "historicalActiveSource=wayback&historicalActiveSourceA=ge-historical&historicalActiveSourceB=bing&historicalActiveSourceC=custom-basemap-eli-osm-x"
    + "&historicalActiveSourceD=custom-basemap-cat-cat-oam--abc&historicalActiveSourceE=cat-nat-pnoa&historicalActiveSourceF=eli:some-layer"
    + `&timelineSources=wayback,ge-historical,bing,planet,eox-s2,hls,none&timelineSourcesB=eli,cat-ign,cat-nat-pnoa&timelineCatalogs=cat-oam,cat-ign,eli,cat-nat-pnoa,${stac}`,
  ), [])
  const r = find("historicalActiveSourceA=waybak&historicalActiveSourceH=nope&timelineSources=wayback,landsat9&timelineSourcesC=nope&timelineCatalogs=cat-oam,cat-nope,cat-stac-!!!")
  assert.deepEqual(r.unknown.map((u) => `${u.param}=${u.id}:${u.kind}`), [
    "historicalActiveSourceA=waybak:historical", "historicalActiveSourceH=nope:historical",
    "timelineSources=landsat9:timeline", "timelineSourcesC=nope:timeline",
    // A catalog is a closed list: a cat- id that names none, and a STAC id that does not decode, are unknown.
    "timelineCatalogs=cat-nope:catalog", "timelineCatalogs=cat-stac-!!!:catalog",
  ])
  assert.deepEqual(r.overrides, { historicalActiveSourceA: null, historicalActiveSourceH: null, timelineSources: ["wayback"], timelineSourcesC: null, timelineCatalogs: ["cat-oam"] })
})

test("coverageOverlays: group keys, fixed leaves, Library entries, own sources and self-naming footprints", () => {
  const terrainLib = lib.SAMPLE_TERRAIN_SOURCES[0].id, basemapLib = lib.SAMPLE_BASEMAPS_SOURCES[0].id
  const lists = { terrain: [{ id: "custom-terrain-17" }], raster: [{ id: "custom-basemap-42" }] }
  const known = `mapterhorn,library,basemapLibrary,sources3d,opentopo,eli,qms,allmaps,yourTerrain,yourBasemaps,bing3d,google3d,esri3d,flai,gliht,otRaster,otPointCloud,tiled3d,tiled3d-i3s,tiled3d-small,tiled3d-large,3dtiled,3dtiledCities,3dtiled-3dtiles-small,3dtiled-copc-large,qmsAll,allmapsAll,allmapsRumsey,lib:${terrainLib},blib:${basemapLib},eli:osm-layer,terrain:custom-terrain-17,basemap:custom-basemap-42`
  assert.deepEqual(names(`coverageOverlays=${known}`, lists), [])
  const r = find(`coverageOverlays=mapterhorn,nope,lib:gone-dem,blib:${terrainLib},terrain:custom-terrain-17,library`)
  assert.deepEqual(r.unknown.map((u) => u.id), ["nope", "lib:gone-dem", `blib:${terrainLib}`, "terrain:custom-terrain-17"])
  assert.ok(r.unknown.every((u) => u.kind === "coverage" && u.param === "coverageOverlays"))
  assert.deepEqual(r.overrides, { coverageOverlays: ["mapterhorn", "library"] })
  assert.deepEqual(find("coverageOverlays=nope").overrides, { coverageOverlays: null })
  assert.equal(unknownSourceMessages(find("coverageOverlays=nope").unknown)[0].message, 'Unknown coverage overlay "nope" in the link (coverageOverlays): ignored')
})

test("buildingShadowSource, ndsmSubtrahend, matcapTextureId and addSources", () => {
  const terrainLib = lib.SAMPLE_TERRAIN_SOURCES[0].id, basemapLib = lib.SAMPLE_BASEMAPS_SOURCES[0].id
  assert.deepEqual(names(`buildingShadowSource=osm-buildings-openfreemap&ndsmSubtrahend=${terrainLib}&matcapTextureId=basic_1&addSources=${terrainLib},${basemapLib}`), [])
  assert.deepEqual(names("buildingShadowSource=overture-buildings&ndsmSubtrahend=https://example.org/dsm.tif&ndsmSubtrahend="), [])
  assert.deepEqual(names("buildingShadowSource=my-buildings&ndsmSubtrahend=custom-terrain-17", { vector: [{ id: "my-buildings" }], terrain: [{ id: "custom-terrain-17" }] }), [])
  const r = find(`buildingShadowSource=nope&ndsmSubtrahend=gone-dem&matcapTextureId=chrome-typo&addSources=${terrainLib},nope,${basemapLib}`)
  assert.deepEqual(r.unknown.map((u) => `${u.param}=${u.id}:${u.kind}`), ["buildingShadowSource=nope:vector", "ndsmSubtrahend=gone-dem:terrain", "matcapTextureId=chrome-typo:matcap", "addSources=nope:library"])
  assert.deepEqual(r.overrides, { buildingShadowSource: null, ndsmSubtrahend: null, matcapTextureId: null, addSources: [terrainLib, basemapLib] })
  // One toast per id and noun: "nope" as a source in two parameters is one line.
  assert.deepEqual(unknownSourceMessages(r.unknown).map((m) => m.message), [
    'Unknown source "nope" in the link (buildingShadowSource, addSources): ignored',
    'Unknown source "gone-dem" in the link (ndsmSubtrahend): ignored',
    'Unknown matcap texture "chrome-typo" in the link (matcapTextureId): ignored',
  ])
  // The same id under two nouns is two lines, with keys of their own.
  assert.deepEqual(unknownSourceMessages(find("terrainSourceA=nope&coverageOverlays=nope&timelineCatalogs=nope").unknown).map((m) => m.key), ["unknown-source-nope", "unknown-catalog-nope", "unknown-coverage-overlay-nope"])
})

test("a bookmark: the unknown ids leave its query, the rest stays as written, the message says bookmark", () => {
  const good = lib.SAMPLE_BASEMAPS_SOURCES[0].id
  const params = new URLSearchParams(`lat=45.8&zoom=12&terrainSourceA=xyz&sourceB=gone&basemapSourceA=esri&overlayBasemapIds=${good},nope,https://example.org/a%252Cb.tif&vectorOverlayIdsB=nope&coverageOverlays=library,nope&showSlope=true&project=nope`)
  const found = findUnknownSourceIds(params)
  stripUnknownIds(params, found)
  assert.deepEqual(Object.fromEntries(params), { lat: "45.8", zoom: "12", basemapSourceA: "esri", overlayBasemapIds: `${good},https://example.org/a%2Cb.tif`, coverageOverlays: "library", showSlope: "true" })
  assert.deepEqual(unknownSourceMessages(found.unknown, "bookmark").map((m) => m.message), [
    'Unknown project "nope" in the bookmark: ignored',
    'Unknown source "xyz" in the bookmark (terrainSourceA): ignored',
    'Unknown source "gone" in the bookmark (sourceB): ignored',
    'Unknown source "nope" in the bookmark (overlayBasemapIds, vectorOverlayIdsB): ignored',
    'Unknown coverage overlay "nope" in the bookmark (coverageOverlays): ignored',
  ])
  // Nothing unknown: the query is untouched.
  const clean = new URLSearchParams("terrainSourceA=mapterhorn&overlayBasemapIds=https://example.org/a%252Cb.tif")
  assert.equal(stripUnknownIds(clean, findUnknownSourceIds(clean)).toString(), new URLSearchParams("terrainSourceA=mapterhorn&overlayBasemapIds=https://example.org/a%252Cb.tif").toString())
})

test("?view=: each failure has its own words; a refusal or a missing key is not 'not found'", () => {
  const p = savedViewProblemOf
  assert.equal(p(new ViewLoadError("not-found", "This view no longer exists")), "not-found")
  assert.equal(p(new ViewLoadError("identity", "The account did:plc:nope does not exist (or was deleted).")), "not-found")
  assert.equal(p(new ViewLoadError("identity", "The identity directory did not answer for did:plc:x (plc.directory).")), "network")
  assert.equal(p(new ViewLoadError("pds-unreachable", "did not answer")), "network")
  assert.equal(p(new ViewLoadError("invalid-record", "not a Terrain Viewer view")), "unreadable")
  assert.equal(p(new ViewLoadError("newer-schema", "newer")), "newer")
  assert.equal(p(new ViewLoadError("bad-ref", "bad")), "malformed")
  assert.equal(p(new ViewFileError("not JSON")), "unreadable")
  assert.equal(p(new ViewFileError("gone", "not-found")), "not-found")
  assert.equal(p(new ViewFileError("did not answer", "network")), "network")
  assert.equal(p(new ViewFileError("refused", "refused")), "refused")
  assert.equal(p(new ViewFileError("no key", "unavailable")), "unavailable")
  assert.equal(p(new TypeError("x")), "unreadable")
  assert.equal(savedViewMessage("at/did:plc:nope/nope", "not-found"), 'Saved view "at/did:plc:nope/nope" in the link could not be found: ignored')
  assert.equal(savedViewMessage("garbage", "malformed"), 'Saved view "garbage" in the link is not a reference the app knows: ignored')
  assert.equal(savedViewMessage("at/a.example/1", "network"), 'Saved view "at/a.example/1" in the link could not be reached (its server did not answer): ignored')
  assert.equal(savedViewMessage("at/a.example/1", "unreadable"), 'Saved view "at/a.example/1" in the link could not be read: ignored')
  for (const kind of ["refused", "unavailable", "newer"] as const) assert.doesNotMatch(savedViewMessage("gdrive/abc", kind), /not be found|Unknown/)
})
