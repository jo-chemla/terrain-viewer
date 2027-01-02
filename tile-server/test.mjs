// The tile service without a network listener: tile blocks, the query
// vocabulary, which engine draws what, every source type through the app's
// readers (network), vector tiles and symbol anchors, the docs copy of the
// OpenAPI description. `pnpm test` (builds generated/ first).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { blockOf, viewOf, sources, viewQuery } from "./server.mjs"
import { DOCS_COPY, docsCopyText } from "./openapi.mjs"
import { viewToQuery, queryToView } from "./url.mjs"
import { plan, summarize, contourSource } from "./direct.mjs"
import { stacItem, PROCESSING_EXT, VERSION } from "./stac.mjs"

// A JSON Schema check, the subset the vendored STAC Processing extension
// schema (schemas/stac-processing-v1.2.0.json, draft-07) uses: offline.
function schemaErrors(schema, value, root = schema, at = "$") {
  if (schema === true || schema === undefined) return []
  if (schema === false) return [`${at}: not allowed`]
  const errs = []
  if (schema.$ref) {
    const target = schema.$ref.replace(/^#\//, "").split("/").reduce((o, k) => o[k], root)
    errs.push(...schemaErrors(target, value, root, at))
  }
  const kind = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : Number.isInteger(v) ? "integer" : typeof v)
  if (schema.type && !(kind(value) === schema.type || (schema.type === "number" && kind(value) === "integer"))) return [`${at}: ${kind(value)}, not ${schema.type}`]
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errs.push(`${at}: not ${JSON.stringify(schema.const)}`)
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${at}: not in enum`)
  if (schema.pattern && typeof value === "string" && !new RegExp(schema.pattern).test(value)) errs.push(`${at}: does not match ${schema.pattern}`)
  if (schema.format === "date-time" && typeof value === "string" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(value)) errs.push(`${at}: not a date-time`)
  if (schema.required && kind(value) === "object") for (const k of schema.required) if (!(k in value)) errs.push(`${at}: ${k} is required`)
  if (kind(value) === "object") {
    for (const [k, v] of Object.entries(value)) {
      let matched = false
      if (schema.properties && k in schema.properties) { matched = true; errs.push(...schemaErrors(schema.properties[k], v, root, `${at}.${k}`)) }
      for (const [re, sub] of Object.entries(schema.patternProperties ?? {})) if (new RegExp(re).test(k)) { matched = true; errs.push(...schemaErrors(sub, v, root, `${at}.${k}`)) }
      if (!matched && "additionalProperties" in schema) errs.push(...schemaErrors(schema.additionalProperties, v, root, `${at}.${k}`))
    }
  }
  if (schema.contains && kind(value) === "array" && !value.some((v) => !schemaErrors(schema.contains, v, root).length)) errs.push(`${at}: contains none`)
  if (schema.allOf) for (const sub of schema.allOf) errs.push(...schemaErrors(sub, value, root, at))
  if (schema.anyOf && !schema.anyOf.some((sub) => !schemaErrors(sub, value, root, at).length)) errs.push(`${at}: matches none of anyOf`)
  if (schema.not && !schemaErrors(schema.not, value, root, at).length) errs.push(`${at}: matches not`)
  return errs
}
const PROCESSING_SCHEMA = JSON.parse(readFileSync(new URL("./schemas/stac-processing-v1.2.0.json", import.meta.url), "utf8"))
/** A STAC 1.1.0 Item with the Processing extension: the core fields by
 *  hand, the extension by its schema. */
function assertStacItem(item) {
  assert.equal(item.type, "Feature"); assert.equal(item.stac_version, "1.1.0")
  assert.equal(typeof item.id, "string"); assert.ok(item.id.length)
  assert.ok(Array.isArray(item.bbox) && item.bbox.length === 4 && item.bbox.every(Number.isFinite) && item.bbox[0] < item.bbox[2] && item.bbox[1] < item.bbox[3])
  assert.equal(item.geometry.type, "Polygon"); assert.equal(item.geometry.coordinates[0].length, 5)
  assert.ok(!Number.isNaN(Date.parse(item.properties.datetime)))
  assert.ok(item.links.every((l) => typeof l.href === "string" && typeof l.rel === "string"))
  assert.ok(item.links.some((l) => l.rel === "derived_from"))
  assert.ok(Object.values(item.assets).every((a) => typeof a.href === "string"))
  assert.deepEqual(schemaErrors(PROCESSING_SCHEMA, item), [])
}

// Contours on the local relief model follow the metric model when the view uses it (radii in metres), the pyramid one otherwise.
{
  const tilesOf = async (params) => { const how = await plan({ modes: ["contours"] }, new URLSearchParams(params)); return (await contourSource(how.dem, how.state)).dem.tiles }
  assert.match(await tilesOf({ contourReferenceMode: "lrm", lrmMethod: "gaussian" }), /^lrm:\/\/.*\?g=8,18,35&w=0\.45,0\.35,0\.2$/)
  assert.match(await tilesOf({ contourReferenceMode: "lrm", lrmMethod: "gaussian", lrmScalesM: "20,60", lrmScaleWeights: "1,2" }), /\?g=20,60&w=1,2$/)
  assert.match(await tilesOf({ contourReferenceMode: "lrm", lrmRadius: "32" }), /^lrm:\/\/.*\?k=5$/)
  assert.doesNotMatch(await tilesOf({ lrmMethod: "gaussian" }), /^lrm:/)
}

// The statistics of a list of values (direct.mjs summarize).
{
  const v = Float32Array.from([1, 2, 3, 4, NaN, 5, 6, 7, 8, 9, NaN, 10])
  const s = summarize(v, { percentiles: [0, 50, 100, 25], bins: 3, above: [3, 10], below: [3, 0] })
  assert.equal(s.count, 12); assert.equal(s.valid, 10); assert.ok(Math.abs(s.validShare - 10 / 12) < 1e-12)
  assert.equal(s.min, 1); assert.equal(s.max, 10); assert.equal(s.mean, 5.5); assert.equal(s.sum, 55)
  assert.ok(Math.abs(s.stddev - Math.sqrt(8.25)) < 1e-9)
  assert.deepEqual(s.percentiles, { 0: 1, 50: 5.5, 100: 10, 25: 3.25 })
  assert.deepEqual(s.histogram, { min: 1, max: 10, bins: 3, counts: [3, 3, 4], under: 0, over: 0 })
  assert.deepEqual(s.above, [{ threshold: 3, count: 7, share: 0.7 }, { threshold: 10, count: 0, share: 0 }])
  assert.deepEqual(s.below, [{ threshold: 3, count: 2, share: 0.2 }, { threshold: 0, count: 0, share: 0 }])
  const clipped = summarize(v, { bins: 2, histogramMin: 3, histogramMax: 7 })
  assert.deepEqual(clipped.histogram, { min: 3, max: 7, bins: 2, counts: [2, 3], under: 2, over: 3 })
  const none = summarize(Float32Array.from([NaN, NaN]), { above: [1] })
  assert.equal(none.valid, 0); assert.equal(none.mean, null); assert.equal(none.histogram, null); assert.deepEqual(none.above, [{ threshold: 1, count: 0, share: null }])
}

// The validator rejects what the schema rejects.
{
  const item = (properties, ext = [PROCESSING_EXT]) => ({ type: "Feature", stac_extensions: ext, properties, assets: {} })
  assert.ok(schemaErrors(PROCESSING_SCHEMA, item({ datetime: "x" })).length, "no processing field")
  assert.ok(schemaErrors(PROCESSING_SCHEMA, item({ "processing:datetime": "2026-01-01T00:00:00+02:00" })).length, "not UTC")
  assert.ok(schemaErrors(PROCESSING_SCHEMA, item({ "processing:expression": { format: "x" } })).length, "expression without expression")
  assert.ok(schemaErrors(PROCESSING_SCHEMA, item({ "processing:lineage": "x" }, [])).length, "extension not declared")
  assert.ok(schemaErrors(PROCESSING_SCHEMA, item({ "processing:typo": "x", "processing:lineage": "x" })).length, "unknown processing: field")
}

// STAC Items of exports, offline: footprint, lineage, expression, keys left out.
{
  const now = new Date("2026-11-24T10:00:00Z")
  const tile = stacItem("http://h", "/terrain-tiles/13/4270/2911.tif", "?modes=slope&slopeMaxDegrees=45&mapboxKey=secret", { now, sources: () => [{ id: "mapterhorn", url: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp" }] })
  assertStacItem(tile)
  assert.ok(!JSON.stringify(tile).includes("secret"), "the caller's key is left out")
  assert.ok(Math.abs(tile.bbox[0] - (4270 / 8192 * 360 - 180)) < 1e-6 && Math.abs(tile.bbox[2] - (4271 / 8192 * 360 - 180)) < 1e-6)
  assert.equal(tile.properties["processing:datetime"], "2026-11-24T10:00:00Z")
  assert.deepEqual(tile.properties["processing:software"], { "terrain-viewer tile-server": VERSION })
  assert.equal(tile.properties["processing:level"], "L3")
  assert.deepEqual(tile.properties["processing:expression"], { format: "x-tv-process", expression: { process: "slope", processes: ["slope"], endpoint: "terrain-tiles", inputs: { terrainSource: "mapterhorn", slopeMaxDegrees: "45" } } })
  assert.match(tile.properties["processing:lineage"], /mode slope .*mapterhorn.*slopeMaxDegrees=45/)
  assert.ok(tile.links.some((l) => l.rel === "derived_from" && l.href === "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"))
  assert.equal(tile.assets.data.type, "image/tiff; application=geotiff")
  assert.deepEqual(tile.assets.data.roles, ["data"])
  const box = stacItem("http://h", "/render.tif", "?modes=svf&terrainSource=https://example.com/{z}/{x}/{y}.png&bbox=7.6,45.95,7.7,46&width=800&height=600", { now })
  assertStacItem(box); assert.deepEqual(box.bbox, [7.6, 45.95, 7.7, 46])
  assert.ok(box.links.some((l) => l.rel === "derived_from" && l.href === "https://example.com/{z}/{x}/{y}.png"))
  // A picture of a box shows more than the box when the shapes differ.
  const pic = stacItem("http://h", "/render.png", "?modes=hillshade,contours&bbox=7.6,45.95,7.7,46&width=1000&height=1000", { now })
  assertStacItem(pic); assert.ok(pic.bbox[1] < 45.95 && pic.bbox[3] > 46 && Math.abs(pic.bbox[0] - 7.6) < 1e-6)
  assert.deepEqual(pic.properties["processing:expression"].expression.processes, ["hillshade", "contours"])
  assert.deepEqual(pic.assets.data.roles, ["visual"])
  const centre = stacItem("http://h", "/render.jpg", "?lat=45.83&lng=6.86&zoom=11&width=1024&height=640", { now })
  assertStacItem(centre); assert.ok(centre.bbox[0] < 6.86 && centre.bbox[2] > 6.86)
  const imagery = stacItem("http://h", "/basemap-tiles/14/8492/5792.jpg", "?imagerySource=wayback&imageryDate=2020-01-01", { now })
  assertStacItem(imagery); assert.equal(imagery.properties["processing:level"], undefined)
  assert.equal(stacItem("http://h", "/terrain-tiles/2/2/1.pbf", ""), null, "a vector tile has none")
}

// /view reads a share link in every form: the params, `url` as the whole
// link, `url` as its query (with or without `?`), the link pasted unencoded.
{
  const want = { zoom: "12", lat: "45.5", terrainSourceA: "mapterhorn", showTerrainAnalysis: "true" }
  const qs = "zoom=12&lat=45.5&terrainSourceA=mapterhorn&showTerrainAnalysis=true"
  const link = "https://terrain-viewer.iconem.com/?" + qs + "#frag"
  const read = (search) => Object.fromEntries(viewQuery(search))
  for (const search of [
    "?" + qs,
    qs,
    "?url=" + encodeURIComponent(link),
    "?url=" + encodeURIComponent("?" + qs),
    "?url=" + encodeURIComponent(qs),
    "?url=" + encodeURIComponent("  " + link + "  "),
    "?" + link.replace("#frag", ""),
    "?" + encodeURIComponent(link.replace("#frag", "").split("&")[0]) + "&" + qs.split("&").slice(1).join("&"),
    "?url=" + encodeURIComponent("http://localhost:5173/terrain-viewer/?" + qs),
  ]) assert.deepEqual(read(search), want, search)
  // The link's own values win over parameters beside it; others are added.
  assert.deepEqual(read("?zoom=3&theme=dark&url=" + encodeURIComponent(link)), { ...want, theme: "dark" })
  // A link without a query: nothing switched on, and `url` is not taken as a source.
  assert.deepEqual(read("?url=" + encodeURIComponent("https://terrain-viewer.iconem.com/")), {})
}

// The API reference lists the processes first, then the tiles; no titiler group.
{
  const { openapi } = await import("./openapi.mjs")
  const doc = openapi()
  assert.deepEqual(doc.tags.map((t) => t.name), ["Visualization modes (OGC API – Processes)", "Terrain tiles", "Quantized mesh", "Basemap tiles", "Raster tiles", "Catalogs", "Viewport", "Values", "Service"])
  const used = new Set(Object.values(doc.paths).flatMap((p) => Object.values(p).flatMap((op) => op.tags)))
  assert.deepEqual([...used].sort(), doc.tags.map((t) => t.name).sort(), "every tag used, every used tag listed")
  assert.ok(!Object.keys(doc.paths).some((p) => p.startsWith("/tiles/")), "no /tiles path documented")
  // /basemaps opens the Basemap tiles group; {source} takes any string and offers the ids.
  const { sourceIds } = await import("./openapi.mjs")
  const full = openapi(undefined, await sourceIds())
  const ops = Object.entries(full.paths).flatMap(([p, o]) => Object.values(o).map((op) => [p, op]))
  assert.equal(ops.find(([, op]) => op.tags.includes("Basemap tiles"))[0], "/basemaps")
  for (const [path, first, also] of [["/terrain-tiles/{source}/{z}/{x}/{y}.{format}", "mapterhorn", "custom"], ["/basemap-tiles/{source}/{z}/{x}/{y}.{format}", "wayback", "google"], ["/raster-tiles/{source}/{z}/{x}/{y}.{format}", "custom-basemap-ign-ortho", "custom"]]) {
    const p = full.paths[path].get.parameters.find((x) => x.name === "source")
    assert.equal(p.schema.type, "string"); assert.equal(p.schema.enum, undefined, "any id is accepted")
    assert.equal(p.schema.examples[0], first)
    assert.ok(p.schema.examples.includes(also) && p.schema.examples.length > 5, path + " offers the ids")
  }
  // martini and ellipsoidal heights by default; the source-in-path forms documented.
  assert.equal(doc.paths["/quantized-mesh/{source}/layer.json"].get.parameters.find((x) => x.name === "mesher").schema.default, "martini")
  assert.equal(doc.paths["/quantized-mesh/{source}/layer.json"].get.parameters.find((x) => x.name === "heights").schema.default, "ellipsoidal")
  for (const path of ["/terrain-tiles/{source}/{z}/{x}/{y}.{format}", "/basemap-tiles/{source}/{z}/{x}/{y}.{format}", "/basemaps", "/imagery-dates/{source}", "/colorramps/{id}.{format}", "/raster-sources", "/raster-tiles/{source}/{z}/{x}/{y}.{format}"]) assert.ok(doc.paths[path], path)
  assert.ok(doc.paths["/view"].get.parameters.some((x) => x.name === "url"), "/view takes a whole link")
}

// The geoid (EGM96): N in Paris and the Alps, the extremes, and a tile's grid
// shifted by it, interpolated within a centimetre of a lookup per point.
{
  const { undulation, addUndulation } = await import("./geoid.mjs")
  assert.ok(Math.abs((await undulation(48.8566, 2.3522)) - 44.56) < 0.05, "Paris: N about +44.6 m")
  assert.ok(Math.abs((await undulation(45.83, 6.86)) - 51.52) < 0.05, "Mont Blanc: N about +51.5 m")
  assert.ok((await undulation(5, 78)) < -95, "south of India: the geoid's low, below -95 m")
  const { tileBounds } = await import("./quantized-mesh.mjs")
  const b = tileBounds(9, 533, 386)
  const g = new Float32Array(257 * 257).fill(1000); g[5] = NaN
  await addUndulation(g, 257, b, 1)
  assert.ok(Number.isNaN(g[5]), "a hole stays a hole")
  let worst = 0
  for (const [r, c] of [[0, 0], [128, 128], [256, 256], [37, 201], [255, 3]]) {
    const n = await undulation(b.north - (r / 256) * (b.north - b.south), b.west + (c / 256) * (b.east - b.west))
    worst = Math.max(worst, Math.abs(g[r * 257 + c] - 1000 - n))
  }
  assert.ok(worst < 0.01, `interpolated N within 1 cm of a lookup (worst ${worst.toFixed(4)} m)`)
  await addUndulation(g, 257, b, -1)
  assert.ok(Math.abs(g[128 * 257 + 128] - 1000) < 1e-3, "and back")
}

// The tile service: a 256 px tile is drawn one MapLibre zoom lower, in a block of 8 x 8.
{
  const b = blockOf(12, 2125, 1464, 256)
  assert.deepEqual([b.per, b.side, b.zoom, b.col, b.row], [8, 2048, 11, 5, 0])
  assert.ok(Math.abs(b.lng - (2124 / 4096 * 360 - 180)) < 1e-9 && b.lat > 45 && b.lat < 47)
  assert.deepEqual([blockOf(1, 1, 0, 512).per, blockOf(1, 1, 0, 512).side, blockOf(1, 1, 0, 512).lng], [2, 1024, 0])
  assert.deepEqual(viewOf("?modes=slope,svf&terrainSource=x&slopeOpacity=0.5").view.modes, ["slope", "svf"])
  // titiler's names, and a view through the query and back.
  assert.deepEqual(viewOf("?url=x&algorithm=slope").view, { terrainSource: "x", modes: ["slope"] })
  const v = { lat: 45.8, lng: 6.9, zoom: 11, viewMode: "3d", modes: [], terrainSource: "a", params: { slopeOpacity: "0.5" } }
  const back = queryToView(viewToQuery(v))
  assert.deepEqual({ ...back.view, params: Object.fromEntries(back.rest) }, v)
  // Which engine draws what.
  assert.equal((await plan({ modes: ["hillshade", "slope", "contours"] }, new URLSearchParams("slopeOpacity=0.5"))).engine, "direct")
  for (const m of ["lrm", "svf", "phong", "matcap", "shapeIndex", "contours"]) assert.equal((await plan({ modes: [m] }, new URLSearchParams())).engine, "direct", m)
  assert.deepEqual((await plan({ modes: ["aspect"] }, new URLSearchParams())).layers, ["aspect"])
  // The overlays, in the map's order, and the dark theme.
  assert.deepEqual((await plan({ modes: ["contours", "planeSlicer", "moundDetector", "graticules", "isoline", "hillshade"] }, new URLSearchParams("contourReferenceMode=lrm&theme=dark"))).layers, ["hillshade", "isoline", "graticules", "tells", "planeSlicer", "contours"])
  assert.equal((await plan({ modes: ["isoline"] }, new URLSearchParams())).state.showContours, false, "the iso-line alone does not bring the contours")
  // A default written as a constant's name resolves from the bundle.
  {
    const { state } = await plan({ modes: ["moundDetector"] }, new URLSearchParams())
    for (const k of ["tellsScaleMultiplier", "matcapTextureId", "shapeIndexCustomStops"]) assert.ok(state[k] !== undefined && typeof state[k] !== "string" || k === "matcapTextureId" && state[k], k)
  }
  // Every source type the app reads is read here, with the app's readers.
  for (const [id, scheme] of [
    ["esri", /^lerc:\/\//],
    ["custom-np-bhotekoshi-dsm-rasuwagadhi", /^cog:\/\/https:/],
    ["custom-uk-wg-lidar-dtm1", /^https:\/\/titiler\.xyz\/cog\/tiles\//],
    ["custom-ht-cnigs-dtm15", /^vrt:\/\//],
    ["custom-us-hi-dtm1-lerc", /^lerc:\/\//],
    ["custom-ign-lidarhd-dtm-wms-raw", /^float32dem-bbox:\/\//],
    ["custom-nl-ahn-nhm", /^demdiff:\/\//],
    ["custom-ch-swisstopo-terrain3d-qm", /^quantized-mesh:\/\//],
    ["custom-global-smartmaps-gel", /^pmtiles:\/\//],
  ]) {
    // The one Web Mercator COG read directly sits on an outside host
    // (Heritage Watch's NextGIS): when that host does not answer, the case is
    // skipped and said, not failed; it is not this code's fault.
    if (id === "custom-np-bhotekoshi-dsm-rasuwagadhi") {
      const up = await fetch("https://nextgis-web.prod.heritagewatch.ai/api/resource/2570/cog", { headers: { Range: "bytes=0-1023" }, signal: AbortSignal.timeout(10000) }).then((r) => r.ok, () => false)
      if (!up) { console.log(`# skipped ${id}: its host does not answer`); continue }
    }
    const how = await plan({ terrainSource: id, modes: ["hillshade"] }, new URLSearchParams())
    assert.equal(how.engine, "direct", `${id}: ${how.why}`)
    assert.match(how.dem.tiles, scheme, id)
  }
  assert.equal((await plan({ terrainSource: "custom-ign-lidarhd-dtm-wms-raw" }, new URLSearchParams())).dem.encoding, "terrarium")
  assert.equal((await plan({ terrainSource: '{"url":"https://example.com/dem.vrt"}' }, new URLSearchParams())).engine, "browser", "a VRT that does not answer")
  assert.match((await plan({ terrainSource: "mapbox" }, new URLSearchParams())).why, /API key/)
  // With the caller's key: Mapbox and MapTiler in the address, Cesium ion's token in `t`.
  {
    const mb = await plan({ terrainSource: "mapbox" }, new URLSearchParams(), { mapboxKey: "pk.test" })
    assert.equal(mb.engine, "direct"); assert.ok(mb.dem.tiles.includes("pk.test"), mb.dem.tiles)
    const ion = await plan({ terrainSource: "cesium" }, new URLSearchParams(), { cesiumIonKey: "tok" })
    assert.equal(ion.engine, "direct"); assert.match(ion.dem.tiles, /^quantized-mesh:\/\/ion\/1\/.*[?&]t=tok/)
  }
  // Vector tiles written and read back; MapLibre's line anchors.
  {
    const { writeTile, readLayers, overzoom } = await import("./mvt.mjs")
    const layers = [{ name: "a", extent: 4096, features: [{ type: 2, properties: { ele: 100, kind: "x", on: true }, geometry: [[[0, 0], [4096, 4096]]] }, { type: 1, properties: { v: -1.5 }, geometry: [[[10, 20]]] }] }]
    const back = readLayers(writeTile(layers))
    assert.deepEqual(back[0].features.map((f) => [f.type, { ...f.properties }, f.geometry]), layers[0].features.map((f) => [f.type, f.properties, f.geometry]))
    assert.deepEqual(overzoom(back, 1, 1, 1)[0].features[0].geometry, [[[-4096, -4096], [4096, 4096]]])
    const { symbolAnchors } = await import("./symbols.mjs")
    // A line from the tile's edge: anchors every 28 px from 14 px in (16 units a px).
    assert.deepEqual(symbolAnchors([[[0, 100], [8192, 100]]], { spacingPx: 28, shapedLength: 18 }).slice(0, 3).map((a) => a.x), [224, 672, 1120])
  }
  // The dated imagery: one schema (lib/dated-imagery.ts), url.mjs's list a part of it.
  {
    const { DATED_IMAGERY_SOURCES, findDatedImagery } = await import("./generated/app-lib.mjs")
    const { IMAGERY_SOURCES } = await import("./url.mjs")
    assert.deepEqual(DATED_IMAGERY_SOURCES.map((s) => s.id), ["wayback", "hls", "ge-historical", "planet", "eox-s2", "bing"])
    for (const id of IMAGERY_SOURCES) assert.ok(findDatedImagery(id), `${id} is a dated source`)
    const eox = findDatedImagery("eox-s2"), d2020 = Date.UTC(2020, 0, 4)
    assert.match(eox.tiles({ dateMs: d2020 }).tiles[0], /s2cloudless-2020_3857/)
    assert.equal(eox.tiles({ dateMs: 0 }), null, "no date, no tiles")
    assert.ok((await eox.listDates({ lat: 0, lng: 0, zoom: 10 }, Date.UTC(2019, 0, 1), Date.UTC(2021, 11, 31), {})).length === 3)
    assert.equal(findDatedImagery("planet").tiles({ dateMs: d2020 }, { keys: {} }), null, "Planet needs its key")
    assert.equal(findDatedImagery("wayback").tiles({ dateMs: d2020 }), null, "a Wayback date names no tiles until resolved to a release")
    assert.equal(findDatedImagery("hls").realDates, false)
    assert.match(findDatedImagery("bing").tiles({ dateMs: 0 }).buildTileUrl(1, 0, 0), /tiles\/a0\.jpeg/)
    // The national and regional series, dated sources of the same schema
    // (lib/national-dated.ts): PNOA's years in Spain, PDOK's in the Netherlands.
    const { NATIONAL_DATED_SOURCES, ALL_DATED_IMAGERY_SOURCES, NATIONAL_SOURCES } = await import("./generated/app-lib.mjs")
    assert.equal(NATIONAL_DATED_SOURCES.length, NATIONAL_SOURCES.length)
    const { STAC_DATED_SOURCES } = await import("./generated/app-lib.mjs")
    assert.equal(ALL_DATED_IMAGERY_SOURCES.length, DATED_IMAGERY_SOURCES.length + NATIONAL_SOURCES.length + STAC_DATED_SOURCES.length)
    // STAC catalogs (lib/stac-dated.ts): one adapter, OpenAerialMap and Maxar among its presets.
    assert.equal(findDatedImagery("stac-oam").section, "catalog")
    assert.equal(findDatedImagery("stac-maxar").granularity, "capture")
    assert.equal(findDatedImagery("stac-oam").tiles({ dateMs: Date.UTC(2023, 1, 9) }), null, "no listing yet, no tiles")
    assert.equal(new Set(ALL_DATED_IMAGERY_SOURCES.map((s) => s.id)).size, ALL_DATED_IMAGERY_SOURCES.length, "ids are distinct")
    const madrid = { lat: 40.4168, lng: -3.7038, zoom: 14 }
    const pnoa = NATIONAL_DATED_SOURCES.find((s) => /PNOA/.test(s.name))
    const pnoaDates = await pnoa.listDates(madrid, 0, Date.now(), {})
    assert.ok(pnoaDates.length > 3, `PNOA lists years in Madrid (${pnoaDates.length})`)
    assert.match(pnoa.tiles(pnoaDates[0]).tiles[0], /\{bbox-epsg-3857\}/, "a WMS layer as a raster source")
    assert.deepEqual(await pnoa.listDates({ lat: 52.37, lng: 4.9, zoom: 14 }, 0, Date.now(), {}), [], "no PNOA in Amsterdam")
    const pdok = findDatedImagery("cat-nat-pdok") ?? NATIONAL_DATED_SOURCES.find((s) => /PDOK/.test(s.name))
    assert.ok((await pdok.listDates({ lat: 52.37, lng: 4.9, zoom: 14 }, 0, Date.now(), {})).length > 3, "PDOK years in Amsterdam")
    const gtl = findDatedImagery("cat-nat-gtimelapse")
    assert.equal(gtl.fixedDates({}).length, 39)
    assert.match(gtl.tiles({ dateMs: Date.UTC(2000, 0, 1) }).tiles[0], /year=2000/)
  }
  // One list of entries: the Worldwide Defaults first (built-ins, then GEM-15
  // from the library), keyed ones read with the caller's key, then the library.
  {
    const list = sources()
    assert.deepEqual(list.filter((s) => s.section === "defaults").map((s) => s.id), ["mapterhorn", "esri", "mapbox", "maptiler", "aws", "cesium", "custom-global-gem15-dtm"])
    assert.equal(list[0].url, "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp")
    assert.equal(list.find((s) => s.id === "mapbox").key, "mapboxKey")
    assert.equal(list.find((s) => s.id === "mapbox").url, undefined, "a keyed template is not listed as a plain pyramid")
    const gem = await plan({ terrainSource: "custom-global-gem15-dtm", modes: ["hillshade"] }, new URLSearchParams())
    assert.equal(gem.engine, "direct", gem.why); assert.match(gem.dem.tiles, /^vrt:\/\//)
    const mt = await plan({ terrainSource: "maptiler" }, new URLSearchParams(), { maptilerKey: "mtk" })
    assert.ok(mt.dem.tiles.includes("key=mtk") && mt.dem.tileSize === 512, JSON.stringify(mt.dem))
    assert.equal((await plan({ terrainSource: "mapterhorn" }, new URLSearchParams())).dem.tileSize, 512)
  }
  assert.match((await plan({ terrainSource: "nope" }, new URLSearchParams())).why, /unknown terrain source/)
  assert.match((await plan({ modes: ["hillshade"], viewMode: "3d" }, new URLSearchParams())).why, /3D/)
  assert.match((await plan({ modes: ["basemap"] }, new URLSearchParams())).why, /imagery/)
  assert.equal((await plan({ terrainSource: '{"url":"https://x/{z}/{x}/{y}.png","type":"terrainrgb"}' }, new URLSearchParams())).dem.encoding, "mapbox")
  assert.equal(readFileSync(DOCS_COPY, "utf8").replaceAll(String.fromCharCode(13), ""), await docsCopyText(), "docs/public/tile-service-openapi.json is stale: run `node openapi.mjs` in tile-server/")
}

// Building shadows are drawn here now; the QGIS project of a share link.
{
  assert.equal((await plan({ modes: ["buildingShadows"] }, new URLSearchParams())).engine, "direct")
  const { activeLayers } = await import("./direct.mjs")
  const { readView, qgisProjectXml } = await import("./qgis-project.mjs")
  const { view, rest } = viewOf("?terrainSourceA=custom-nl-ahn-dtm&showTerrainAnalysis=true&slopeOpacity=0.4&terrainAnalysisOpacity=0.5&showContoursAndGraticules=true&showTellsDetector=true&showRasterBasemap=true&basemapSourceA=google&lat=52.2&lng=5.85&zoom=14")
  const read = await readView(view, rest, activeLayers)
  assert.deepEqual([...read.active].sort(), ["contours", "hillshade", "moundDetector", "slope"])
  assert.ok(read.showBasemap && !read.generic && read.basemap.get("basemapSourceA") === "google")
  assert.equal(read.keep.toString(), "terrainSource=custom-nl-ahn-dtm", "the opacities are not shared parameters")
  assert.deepEqual(read.opacity.slope, { keys: ["slopeOpacity", "terrainAnalysisOpacity"], value: 0.2 }, "a mode's opacity times its group's")
  const xml = qgisProjectXml("http://t", read)
  const checked = [...xml.matchAll(/<layer-tree-layer id="[^"]+" name="([^"]+)"[^>]*checked="Qt::Checked"/g)].map((m) => m[1])
  assert.deepEqual(checked, ["Contours", "Mound candidates", "Hillshade", "Slope", "Basemap and overlays (as in the view)"])
  assert.ok(xml.indexOf('name="Contours"') < xml.indexOf('name="Hillshade"') && xml.indexOf('name="Hillshade"') < xml.indexOf('name="Elevation Hypso"'), "the map's order")
  assert.ok(!/showSlope|showTerrainAnalysis/.test(xml), "a layer asks for its own mode only")
  // The slope layer: opaque tiles (both opacities 1 in its address), 0.2 on
  // the QGIS layer, where it can be changed.
  const slopeLayer = xml.slice(xml.indexOf("modes%3Dslope"), xml.indexOf("modes%3Dslope") + 3000)
  assert.ok(/slopeOpacity%3D1/.test(slopeLayer) && /terrainAnalysisOpacity%3D1/.test(slopeLayer), "opaque tiles")
  assert.match(xml, /<rasterrenderer type="multibandcolor" opacity="0.2"/)
  const generic = qgisProjectXml("http://t", await readView({}, new URLSearchParams(), activeLayers))
  assert.deepEqual([...generic.matchAll(/<layer-tree-layer id="[^"]+" name="([^"]+)"[^>]*checked="Qt::Checked"/g)].map((m) => m[1]), ["Google Hybrid"])
}

// The values before the colour ramp: Float32 GeoTIFF tiles in EPSG:3857,
// natural units, the elevation the source's own; a PNG packing; GDAL's
// description; the QGIS project's values group.
{
  const { valueTile, valuesOf, encodeValues } = await import("./direct.mjs")
  const { loadTile } = await import("./dem.mjs")
  const { fromArrayBuffer } = await import("geotiff")
  const { gdalWmsXml, qgisProjectXml, readView } = await import("./qgis-project.mjs")
  // Around the Matterhorn: a source tile of Mapterhorn (512 px) at zoom 12.
  const z = 12, tx = 2135, ty = 1455
  const how = await plan({ modes: ["colorRelief"] }, new URLSearchParams())
  const rect = { world: 512 * 2 ** z, x0: tx * 512, y0: ty * 512, width: 512, height: 512 }
  const tif = await fromArrayBuffer((await valueTile(how, "elevation", { ...rect, format: "tif" })).buffer.slice(0))
  const img = await tif.getImage()
  assert.equal(img.getGeoKeys().ProjectedCSTypeGeoKey, 3857)
  assert.deepEqual([img.getWidth(), img.getHeight(), img.getSampleFormat(), img.getBitsPerSample()], [512, 512, 3, 32])
  const W = 20037508.342789244, px = (2 * W) / (512 * 2 ** z)
  assert.ok(Math.abs(img.getOrigin()[0] - (-W + tx * 512 * px)) < 1e-3 && Math.abs(img.getOrigin()[1] - (W - ty * 512 * px)) < 1e-3, "the tile's corner")
  assert.ok(Math.abs(img.getResolution()[0] - px) < 1e-6, "the tile's pixel")
  const [elev] = await img.readRasters()
  // On the source's own grid the values are the source's elevations.
  const src = await loadTile(how.dem, z, tx, ty)
  let worst = 0
  for (let i = 0; i < elev.length; i++) worst = Math.max(worst, Math.abs(elev[i] - src.data[i]))
  assert.ok(worst < 1, `elevation within 1 m of the source's (worst ${worst})`)
  assert.ok(elev.reduce((a, b) => Math.max(a, b), -Infinity) > 4000, "the Matterhorn's summit in it")
  // Slope in degrees, svf a share, openness about 90 on flat ground.
  const slope = await valuesOf(await plan({ modes: ["slope"] }, new URLSearchParams()), "slope", rect)
  assert.ok(slope.every((v) => v >= 0 && v <= 90) && slope.reduce((a, b) => Math.max(a, b), 0) > 45, "slope in 0..90 degrees")
  const svf = await valuesOf(await plan({ modes: ["svf"] }, new URLSearchParams()), "svf", { ...rect, width: 64, height: 64 })
  assert.ok(svf.every((v) => v >= 0 && v <= 1), "svf in 0..1")
  await assert.rejects(valuesOf(how, "matcap", rect), /No values for matcap/)
  // Deflate with the floating-point predictor by default, lossless: the
  // same floats as the uncompressed file, in fewer bytes.
  const zipped = await encodeValues(slope, { ...rect, format: "tif" }), flat = await encodeValues(slope, { ...rect, format: "tif", compress: false })
  assert.ok(zipped.length < flat.length * 0.8, `compressed (${zipped.length} of ${flat.length} bytes)`)
  const zimg = await (await fromArrayBuffer(zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.length))).getImage()
  assert.deepEqual(["Compression", "Predictor"].map((k) => zimg.getFileDirectory().getValue(k)), [8, 3])
  const [back] = await zimg.readRasters()
  assert.ok(back.every((v, i) => v === slope[i]), "compression is lossless")
  // Curvature read unencoded: not rounded to the Terrarium wire's step
  // (1/256 of 1e-5 1/m) nor clamped at its ±0.33 1/m.
  const curv = await valuesOf(await plan({ modes: ["curvature"] }, new URLSearchParams()), "curvature", { ...rect, width: 64, height: 64 })
  const offStep = curv.filter((v) => Number.isFinite(v) && Math.abs(v * 1e5 * 256 - Math.round(v * 1e5 * 256)) > 0.01).length
  assert.ok(offStep > curv.length / 2, `curvature not quantized (${offStep} of ${curv.length} off the wire's step)`)
  // A PNG packing reads back as the values.
  const sharp = (await import("sharp")).default
  const packed = await encodeValues(slope, { ...rect, format: "terrarium" })
  const { data } = await sharp(packed).raw().toBuffer({ resolveWithObject: true })
  assert.ok(Math.abs(data[0] * 256 + data[1] + data[2] / 256 - 32768 - slope[0]) < 0.01, "terrarium packing")
  const rgb = await sharp(await encodeValues(slope, { ...rect, format: "terrainrgb" })).raw().toBuffer()
  assert.ok(Math.abs(-10000 + (rgb[0] * 65536 + rgb[1] * 256 + rgb[2]) * 0.1 - slope[0]) < 0.06, "terrain-rgb packing")
  // GDAL's description and the project's values group.
  const xml = gdalWmsXml("http://t", "slope", "terrainSource=x&a=1", 17)
  assert.match(xml, /<ServerUrl>http:\/\/t\/terrain-tiles\/\$\{z\}\/\$\{x\}\/\$\{y\}\.tif\?modes=slope&amp;terrainSource=x&amp;a=1<\/ServerUrl>/)
  assert.match(xml, /<TileLevel>17<\/TileLevel>.*<DataType>Float32<\/DataType>/)
  const project = qgisProjectXml("http://t", { ...(await readView({}, new URLSearchParams(), null)), valueLevel: 16 })
  assert.match(project, /<layer-tree-group name="Values \(Float32, for analysis\)" checked="Qt::Unchecked" expanded="0">/)
  assert.equal([...project.matchAll(/<provider>gdal<\/provider>/g)].length, 16, "the values of every mode but the nDSM (no subtrahend), the River REM among them")
}

// Quantized mesh, offline: a synthetic DEM (an analytic surface) served as
// Terrarium tiles by a stubbed fetch, read as any tile address, meshed and
// encoded; decoded twice (quantized-mesh.mjs and HERE's
// @here/quantized-mesh-decoder, written from the spec by others) and
// checked against the surface, the spec's invariants and each other.
{
  const sharp = (await import("sharp")).default
  const here = (await import("@here/quantized-mesh-decoder")).default.default
  const { encodeTile, decodeTile, tileBounds, levelGeometricError, layerJson, availableRanges, requestedExtensions } = await import("./quantized-mesh.mjs")
  const { quantizedMeshTile, meshLevel } = await import("./direct.mjs")
  const RAD = Math.PI / 180
  const surface = (lon, lat) => 1000 + 300 * Math.sin(lon * 2000 * RAD) * Math.cos(lat * 1500 * RAD)
  const realFetch = globalThis.fetch
  let stubbed = 0
  globalThis.fetch = async (url, init) => {
    const m = String(url).match(/^https:\/\/qm-stub\.test\/(\d+)\/(\d+)\/(\d+)\.png$/)
    if (!m) return realFetch(url, init)
    stubbed++
    const [z, x, y] = m.slice(1).map(Number), W = 256 * 2 ** z
    const rgba = Buffer.alloc(256 * 256 * 4)
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const lon = ((x * 256 + i + 0.5) / W) * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * 256 + j + 0.5)) / W))) / RAD
      const t = surface(lon, lat) + 32768, whole = Math.floor(t), o = (j * 256 + i) * 4
      rgba[o] = whole >> 8; rgba[o + 1] = whole & 255; rgba[o + 2] = Math.floor((t - whole) * 256); rgba[o + 3] = 255
    }
    return new Response(await sharp(rgba, { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer(), { headers: { "content-type": "image/png" } })
  }
  try {
    const how = await plan({ terrainSource: "https://qm-stub.test/{z}/{x}/{y}.png" }, new URLSearchParams(), {})
    assert.equal(how.engine, "direct", how.why)
    assert.equal(meshLevel(how.dem), 13, "a tile address keeps z14: geographic level 13")
    const [z, x, y] = [10, 1066, 773]
    const b = tileBounds(z, x, y)
    assert.deepEqual(tileBounds(0, 1, 0), { west: 0, south: -90, east: 180, north: 90 })
    assert.ok(b.west < 7.5 && b.east > 7.5 && b.south < 46 && b.north > 46)
    const maxError = levelGeometricError(z) * 0.25
    assert.ok(Math.abs(levelGeometricError(0) - 77067.34) < 0.01, "Cesium's level-0 error for 65 samples, 2 root tiles")
    for (const mesher of ["martini", "delatin"]) {
      const bytes = await quantizedMeshTile(how, { z, x, y, normals: true, mesher, errorScale: 0.25, heights: "orthometric" })
      const d = decodeTile(bytes)
      const r = here(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
      const n = d.vertexCount
      // The two decoders agree on every field.
      assert.equal(r.vertexData.length, 3 * n)
      assert.deepEqual([...r.vertexData.subarray(0, n)], [...d.u]); assert.deepEqual([...r.vertexData.subarray(n, 2 * n)], [...d.v]); assert.deepEqual([...r.vertexData.subarray(2 * n)], [...d.height])
      assert.deepEqual([...r.triangleIndices], [...d.indices])
      assert.deepEqual([...r.westIndices], [...d.edges.west]); assert.deepEqual([...r.southIndices], [...d.edges.south])
      assert.deepEqual([...r.eastIndices], [...d.edges.east]); assert.deepEqual([...r.northIndices], [...d.edges.north])
      assert.deepEqual([...r.extensions.vertexNormals], [...d.extensions.vertexNormals])
      assert.equal(r.header.minHeight, d.header.minHeight); assert.equal(r.header.boundingSphereRadius, d.header.boundingSphere.radius)
      assert.equal(r.header.horizonOcclusionPointZ, d.header.horizonOcclusionPoint[2])
      // The spec's invariants: indices in range and first named in order
      // (high-water mark), counter-clockwise triangles, the edge lists the
      // vertices on each edge, the heights within the header's range.
      assert.ok(d.triangleCount > 100 && d.indices.every((i) => i < n))
      let hw = 0
      for (const i of d.indices) { assert.ok(i <= hw); if (i === hw) hw++ }
      assert.equal(hw, n, "every vertex used")
      for (let t = 0; t < d.indices.length; t += 3) {
        const [a, bb, c] = [d.indices[t], d.indices[t + 1], d.indices[t + 2]]
        assert.ok((d.u[bb] - d.u[a]) * (d.v[c] - d.v[a]) - (d.v[bb] - d.v[a]) * (d.u[c] - d.u[a]) > 0, "counter-clockwise")
      }
      const on = (test) => [...d.u.keys()].filter(test).sort((p, q2) => p - q2)
      assert.deepEqual([...d.edges.west].sort((p, q2) => p - q2), on((k) => d.u[k] === 0))
      assert.deepEqual([...d.edges.south].sort((p, q2) => p - q2), on((k) => d.v[k] === 0))
      assert.deepEqual([...d.edges.east].sort((p, q2) => p - q2), on((k) => d.u[k] === 32767))
      assert.deepEqual([...d.edges.north].sort((p, q2) => p - q2), on((k) => d.v[k] === 32767))
      assert.ok(on((k) => d.u[k] === 0 && d.v[k] === 0).length === 1 && d.edges.west.length >= 2, "the corners are vertices")
      const { minHeight: lo, maxHeight: hi } = d.header
      assert.ok(lo > 690 && lo < 710 && hi > 1290 && hi < 1310, `heights ${lo}..${hi}`)
      const hOf = (k) => lo + (d.height[k] / 32767) * (hi - lo)
      const lonOf = (k) => b.west + (d.u[k] / 32767) * (b.east - b.west), latOf = (k) => b.south + (d.v[k] / 32767) * (b.north - b.south)
      // Each vertex on the surface (resampling and quantization only).
      for (let k = 0; k < n; k++) assert.ok(Math.abs(hOf(k) - surface(lonOf(k), latOf(k))) < 0.5, `vertex ${k}`)
      // Anywhere inside: the mesh within its error of the surface.
      let worst = 0
      for (let s = 0; s < 1500; s++) {
        const pu = ((s * 7919) % 1500) / 1500 * 32767, pv = ((s * 104729) % 1499) / 1499 * 32767
        for (let t = 0; t < d.indices.length; t += 3) {
          const [a, bb, c] = [d.indices[t], d.indices[t + 1], d.indices[t + 2]]
          const det = (d.v[bb] - d.v[c]) * (d.u[a] - d.u[c]) + (d.u[c] - d.u[bb]) * (d.v[a] - d.v[c])
          const l1 = ((d.v[bb] - d.v[c]) * (pu - d.u[c]) + (d.u[c] - d.u[bb]) * (pv - d.v[c])) / det
          const l2 = ((d.v[c] - d.v[a]) * (pu - d.u[c]) + (d.u[a] - d.u[c]) * (pv - d.v[c])) / det
          if (l1 < -1e-9 || l2 < -1e-9 || 1 - l1 - l2 < -1e-9) continue
          const h = l1 * hOf(a) + l2 * hOf(bb) + (1 - l1 - l2) * hOf(c)
          worst = Math.max(worst, Math.abs(h - surface(b.west + (pu / 32767) * (b.east - b.west), b.south + (pv / 32767) * (b.north - b.south))))
          break
        }
      }
      assert.ok(worst < maxError + 1, `${mesher}: mesh within ${maxError.toFixed(1)} m of the surface (worst ${worst.toFixed(2)} m)`)
      // The bounding sphere holds every vertex; normals point up, outwards.
      const A = 6378137, E2 = 0.0066943799901413165
      const ecef = (lon, lat, h) => { const N = A / Math.sqrt(1 - E2 * Math.sin(lat * RAD) ** 2); return [(N + h) * Math.cos(lat * RAD) * Math.cos(lon * RAD), (N + h) * Math.cos(lat * RAD) * Math.sin(lon * RAD), (N * (1 - E2) + h) * Math.sin(lat * RAD)] }
      const { center, radius } = d.header.boundingSphere
      for (let k = 0; k < n; k++) { const p = ecef(lonOf(k), latOf(k), hOf(k)); assert.ok(Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]) <= radius + 1e-6) }
      const oct = (bx, by) => { let nx = (bx / 255) * 2 - 1, ny = (by / 255) * 2 - 1; const nz = 1 - Math.abs(nx) - Math.abs(ny); if (nz < 0) { const ox = nx; nx = (1 - Math.abs(ny)) * Math.sign(ox); ny = (1 - Math.abs(ox)) * Math.sign(ny) } const l = Math.hypot(nx, ny, nz); return [nx / l, ny / l, nz / l] }
      const up = ecef(7.5, 46, 0).map((c) => c / A)
      for (let k = 0; k < n; k += 7) { const nn = oct(d.extensions.vertexNormals[2 * k], d.extensions.vertexNormals[2 * k + 1]); assert.ok(nn[0] * up[0] + nn[1] * up[1] + nn[2] * up[2] > 0.5, "normal outwards") }
      // The horizon occlusion point lies beyond the ellipsoid, towards the tile.
      const hop = d.header.horizonOcclusionPoint
      assert.ok(Math.hypot(...hop) > 1 && hop[0] * up[0] + hop[1] * up[1] + hop[2] * up[2] > 0)
    }
    assert.ok(stubbed > 0, "the synthetic source was read")
    // Without normals asked, no extension. By default martini, and heights
    // above the ellipsoid: the synthetic surface (above sea level) raised by
    // the geoid's height there, about +50 m.
    const dflt = decodeTile(await quantizedMeshTile(how, { z, x, y }))
    assert.deepEqual(dflt.extensions, {})
    const ortho = decodeTile(await quantizedMeshTile(how, { z, x, y, heights: "orthometric" }))
    const shift = dflt.header.minHeight - ortho.header.minHeight
    assert.ok(shift > 45 && shift < 56, `ellipsoidal heights: the geoid added (${shift.toFixed(2)} m)`)
    assert.equal(dflt.triangleCount, decodeTile(await quantizedMeshTile(how, { z, x, y, mesher: "martini" })).triangleCount, "martini by default")
    // delatin stops at maxTriangles (worst points first).
    const capped = decodeTile(await quantizedMeshTile(how, { z, x, y, errorScale: 0.01, maxTriangles: 200, mesher: "delatin" }))
    assert.ok(capped.triangleCount <= 202 && capped.triangleCount > 150, `capped at 200: ${capped.triangleCount}`)
    // Holes are grown from the data around, not pits at 0; no data at all is flat.
    const holey = new Float32Array(65 * 65).fill(500); holey[32 * 65 + 32] = NaN
    const flatHole = decodeTile(encodeTile({ heights: holey, size: 65, bounds: tileBounds(5, 3, 3), maxError: 1 }))
    assert.equal(flatHole.header.minHeight, 500); assert.equal(flatHole.triangleCount, 2)
    const none = decodeTile(encodeTile({ heights: new Float32Array(65 * 65).fill(NaN), size: 65, bounds: tileBounds(5, 3, 3), maxError: 1 }))
    assert.equal(none.header.maxHeight, 0)
    // More than 65536 vertices (the cap lifted): 32-bit indices, aligned.
    let seed = 7
    const noisy = Float32Array.from({ length: 257 * 257 }, () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 100)
    const wide = encodeTile({ heights: noisy, size: 257, bounds: tileBounds(12, 100, 100), maxError: 0, maxTriangles: Infinity })
    const wd = decodeTile(wide)
    assert.ok(wd.vertexCount > 65536, `${wd.vertexCount} vertices`)
    assert.deepEqual([...here(wide.buffer).triangleIndices.subarray(0, 300)], [...wd.indices.subarray(0, 300)])
    // layer.json, availability, the extensions asked.
    const lj = layerJson({ name: "x", tiles: ["{z}/{x}/{y}.terrain"], maxzoom: 3, bounds: [5, 45, 10, 48] })
    assert.equal(lj.format, "quantized-mesh-1.0"); assert.equal(lj.scheme, "tms"); assert.equal(lj.projection, "EPSG:4326"); assert.equal(lj.tilejson, "2.1.0")
    assert.equal(lj.available.length, 4)
    assert.deepEqual(availableRanges(1)[1], [{ startX: 0, startY: 0, endX: 3, endY: 1 }])
    assert.deepEqual(lj.available[0], [{ startX: 0, startY: 0, endX: 1, endY: 0 }], "level 0 whole")
    assert.deepEqual(lj.available[3], [{ startX: 8, startY: 6, endX: 8, endY: 6 }])
    assert.deepEqual(requestedExtensions("application/vnd.quantized-mesh;extensions=octvertexnormals-watermask,application/octet-stream;q=0.9"), ["octvertexnormals"])
    assert.deepEqual(requestedExtensions("application/vnd.quantized-mesh", "watermask"), [])
    assert.deepEqual(requestedExtensions("", "octvertexnormals"), ["octvertexnormals"])
  } finally {
    globalThis.fetch = realFetch
  }
}

// The nDSM / DEM difference mode, offline: a DSM (flat ground at 100 m and
// a 20 m block on it, to z14) minus a DTM (the ground, to z12 only: read
// from its ancestor tiles), both served as Terrarium tiles by a stubbed
// fetch. Values, invert, offset, the ramp drawn, the QGIS project, and the
// second source never asked for while the mode is off.
{
  const sharp = (await import("sharp")).default
  const { valuesOf, draw } = await import("./direct.mjs")
  const { qgisProjectXml, readView } = await import("./qgis-project.mjs")
  const realFetch = globalThis.fetch
  const asked = { dsm: 0, dtm: 0 }
  // The tile x 8500, y 5800 at z14; the block covers its pixels 64..191.
  const TX = 8500, TY = 5800
  const inBlock = (z, x, y, i, j) => {
    const s = 2 ** (14 - z), gx = (x * 256 + i + 0.5) * s - TX * 256, gy = (y * 256 + j + 0.5) * s - TY * 256
    return gx >= 64 && gx < 192 && gy >= 64 && gy < 192
  }
  globalThis.fetch = async (url, init) => {
    const m = String(url).match(/^https:\/\/(dsm|dtm)-stub\.test\/(\d+)\/(\d+)\/(\d+)\.png$/)
    if (!m) return realFetch(url, init)
    const [kind, z, x, y] = [m[1], ...m.slice(2).map(Number)]
    asked[kind]++
    if (z > (kind === "dsm" ? 14 : 12)) return new Response("", { status: 404 })
    const rgba = Buffer.alloc(256 * 256 * 4)
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const t = 100 + (kind === "dsm" && inBlock(z, x, y, i, j) ? 20 : 0) + 32768, o = (j * 256 + i) * 4
      rgba[o] = t >> 8; rgba[o + 1] = t & 255; rgba[o + 2] = 0; rgba[o + 3] = 255
    }
    return new Response(await sharp(rgba, { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer(), { headers: { "content-type": "image/png" } })
  }
  const DSM = JSON.stringify({ url: "https://dsm-stub.test/{z}/{x}/{y}.png", type: "terrarium", maxzoom: 14 })
  const DTM = JSON.stringify({ url: "https://dtm-stub.test/{z}/{x}/{y}.png", type: "terrarium", maxzoom: 12 })
  const rect = { world: 256 * 2 ** 14, x0: TX * 256, y0: TY * 256, width: 256, height: 256 }
  const at = (v, i, j) => v[j * 256 + i]
  try {
    // Off: the second source is never read.
    const off = await plan({ terrainSource: DSM, modes: ["slope"] }, new URLSearchParams(`ndsmSubtrahend=${encodeURIComponent(DTM)}`))
    await valuesOf(off, "slope", rect)
    assert.equal(asked.dtm, 0, "the subtrahend is not fetched while the mode is off")
    assert.ok(asked.dsm > 0)
    // Without a subtrahend the mode is not drawn and its values are refused.
    const none = await plan({ terrainSource: DSM, modes: ["ndsm"] }, new URLSearchParams())
    assert.equal(none.engine, "direct", none.why)
    assert.deepEqual(none.layers, [])
    await assert.rejects(valuesOf(none, "ndsm", rect), /needs ndsmSubtrahend/)
    const bad = await plan({ terrainSource: DSM, modes: ["ndsm"] }, new URLSearchParams("ndsmSubtrahend=%7Bnot"))
    assert.match(bad.why, /ndsmSubtrahend is not valid JSON/)
    // DSM minus DTM: the block's height on it, 0 around it.
    const how = await plan({ terrainSource: DSM, modes: ["ndsm"] }, new URLSearchParams(`ndsmSubtrahend=${encodeURIComponent(DTM)}`))
    assert.equal(how.engine, "direct", how.why)
    assert.deepEqual(how.layers, ["ndsm"])
    const v = await valuesOf(how, "ndsm", rect)
    assert.ok(Math.abs(at(v, 128, 128) - 20) < 0.11, `20 m on the block (${at(v, 128, 128)})`)
    assert.ok(Math.abs(at(v, 10, 10)) < 0.11, `0 m on the ground (${at(v, 10, 10)})`)
    assert.ok(asked.dtm > 0, "the subtrahend is read when the mode is drawn")
    // Invert flips the sign, the offset is added.
    const inv = await valuesOf(await plan({ terrainSource: DSM, modes: ["ndsm"] }, new URLSearchParams(`ndsmSubtrahend=${encodeURIComponent(DTM)}&ndsmInvert=true&ndsmOffset=1.5`)), "ndsm", rect)
    assert.ok(Math.abs(at(inv, 128, 128) - -18.5) < 0.11, `-20 + 1.5 m inverted (${at(inv, 128, 128)})`)
    // A dead band: the ground's 0 m is no data, the block's 20 m stays.
    const band = await valuesOf(await plan({ terrainSource: DSM, modes: ["ndsm"] }, new URLSearchParams(`ndsmSubtrahend=${encodeURIComponent(DTM)}&ndsmDeadband=0.5`)), "ndsm", rect)
    assert.ok(Number.isNaN(at(band, 10, 10)), `0 m inside a 0.5 m dead band is no data (${at(band, 10, 10)})`)
    assert.ok(Math.abs(at(band, 128, 128) - 20) < 0.11, `20 m outside it (${at(band, 128, 128)})`)
    // Drawn with the ndsm-heights ramp over 0 to 30 m (the mode's default is
    // a diverging ramp, ±25 m): the ground transparent, the block at 20 m the
    // ramp's dark red.
    const png = await draw(await plan({ terrainSource: DSM, modes: ["ndsm"] }, new URLSearchParams(`ndsmSubtrahend=${encodeURIComponent(DTM)}&ndsmColorRamp=ndsm-heights&ndsmMin=0&ndsmMax=30&ndsmSymmetric=false&background=none`)), rect)
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
    const px = (i, j) => [...data.subarray((j * 256 + i) * 4, (j * 256 + i) * 4 + 4)]
    assert.deepEqual(px(128, 128), [189, 0, 38, 255], "20 m: rgb(189, 0, 38)")
    assert.equal(px(10, 10)[3], 0, "the ground left untinted")
    // The QGIS project lists the mode only for a view that names a subtrahend.
    const count = (xml) => [...xml.matchAll(/nDSM \/ DEM difference/g)].length
    assert.equal(count(qgisProjectXml("http://t", await readView({}, new URLSearchParams(), null))), 0)
    assert.equal(count(qgisProjectXml("http://t", await readView({}, new URLSearchParams("ndsmSubtrahend=custom-global-gem15-dtm"), null))), 4, "a layer and a values layer (name and tree entry each)")
    console.log(`ndsm: block ${at(v, 128, 128).toFixed(2)} m, ground ${at(v, 10, 10).toFixed(2)} m, inverted with +1.5 m ${at(inv, 128, 128).toFixed(2)} m, drawn rgb(${px(128, 128).slice(0, 3)}), subtrahend tiles read ${asked.dtm} (0 while off)`)
  } finally {
    globalThis.fetch = realFetch
  }
}

// The River REM (appMode=rem, rem.mjs), offline: a valley whose floor rises
// 0.5 m a kilometre away from a straight river (its water falling 1 m a
// kilometre downstream), served as Terrarium tiles by a stubbed fetch, and
// the river (and a second one, east) as QLever's answer. Metres above the
// river at the water and 1 km out, a named river, the main and the longest
// river picked once per river cell (a region the river does not cross reads
// it too), one waterway query per cell, a busy server reported (503), the
// Elevation display, the ramp drawn, and the settings the QGIS panel is
// built from.
{
  const sharp = (await import("sharp")).default
  const { valuesOf, draw } = await import("./direct.mjs")
  const { remRegion, remSearchBox, remRiverCell, remCacheStats } = await import("./rem.mjs")
  const { modesCatalog } = await import("./qgis-project.mjs")
  const realFetch = globalThis.fetch
  const Z = 13, LNG = 3.333, LAT = 46.565
  const tileX = (lng, z) => ((lng + 180) / 360) * 2 ** z
  const tileY = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z }
  const lngAt = (x, z) => (x / 2 ** z) * 360 - 180
  const latAt = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI
  const TX = Math.floor(tileX(LNG, Z)), TY = Math.floor(tileY(LAT, Z))
  // The river runs south through the middle of the tile; the second one 0.1 degree east.
  const RIVER = lngAt(TX + 0.5, Z), OTHER = RIVER + 0.1
  const KM_PER_DEG_LNG = 111.32 * Math.cos((LAT * Math.PI) / 180)
  const water = (lat) => 100 + (lat - LAT) * 111.32 // 1 m a kilometre
  // The second river's valley floor sits 5 m higher.
  const ground = (lng, lat) => water(lat) + (lng < (RIVER + OTHER) / 2 ? 0.5 * Math.abs(lng - RIVER) : 5 / KM_PER_DEG_LNG + 0.5 * Math.abs(lng - OTHER)) * KM_PER_DEG_LNG
  const asked = { qlever: 0, dem: 0 }
  let busy = false
  // The Teststream is the longer (1.2 degree), the Other the better described
  // (20 tags against 12): the main river by the app's score.
  const way = (id, name, lng, half, facts) => ({ way: { value: `https://www.openstreetmap.org/way/${id}` }, kind: { value: "river" }, name: { value: name }, facts: { value: String(facts) }, wkt: { value: `LINESTRING(${lng} ${LAT + half},${lng} ${LAT},${lng} ${LAT - half})` } })
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (/qlever\.dev|overpass/.test(u)) {
      asked.qlever++
      if (busy) return new Response("", { status: 429 })
      return new Response(JSON.stringify({ results: { bindings: [way(1, "Teststream", RIVER, 0.6, 12), way(2, "Other", OTHER, 0.4, 20)] } }), { headers: { "content-type": "application/json" } })
    }
    const m = u.match(/^https:\/\/rem-stub\.test\/(\d+)\/(\d+)\/(\d+)\.png$/)
    if (!m) return realFetch(url, init)
    asked.dem++
    const [z, x, y] = m.slice(1).map(Number)
    const rgba = Buffer.alloc(256 * 256 * 4)
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const t = ground(lngAt(x + (i + 0.5) / 256, z), latAt(y + (j + 0.5) / 256, z)) + 32768, o = (j * 256 + i) * 4, whole = Math.floor(t)
      rgba[o] = whole >> 8; rgba[o + 1] = whole & 255; rgba[o + 2] = Math.floor((t - whole) * 256); rgba[o + 3] = 255
    }
    return new Response(await sharp(rgba, { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer(), { headers: { "content-type": "image/png" } })
  }
  const SRC = JSON.stringify({ url: "https://rem-stub.test/{z}/{x}/{y}.png", type: "terrarium", maxzoom: 14 })
  const rect = { world: 256 * 2 ** Z, x0: TX * 256, y0: TY * 256, width: 256, height: 256 }
  const at = (v, i, j) => v[j * 256 + i]
  const how = async (q = "") => plan({ terrainSource: SRC, modes: ["rem"] }, new URLSearchParams(q))
  try {
    // Regions: zoom 10 ancestors, the tile itself at 8 and 9, none below.
    assert.deepEqual(remRegion(13, 4168, 2888), { z: 10, x: 521, y: 361 })
    assert.deepEqual(remRegion(9, 260, 180), { z: 9, x: 260, y: 180 })
    assert.equal(remRegion(7, 65, 45), null)
    const box = remSearchBox({ z: 10, x: 521, y: 361 })
    assert.ok(box[0] < lngAt(521, 10) && box[2] > lngAt(522, 10), "the trend covers the region grown on each side")
    assert.deepEqual(remRiverCell({ z: 10, x: 521, y: 361 }), { z: 8, x: 130, y: 90 })
    assert.deepEqual(remRiverCell({ z: 8, x: 130, y: 90 }), { z: 8, x: 130, y: 90 })
    const p = await how("remRiver=all")
    assert.equal(p.engine, "direct", p.why)
    assert.deepEqual(p.layers, ["rem"])
    const t0 = performance.now()
    const v = await valuesOf(p, "rem", rect)
    const firstMs = performance.now() - t0
    // The river crosses the tile's middle column; 1 km east of it the floor is 0.5 m up.
    const oneKm = Math.round(128 + (1 / KM_PER_DEG_LNG / (lngAt(TX + 1, Z) - lngAt(TX, Z))) * 256)
    assert.ok(oneKm < 256, `1 km is inside the tile (${oneKm})`)
    assert.ok(Math.abs(at(v, 128, 128)) < 0.15, `0 m at the river (${at(v, 128, 128)})`)
    assert.ok(Math.abs(at(v, oneKm, 128) - 0.5) < 0.15, `0.5 m a kilometre out (${at(v, oneKm, 128)})`)
    assert.ok(Math.abs(at(v, oneKm, 10) - at(v, oneKm, 245)) < 0.1, "the water's fall downstream is taken out")
    assert.equal(asked.qlever, 1)
    // A neighbour in the same region asks OpenStreetMap nothing more.
    await valuesOf(p, "rem", { ...rect, x0: rect.x0 + 256 })
    assert.equal(asked.qlever, 1, "one waterway query per river cell")
    assert.equal(remCacheStats().builds, 1)
    // A named river: only it shapes the trend (the Teststream reads 5 m below the Other's water).
    const named = await valuesOf(await how("remRiver=named&remRiverName=Other"), "rem", rect)
    assert.ok(Math.abs(at(named, 128, 128) + 5) < 0.3, `the Teststream is ${at(named, 128, 128).toFixed(2)} m from the Other's level here`)
    await assert.rejects(valuesOf(await how("remRiver=named&remRiverName=Nope"), "rem", rect), /no river here/)
    // The main river (the default, as the app's): the Other, picked once for
    // the river cell; the longest: the Teststream.
    const main = await how()
    const mainV = await valuesOf(main, "rem", rect)
    assert.ok(Math.abs(at(mainV, 128, 128) + 5) < 0.3, `main: the Other's level here (${at(mainV, 128, 128).toFixed(2)} m)`)
    const longest = await valuesOf(await how("remRiver=longest"), "rem", rect)
    assert.ok(Math.abs(at(longest, 128, 128)) < 0.15, `longest: the Teststream (${at(longest, 128, 128).toFixed(2)} m)`)
    // The region west (520, same cell): neither river crosses its box, which
    // is grown to the cell's main river; it reads the Other's level too.
    const west = { ...rect, x0: rect.x0 - 8 * 256 }
    const westV = await valuesOf(main, "rem", west)
    const westLng = lngAt(TX - 8 + 0.5, Z)
    const westWant = 0.5 * Math.abs(westLng - RIVER) * KM_PER_DEG_LNG - 5
    assert.ok(Math.abs(at(westV, 128, 128) - westWant) < 0.5, `the west region reads the main river's level (${at(westV, 128, 128).toFixed(2)} m, ${westWant.toFixed(2)} wanted)`)
    assert.equal(asked.qlever, 1, "one waterway query per river cell, whatever the river picked")
    // Below zoom 8, nothing.
    await assert.rejects(valuesOf(p, "rem", { world: 256 * 2 ** 7, x0: Math.floor(tileX(LNG, 7)) * 256, y0: Math.floor(tileY(LAT, 7)) * 256, width: 256, height: 256 }), /no river here/)
    // A busy OpenStreetMap: 503 (streams and canals too, a query not asked
    // yet), and asked again once the servers answer.
    busy = true
    const every = await how("remWaterways=all")
    await assert.rejects(valuesOf(every, "rem", rect), (e) => e.status === 503 && /busy/.test(e.message))
    busy = false
    const later = await valuesOf(every, "rem", rect)
    assert.ok(later.some(Number.isFinite), "the region is asked again once the servers answer")
    // The Elevation display: the terrain's own heights, no river needed.
    const abs = await valuesOf(await how("remShow=elevation"), "rem", rect)
    assert.ok(Math.abs(at(abs, 128, 128) - ground(lngAt(TX + 0.5, Z), latAt(TY + 0.5, Z))) < 0.1)
    // Drawn with rem-magma over 0 to 10 m: the river the ramp's first colour
    // (every river, so that this tile's own river is the reference).
    const pixel = async (q) => {
      const { data } = await sharp(await draw(await how(q), rect)).raw().toBuffer({ resolveWithObject: true })
      return [...data.subarray((128 * 256 + 128) * 4, (128 * 256 + 128) * 4 + 4)]
    }
    const px = await pixel("remRiver=all&remColorRamp=rem-magma&background=none")
    assert.ok(Math.abs(px[0] - 252) < 6 && Math.abs(px[1] - 253) < 6 && Math.abs(px[2] - 191) < 12 && px[3] === 255, `the river #fcfdbf (${px})`)
    // Against the main river, 5 m higher, the same place is ground below the
    // river: the dark sand (lib/river-rem-style.ts REM_BELOW_DEEP), no longer
    // the ramp's first colour.
    const low = await pixel("remColorRamp=rem-magma&background=none")
    assert.ok(Math.abs(low[0] - 107) < 6 && Math.abs(low[1] - 86) < 6 && Math.abs(low[2] - 58) < 6 && low[3] === 255, `below the river, sand #6b563a (${low})`)
    // The QGIS panel's settings: the service's choices, not the map's display ones.
    const { params } = JSON.parse(readFileSync(new URL("./generated/url-params.json", import.meta.url), "utf8"))
    const rem = modesCatalog(params, { rem: { unit: "m", description: "" } }).flatMap((g) => [...(g.items ?? []), ...(g.groups ?? []).flatMap((s) => s.items ?? [])]).find((m) => m.id === "rem")
    assert.ok(rem, "the River REM is a mode of the panel")
    const keys = rem.settings.map((s) => s.key)
    for (const k of ["remRiver", "remRiverName", "remMax", "remColorRamp", "remInterp"]) assert.ok(keys.includes(k), k)
    for (const k of ["remShowLine", "remContours", "remDetail", "remElevAuto"]) assert.ok(!keys.includes(k), k)
    assert.deepEqual(rem.settings.find((s) => s.key === "remRiver").enum, ["main", "longest", "all", "named", "drawn"])
    assert.equal(rem.opacityKey, "remOpacity")
    console.log(`rem: 0 m at the river (${at(v, 128, 128).toFixed(2)}), ${at(v, oneKm, 128).toFixed(2)} m at 1 km, first tile ${Math.round(firstMs)} ms (waterways, ${remCacheStats().builds} trends), drawn rgb(${px.slice(0, 3)})`)
  } finally {
    globalThis.fetch = realFetch
  }
}

// Over HTTP: /terrain-tiles and /basemap-tiles, the old /tiles and /modes
// and titiler's tile addresses gone (404), /bbox, quantized mesh, the OGC
// API landing page, conformance and process descriptions.
{
  const { start } = await import("./server.mjs")
  const { activeLayers } = await import("./direct.mjs")
  const { MODE_NAMES, STACK_ORDER } = await import("./url.mjs")
  // The map's order, as /processes and the docs state it: every mode on.
  const all = await activeLayers({ modes: MODE_NAMES.filter((m) => m !== "basemap") }, new URLSearchParams("tellsMarkersVisible=true&ndsmSubtrahend=aws"))
  assert.deepEqual(all.layers, STACK_ORDER, "STACK_ORDER is the order layersOf draws")
  const server = start(0)
  await new Promise((ok) => server.once("listening", ok))
  const base = `http://localhost:${server.address().port}`
  const get = (path, init) => fetch(base + path, init)
  const json = async (path) => { const r = await get(path, { headers: { accept: "application/json" } }); assert.equal(r.status, 200, path); return r.json() }
  try {
    // Landing page and conformance (OGC API Common).
    const landing = await json("/")
    // /terrain-sources: the raw address of the COGs, VRTs and raw services
    // (what GDAL opens: the QGIS plugin's Python backend); the old /sources
    // and /sources/{id} are gone (2026-11-26).
    {
      const ts = await json("/terrain-sources")
      const mrdem = ts.sources.find((s) => s.id === "custom-ca-nrcan-mrdem30")
      assert.match(mrdem.address, /^https:\/\/canelevation-dem\..*mrdem-30-dtm\.tif$/)
      const ign = ts.sources.find((s) => s.id === "custom-ign-lidarhd-dsm-wms-raw")
      assert.match(ign.address, /^https:\/\/data\.geopf\.fr\/wms-r\?.*\{bbox-epsg-3857\}/)
      assert.equal(ign.tileSize, 1024)
      // Every Library entry, whatever its id (custom-<timestamp> and dura-* were left out until 2026-12-01).
      for (const id of ["custom-1763032004272", "dura-w-05mm"]) assert.ok(ts.sources.some((s) => s.id === id), id)
      assert.equal(ts.sources.find((s) => s.id === "mapterhorn").address, undefined, "a pyramid keeps url, no address")
      assert.equal((await json("/terrain-sources/custom-ca-nrcan-mrdem30")).address, mrdem.address)
      for (const old of ["/sources", "/sources/mapterhorn"]) assert.equal((await get(old)).status, 404, old)
    }
    for (const rel of ["self", "service-desc", "service-doc", "conformance", "http://www.opengis.net/def/rel/ogc/1.0/processes"]) assert.ok(landing.links.some((l) => l.rel === rel && l.href), rel)
    assert.equal((await get("/", { redirect: "manual" })).status, 302, "a browser goes to /docs")
    assert.ok(landing.links.some((l) => l.rel === "help" && /quick-start/.test(l.href)), "the landing page links the quick start")
    // The reference opens on the quick start, with this server's address; the
    // quantized mesh has its own group, layer.json first.
    const spec = await json("/openapi.json")
    assert.match(spec.info.description, /^## Quick start/)
    assert.ok(spec.info.description.includes(`${base}/quantized-mesh/mapterhorn/layer.json?mesher=delatin`))
    assert.ok(spec.info.description.includes(`${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=slope`), "the quick start names the source in the path")
    const qmOps = Object.entries(spec.paths).filter(([, v]) => v.get?.tags?.includes("Quantized mesh")).map(([k]) => k)
    assert.deepEqual(qmOps, ["/quantized-mesh/{source}/layer.json", "/quantized-mesh/{source}/{z}/{x}/{y}.terrain"])
    const docsPage = await (await get("/docs")).text()
    assert.match(docsPage, /defaultOpenAllTags: true/)
    assert.match(docsPage, /customCss: ".*white-space:pre-wrap/, "the quick start's code blocks wrap")
    assert.match(docsPage, /tv-copy/, "and get a copy button")
    assert.equal((await get("/?f=json")).status, 200)
    const { conformsTo } = await json("/conformance")
    assert.ok(conformsTo.includes("http://www.opengis.net/spec/ogcapi-processes-1/1.0/conf/ogc-process-description"))
    assert.ok(!conformsTo.includes("http://www.opengis.net/spec/ogcapi-processes-1/1.0/conf/core"), "no POST execution, so not the core class")

    // The process list: every mode, light summaries, the panel tree by id.
    const list = await json("/processes")
    assert.deepEqual(list.processes.map((p) => p.id).sort(), [...MODE_NAMES].sort())
    assert.ok(list.processes.every((p) => typeof p.id === "string" && typeof p.version === "string" && !p.inputs && p.links.some((l) => l.rel === "self")))
    const ids = (g) => [...(g.groups ?? []).flatMap(ids), ...(g.items ?? [])]
    assert.deepEqual(list["x-tv-groups"].flatMap(ids).sort(), MODE_NAMES.filter((m) => m !== "basemap").sort())
    const full = await json("/processes?expand=true")
    assert.ok(full.processes.every((p) => p.inputs && p.outputs))

    // A process description, checked against OGC 18-062r2's process.yaml:
    // id and version strings; inputs and outputs maps whose entries each
    // carry a JSON Schema; links with href and rel.
    const isProcess = (p) => {
      assert.equal(typeof p.id, "string"); assert.equal(typeof p.version, "string")
      for (const k of ["title", "description"]) if (p[k] !== undefined) assert.equal(typeof p[k], "string", k)
      if (p.keywords) assert.ok(p.keywords.every((k) => typeof k === "string"))
      if (p.jobControlOptions) assert.ok(p.jobControlOptions.every((o) => ["sync-execute", "async-execute", "dismiss"].includes(o)))
      if (p.outputTransmission) assert.ok(p.outputTransmission.every((o) => ["value", "reference"].includes(o)))
      for (const [id, d] of Object.entries(p.inputs)) {
        assert.equal(typeof d.schema, "object", `input ${id} has a schema`)
        assert.ok(d.schema.type || d.schema.oneOf || d.schema.enum, `input ${id}: a type`)
        if (d.minOccurs !== undefined) assert.ok(Number.isInteger(d.minOccurs) && d.minOccurs >= 0)
        if (d.maxOccurs !== undefined) assert.ok(d.maxOccurs === "unbounded" || Number.isInteger(d.maxOccurs))
        if (d.schema.default !== undefined && d.schema.enum) assert.ok(d.schema.enum.includes(d.schema.default), `input ${id}: default in enum`)
      }
      for (const [id, d] of Object.entries(p.outputs)) assert.equal(typeof d.schema, "object", `output ${id} has a schema`)
      assert.ok(p.links.every((l) => typeof l.href === "string" && typeof l.rel === "string"))
      for (const k of Object.keys(p)) assert.ok(["id", "version", "title", "description", "keywords", "metadata", "additionalParameters", "jobControlOptions", "outputTransmission", "inputs", "outputs", "links"].includes(k) || k.startsWith("x-tv-"), `${p.id}: ${k} is OGC's or x-tv-`)
    }
    const slope = await json("/processes/slope")
    isProcess(slope)
    assert.deepEqual(slope["x-tv-group"], ["Terrain Analysis", "Surface derivatives"])
    assert.equal(slope["x-tv-opacity-key"], "slopeOpacity")
    assert.deepEqual(slope["x-tv-group-opacity-keys"], ["terrainAnalysisOpacity"])
    assert.equal(slope["x-tv-values"].unit, "degree")
    assert.deepEqual(slope["x-tv-values"].range, [0, 60])
    assert.deepEqual(slope.inputs.slopeOpacity.schema, { type: "number", minimum: 0, maximum: 1, default: 1 })
    assert.equal(slope.inputs.slopeOpacity["x-tv-role"], "opacity")
    assert.equal(slope.inputs.slopeSourceMode, undefined)
    assert.equal(slope.inputs.slopeMaxDegrees["x-tv-url-param"], "slopeMaxDegrees")
    assert.deepEqual(slope.outputs.image.schema.oneOf.map((o) => o.contentMediaType), ["image/png", "image/jpeg"])
    assert.match(slope.outputs.values.schema.oneOf[0].contentMediaType, /^image\/tiff/)
    const run = slope.links.filter((l) => l.rel === "http://www.opengis.net/def/rel/ogc/1.0/execute")
    assert.ok(run.some((l) => l.templated && l.href === `${base}/terrain-tiles/{z}/{x}/{y}.png?modes=slope`))
    assert.ok(run.some((l) => /\/terrain-tiles\/\{z\}\/\{x\}\/\{y\}\.tif\?modes=slope$/.test(l.href)))
    const contours = await json("/processes/contours")
    isProcess(contours)
    assert.equal(contours.outputs.vectorTile.schema.contentMediaType, "application/vnd.mapbox-vector-tile")
    assert.ok(!contours["x-tv-has-values"] && !contours.outputs.values)
    const hillshade = await json("/processes/hillshade")
    isProcess(hillshade)
    assert.ok(hillshade["x-tv-shading"] && hillshade["x-tv-stack-rank"] > slope["x-tv-stack-rank"] && contours["x-tv-stack-rank"] > hillshade["x-tv-stack-rank"])
    const basemap = await json("/processes/basemap")
    isProcess(basemap)
    assert.ok(basemap.links.some((l) => l.href.includes("/basemap-tiles/{z}/{x}/{y}.jpg")))
    assert.equal((await get("/processes/nope")).status, 404)
    const exec = await get("/processes/slope/execution", { method: "POST", body: "{}" })
    assert.equal(exec.status, 501)
    assert.ok((await exec.json()).links.some((l) => l.rel.endsWith("/execute")))

    // /modes, removed on 2026-11-24: /processes and /view replace it.
    assert.equal((await get("/modes")).status, 404)
    // /view: what a share link switches on.
    const view = await json("/view?showTerrainAnalysis=true&slopeOpacity=0.5&terrainAnalysisOpacity=0.4&terrainSourceA=x")
    assert.ok(view.active.includes("slope")); assert.ok(Math.abs(view.opacity.slope - 0.2) < 1e-9); assert.equal(view.params.terrainSource, "x")
    // The whole link as `url`, and the tiles that draw it (a library id in the path).
    const link0 = "https://terrain-viewer.iconem.com/?showTerrainAnalysis=true&slopeOpacity=0.5&terrainSourceA=mapterhorn#x"
    const byUrl = await json(`/view?url=${encodeURIComponent(link0)}`)
    assert.deepEqual(byUrl.active, (await json("/view?showTerrainAnalysis=true&slopeOpacity=0.5&terrainSourceA=mapterhorn")).active)
    assert.ok(byUrl.active.includes("slope")); assert.equal(byUrl.params.terrainSource, "mapterhorn")
    assert.ok(byUrl.tiles.terrain.startsWith(`${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=`) && /modes=[^&]*slope/.test(byUrl.tiles.terrain), byUrl.tiles.terrain)
    assert.match(view.tiles.terrain, /\/terrain-tiles\/\{z\}\/\{x\}\/\{y\}\.png\?.*terrainSource=x/, "an unknown source stays in the query")
    // A link that shows imagery: tiles.basemap carries the basemap's parameters (an old map among the overlays), not the terrain's.
    const withBasemap = await json(`/view?showRasterBasemap=true&basemapSource=esri&overlayBasemapIds=custom-basemap-cat-cat-allmaps--0123456789abcdef&terrainSourceA=mapterhorn&showHillshade=true`)
    assert.match(withBasemap.tiles.basemap, /^.*\/basemap-tiles\/\{z\}\/\{x\}\/\{y\}\.jpg\?.*basemapSource=esri/, withBasemap.tiles.basemap)
    assert.match(withBasemap.tiles.basemap, /overlayBasemapIds=custom-basemap-cat-cat-allmaps--0123456789abcdef/)
    assert.doesNotMatch(withBasemap.tiles.basemap, /terrainSource|modes=hillshade/)
    assert.equal(withBasemap.basemap.basemapSource, "esri")

    // A source in the path: the same tile as the query form; unknown ids 404.
    const inPath = await get("/terrain-tiles/mapterhorn/2/2/1.png?modes=slope&background=none")
    assert.equal(inPath.status, 200)
    const inQuery = await get("/terrain-tiles/2/2/1.png?modes=slope&background=none&terrainSource=mapterhorn")
    assert.ok(Buffer.from(await inPath.arrayBuffer()).equals(Buffer.from(await inQuery.arrayBuffer())), "path and query forms answer the same tile")
    assert.match(inPath.headers.get("link"), /terrainSource=mapterhorn/)
    assert.equal((await get("/terrain-tiles/custom/2/2/1.png?modes=slope&terrainSource=mapterhorn")).status, 200, "custom: the source from the query")
    assert.equal((await get("/terrain-tiles/no-such-source/2/2/1.png")).status, 404)
    assert.equal((await get("/terrain-tiles/mapterhorn/2/2/1.tif?modes=slope")).headers.get("x-tv-value-unit"), "degree")
    assert.equal((await get("/terrain-tiles/mapterhorn/2/2/1.pbf?modes=contours")).status, 200)
    assert.equal((await get("/terrain-tiles/mapterhorn/2/2/1.png.stac.json?modes=slope")).status, 200)
    assert.equal((await get("/basemap-tiles/no-such-basemap/2/2/1.jpg")).status, 404)
    // The shadow removal and the sharpening (deshadow.mjs): refusals, which need no network.
    {
      const bad = await get("/basemap-tiles/esri/12/2130/1460.jpg?deshadow=true&deshadowMethod=nope")
      assert.equal(bad.status, 400); assert.match(await bad.text(), /deshadowMethod is one of/)
      assert.equal((await get("/basemap-tiles/no-such-basemap/2/2/1.jpg?sharpen=true")).status, 404)
      assert.equal((await get("/basemap-tiles/ge-historical/12/2130/1460.jpg?sharpen=true")).status, 400)
      assert.equal((await get("/basemap-tiles/mapbox/12/2130/1460.jpg?deshadow=true")).status, 400, "a keyed basemap needs its key")
      const noBox = await get("/deshadow-estimate?zoom=12")
      assert.equal(noBox.status, 400); assert.match(await noBox.text(), /bbox is west,south,east,north/)
      assert.equal((await get("/deshadow-estimate?bbox=6,45,7,46")).status, 400, "the map's zoom is required")
      assert.match(JSON.stringify(landing), /deshadow-estimate/)
      assert.ok((await json("/openapi.json")).paths["/deshadow-estimate"], "/deshadow-estimate is described")
      assert.ok((await json("/processes/basemap")).inputs.deshadowAz, "the basemap process names the shadow removal parameters")
    }
    // The imagery retiler (raster.mjs): the Library's rasters by id, any
    // address with custom; refusals offline, tiles when their host answers.
    {
      const list = await json("/raster-sources")
      assert.ok(list.sources.length > 100 && list.sources.filter((x) => x.direct).length > 100, "the Library's rasters, retiled")
      assert.ok(list.sources.some((x) => x.type === "wmts") && list.sources.some((x) => x.type === "arcgis") && list.sources.some((x) => x.type === "cog"))
      const iiif = list.sources.find((x) => x.type === "iiif")
      assert.ok(iiif.direct, "a IIIF map: warped here (iiif.mjs)")
      assert.equal((await get("/raster-tiles/no-such/1/0/0.png")).status, 404)
      // A Library id removed since an address was written is an unknown id
      // like any other (no list of old ids): 404, naming the list to look in.
      for (const path of ["/raster-sources/openweathermap-radar", "/raster-tiles/openweathermap-radar/1/0/0.png", "/terrain-sources/aut-oo-dgm-hillshade"]) {
        const gone = await get(path)
        assert.equal(gone.status, 404, `${path}: an id removed from the Library is unknown`)
        assert.match(await gone.text(), /see \/(raster|terrain)-sources/, `${path} names the list`)
      }
      assert.ok([404, 502].includes((await get(`/raster-tiles/${iiif.id}/1/1/1.png`)).status), "a IIIF map: nothing far from it (502 offline)")
      assert.equal((await get("/raster-tiles/custom/1/0/0.png")).status, 400, "custom without url")
      assert.equal((await get("/raster-tiles/custom/1/0/0.png?url=https://x/a.tif&type=nope")).status, 400, "an unknown type")
      assert.equal((await get("/raster-tiles/custom/1/0/0.png?url=ftp://x/a.tif")).status, 400, "not http(s)")
      assert.equal((await get("/raster-tiles/custom/1/0/0.gif?url=https://x/a.tif")).status, 404, "png, jpg or webp")
      const up = (u) => fetch(u, { method: "HEAD", signal: AbortSignal.timeout(10000) }).then((r) => r.status < 500, () => false)
      if (await up("https://tile.openstreetmap.org/0/0/0.png")) {
        for (const ext of ["png", "jpg", "webp"]) {
          const r = await get(`/raster-tiles/custom/3/4/2.${ext}?url=${encodeURIComponent("https://tile.openstreetmap.org/{z}/{x}/{y}.png")}`)
          assert.equal(r.status, 200, ext); assert.equal(r.headers.get("x-tv-engine"), "direct")
          assert.equal(r.headers.get("content-type"), { png: "image/png", jpg: "image/jpeg", webp: "image/webp" }[ext])
        }
      } else console.log("# skipped the XYZ retile: tile.openstreetmap.org does not answer")
      const wales = list.sources.find((x) => x.id === "gbr-wg-lidar-dsm-hillshade")
      if (wales && await up("https://dmwproductionblob.blob.core.windows.net/cogs/wales_lidar_dsm_1m_hillshade_cog.tif")) {
        // A COG in British National Grid, by id under both routes.
        const a = await get("/raster-tiles/gbr-wg-lidar-dsm-hillshade/13/4023/2725.png"), b = await get("/basemap-tiles/gbr-wg-lidar-dsm-hillshade/13/4023/2725.png")
        assert.equal(a.status, 200); assert.ok(Buffer.from(await a.arrayBuffer()).equals(Buffer.from(await b.arrayBuffer())), "/basemap-tiles/{raster id} is the same tile")
        assert.equal((await get("/raster-tiles/gbr-wg-lidar-dsm-hillshade/13/0/0.png")).status, 404, "outside the source")
      } else console.log("# skipped the COG retile: its host does not answer")
    }
    // Google Earth historical without the browser engine (ge-historical.mjs):
    // the dates at the Eiffel Tower, a Web Mercator tile of two of them, the
    // newest without a date; the answers say which engine drew them.
    {
      assert.deepEqual((await json("/imagery-dates")).sources.slice(0, 2), ["ge-historical", "wayback"])
      assert.equal((await get("/imagery-dates/no-such-source?lat=1&lng=1")).status, 404)
      assert.equal((await get("/imagery-dates/ge-historical?lng=2.2945")).status, 400, "lat is required")
      assert.equal((await get("/imagery-dates/ge-historical?lat=95&lng=2.2945")).status, 400, "lat out of range")
      const ge = await json("/imagery-dates/ge-historical?lat=48.8584&lng=2.2945&zoom=17")
      assert.equal(ge.level, 17); assert.equal(ge.engine, "direct")
      assert.ok(ge.dates.length >= 20, `${ge.dates.length} Google Earth dates at the Eiffel Tower`)
      assert.ok(ge.dates.every((d, i) => /^\d{4}-\d\d-\d\d$/.test(d.date) && (i === 0 || d.dateMs < ge.dates[i - 1].dateMs)), "newest first, one per day")
      assert.ok(ge.dates.some((d) => d.date.startsWith("20") && d.provider), "a capture names its provider")
      assert.ok(ge.tiles.includes("/basemap-tiles/ge-historical/{z}/{x}/{y}.jpg?imageryDate={date}"))
      const sharp = (await import("sharp")).default
      const mean = async (bytes) => { const { data } = await sharp(bytes).resize(8, 8, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return [...data] }
      const tileOf = async (date, tail = ".jpg") => {
        const r = await get(`/basemap-tiles/ge-historical/17/66371/45091${tail}${date ? `${tail.includes("?") ? "&" : "?"}imageryDate=${date}` : ""}`)
        assert.equal(r.status, 200, `Google Earth tile of ${date}`)
        assert.equal(r.headers.get("x-tv-engine"), "direct", "no browser engine")
        const bytes = Buffer.from(await r.arrayBuffer())
        return { bytes, type: r.headers.get("content-type"), meta: await sharp(bytes).metadata() }
      }
      const newest = await tileOf(ge.dates[0].date), old = await tileOf(ge.dates.find((d) => d.date < "2010").date)
      assert.equal(newest.type, "image/jpeg"); assert.equal(newest.meta.width, 256); assert.equal(newest.meta.height, 256)
      const [a, b] = [await mean(newest.bytes), await mean(old.bytes)]
      assert.ok(a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length > 4, "two dates, two pictures")
      assert.deepEqual(await mean((await tileOf(null)).bytes), a, "no date: the newest capture")
      assert.equal((await tileOf(ge.dates[0].date, "@2x.png")).meta.width, 512, "@2x: 512 px, built from the level above")
      assert.equal((await get("/basemap-tiles/ge-historical/17/66371/45091.jpg?imageryDate=soon")).status, 400, "not a date")
      console.log(`ge-historical: ${ge.dates.length} dates at the Eiffel Tower (${ge.dates.at(-1).date} to ${ge.dates[0].date}), tiles ${newest.bytes.length} and ${old.bytes.length} bytes, direct`)
    }
    const { basemaps, sourceInPath } = await import("./server.mjs")
    const bms = await basemaps()
    assert.ok(bms.some((x) => x.id === "wayback" && x.kind === "dated") && bms.some((x) => x.id === "esri" && x.kind === "static"))
    assert.equal((await json("/basemaps")).basemaps.length, bms.length)
    const bw = await sourceInPath("/basemap-tiles/wayback/2/2/1.jpg", "?imageryDate=2020-01-01")
    assert.equal(bw.pathname, "/basemap-tiles/2/2/1.jpg"); assert.equal(new URLSearchParams(bw.search).get("imagerySource"), "wayback")
    assert.equal(new URLSearchParams((await sourceInPath("/basemap-tiles/bing/2/2/1.jpg", "")).search).get("basemapSource"), "bing", "bing without a date: Bing Aerial")
    assert.equal(new URLSearchParams((await sourceInPath("/basemap-tiles/bing/2/2/1.jpg", "?imageryDate=2021-05-01")).search).get("imagerySource"), "bing", "with one: dated")
    assert.equal(new URLSearchParams((await sourceInPath("/terrain-tiles/mapterhorn/2/2/1.png", "?url=x")).search).get("terrainSource"), "mapterhorn", "the path wins")
    assert.equal(await sourceInPath("/terrain-tiles/2/2/1.png", ""), null)

    // Colour ramps as pictures: the size asked, horizontal (low on the left)
    // or vertical (low at the bottom), the ramp's colours at its ends.
    const sharpR = (await import("sharp")).default
    const rampRes = await get("/colorramps/slope-plantopo.png?width=100&height=4")
    assert.equal(rampRes.status, 200); assert.equal(rampRes.headers.get("content-type"), "image/png")
    const { data: rp, info: ri } = await sharpR(Buffer.from(await rampRes.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual([ri.width, ri.height], [100, 4])
    assert.equal(rp[3], 0, "slope-plantopo is transparent below 29 degrees")
    assert.deepEqual([...rp.subarray(99 * 4, 99 * 4 + 4)], [216, 37, 37, 255], "its last stop at the right end")
    const vRes = await get("/colorramps/slope-plantopo.jpg?orientation=vertical")
    assert.equal(vRes.headers.get("content-type"), "image/jpeg")
    const { data: vp, info: vi } = await sharpR(Buffer.from(await vRes.arrayBuffer())).raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual([vi.width, vi.height], [16, 256], "vertical: 16 x 256 by default")
    assert.ok(vp[0] > 190 && vp[1] < 70 && vp[2] < 70, "the top is the highest value (red)")
    const bottom = vp.subarray((255 * 16) * vi.channels)
    assert.ok(bottom[0] > 245 && bottom[1] > 245 && bottom[2] > 245, "the bottom is transparent, laid on white in a JPEG")
    assert.equal((await get("/colorramps/slope-plantopo.png?orientation=diagonal")).status, 400)
    assert.equal((await get("/colorramps/slope-plantopo.png?width=0")).status, 400)
    assert.equal((await get("/colorramps/no-such-ramp.png")).status, 404)
    assert.equal((await json("/colorramps/slope-plantopo")).id, "slope-plantopo", "the JSON stays")

    // Tiles: the address, the old /tiles/{z}/{x}/{y} and titiler's tile
    // addresses gone, and the modes refused on each.
    const tilePath = "/2/2/1.png?modes=slope&background=none"
    const fresh = await get(`/terrain-tiles${tilePath}`)
    assert.equal(fresh.status, 200, await fresh.clone().text().catch(() => ""))
    assert.equal(fresh.headers.get("content-type"), "image/png")
    assert.equal(fresh.headers.get("deprecation"), null)
    assert.equal((await get(`/tiles${tilePath}`)).status, 404, "the old /tiles/{z}/{x}/{y} is removed")
    const titiler = await get(`/tiles/WebMercatorQuad${tilePath}`)
    assert.equal(titiler.status, 404, "titiler's /tiles/WebMercatorQuad is removed"); assert.match(await titiler.text(), /\/terrain-tiles\//)
    assert.equal((await get("/tiles/WebMercatorQuad/2/2/1.pbf?modes=contours")).status, 404)
    assert.equal((await get("/tiles/WebMercatorQuad/2/2/1.png.stac.json?modes=slope")).status, 404)
    const wmqTj = await get("/WebMercatorQuad/tilejson.json?modes=slope")
    assert.equal(wmqTj.status, 404); assert.match(await wmqTj.text(), /\/tilejson\.json/)
    // /bbox: the answer of /render with bbox, width and height, its STAC
    // Item and Link header.
    const bboxRes = await get("/bbox/7.6,45.95,7.7,46/300x200.png?modes=slope")
    assert.equal(bboxRes.status, 200, await bboxRes.clone().text()); assert.equal(bboxRes.headers.get("content-type"), "image/png")
    const viaRender = await get("/render.png?modes=slope&bbox=7.6,45.95,7.7,46&width=300&height=200")
    assert.deepEqual(Buffer.from(await bboxRes.arrayBuffer()), Buffer.from(await viaRender.arrayBuffer()), "/bbox draws what /render?bbox draws")
    assert.match(bboxRes.headers.get("link"), /\/bbox\/7\.6,45\.95,7\.7,46\/300x200\.png\.stac\.json\?modes=slope>; rel="describedby"/)
    const bboxTif = await get("/bbox/7.6,45.95,7.7,46/200x200.tif?modes=slope")
    assert.equal(bboxTif.status, 200); assert.equal(bboxTif.headers.get("x-tv-value-unit"), "degree")
    const bboxItem = await get("/bbox/7.6,45.95,7.7,46/200x200.tif.stac.json?modes=slope")
    assert.equal(bboxItem.status, 200)
    const bi = await bboxItem.json(); assertStacItem(bi); assert.deepEqual(bi.bbox, [7.6, 45.95, 7.7, 46])
    // /bbox/.../stats.json: the values of the .tif, summed up.
    const statsRes = await get("/bbox/7.6,45.95,7.7,46/stats.json?modes=slope&width=200&above=30,45&below=10&percentiles=50,90&bins=9&histogramMin=0&histogramMax=90")
    assert.equal(statsRes.status, 200, await statsRes.clone().text()); assert.match(statsRes.headers.get("content-type"), /application\/json/)
    const st = await statsRes.json()
    assert.equal(st.mode, "slope"); assert.equal(st.unit, "degree"); assert.equal(st.width, 200); assert.equal(st.count, st.width * st.height)
    assert.equal(st.valid, st.count); assert.equal(st.validShare, 1)
    assert.ok(st.min >= 0 && st.max <= 90 && st.min <= st.percentiles["50"] && st.percentiles["50"] <= st.percentiles["90"] && st.percentiles["90"] <= st.max)
    assert.ok(st.mean > 10 && st.mean < 60, `mean slope near the Matterhorn: ${st.mean}`)
    assert.ok(st.pixelSizeM > 30 && st.pixelSizeM < 45, `a pixel of ${st.pixelSizeM} m`)
    assert.equal(st.histogram.counts.length, 9); assert.equal(st.histogram.counts.reduce((a, b) => a + b, 0) + st.histogram.under + st.histogram.over, st.valid)
    assert.deepEqual(st.above.map((a) => a.threshold), [30, 45]); assert.ok(st.above[0].share > st.above[1].share && st.above[1].share > 0)
    assert.ok(st.below[0].share > 0 && st.below[0].share < 1)
    // The same numbers as the GeoTIFF of the box.
    {
      const { fromArrayBuffer } = await import("geotiff")
      const tif = await (await fromArrayBuffer(await (await get("/bbox/7.6,45.95,7.7,46/200x200.tif?modes=slope")).arrayBuffer())).getImage()
      const [band] = await tif.readRasters()
      assert.equal(band.length, st.count)
      let sum = 0, over = 0
      for (const v of band) { sum += v; if (v > 30) over++ }
      assert.ok(Math.abs(sum / band.length - st.mean) < 1e-3, "the mean of the GeoTIFF"); assert.equal(over, st.above[0].count)
    }
    const byRes = await (await get("/bbox/7.6,45.95,7.7,46/stats.json?modes=elevation&resolution=50&bins=0")).json()
    assert.ok(Math.abs(byRes.pixelSizeM - 50) < 0.5, `resolution=50 gives pixels of ${byRes.pixelSizeM} m`); assert.equal(byRes.histogram, null); assert.equal(byRes.unit, "m")
    assert.equal((await get("/bbox/7.6,45.95,7.7,46/stats.json?modes=slope,aspect")).status, 400, "one mode at a time")
    assert.equal((await get("/bbox/7.6,45.95,7.7,46/stats.json?modes=hillshade")).status, 400, "a mode with values")
    assert.equal((await get("/bbox/7.6,45.95,7.7,46/stats.json?modes=slope&percentiles=150")).status, 400)
    assert.equal((await get("/bbox/7.6,45.95,7.7,46/stats.json?modes=slope&above=x")).status, 400)
    // The metric local relief model: scales without weights take the default
    // weights (until 2026-12-25 the first scale was silenced: an empty list of
    // weights read as one weight of 0), and it is not one scale alone.
    {
      const lrmTif = async (q) => Buffer.from(await (await get(`/terrain-tiles/12/2126/1460.tif?modes=lrm&lrmMethod=gaussian&${q}`)).arrayBuffer())
      const [two, weighted, one] = [await lrmTif("lrmScalesM=150,300"), await lrmTif("lrmScalesM=150,300&lrmScaleWeights=0.45,0.35"), await lrmTif("lrmScalesM=300")]
      assert.ok(two.equals(weighted), "two scales without weights: the default weights")
      assert.ok(!two.equals(one), "two scales are not the last one alone")
    }
    assert.equal((await get("/bbox/7.6,45.95/300x200.png")).status, 400, "a box is four numbers")
    assert.equal((await get("/bbox/7.6,45.95,7.7,46/300.png")).status, 404)

    // Quantized mesh: layer.json and a tile of Mapterhorn, gzipped on
    // request, normals by the Accept header, the bounds of the grid.
    const layer = await json("/quantized-mesh/mapterhorn/layer.json?error=0.5")
    assert.match(layer.description, /WGS84 ellipsoid/)
    assert.match((await json("/quantized-mesh/mapterhorn/layer.json?heights=orthometric")).description, /sea level/)
    assert.equal((await get("/quantized-mesh/mapterhorn/layer.json?heights=geoid")).status, 400)
    assert.equal(layer.format, "quantized-mesh-1.0"); assert.equal(layer.scheme, "tms"); assert.deepEqual(layer.extensions, ["octvertexnormals"])
    assert.equal(layer.maxzoom, 17, "512 px tiles to z17: level 17"); assert.equal(layer.available.length, 18)
    assert.equal(layer.tiles[0], "{z}/{x}/{y}.terrain?error=0.5")
    const qmTile = await get("/quantized-mesh/mapterhorn/9/533/386.terrain", { headers: { accept: "application/vnd.quantized-mesh;extensions=octvertexnormals,application/octet-stream;q=0.9", "accept-encoding": "gzip" } })
    assert.equal(qmTile.status, 200, await qmTile.clone().text())
    assert.match(qmTile.headers.get("content-type"), /^application\/vnd\.quantized-mesh/); assert.equal(qmTile.headers.get("access-control-allow-origin"), "*")
    assert.match(qmTile.headers.get("cache-control"), /max-age/)
    const { decodeTile } = await import("./quantized-mesh.mjs")
    const alps = decodeTile(new Uint8Array(await qmTile.arrayBuffer())) // fetch has gunzipped it
    assert.ok(alps.vertexCount > 100 && alps.extensions.vertexNormals?.length === 2 * alps.vertexCount)
    assert.ok(alps.header.maxHeight > 3000 && alps.header.minHeight < 2000, `Alps ${alps.header.minHeight}..${alps.header.maxHeight}`)
    const raw = await new Promise((ok, fail) => import("node:http").then((h) => h.get(`${base}/quantized-mesh/mapterhorn/9/533/386.terrain`, { headers: { "accept-encoding": "gzip" } }, (res) => { res.resume(); ok(res) }).on("error", fail)))
    assert.equal(raw.headers["content-encoding"], "gzip"); assert.match(raw.headers.vary, /Accept-Encoding/)
    assert.equal((await get("/quantized-mesh/mapterhorn/1/4/0.terrain")).status, 404, "level 1 has 4 x 2 tiles")
    assert.equal((await get("/quantized-mesh/mapterhorn/0/0/0.terrain?mesher=nope")).status, 400)
    assert.equal((await get("/quantized-mesh/mapterhorn/0/0/0.terrain?maxTriangles=1")).status, 400)
    // Kept gzipped: a client that takes no gzip gets the tile inflated.
    const plain = await new Promise((ok, fail) => import("node:http").then((h) => h.get(`${base}/quantized-mesh/mapterhorn/9/533/386.terrain`, (res) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => ok({ res, body: Buffer.concat(c) })) }).on("error", fail)))
    assert.equal(plain.res.headers["content-encoding"], undefined)
    assert.equal(decodeTile(new Uint8Array(plain.body)).vertexCount, alps.vertexCount)
    assert.equal((await get("/quantized-mesh/mapbox/layer.json")).status, process.env.TV_MAPBOX_KEY ? 200 : 400, "a keyed source needs its key")
    assert.equal((await get("/quantized-mesh/custom/layer.json?terrainSource=https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png")).status, 200)
    assert.equal((await get("/quantized-mesh/mapterhorn/9/533/386.terrain", { method: "OPTIONS", headers: { origin: "http://x", "access-control-request-method": "GET", "access-control-request-headers": "accept" } })).status, 204)
    // titiler's parameter names are still read.
    assert.equal((await get("/terrain-tiles/2/2/1.png?algorithm=slope")).status, 200)
    const vec = await get("/terrain-tiles/2/2/1.pbf?modes=contours")
    assert.equal(vec.status, 200); assert.equal(vec.headers.get("content-type"), "application/vnd.mapbox-vector-tile")
    assert.equal((await get("/tiles/2/2/1.pbf?modes=contours")).status, 404)
    const tif = await get("/terrain-tiles/2/2/1.tif?modes=slope")
    assert.equal(tif.status, 200); assert.equal(tif.headers.get("x-tv-value-unit"), "degree")
    assert.equal((await get("/terrain-tiles/2/2/1.png?modes=hillshade,basemap")).status, 400)
    assert.equal((await get("/basemap-tiles/2/2/1.jpg?modes=slope&imagerySource=wayback")).status, 400)
    assert.equal((await get("/basemap-tiles/2/2/1.tif")).status, 404)
    // Every raster answer names its STAC Item; the item validates.
    const link = tif.headers.get("link")
    assert.match(link, /^<.+\/terrain-tiles\/2\/2\/1\.tif\.stac\.json\?modes=slope>; rel="describedby"/)
    assert.match(fresh.headers.get("link"), /\/terrain-tiles\/2\/2\/1\.png\.stac\.json\?modes=slope&background=none>/)
    assert.match(tif.headers.get("access-control-expose-headers"), /\blink\b/)
    const itemRes = await get(link.match(/^<([^>]+)>/)[1].replace(/^https?:\/\/[^/]+/, ""))
    assert.equal(itemRes.status, 200); assert.equal(itemRes.headers.get("content-type"), "application/geo+json")
    const item = await itemRes.json()
    assertStacItem(item)
    assert.equal(item.assets.data.href, `${base}/terrain-tiles/2/2/1.tif?modes=slope`)
    assertStacItem(await (await get("/render.tif.stac.json?modes=slope&bbox=7.6,45.95,7.7,46")).json())
    assert.equal((await get("/terrain-tiles/2/2/1.pbf.stac.json")).status, 404)
    const tj = await json("/tilejson.json?modes=slope")
    assert.ok(tj.tiles[0].startsWith(`${base}/terrain-tiles/{z}/{x}/{y}.png?`))
    assert.ok((await json("/tilejson.json?modes=basemap&imagerySource=wayback")).tiles[0].startsWith(`${base}/basemap-tiles/`))
    // The QGIS project asks the new addresses only.
    const qgz = Buffer.from(await (await get("/qgis.qgz?showRasterBasemap=true&imagerySource=wayback")).arrayBuffer())
    const { inflateRawSync } = await import("node:zlib")
    const qgs = inflateRawSync(qgz.subarray(30 + qgz.readUInt16LE(26), 30 + qgz.readUInt16LE(26) + qgz.readUInt32LE(18))).toString()
    assert.ok(qgs.includes("/terrain-tiles/") && qgs.includes("/basemap-tiles/"))
    assert.ok(!/localhost:\d+\/tiles\//.test(decodeURIComponent(qgs)), "no old /tiles address in the project")
  } finally {
    server.close()
  }
}

// Local files (files.mjs): a GeoTIFF in UTM 32N registered, read by the
// app's VRT reader over loopback, the refusals, the roots. Offline: the
// file is a plane written here (z = 1000 + 0.05 E + 0.02 N, metres), its
// slope 3.08 degrees everywhere.
{
  const os = await import("node:os")
  const path = await import("node:path")
  const fs = await import("node:fs")
  const { writeArrayBuffer } = await import("geotiff")
  const { start } = await import("./server.mjs")
  const files = await import("./files.mjs")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-files-"))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "tv-files-out-"))
  const W = 200, H = 200, PX = 30, E0 = 340000, N0 = 5080000
  const plane = new Float32Array(W * H).map((_, i) => 1000 + 0.05 * (i % W) * PX + 0.02 * (H - 1 - Math.floor(i / W)) * PX)
  for (let j = 90; j < 110; j++) for (let i = 90; i < 110; i++) plane[j * W + i] = -9999 // a hole
  const tiff = (values) => Buffer.from(writeArrayBuffer(values, {
    width: W, height: H, BitsPerSample: [32], SampleFormat: [3], SamplesPerPixel: 1,
    ModelPixelScale: [PX, PX, 0], ModelTiepoint: [0, 0, 0, E0, N0, 0],
    GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32632, GDAL_NODATA: "-9999",
  }))
  const tif = path.join(dir, "plane.tif")
  fs.writeFileSync(tif, tiff(plane))
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a raster")
  fs.writeFileSync(path.join(dir, "fake.tif"), "not a TIFF at all")
  fs.writeFileSync(path.join(outside, "far.tif"), tiff(plane))
  const vrtOf = (src, rel) => `<VRTDataset rasterXSize="${W}" rasterYSize="${H}"><SRS>EPSG:32632</SRS><GeoTransform>${E0}, ${PX}, 0, ${N0}, 0, -${PX}</GeoTransform>` +
    `<VRTRasterBand dataType="Float32" band="1"><NoDataValue>-9999</NoDataValue><SimpleSource><SourceFilename relativeToVRT="${rel ? 1 : 0}">${src}</SourceFilename>` +
    `<SourceBand>1</SourceBand><SrcRect xOff="0" yOff="0" xSize="${W}" ySize="${H}"/><DstRect xOff="0" yOff="0" xSize="${W}" ySize="${H}"/></SimpleSource></VRTRasterBand></VRTDataset>`
  fs.writeFileSync(path.join(dir, "plane.vrt"), vrtOf("plane.tif", true))
  fs.writeFileSync(path.join(dir, "escape.vrt"), vrtOf(path.join(outside, "far.tif"), false))
  fs.writeFileSync(path.join(dir, "climb.vrt"), vrtOf(`../${path.basename(outside)}/far.tif`, true))

  const server = start(0)
  await new Promise((ok) => server.once("listening", ok))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (body, headers = {}) => fetch(`${base}/files`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
  const tifValues = async (q, z, x, y) => {
    const r = await fetch(`${base}/terrain-tiles/${z}/${x}/${y}.tif?compression=none&${q}`)
    assert.equal(r.status, 200, `${q} ${z}/${x}/${y}: ${r.status} ${r.status !== 200 ? await r.text() : ""}`)
    const { fromArrayBuffer } = await import("geotiff")
    return (await (await (await fromArrayBuffer(await r.arrayBuffer())).getImage()).readRasters())[0]
  }
  try {
    // Refused: a relative path, nothing there, not a raster by name or by
    // content, from a web page, not JSON.
    for (const [body, status] of [[{ path: "plane.tif" }, 400], [{ path: path.join(dir, "none.tif") }, 404], [{ path: path.join(dir, "notes.txt") }, 400],
      [{ path: path.join(dir, "fake.tif") }, 400], [{}, 400], [{ path: dir }, 400]]) {
      const r = await post(body)
      assert.equal(r.status, status, `${JSON.stringify(body)}: ${await r.text()}`)
    }
    assert.equal((await post({ path: tif }, { origin: "https://example.com" })).status, 403, "a web page's request")
    assert.equal((await fetch(`${base}/files`, { method: "POST", headers: { "content-type": "text/plain" }, body: tif })).status, 415, "not JSON")
    assert.equal((await fetch(`${base}/files`)).status, 405)
    // Registered: an id, stable while the file is unchanged.
    const reg = await (await post({ path: tif })).json()
    assert.match(reg.source, /^file:[0-9a-f]{32}$/)
    assert.equal((await (await post({ path: tif })).json()).id, reg.id, "the same file, the same id")
    // Nothing of a file is served over HTTP, under any address.
    for (const p of [`/files/${reg.id}`, `/files/${reg.id}/source.vrt`, `/files/${reg.id}/0.tif`, `/files/${reg.id}/..%2F..%2Fplane.tif`,
      `/files/${reg.id}/../../etc/passwd`, `/files/${"0".repeat(32)}/0.tif`, "/files/x/0.tif"]) {
      const r = await fetch(base + p)
      assert.ok(r.status === 404 || r.status === 405, `${p}: ${r.status}`)
      assert.ok(!/^(II|MM)/.test(await r.text()), p)
    }
    // The reader's side, in this process: its VRT and its bytes by range,
    // only the entry's own names.
    const vrt = await (await fetch(`tvfile://${reg.id}/source.vrt`)).text()
    assert.match(vrt, /<SRS>EPSG:32632<\/SRS>/)
    assert.ok(vrt.includes(`tvfile://${reg.id}/0.tif`))
    assert.ok(!vrt.includes(dir), "no path of this machine in the VRT")
    const part = await fetch(`tvfile://${reg.id}/0.tif`, { headers: { range: "bytes=0-7" } })
    assert.equal(part.status, 206); assert.ok(["II", "MM"].includes(Buffer.from(await part.arrayBuffer()).subarray(0, 2).toString()), "a TIFF header")
    for (const u of [`tvfile://${reg.id}/1.tif`, `tvfile://${reg.id}/../plane.tif`, `tvfile://${"0".repeat(32)}/0.tif`]) {
      assert.equal((await fetch(u)).status, 404, u)
    }
    // Read as a terrain source: the plane's elevation and slope, the hole
    // and the outside of the raster no data.
    const elev = await tifValues(`modes=elevation&terrainSource=${reg.source}`, 14, 8509, 5839)
    const finite = Array.from(elev).filter(Number.isFinite)
    assert.ok(finite.length > 0.9 * elev.length, `${finite.length} of ${elev.length} pixels with data`)
    assert.ok(finite.every((v) => v > 1000 && v < 1420), "the plane's range")
    const slope = Array.from(await tifValues(`modes=slope&terrainSource=${reg.source}`, 14, 8509, 5839)).filter(Number.isFinite).sort((a, b) => a - b)
    const median = slope[slope.length >> 1]
    // Slope is packed in 0.1 degree steps, floored: 3.08 reads 3.0.
    assert.ok(Math.abs(median - 3.082) < 0.15, `the plane's slope: ${median}`)
    const edge = await tifValues(`modes=elevation&terrainSource=${reg.source}`, 13, 4253, 2919)
    assert.ok(Array.from(edge).some(Number.isNaN) && Array.from(edge).some(Number.isFinite), "the raster's edge: data and no data")
    // A VRT with a relative source: the same elevation.
    const regVrt = await (await post({ path: path.join(dir, "plane.vrt") })).json()
    assert.equal(regVrt.type, "vrt")
    const elev2 = await tifValues(`modes=elevation&terrainSource=${regVrt.source}`, 14, 8509, 5839)
    assert.ok(elev.every((v, i) => (Number.isNaN(v) && Number.isNaN(elev2[i])) || Math.abs(v - elev2[i]) < 1e-3), "the VRT reads as the GeoTIFF")
    // Roots: outside them, refused, and so is a VRT whose source escapes them.
    process.env.TV_FILE_ROOTS = dir
    try {
      assert.equal((await post({ path: path.join(outside, "far.tif") })).status, 403, "outside the roots")
      assert.equal((await post({ path: path.join(dir, "escape.vrt") })).status, 403, "a VRT's absolute source outside the roots")
      assert.equal((await post({ path: path.join(dir, "climb.vrt") })).status, 403, "a VRT's ../ source outside the roots")
      assert.equal((await post({ path: tif })).status, 200, "inside the roots")
    } finally {
      delete process.env.TV_FILE_ROOTS
    }
    process.env.TV_LOCAL_FILES = "off"
    assert.equal((await post({ path: tif })).status, 403, "turned off")
    delete process.env.TV_LOCAL_FILES
    // Changed on disk: its id answers no more until registered again.
    fs.appendFileSync(tif, Buffer.alloc(16))
    assert.equal((await fetch(`tvfile://${reg.id}/0.tif`)).status, 404, "a changed file is not read")
    assert.equal((await fetch(`${base}/terrain-tiles/14/8509/5839.tif?modes=elevation&terrainSource=${reg.source}`)).status, 400, "nor drawn")
    assert.notEqual((await (await post({ path: tif })).json()).id, reg.id, "a changed file, a new id")
    assert.equal((await fetch(`${base}/files/${reg.id}`, { method: "DELETE" })).status, 204, "forgotten")
    assert.equal((await fetch(`${base}/files/${reg.id}`, { method: "DELETE" })).status, 404, "forgotten already")
    console.log(`local files: registered, read as a source (slope ${median.toFixed(3)} degrees on the plane), refusals ok`)
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
    fs.rmSync(files.registryPath(), { force: true })
  }
}

// The relief modes' cost (network: Mapterhorn). A 256 px tile at z12 reads
// one quarter of a 512 px source tile: its protocol (the sky view factor's
// kernel) runs once for that source tile, not for the four the bilinear
// margin used to reach into, and the neighbour in the same source tile, or
// the same mode's values, are answered from the protocol tile cache. Until
// 2026-11-25 a tile cost four kernels (1.3 s at r = 32 on a laptop, now
// 0.35 s, the neighbour 15 ms): the times are lenient, the run counts exact.
{
  const { drawCase } = await import("./bench-direct.mjs")
  const { protocolCacheStats } = await import("./direct.mjs")
  await drawCase("hillshade", [12, 2124, 1458]) // the elevation, the code warmed up
  await drawCase("hillshade", [12, 2125, 1458])
  const before = protocolCacheStats()
  let t0 = performance.now()
  const png = await drawCase("svf32", [12, 2124, 1458])
  const first = performance.now() - t0
  assert.equal(png.subarray(1, 4).toString(), "PNG")
  assert.equal(protocolCacheStats().runs - before.runs, 1, "one kernel run for one tile")
  t0 = performance.now()
  await drawCase("svf32", [12, 2125, 1458])
  const neighbour = performance.now() - t0
  const tif = await drawCase("svf8.tif", [12, 2124, 1458])
  assert.equal(tif.readUInt16LE(2), 42, "a GeoTIFF")
  await drawCase("svf8", [12, 2124, 1458])
  assert.equal(protocolCacheStats().runs - before.runs, 2, "the neighbour from the cache; the r = 8 values and picture share one run")
  assert.ok(first < 2000, `a sky view factor tile (r = 32) took ${Math.round(first)} ms`)
  assert.ok(neighbour < 500, `its neighbour in the same source tile took ${Math.round(neighbour)} ms`)
  console.log(`sky view factor r = 32: ${Math.round(first)} ms, the neighbour ${Math.round(neighbour)} ms`)
  // One elevation cache for every mode (dem.mjs, 2026-12-02): the protocol
  // modes (slope, curvature, LRM...) read the tiles the hillshade decoded,
  // none decoded again. Until then they fetched and decoded their own copy.
  const { demCacheStats } = await import("./dem.mjs")
  const d0 = demCacheStats()
  for (const c of ["slope", "curvature", "tpi", "openness"]) await drawCase(c, [12, 2124, 1458])
  const d1 = demCacheStats()
  assert.equal(d1.loads - d0.loads, 0, "the protocol modes decode no tile of their own")
  assert.ok(d1.hits - d0.hits >= 4, "they read the shared cache")
}

// Building shadows: a tower on its podium (two overlapping parts, as
// OpenFreeMap has them) keeps both roofs lit. The roofs were cut out with
// one even-odd path, so the tower's roof, covered twice, stayed shaded.
{
  const { buildingShadowSvg } = await import("./direct.mjs")
  const sharp = (await import("sharp")).default
  const Z = 14, n = 2 ** Z, tx = 4825, ty = 6156
  // Outer rings wound as lib/building-tiles.ts keeps them (MVT: clockwise, y down).
  const box = (a, b, c, d) => [[[(tx + a) / n, (ty + b) / n], [(tx + c) / n, (ty + b) / n], [(tx + c) / n, (ty + d) / n], [(tx + a) / n, (ty + d) / n], [(tx + a) / n, (ty + b) / n]]]
  const tile = [{ rings: box(0.3, 0.3, 0.7, 0.7), height: 20 }, { rings: box(0.45, 0.45, 0.55, 0.55), height: 200 }]
  const source = { polygons: async () => tile }
  // The z14 tile as 512 px (map zoom 14), the sun in the south-east, low.
  const size = 512, world = size * n
  const svg = await buildingShadowSvg({}, { illuminationDir: 135, illuminationAlt: 30, buildingShadowOpacity: 1 }, { world, x0: tx * size, y0: ty * size, width: size, height: size }, source)
  const alpha = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel(3).raw().toBuffer()
  const at = (u, v) => alpha[Math.floor(v * size) * size + Math.floor(u * size)]
  assert.equal(at(0.5, 0.5), 0, "the tower's roof is lit")
  assert.equal(at(0.4, 0.4), 0, "the podium's roof in the tower's shadow is lit (flat ground, as the map and the QGIS port)")
  assert.equal(at(0.65, 0.65), 0, "the podium's roof is lit")
  assert.equal(at(0.29, 0.29), 255, "the ground north-west of the podium is shaded")
  assert.equal(at(0.8, 0.8), 0, "the ground south-east of it is lit")
  let lit = 0, foot = 0
  for (let v = 0.3; v < 0.7; v += 1 / size) for (let u = 0.3; u < 0.7; u += 1 / size) { foot++; if (at(u + 0.5 / size, v + 0.5 / size) === 0) lit++ }
  assert.ok(lit / foot > 0.99, `${((100 * lit) / foot).toFixed(1)} % of the roofs lit`)
}

// The building shadows' source (buildings.mjs): what buildingShadowSource
// names (a Library id, an address with its layer and height field, one JSON
// value, a registered GeoJSON), the refusals, a raised part, and a GeoJSON's
// polygons swept. Offline: the Library entries are read, none is fetched.
{
  const os = await import("node:os")
  const path = await import("node:path")
  const fs = await import("node:fs")
  const A = await import("./generated/app-render.mjs")
  const { describeBuildingSource, buildingSources, openBuildings } = await import("./buildings.mjs")
  const { buildingShadowSvg } = await import("./direct.mjs")
  const files = await import("./files.mjs")
  const sharp = (await import("sharp")).default
  const listed = buildingSources(A)
  assert.ok(listed.some((x) => x.id === "overture-buildings" && x.type === "pmtiles" && x.heightField === "height" && x.partLayers?.[0] === "building_part"), "/building-sources lists Overture with its fields")
  assert.equal(listed.filter((x) => x.default).map((x) => x.id).join(), "osm-buildings-openfreemap", "one default, OpenFreeMap's")
  assert.ok(listed.every((x) => x.heightField && x.sourceLayers?.length && x.type !== "style"), "only sources with heights and layers")
  assert.equal(describeBuildingSource(A, {}).entry.id, "osm-buildings-openfreemap")
  assert.equal(describeBuildingSource(A, { buildingShadowSource: "overture-buildings" }).entry.id, "overture-buildings")
  assert.equal(describeBuildingSource(A, { buildingShadowSource: "custom-1234" }).entry.id, "osm-buildings-openfreemap", "an id the service does not know: the default, as the app")
  const pm = describeBuildingSource(A, { buildingShadowSource: "https://example.com/b.pmtiles", buildingShadowLayer: "bati, parts", buildingShadowHeightField: "hauteur", buildingShadowFloorsField: "etages" }).entry
  assert.deepEqual([pm.type, pm.sourceLayers, pm.heightField, pm.floorsField], ["pmtiles", ["bati", "parts"], "hauteur", "etages"])
  assert.ok(A.isBuildingSource(pm), "an address with its layer and field is a building source of the app's reader")
  assert.equal(describeBuildingSource(A, { buildingShadowSource: "https://example.com/{z}/{x}/{y}.pbf" }).entry.type, "mvt")
  assert.equal(describeBuildingSource(A, { buildingShadowSource: "https://example.com/tiles.json" }).entry.type, "tilejson")
  assert.equal(describeBuildingSource(A, { buildingShadowSource: "https://example.com/t", buildingShadowType: "pmtiles" }).entry.type, "pmtiles")
  const js = describeBuildingSource(A, { buildingShadowSource: JSON.stringify({ url: "pmtiles://https://example.com/b.pmtiles", sourceLayers: ["a"], heightField: "h", partLayers: ["p"], hasPartsField: "has_parts", maxzoom: 13 }) }).entry
  assert.deepEqual([js.url, js.sourceLayers, js.heightField, js.partLayers, js.maxzoom], ["https://example.com/b.pmtiles", ["a"], "h", ["p"], 13])
  assert.notEqual(js.id, pm.id, "the reader's key follows the address, the layers and the fields")
  assert.equal(describeBuildingSource(A, { buildingShadowSource: "https://example.com/b.pmtiles", buildingShadowLayer: "bati, parts", buildingShadowHeightField: "hauteur", buildingShadowFloorsField: "etages" }).entry.id, pm.id)
  for (const bad of ["http://example.com/b.pmtiles", "file:///etc/passwd", "{not json", "{\"url\":\"ftp://x/y\"}"]) {
    assert.throws(() => describeBuildingSource(A, { buildingShadowSource: bad }), (e) => e.status === 400, bad)
  }
  assert.throws(() => describeBuildingSource(A, { buildingShadowSource: "https://example.com/t", buildingShadowType: "geojson" }), (e) => e.status === 400)
  assert.throws(() => describeBuildingSource(A, { buildingShadowSource: "file:" + "0".repeat(32) }), (e) => e.status === 404, "a file nobody registered")

  // A raised part (base 100 m, top 110 m) shades a band away from its
  // footprint and leaves the ground under it lit; the sun in the south.
  const Z = 14, n = 2 ** Z, tx = 4825, ty = 6156, size = 512, world = size * n
  const box = (a, b, c, d) => [[[(tx + a) / n, (ty + b) / n], [(tx + c) / n, (ty + b) / n], [(tx + c) / n, (ty + d) / n], [(tx + a) / n, (ty + d) / n], [(tx + a) / n, (ty + b) / n]]]
  const alphaOf = async (svg) => { const a = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel(3).raw().toBuffer(); return (u, v) => a[Math.floor(v * size) * size + Math.floor(u * size)] }
  const rect = { world, x0: tx * size, y0: ty * size, width: size, height: size }
  const sun = { illuminationDir: 180, illuminationAlt: 45, buildingShadowOpacity: 1 }
  const tileM = 40075016.686 / n / Math.cosh(Math.PI * (1 - (2 * (ty + 0.5)) / n))
  let at = await alphaOf(await buildingShadowSvg({}, sun, rect, { polygons: async () => [{ rings: box(0.45, 0.8, 0.55, 0.85), height: 110, base: 100 }] }))
  assert.equal(at(0.5, 0.825), 0, "the ground under a raised part is lit")
  assert.equal(at(0.5, 0.825 - 105 / tileM), 255, "its shadow falls 100 to 110 m north of it")
  assert.equal(at(0.5, 0.825 - 50 / tileM), 0, "and not in between")
  // A wall along a tile's clip line (flagged by the reader) is not swept.
  const cutRing = [new Uint8Array([0, 0, 0, 1, 0])] // the edge ending at vertex 3: the south side
  at = await alphaOf(await buildingShadowSvg({}, { ...sun, illuminationDir: 0 }, rect, { polygons: async () => [{ rings: box(0.45, 0.4, 0.55, 0.5), cuts: cutRing, height: 30 }] }))
  const whole = await alphaOf(await buildingShadowSvg({}, { ...sun, illuminationDir: 0 }, rect, { polygons: async () => [{ rings: box(0.45, 0.4, 0.55, 0.5), height: 30 }] }))
  assert.equal(whole(0.5, 0.5 + 15 / tileM), 255, "a building's shadow south of it, the sun in the north")
  assert.equal(at(0.5, 0.5 + 20 / tileM), 255, "with its south wall on a clip line, the other walls and the roof outline still shade")

  // A registered GeoJSON: longitude and latitude, either winding, a height
  // field of the user's choice; no terrain source.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-buildings-"))
  const lon = (u) => (u / n) * 360 - 180, lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI
  const ll = (a, b, c, d, flip) => { const r = [[lon(tx + a), lat(ty + d)], [lon(tx + c), lat(ty + d)], [lon(tx + c), lat(ty + b)], [lon(tx + a), lat(ty + b)], [lon(tx + a), lat(ty + d)]]; return [flip ? r.reverse() : r] }
  const file = path.join(dir, "bati.geojson")
  fs.writeFileSync(file, JSON.stringify({ type: "FeatureCollection", features: [
    { type: "Feature", properties: { height: 30, toit: 60 }, geometry: { type: "Polygon", coordinates: ll(0.45, 0.4, 0.55, 0.5) } },
    { type: "Feature", properties: { height: "12.5" }, geometry: { type: "MultiPolygon", coordinates: [ll(0.1, 0.1, 0.15, 0.15, true)] } },
    { type: "Feature", properties: { height: null, etages: 5 }, geometry: { type: "Polygon", coordinates: ll(0.8, 0.8, 0.85, 0.85) } },
    { type: "Feature", properties: { height: 20 }, geometry: { type: "Point", coordinates: [lon(tx + 0.5), lat(ty + 0.5)] } },
  ] }))
  fs.writeFileSync(path.join(dir, "fake.geojson"), "not json at all")
  assert.throws(() => files.registerFile(path.join(dir, "fake.geojson")), (e) => e.status === 400, "a .geojson that is not JSON is refused")
  const reg = files.registerFile(file)
  assert.equal(reg.type, "geojson")
  assert.equal(files.fileSourceEntry(reg.source), null, "a GeoJSON is no terrain source")
  const src = await openBuildings(A, { buildingShadowSource: reg.source })
  let polys = await src.polygons(0, 0, 1, 1)
  assert.deepEqual(polys.map((p) => p.height).sort((a, b) => a - b), [12.5, 30], "polygons with a height: a number, a numeric string; a point and a missing height left out")
  const area = (ring) => { let a = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[i][1] + ring[j][1]); return a }
  assert.ok(polys.every((p) => area(p.rings[0]) > 0), "outer rings wound as a vector tile's, whichever way the file has them")
  assert.equal((await src.polygons(0, 0, (tx + 0.3) / n, (ty + 0.3) / n)).length, 1, "only the polygons over the rectangle")
  polys = await (await openBuildings(A, { buildingShadowSource: reg.source, buildingShadowHeightField: "toit", buildingShadowFloorsField: "etages" })).polygons(0, 0, 1, 1)
  assert.deepEqual(polys.map((p) => p.height).sort((a, b) => a - b), [16, 60], "another height field, floors times 3.2 m for a feature without one")
  at = await alphaOf(await buildingShadowSvg(A, { ...sun, illuminationDir: 0, buildingShadowSource: reg.source }, rect))
  assert.equal(at(0.5, 0.45), 0, "the GeoJSON building's roof is lit")
  assert.equal(at(0.5, 0.5 + 15 / tileM), 255, "its shadow south of it")
  assert.equal(at(0.5, 0.5 + 45 / tileM), 0, "30 m at 45 degrees: no further than 30 m")
  fs.writeFileSync(file, "{}")
  assert.throws(() => describeBuildingSource(A, { buildingShadowSource: reg.source }), (e) => e.status === 404, "a file changed since it was registered is not read")
  fs.rmSync(dir, { recursive: true, force: true })
}

// Google Earth historical: the Keyhole grid is plate carrée, a Mercator tile
// is cut from it row by row (ge-historical.mjs). Offline.
{
  const { keyholeRows, reprojectStrip, parseDate } = await import("./ge-historical.mjs")
  assert.deepEqual(parseDate("2014-09-12"), { year: 2014, month: 9, day: 12 })
  assert.deepEqual(parseDate(Date.UTC(2014, 8, 12)), { year: 2014, month: 9, day: 12 })
  assert.equal(parseDate(""), null); assert.throws(() => parseDate("soon"), /not a date/)
  // z1: the northern Mercator tile (0 to 85.05) lies in Keyhole row 1 (0 to 180); the southern in row 0.
  assert.deepEqual(keyholeRows(1, 0, 1), [1, 1]); assert.deepEqual(keyholeRows(1, 1, 1), [0, 0])
  // z3 y2 (66.5 to 40.98 N): Keyhole rows of 45 degrees, 4 (0 to 45) and 5 (45 to 90).
  assert.deepEqual(keyholeRows(3, 2, 3), [4, 5])
  // A strip whose red channel is its latitude (one row a degree, 90 at the
  // top): each output row must read the latitude of its own centre.
  const W = 4, H = 90, strip = Buffer.alloc(W * H * 4)
  for (let r = 0; r < H; r++) for (let i = 0; i < W; i++) { strip[(r * W + i) * 4] = 89.5 - r; strip[(r * W + i) * 4 + 3] = 255 }
  const out = reprojectStrip(strip, W, H, 90, 1, 3, 2, 8)
  const latOf = (j) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * ((2 + (j + 0.5) / 8) / 8)))) * 180) / Math.PI
  for (let j = 0; j < 8; j++) assert.ok(Math.abs(out[j * 8 * 4] - latOf(j)) <= 1, `row ${j}: ${out[j * 8 * 4]} for latitude ${latOf(j).toFixed(2)}`)
  assert.ok(out[0] - out[7 * 8 * 4] > 20 && out[3] === 255, "north at the top, opaque")
  // A missing Keyhole row stays transparent, and does not darken its neighbour.
  for (let r = 45; r < H; r++) for (let i = 0; i < W; i++) strip[(r * W + i) * 4 + 3] = 0
  const half = reprojectStrip(strip, W, H, 90, 1, 3, 2, 8)
  assert.equal(half[7 * 8 * 4 + 3], 0); assert.equal(half[3], 255)
}

// The imagery retiler (raster.mjs), offline: the transports read from an
// address, the requests made (the tile fetcher stubbed), reprojection.
{
  const R = await import("./raster.mjs")
  const dem = await import("./dem.mjs")
  const sharp = (await import("sharp")).default
  assert.equal(R.guessType("https://x/a.tif"), "cog"); assert.equal(R.guessType("https://x/a.vrt"), "vrt")
  assert.equal(R.guessType("pmtiles://https://x/a.pmtiles"), "pmtiles")
  assert.equal(R.guessType("https://x/arcgis/rest/services/A/MapServer/export?bbox={bbox-epsg-3857}"), "arcgis")
  assert.equal(R.guessType("https://x/wcs?service=WCS&request=GetCoverage"), "wcs")
  assert.equal(R.guessType("https://x/{z}/{x}/{y}.png"), "xyz")
  assert.equal(R.typeOf({ type: "wms", url: "https://x/ImageServer/exportImage?bbox={bbox-epsg-3857}" }), "arcgis", "a Library wms that is an ArcGIS export")
  assert.equal(R.typeOf({ type: "tms", url: "pmtiles://https://x/a.pmtiles/{z}/{x}/{y}" }), "pmtiles")
  assert.equal(R.whyNotRetile({ type: "tms", url: "localfoo://a/{z}/{x}/{y}" }), "the address is not http(s)")
  assert.equal(R.whyNotRetile({ type: "wms", url: "data.example.org/wms?SERVICE=WMS&REQUEST=GetMap&CRS=EPSG:3857&BBOX={bbox-epsg-3857}" }), null, "https:// left out, as the Library's WMS entries do")
  const color = async (r, g, b, size = 256) => sharp({ create: { width: size, height: size, channels: 3, background: { r, g, b } } }).png().toBuffer()
  const asked = []
  const answer = await color(200, 100, 50)
  dem.setTileFetcher(async (url) => { asked.push(url); return { status: 200, bytes: new Uint8Array(answer) } })
  try {
    const px = async (t) => (await sharp(t.bytes).raw().toBuffer({ resolveWithObject: true }))
    // XYZ, TMS rows flipped.
    let t = await R.rasterTile({ type: "tms", url: "https://t.test/{z}/{x}/{y}.png", scheme: "tms" }, { z: 3, x: 4, y: 2 })
    assert.equal(asked.pop(), "https://t.test/3/4/5.png")
    const p = await px(t); assert.deepEqual([...p.data.subarray(0, 4)], [200, 100, 50, 255])
    // Past the source's maxzoom: the parent tile, cut.
    await R.rasterTile({ type: "xyz", url: "https://t.test/{z}/{x}/{y}.png", maxzoom: 2 }, { z: 4, x: 8, y: 4 })
    assert.equal(asked.pop(), "https://t.test/2/2/1.png")
    // A WMS in EPSG:3857: exactly the tile asked, its size.
    asked.length = 0
    await R.rasterTile({ type: "wms", url: "https://w.test/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=a&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png" }, { z: 1, x: 1, y: 0, size: 512 })
    assert.match(asked[0], /BBOX=0,0,20037508.342789244,20037508.342789244&WIDTH=512&HEIGHT=512/)
    // A WMS 1.3.0 in EPSG:4326: lat, lon order, the tile's extent in degrees.
    asked.length = 0
    t = await R.rasterTile({ type: "wms", url: "https://w.test/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=a&CRS=EPSG:4326&BBOX=0,0,1,1&WIDTH=1&HEIGHT=1&FORMAT=image/png" }, { z: 10, x: 518, y: 352 })
    const bb = /BBOX=([^&]+)/.exec(asked[0])[1].split(",").map(Number)
    assert.ok(Math.abs(bb[1] - 2.109) < 0.01 && Math.abs(bb[0] - 48.69) < 0.02 && Math.abs(bb[2] - 48.92) < 0.02 && bb[2] > bb[0] && bb[3] > bb[1], `lat,lon order: ${bb}`)
    assert.deepEqual([...(await px(t)).data.subarray(0, 4)], [200, 100, 50, 255], "reprojected, still the colour")
    // An ArcGIS export: bbox and size, f=image.
    asked.length = 0
    await R.rasterTile({ type: "wms", url: "https://a.test/arcgis/rest/services/X/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32" }, { z: 0, x: 0, y: 0 })
    assert.match(asked[0], /size=256,256/); assert.match(asked[0], /f=image/)
    // WCS 2.0 with the app's marker: subsets and scaleSize, no BBOX.
    asked.length = 0
    await R.rasterTile({ type: "wcs", url: "https://c.test/wcs?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=c&SUBSETTINGCRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&__wcs2subset=X,Y,ij" }, { z: 0, x: 0, y: 0 })
    assert.match(asked[0], /subset=X\(/); assert.match(asked[0], /scaleSize=i\(256\),j\(256\)/); assert.doesNotMatch(asked[0], /BBOX|__wcs2/)
    // The geographic grid (epsg4326://): Mercator z reads level z - 1.
    asked.length = 0
    await R.rasterTile({ type: "tms", url: "epsg4326://https://g.test/tile/{z}/{y}/{x}" }, { z: 3, x: 4, y: 3 })
    assert.ok(asked.every((u) => u.startsWith("https://g.test/tile/2/")), asked.join(" "))
    // A tile outside the source's bounds is not asked.
    asked.length = 0
    assert.equal(await R.rasterTile({ type: "xyz", url: "https://t.test/{z}/{x}/{y}.png", bounds: [0, 0, 1, 1] }, { z: 3, x: 0, y: 0 }), null)
    assert.equal(asked.length, 0)
    // A georeferenced IIIF map (iiif.mjs): a 1024 px image over the box
    // lng 0..1, lat 0..1 (three control points, first order), masked to its
    // left half; the annotation and info.json by fetch, the tiles by the
    // shared fetcher.
    assert.equal(R.guessType("https://annotations.allmaps.org/maps/abc"), "iiif")
    assert.equal(R.typeOf({ type: "allmaps", url: "https://x/a.json" }), "iiif")
    assert.equal(R.whyNotRetile({ type: "iiif", url: "https://annotations.allmaps.org/maps/abc" }), null)
    const { annotationUrlOf, mapsOf } = await import("./iiif.mjs")
    assert.equal(annotationUrlOf("https://viewer.allmaps.org/?url=https%3A%2F%2Fannotations.allmaps.org%2Fmaps%2Fabc"), "https://annotations.allmaps.org/maps/abc")
    const ann = {
      type: "Annotation", motivation: "georeferencing",
      target: { type: "SpecificResource", source: { id: "https://i.test/iiif/img", type: "ImageService2", width: 1024, height: 1024 }, selector: { type: "SvgSelector", value: '<svg><polygon points="0,0 512,0 512,1024 0,1024" /></svg>' } },
      body: { type: "FeatureCollection", transformation: { type: "polynomial", options: { order: 1 } }, features: [[0, 0, 0, 1], [1024, 0, 1, 1], [0, 1024, 0, 0]].map(([px, py, lng, lat]) => ({ type: "Feature", properties: { resourceCoords: [px, py] }, geometry: { type: "Point", coordinates: [lng, lat] } })) },
    }
    assert.equal(mapsOf(ann)[0].type, "polynomial"); assert.equal(mapsOf(ann)[0].mask.length, 4)
    const info = { "@context": "http://iiif.io/api/image/2/context.json", "@id": "https://i.test/iiif/img", width: 1024, height: 1024, tiles: [{ width: 256, scaleFactors: [1, 2, 4] }] }
    const realFetch = globalThis.fetch
    globalThis.fetch = async (u) => {
      const s = String(u)
      if (s === "https://a.test/ann.json") return new Response(JSON.stringify(ann))
      if (s === "https://i.test/iiif/img/info.json") return new Response(JSON.stringify(info))
      return realFetch(u)
    }
    asked.length = 0
    dem.setTileFetcher(async (url) => { asked.push(url); return { status: 200, bytes: new Uint8Array(answer) } })
    try {
      // z9 tile 256/255: lng 0..0.703, lat 0..0.703: the left part masked in.
      t = await R.rasterTile({ type: "iiif", url: "https://a.test/ann.json" }, { z: 9, x: 256, y: 255 })
      assert.ok(asked.length > 0 && asked.every((u) => /^https:\/\/i\.test\/iiif\/img\/\d+,\d+,\d+,\d+\/\d+,\/0\/default\.jpg$/.test(u)), asked.join(" "))
      const q = await px(t)
      const at = (i, j) => [...q.data.subarray((j * 256 + i) * 4, (j * 256 + i) * 4 + 4)]
      assert.deepEqual(at(20, 128), [200, 100, 50, 255], "inside the mask: the image")
      // lng 0.5 is pixel 182 of 256 here: past it, outside the mask.
      assert.equal(at(230, 128)[3], 0, "outside the mask: transparent")
      // Far away: nothing asked.
      asked.length = 0
      assert.equal(await R.rasterTile({ type: "iiif", url: "https://a.test/ann.json" }, { z: 9, x: 10, y: 10 }), null)
      assert.equal(asked.length, 0)
    } finally { globalThis.fetch = realFetch }
    // An error page is no tile.
    dem.setTileFetcher(async () => ({ status: 200, bytes: new TextEncoder().encode("<ServiceException/>") }))
    assert.equal(await R.rasterTile({ type: "xyz", url: "https://t.test/e/{z}/{x}/{y}.png" }, { z: 1, x: 0, y: 0 }), null)
  } finally { dem.setTileFetcher(dem.fetchTileBytes) }
}

// The dated sources retiled without the browser (server.mjs
// datedRasterSource), offline: the tiles of a date named from the date alone.
{
  const { datedRasterSource } = await import("./server.mjs")
  const hls = await datedRasterSource("hls", "2023-06-15", 10, 518, 352)
  assert.match(hls.url, /^https:\/\//); assert.equal(hls.type, "xyz")
  const eox = await datedRasterSource("eox-s2", "2020", 12, 0, 0)
  assert.match(eox.url, /2020/)
  const bing = await datedRasterSource("bing", null, 3, 1, 1)
  assert.match(bing.url, /\{quadkey\}/, "Bing's current mosaic, by quadkey")
  assert.match((await datedRasterSource("planet", "2024-01-01", 3, 1, 1)).why, /key/)
  assert.match((await datedRasterSource("ge-historical", "2024-01-01", 3, 1, 1)).why, /basemap-tiles/)
  assert.match((await datedRasterSource("hls", null, 3, 1, 1)).why, /imageryDate/)
  assert.equal(await datedRasterSource("no-such-dated", "2024", 3, 1, 1), null)
  await assert.rejects(datedRasterSource("hls", "June 2023", 3, 1, 1), /YYYY-MM-DD/)
  // G-LiHT's scheme is read here (raster.mjs gliht), not refused.
  const R = await import("./raster.mjs")
  assert.equal(R.typeOf({ type: "tms", url: "gliht://Kuiic1_Apr2013/{z}/{x}/{y}" }), "gliht")
  assert.equal(R.whyNotRetile({ type: "tms", url: "gliht://Kuiic1_Apr2013/{z}/{x}/{y}" }), null)
}

// Planetary Computer's mosaics and a STAC catalog's day (dated-mosaics.mjs),
// offline: the window holding a date, the addresses, the mosaic's register
// and tiles (fetch stubbed), a day with no item.
{
  const { datedRasterSource } = await import("./server.mjs")
  const R = await import("./raster.mjs")
  const M = await import("./dated-mosaics.mjs")
  const sharp = (await import("sharp")).default
  // 3 June: the June window, not May's (whose tick, the 6th, is the newest before).
  const s2 = await datedRasterSource("cat-nat-mspc-s2", "2023-06-03", 12, 2074, 1409)
  assert.equal(s2.url, "pcmosaic://sentinel-2-l2a/{z}/{x}/{y}?from=2023-06-01&to=2023-06-30")
  assert.equal(s2.type, "pcmosaic"); assert.equal(s2.minzoom, 9); assert.equal(s2.maxzoom, 15)
  const ls = await datedRasterSource("cat-nat-mspc-landsat", "1990-09-30", 12, 2074, 1409)
  assert.equal(ls.url, "pcmosaic://landsat-c2-l2/{z}/{x}/{y}?from=1990-07-01&to=1990-09-30", "the last day of a quarter")
  assert.equal((await datedRasterSource("cat-nat-mspc-landsat", "1995", 12, 2074, 1409)).url, "pcmosaic://landsat-c2-l2/{z}/{x}/{y}?from=1995-01-01&to=1995-03-31", "a year: its first quarter")
  assert.equal(R.typeOf(s2), "pcmosaic"); assert.equal(R.whyNotRetile(s2), null)
  assert.match(R.whyNotRetile({ type: "pcmosaic", url: "pcmosaic://x/1/2/3" }), /pcmosaic:\/\//)
  const oam = await datedRasterSource("stac-maxar", "2023-02-09", 15, 19745, 12867)
  assert.deepEqual(oam, { url: "stacday://stac-maxar/{z}/{x}/{y}?date=2023-02-09", type: "stacday", tileSize: 256, maxzoom: 19 })
  assert.equal(R.whyNotRetile(oam), null)
  assert.match((await datedRasterSource("stac-oam", null, 15, 1, 1)).why, /imageryDate/)
  assert.deepEqual(M.parseStacDay(oam.url), { catalog: "stac-maxar", date: "2023-02-09", dayMs: Date.UTC(2023, 1, 9) })
  const realFetch = globalThis.fetch
  const tile = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 10, g: 120, b: 30 } } }).png().toBuffer()
  const asked = []
  globalThis.fetch = async (url, init) => {
    url = String(url); asked.push([url, init?.body ? JSON.parse(init.body) : null])
    if (url.endsWith("/mosaic/register")) return new Response(JSON.stringify({ searchid: `id${JSON.parse(init.body).filter.args[1]}` }), { status: 200 })
    // No scene at 10 % cloud here; one at 60 %.
    if (url.includes("/mosaic/id10/")) return new Response(null, { status: 204 })
    if (url.includes("/mosaic/id60/")) return new Response(tile, { status: 200 })
    // A STAC search: nothing that day.
    if (/\/search/.test(url)) return new Response(JSON.stringify({ type: "FeatureCollection", features: [], links: [] }), { status: 200 })
    return new Response(null, { status: 404 })
  }
  try {
    const src = { type: "pcmosaic", url: "pcmosaic://sentinel-2-l2a/{z}/{x}/{y}?from=2019-04-01&to=2019-04-30" }
    const t = await R.rasterTile(src, { z: 12, x: 2074, y: 1409 })
    const { data } = await sharp(t.bytes).raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual([...data.subarray(0, 3)], [10, 120, 30], "the 60 % mosaic's tile")
    const reg = asked.filter(([u]) => u.endsWith("/mosaic/register")).map(([, b]) => b)
    assert.deepEqual(reg.map((b) => b.filter.args[1]), [10, 60])
    assert.equal(reg[0].datetime, "2019-04-01T00:00:00Z/2019-04-30T23:59:59Z")
    assert.deepEqual(reg[0].collections, ["sentinel-2-l2a"])
    assert.ok(asked.some(([u]) => /\/mosaic\/id60\/tiles\/WebMercatorQuad\/12\/2074\/1409@1x\.png\?assets=visual/.test(u)))
    // The window's searches are registered once.
    asked.length = 0
    await R.rasterTile(src, { z: 12, x: 2075, y: 1409 })
    assert.equal(asked.filter(([u]) => u.endsWith("/mosaic/register")).length, 0)
    // Below the collection's zoom: nothing asked.
    asked.length = 0
    assert.equal(await R.rasterTile(src, { z: 5, x: 16, y: 11 }), null)
    assert.equal(asked.length, 0)
    // A STAC day with no item over the tile: no tile, one search for the cell.
    asked.length = 0
    assert.equal(await R.rasterTile({ type: "stacday", url: "stacday://stac-oam/{z}/{x}/{y}?date=2020-01-01" }, { z: 16, x: 39654, y: 33114 }), null)
    assert.equal(await R.rasterTile({ type: "stacday", url: "stacday://stac-oam/{z}/{x}/{y}?date=2020-01-01" }, { z: 16, x: 39655, y: 33114 }), null)
    const searches = asked.filter(([u]) => /\/search/.test(u))
    assert.equal(searches.length, 1, "one search serves the zoom-10 cell")
    assert.match(searches[0][0], /datetime=2020-01-01T00%3A00%3A00\.000Z%2F2020-01-01T23%3A59%3A59\.999Z/)
  } finally { globalThis.fetch = realFetch }
}

// Shadow removal and sharpening of the imagery (deshadow.mjs), offline: a
// synthetic relief served as Terrarium tiles and an image of it lit by a
// known sun (Lambert shading over a fine texture), both by a stubbed fetch.
// The app's own deshadow:// protocol and sun estimate run on them.
{
  const sharp = (await import("sharp")).default
  const D = await import("./deshadow.mjs")
  // The parameters: the app's defaults, the link's values over them.
  assert.equal(D.deshadowSettings(new URLSearchParams("basemapSource=esri")), null, "neither asked: the basemap as it is")
  assert.equal(D.deshadowAsked(new URLSearchParams("deshadow=false&sharpen=false")), false)
  assert.deepEqual(D.deshadowSettings(new URLSearchParams("deshadow=true")), { azimuthDeg: 135, altitudeDeg: 45, sky: 0.3, strength: 1, method: "c", show: "corrected", sharpen: 0, sharpenRadius: 1, detail: 0, buildings: false }, "the app's defaults")
  assert.deepEqual(D.deshadowSettings(new URLSearchParams("sharpen=true")), { azimuthDeg: 135, altitudeDeg: 45, sky: 0.3, strength: 1, method: "off", show: "corrected", sharpen: 0.6, sharpenRadius: 1, detail: 0, buildings: false }, "sharpening alone: no removal")
  const given = D.deshadowSettings(new URLSearchParams("deshadow=true&deshadowShow=light&deshadowAz=-20&deshadowAlt=30&deshadowMethod=log&deshadowStrength=5&deshadowSky=0.5&deshadowDetail=2&deshadowBuildings=true&sharpen=true&sharpenAmount=1.5&sharpenRadius=2"))
  assert.deepEqual(given, { azimuthDeg: 340, altitudeDeg: 30, sky: 0.5, strength: 2, method: "log", show: "light", sharpen: 1.5, sharpenRadius: 2, detail: 2, buildings: true }, "every parameter, in the app's ranges")
  assert.throws(() => D.deshadowSettings(new URLSearchParams("deshadow=true&deshadowMethod=nope")), /deshadowMethod is one of c, ratio, log, full/)
  assert.throws(() => D.deshadowSettings(new URLSearchParams("deshadow=true&deshadowShow=nope")), /deshadowShow is one of/)
  assert.throws(() => D.deshadowSettings(new URLSearchParams("sharpen=true&sharpenAmount=a")), /sharpenAmount is a number/)
  assert.equal(D.DESHADOW_PARAMS.length, 12)

  const EARTH = 40075016.686, TWO_PI = 2 * Math.PI
  // The relief, in world fractions (u east, v south): 5 km and 6.7 km waves.
  const KU = 8000, KV = 6000, AMP = 600
  const height = (u, v) => 1500 + AMP * Math.sin(TWO_PI * KU * u) * Math.cos(TWO_PI * KV * v)
  const TRUE_SUN = { az: 140, alt: 35 }
  const lit = (u, v) => {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * v))), m = EARTH * Math.cos(lat)
    const dE = (AMP * TWO_PI * KU * Math.cos(TWO_PI * KU * u) * Math.cos(TWO_PI * KV * v)) / m
    const dN = (AMP * TWO_PI * KV * Math.sin(TWO_PI * KU * u) * Math.sin(TWO_PI * KV * v)) / m
    const a = (TRUE_SUN.az * Math.PI) / 180, h = (TRUE_SUN.alt * Math.PI) / 180
    return Math.max(0, (-dE * Math.sin(a) * Math.cos(h) - dN * Math.cos(a) * Math.cos(h) + Math.sin(h)) / Math.hypot(dE, dN, 1))
  }
  const png = (rgba) => sharp(rgba, { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer()
  const realFetch = globalThis.fetch
  const asked = { dem: 0, image: 0 }
  globalThis.fetch = async (url, init) => {
    const m = String(url).match(/^https:\/\/(dem|img)-deshadow\.test\/(\d+)\/(\d+)\/(\d+)\.png$/)
    if (!m) return realFetch(url, init)
    const [z, x, y] = m.slice(2).map(Number), W = 256 * 2 ** z
    if (m[1] === "img" && z > 13) return new Response("no tile", { status: 404 })
    asked[m[1] === "dem" ? "dem" : "image"]++
    const rgba = Buffer.alloc(256 * 256 * 4)
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const u = (x * 256 + i + 0.5) / W, v = (y * 256 + j + 0.5) / W, o = (j * 256 + i) * 4
      if (m[1] === "dem") {
        const t = height(u, v) + 32768, whole = Math.floor(t)
        rgba[o] = whole >> 8; rgba[o + 1] = whole & 255; rgba[o + 2] = Math.floor((t - whole) * 256)
      } else {
        // Ground of one colour with a fine texture, times the sun's light and a little sky.
        const g = (150 + ((i * 7 + j * 13) % 5) * 6) * (0.15 + 0.85 * lit(u, v) / Math.sin((TRUE_SUN.alt * Math.PI) / 180) * 0.6)
        rgba[o] = Math.min(255, g); rgba[o + 1] = Math.min(255, g * 0.95); rgba[o + 2] = Math.min(255, g * 0.85)
      }
      rgba[o + 3] = 255
    }
    return new Response(await png(rgba), { headers: { "content-type": "image/png" } })
  }
  try {
    const image = { url: "https://img-deshadow.test/{z}/{x}/{y}.png", type: "xyz", tileSize: 256, maxzoom: 13 }
    const terrainSource = "https://dem-deshadow.test/{z}/{x}/{y}.png"
    const tile = { z: 12, x: 2130, y: 1460, size: 256, format: "png" }
    const make = async (query, t = tile, img = image) => {
      const bytes = await D.deshadowTile({ image: img, settings: D.deshadowSettings(new URLSearchParams(query)), terrainSource }, t)
      return bytes.length ? (await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })) : null
    }
    const sun = `deshadowAz=${TRUE_SUN.az}&deshadowAlt=${TRUE_SUN.alt}`
    // The spread of the brightness (the relief's shading) and the fine
    // contrast (neighbouring pixels: the texture).
    const measure = ({ data }) => {
      let s = 0, ss = 0, fine = 0
      for (let p = 0; p < data.length; p += 4) { s += data[p]; ss += data[p] * data[p] }
      for (let j = 0; j < 256; j++) for (let i = 0; i < 255; i++) fine += Math.abs(data[(j * 256 + i) * 4] - data[(j * 256 + i + 1) * 4])
      const n = data.length / 4, mean = s / n
      return { mean, spread: Math.sqrt(ss / n - mean * mean), fine: fine / (256 * 255) }
    }
    const original = await make(`deshadow=true&deshadowShow=original&${sun}`)
    assert.equal(original.info.width, 256)
    const corrected = await make(`deshadow=true&${sun}`)
    assert.ok(!corrected.data.equals(original.data), "the corrected tile is not the tile as served")
    const mo = measure(original), mc = measure(corrected)
    assert.ok(mc.spread < mo.spread * 0.75, `the relief's shading is taken out under the image's own sun (spread ${mo.spread.toFixed(1)} -> ${mc.spread.toFixed(1)})`)
    assert.ok(asked.dem > 0 && asked.image > 0)
    // The light model: another picture, blue where there is no direct sun.
    const light = await make(`deshadow=true&deshadowShow=light&${sun}`)
    assert.ok(!light.data.equals(original.data) && !light.data.equals(corrected.data))
    // Strength 0 leaves the image as it is; the methods differ.
    const none = measure(await make(`deshadow=true&deshadowStrength=0&${sun}`))
    assert.ok(Math.abs(none.spread - mo.spread) < 1, "strength 0: nothing removed")
    const full = await make(`deshadow=true&deshadowMethod=full&${sun}`)
    assert.ok(!full.data.equals(corrected.data), "another method, another picture")
    // Sharpening alone: no elevation read, the fine contrast raised, and more so with the amount.
    const demBefore = asked.dem
    const sharpened = await make("sharpen=true&sharpenAmount=1.5&sharpenRadius=1", { ...tile, x: tile.x + 3 })
    const plain = await make("sharpen=true&sharpenAmount=0", { ...tile, x: tile.x + 3 })
    assert.equal(asked.dem, demBefore, "sharpening reads no elevation")
    const ms = measure(sharpened), mp = measure(plain)
    assert.ok(ms.fine > mp.fine * 1.5, `sharpening raises the fine contrast (${mp.fine.toFixed(2)} -> ${ms.fine.toFixed(2)})`)
    assert.ok(measure(await make("sharpen=true&sharpenAmount=3", { ...tile, x: tile.x + 3 })).fine > ms.fine)
    // Both together, and a 512 px tile (retiled through tvimage://).
    assert.ok(measure(await make(`deshadow=true&sharpen=true&sharpenAmount=1.5&${sun}`)).fine > mc.fine)
    assert.equal((await make(`deshadow=true&${sun}`, { ...tile, size: 512 })).info.width, 512)
    // Past the imagery: no tile (empty bytes, a 404 over HTTP).
    assert.equal(await make("sharpen=true", { z: 14, x: 8520, y: 5840, size: 256, format: "png" }, { ...image, maxzoom: 22 }), null)
    // A terrain source that cannot be read: said, not drawn as served.
    await assert.rejects(D.deshadowTile({ image, settings: D.deshadowSettings(new URLSearchParams("deshadow=true")), terrainSource: "no-such-terrain" }, tile), /cannot be removed with this terrain source/)
    // "Estimate from the image": the sun the image was lit by, from the image and the elevations.
    const n = 2 ** 12, lng = (tx) => (tx / n) * 360 - 180, lat = (ty) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI
    const bounds = [lng(tile.x), lat(tile.y + 2), lng(tile.x + 3), lat(tile.y)]
    const est = JSON.parse((await D.deshadowEstimate({ image, terrainSource }, { bounds, zoom: 11 })).toString())
    assert.equal(est.found, true, est.message)
    const off = Math.abs(((est.deshadowAz - TRUE_SUN.az + 540) % 360) - 180)
    assert.ok(off <= 20, `the sun's azimuth is found (${est.deshadowAz} for ${TRUE_SUN.az})`)
    assert.ok(est.deshadowAlt >= 5 && est.deshadowAlt <= 85 && est.deshadowSky > 0)
    assert.match(est.message, /^Sun at \d+°, \d+° high/)
    assert.equal(est.grid.imageZoom, 12, "the image is read at the zoom a map draws (256 px tiles: one more)")
    // Flat ground says nothing.
    const flat = JSON.parse((await D.deshadowEstimate({ image, terrainSource }, { bounds: [lng(0), lat(3), lng(3), lat(0)].map((v, k) => (k % 2 ? Math.max(-80, Math.min(80, v)) : v)), zoom: 11 })).toString())
    assert.equal(typeof flat.found, "boolean")
  } finally { globalThis.fetch = realFetch }
  // The image asked for: a built-in basemap, a keyed one, an address, a dated source.
  const S = await import("./server.mjs")
  const esri = await S.deshadowImage(new URLSearchParams("deshadow=true"), 12, 2130, 1460)
  assert.match(esri.url, /server\.arcgisonline\.com.*World_Imagery/, "the app's default basemap")
  assert.deepEqual([esri.type, esri.tileSize, esri.maxzoom], ["xyz", 256, 19])
  assert.match((await S.deshadowImage(new URLSearchParams("basemapSourceA=bing"), 12, 0, 0)).url, /\{quadkey\}/)
  await assert.rejects(S.deshadowImage(new URLSearchParams("basemapSource=mapbox"), 12, 0, 0), /needs mapboxKey/)
  assert.match((await S.deshadowImage(new URLSearchParams("basemapSource=mapbox&mapboxKey=pk.test"), 12, 0, 0)).url, /access_token=pk\.test$/)
  assert.equal((await S.deshadowImage(new URLSearchParams("imageryUrl=https://x.test/{z}/{x}/{y}.jpg"), 12, 0, 0)).url, "https://x.test/{z}/{x}/{y}.jpg")
  assert.equal((await S.deshadowImage(new URLSearchParams("imageryUrl=https://x.test/{z}/{x}/{y}.jpg"), 12, 0, 0)).type, "xyz", "a tile template is XYZ without saying so")
  assert.equal((await S.deshadowImage(new URLSearchParams("imageryUrl=https://x.test/a.tif&type=cog"), 12, 0, 0)).type, "cog")
  await assert.rejects(S.deshadowImage(new URLSearchParams("imagerySource=ge-historical"), 12, 0, 0), /Google Earth historical/)
  await assert.rejects(S.deshadowImage(new URLSearchParams("basemapSource=no-such"), 12, 0, 0), /No imagery "no-such"/)
  assert.match((await S.deshadowImage(new URLSearchParams("basemapSourceA=historical&historicalActiveSourceA=eox-s2&dateA=1577880000000"), 12, 2130, 1460)).url, /^https:\/\/.*eox/i, "the app's own names of a dated basemap")
}

console.log("ok")
// The bundled app code (colour ramps) keeps a handle open.
process.exit(0)
