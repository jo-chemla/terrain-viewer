// End-to-end check over stdio: the server starts, lists its tool with the
// UI link, answers open_view and serves the view page, then the lookups and
// pictures against the live services. The tile service's own checks are in
// ../tile-server/test.mjs.
import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { buildViewUrl } from "../tile-server/url.mjs"
import { assertValidGeoJson } from "./test-offline.mjs"
import { marksText } from "./marks.mjs"

// The link builder alone.
assert.equal(
  buildViewUrl({ lat: 45.9763, lng: 7.6586, zoom: 15, viewMode: "3d", modes: ["hillshade", "slope"], place: "Matterhorn" }),
  "https://terrain-viewer.iconem.com/?viewMode=3d&zoom=13&lat=45.9763&lng=7.6586&pitch=55&showTerrainAnalysis=true&showSlope=true&place=Matterhorn",
)
assert.match(buildViewUrl({ lat: 1, lng: 2, modes: ["lrm"] }), /showHillshade=false&showReliefVisualization=true&showLrm=true/)
assert.match(buildViewUrl({ lat: 1, lng: 2, terrainSourceB: "aws", place: "A b" }, { embed: true }), /terrainSourceB=aws&splitStyle=side-by-side&place=A%20b&sidebarCollapsed=true$/)
assert.throws(() => buildViewUrl({ lat: 1, lng: 2, modes: ["nope"] }), /Unknown mode/)

const client = new Client({ name: "tv-test", version: "0.0.0" })
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["server.mjs", "--stdio"] }))

const { tools } = await client.listTools()
// Every mode the link builder knows is named to the model: in the server's
// instructions and in the description of the modes argument. A mode added to
// tile-server/url.mjs without a word here fails this.
{
  const { MODE_NAMES } = await import("../tile-server/url.mjs")
  const named = (text) => MODE_NAMES.filter((m) => !new RegExp(`\\b${m}\\b`).test(text))
  const instructions = client.getInstructions() ?? ""
  assert.deepEqual(named(instructions), [], "modes missing from the instructions")
  const described = tools.find((t) => t.name === "open_view").inputSchema.properties.modes
  assert.deepEqual(named(described.description), [], "modes missing from the modes argument's description")
  assert.deepEqual([...described.items.enum].sort(), [...MODE_NAMES].sort())
  console.log(`modes: ${MODE_NAMES.length}, all named in the instructions and in open_view`)
}
const tool = tools.find((t) => t.name === "open_view")
assert.ok(tool, "open_view is listed")
assert.equal(tool._meta?.ui?.resourceUri, "ui://terrain-viewer/view.html")

const res = await client.callTool({ name: "open_view", arguments: { lat: 52.2, lng: 5.85, zoom: 14, modes: ["hillshade", "lrm", "moundDetector"], terrainSource: "custom-nl-ahn-dtm", place: "Veluwe" } })
assert.ok(!res.isError, JSON.stringify(res))
assert.match(res.structuredContent.url, /terrainSourceA=custom-nl-ahn-dtm/)
assert.match(res.structuredContent.embedUrl, /sidebarCollapsed=true/)
console.log(res.content[0].text)

const bad = await client.callTool({ name: "open_view", arguments: { lat: 0, lng: 0, modes: ["nope"] } }).catch((e) => ({ isError: true, thrown: String(e.message) }))
assert.ok(bad.isError, "an unknown mode is refused")

const page = await client.readResource({ uri: "ui://terrain-viewer/view.html" })
const item = page.contents[0]
assert.equal(item.mimeType, "text/html;profile=mcp-app")
assert.deepEqual(item._meta.ui.csp.frameDomains, ["https://terrain-viewer.iconem.com"])
assert.ok(item.text.includes("const App = "), "the client library is inlined")
assert.ok(!item.text.includes("/*__APP_BUNDLE__*/"))
console.log(`view page: ${(item.text.length / 1024).toFixed(0)} KB`)

// The lookups (network): a place, the datasets there, dated imagery, a picture.
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }, { timeout: 90000 }); assert.ok(!r.isError, `${name}: ${JSON.stringify(r.content).slice(0, 300)}`); return r }
const names = tools.map((t) => t.name).sort().join(",")
assert.equal(names, "box_statistics,catalog_items,compare_sources,datasets_covering,elevation,export_geotiff,find_areas,geocode,imagery_dates,mark_on_map,open_view,screenshot,search_stac,terrain_features,values_at_points")
// Every tool says whether it only reads; the one that writes a file is the only one that does not.
assert.deepEqual(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name), ["export_geotiff"])

// ── The tools that return GeoJSON: schemas ─────────────────────────────────
{
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  for (const name of ["mark_on_map", "find_areas", "terrain_features"]) {
    const t = byName[name]
    assert.equal(t._meta?.ui?.resourceUri, "ui://terrain-viewer/view.html", `${name} shows the view`)
    assert.ok(t.description.length < 900, `${name}: a description of ${t.description.length} characters`)
    assert.equal(t.inputSchema.type, "object")
  }
  const areas = byName.find_areas.inputSchema
  assert.deepEqual(areas.required.sort(), ["criteria", "east", "north", "south", "west"])
  assert.equal(areas.properties.criteria.maxItems, 4); assert.equal(areas.properties.criteria.minItems, 1)
  assert.ok(areas.properties.criteria.items.properties.mode.enum.includes("slope") && !areas.properties.criteria.items.properties.mode.enum.includes("hillshade"))
  assert.equal(areas.properties.maxPolygons.maximum, 200)
  assert.deepEqual(byName.terrain_features.inputSchema.properties.kind.enum, ["mounds", "contours"])
  assert.equal(byName.mark_on_map.inputSchema.properties.points.maxItems, 500)
  assert.equal(byName.mark_on_map.inputSchema.required, undefined, "geojson or points: checked by the tool, with a message")
  // What the schema refuses never reaches the tool.
  const refused = async (name, args, pattern) => {
    const r = await client.callTool({ name, arguments: args }).catch((e) => ({ isError: true, content: [{ type: "text", text: String(e.message) }] }))
    assert.ok(r.isError, `${name} took ${JSON.stringify(args)}`)
    if (pattern) assert.match(r.content[0].text, pattern)
  }
  const box4 = { west: 7.62, south: 45.96, east: 7.70, north: 46.0 }
  await refused("find_areas", box4)
  await refused("find_areas", { ...box4, criteria: [] })
  await refused("find_areas", { ...box4, criteria: [{ mode: "hillshade", max: 1 }] })
  await refused("find_areas", { ...box4, criteria: [{ mode: "slope", max: 5 }], maxPolygons: 5000 })
  await refused("find_areas", { ...box4, criteria: [{ mode: "slope" }] }, /needs min, max or both/)
  await refused("find_areas", { west: 7, south: 45, east: 8, north: 46, criteria: [{ mode: "slope", max: 5 }], resolutionM: 5 }, /too large for this resolution.*1024 at most\. Ask for resolutionM of 110 or more, or a box of at most 5\.12 km a side/)
  await refused("terrain_features", { ...box4, kind: "rivers" })
  await refused("terrain_features", { west: 5, south: 45, east: 8, north: 47, kind: "contours", zoom: 14 }, /too large for zoom 14/)
  await refused("mark_on_map", {}, /Nothing to mark/)
  await refused("mark_on_map", { points: [{ lat: 1, lng: 1 }], color: "red" })
  await refused("mark_on_map", { points: [{ lat: 100, lng: 1 }] })
  await refused("mark_on_map", { geojson: { type: "Point", coordinates: [45.9, 120] } }, /\[longitude, latitude\]/)
  await refused("mark_on_map", { points: [{ lat: 1, lng: 1 }], lat: 1 }, /lat and lng together/)
  console.log("mark_on_map, find_areas, terrain_features: schemas, and refusals that say what to change")
}

const geo = (await call("geocode", { query: "Matterhorn" })).structuredContent.places[0]
assert.ok(Math.abs(geo.lat - 45.976) < 0.05 && Math.abs(geo.lng - 7.658) < 0.05, JSON.stringify(geo))
console.log(`geocode: ${geo.name.slice(0, 50)} z${geo.zoom}`)

const ds = (await call("datasets_covering", { lat: 52.2, lng: 5.85 })).structuredContent
assert.ok(ds.terrain.some((d) => d.id === "custom-nl-ahn-dtm"), "AHN covers the Veluwe")
console.log(`datasets_covering Veluwe: ${ds.terrain.length} terrain (${ds.terrain.slice(0, 3).map((d) => d.id + " " + d.resolutionM + "m").join(", ")}), ${ds.imageryCatalogsHere.length} local catalogs, ${ds.imageryCatalogsGlobal.length} global`)

const cat = (await call("catalog_items", { lat: 36.2, lng: 36.16, radiusKm: 4, catalogs: ["cat-oam", "cat-maxar", "nope"], limit: 3 })).structuredContent.catalogs
assert.ok(cat["cat-oam"].count > 0 && cat.nope.error, JSON.stringify(cat).slice(0, 300))
console.log(`catalog_items Antakya: OAM ${cat["cat-oam"].count}, Maxar ${cat["cat-maxar"].count ?? cat["cat-maxar"].error}; first ${JSON.stringify(cat["cat-oam"].items[0]).slice(0, 260)}`)

// Numbers and files.
const A = { lat: 45.9763, lng: 7.6586 }, B = { lat: 46.0207, lng: 7.7491 }
const ele = (await call("elevation", { points: [A, B], sources: ["mapterhorn", "aws", "esri", "nope"] })).structuredContent
assert.ok(Math.abs(ele.mapterhorn.points[0].elevationM - 4450) < 60, JSON.stringify(ele.mapterhorn))
assert.ok(Math.abs(ele.esri.points[0].elevationM - 4450) < 80, `the LERC reader: ${JSON.stringify(ele.esri)}`)
assert.ok(ele.nope.error, "an unknown source is refused with a reason")
const prof = (await call("elevation", { points: [A, B], profile: true, samples: 32 })).structuredContent.mapterhorn
assert.ok(prof.samples.length === 32 && prof.lengthM > 8000 && prof.lossM > 2500, JSON.stringify(prof).slice(0, 200))
console.log(`elevation: Matterhorn ${ele.mapterhorn.points[0].elevationM} m (Mapterhorn), ${ele.aws.points[0].elevationM} m (AWS); profile ${prof.lengthM} m, ${prof.minM} to ${prof.maxM} m`)

const tif = (await call("export_geotiff", { west: 7.62, south: 45.96, east: 7.70, north: 46.0, maxSide: 500 })).structuredContent
const { fromFile } = await import("geotiff")
const img = await (await fromFile(tif.file)).getImage()
const [band] = await img.readRasters()
assert.equal(img.getWidth(), tif.widthPx)
assert.equal(img.getGeoKeys().ProjectedCSTypeGeoKey, 3857)
assert.ok(band.reduce((m, v) => (v > m ? v : m), -Infinity) > 4300, "the summit is in the raster")
console.log(`export_geotiff: ${tif.widthPx} x ${tif.heightPx} px, ${tif.groundResolutionM} m, ${tif.minM} to ${tif.maxM} m, EPSG:${img.getGeoKeys().ProjectedCSTypeGeoKey}, origin ${img.getOrigin().slice(0, 2).map(Math.round)}`)

// A mode's values as a GeoTIFF: the slope of the same box, in degrees, NaN where there is no data.
const box = { west: 7.62, south: 45.96, east: 7.70, north: 46.0 }
const slopeTif = (await call("export_geotiff", { ...box, maxSide: 400, mode: "slope" })).structuredContent
const slopeImg = await (await fromFile(slopeTif.file)).getImage()
const [slopeBand] = await slopeImg.readRasters()
assert.equal(slopeTif.unit, "degree"); assert.equal(slopeTif.mode, "slope")
assert.equal(slopeImg.getWidth(), slopeTif.widthPx); assert.ok(Math.max(slopeTif.widthPx, slopeTif.heightPx) <= 400)
assert.equal(slopeImg.getGeoKeys().ProjectedCSTypeGeoKey, 3857)
assert.ok(slopeTif.min >= 0 && slopeTif.max <= 90 && slopeTif.mean > 20 && slopeTif.mean < 60, JSON.stringify(slopeTif))
assert.ok(Math.abs(slopeBand.reduce((a, v) => a + v, 0) / slopeBand.length - slopeTif.mean) < 0.01, "the file holds the values reported")
// The same box in elevation and in slope: one footprint (within a pixel of the coarser).
assert.ok(Math.abs(slopeImg.getOrigin()[0] - img.getOrigin()[0]) < 2 * tif.pixelSizeM + slopeTif.pixelSizeM, `${slopeImg.getOrigin()} against ${img.getOrigin()}`)
const lrmTif = (await call("export_geotiff", { ...box, maxSide: 256, mode: "lrm", params: { lrmMethod: "gaussian", lrmScalesM: "60,120" } })).structuredContent
assert.equal(lrmTif.unit, "m"); assert.ok(lrmTif.min < 0 && lrmTif.max > 0, JSON.stringify(lrmTif))
const badMode = await client.callTool({ name: "export_geotiff", arguments: { ...box, mode: "hillshade" } }).catch(() => ({ isError: true }))
assert.ok(badMode.isError, "a mode without values is refused")
console.log(`export_geotiff mode: slope ${slopeTif.widthPx} x ${slopeTif.heightPx} px, ${slopeTif.min} to ${slopeTif.max} ${slopeTif.unit}, mean ${slopeTif.mean}; lrm ${lrmTif.min} to ${lrmTif.max} m`)

// Values at points: the summit and the village, elevation and slope; then points far apart (one block each).
const at = (await call("values_at_points", { points: [A, B], mode: "slope" })).structuredContent
assert.equal(at.points.length, 2); assert.equal(at.unit, "degree")
assert.ok(Math.abs(at.points[0].elevationM - 4450) < 60, JSON.stringify(at.points[0]))
assert.ok(at.points.every((p) => p.value >= 0 && p.value <= 90), JSON.stringify(at.points))
const far = (await call("values_at_points", { points: [A, { lat: 45.8326, lng: 6.8652 }], mode: "slope", resolutionM: 30 })).structuredContent
assert.equal(far.rasters, 2); assert.ok(far.points[1].elevationM > 4500 && Number.isFinite(far.points[1].value), JSON.stringify(far))
const plain = (await call("values_at_points", { points: [A] })).structuredContent
assert.ok(plain.points[0].elevationM > 4000 && plain.mode === undefined && plain.points[0].value === undefined)
// The value of a point is the value of its pixel in the mode's raster.
console.log(`values_at_points: Matterhorn ${at.points[0].elevationM} m, slope ${at.points[0].value} deg; Mont Blanc ${far.points[1].elevationM} m, slope ${far.points[1].value} deg (${far.rasters} rasters)`)

// Statistics of a box: the slope around the Matterhorn, and its elevation.
const slopeStats = (await call("box_statistics", { ...box, mode: "slope", above: [30], below: [10], bins: 9, histogramMin: 0, histogramMax: 90 })).structuredContent
assert.equal(slopeStats.unit, "degree"); assert.equal(slopeStats.validShare, 1)
assert.ok(slopeStats.mean > 20 && slopeStats.mean < 60 && slopeStats.above[0].share > 0.3 && slopeStats.below[0].share < 0.3, JSON.stringify(slopeStats).slice(0, 300))
assert.equal(slopeStats.histogram.counts.reduce((a, b) => a + b, 0), slopeStats.valid)
const eleStats = (await call("box_statistics", { ...box, resolutionM: 60 })).structuredContent
assert.ok(eleStats.max > 4300 && eleStats.min > 1500 && Math.abs(eleStats.pixelSizeM - 60) < 1, JSON.stringify(eleStats).slice(0, 300))
const noMode = await client.callTool({ name: "box_statistics", arguments: { ...box, mode: "hillshade" } }).catch((e) => ({ isError: true }))
assert.ok(noMode.isError, "a mode without values is refused")
console.log(`box_statistics: slope mean ${slopeStats.mean} deg, median ${slopeStats.percentiles["50"]}, ${Math.round(slopeStats.above[0].share * 100)}% above 30 deg; elevation ${eleStats.min} to ${eleStats.max} m at ${eleStats.pixelSizeM} m`)

// ── Marks, areas and features (stdio: no public address) ──────────────────
const marked = (await call("mark_on_map", { points: [{ lat: 45.9763, lng: 7.6586, label: "Matterhorn" }, { lat: 46.0207, lng: 7.7491, label: "Zermatt" }], geojson: { type: "Polygon", coordinates: [[[7.66, 45.98], [7.66, 46.0], [7.70, 46.0], [7.70, 45.98]]] }, title: "Test marks", color: "#e11d48" }))
{
  const m = marked.structuredContent
  assert.equal(assertValidGeoJson(m.geojson, "mark_on_map"), 7)
  assert.deepEqual(m.counts, { points: 2, lines: 0, polygons: 1 }); assert.deepEqual(m.bbox, [7.6586, 45.9763, 7.7491, 46.0207])
  assert.ok(m.geojson.features.every((f) => f.properties.color === "#e11d48"))
  // The view's address names the marks by a placeholder only the server and the view answer; the link carries them itself.
  assert.match(m.marksUrl, /^https:\/\/marks\.terrain-viewer\.invalid\/marks\/Test-marks\.geojson\?d=/)
  assert.deepEqual(JSON.parse(marksText(m.marksUrl)), m.geojson)
  assert.ok(m.embedUrl.includes(encodeURIComponent(m.marksUrl)) && m.embedUrl.includes("sidebarCollapsed=true"))
  assert.match(m.url, /drawingUrl=data%3Aapplication%2Fgeo%2Bjson%3Bname%3DTest-marks%3Benc%3Ddeflate%3Bbase64%252C/)
  assert.ok(m.url.length < 7900 && m.frameUrl.includes("sidebarCollapsed=true") && marked.content[0].text.includes(m.url))
  // The camera frames the marks.
  assert.ok(Math.abs(m.view.lat - 45.9985) < 0.01 && Math.abs(m.view.lng - 7.70385) < 0.01 && m.view.zoom > 11 && m.view.zoom < 14, JSON.stringify(m.view))
  console.log(`mark_on_map: ${m.label}; link of ${m.url.length} characters`)
}

const flat = (await call("find_areas", { ...box, criteria: [{ mode: "slope", max: 15 }, { mode: "elevation", min: 2500 }], resolutionM: 20, maxPolygons: 5, title: "Gentle ground above 2500 m" }))
{
  const s = flat.structuredContent
  assertValidGeoJson(s.geojson, "find_areas")
  assert.equal(s.geojson.features.length, 5); assert.ok(s.summary.areasFound > 5 && s.summary.truncated, JSON.stringify(s.summary))
  const [first] = s.geojson.features
  assert.ok(first.properties.mean_slope < 15 && first.properties.mean_elevation > 2500 && first.properties.areaM2 > 500000, JSON.stringify(first.properties))
  assert.ok(s.geojson.features.every((f, i, all) => !i || f.properties.areaM2 <= all[i - 1].properties.areaM2), "largest first")
  assert.ok(Math.abs(s.summary.resolutionM - 20) < 0.5 && s.summary.passingShare > 0.05 && s.summary.passingShare < 0.5)
  assert.match(flat.content[0].text, /^5 areas \(the largest of \d+\) where slope at most 15 ° and elevation at least 2500 m: [\d.]+ % of the box/)
  assert.ok(s.embedUrl.includes("drawingUrl=") && s.view.place === "Gentle ground above 2500 m")
  console.log(flat.content[0].text.split("\n").slice(0, 2).join(" | "))
}

const contours = (await call("terrain_features", { west: 7.64, south: 45.97, east: 7.67, north: 45.985, kind: "contours", intervalM: 200 })).structuredContent
assertValidGeoJson(contours.geojson, "terrain_features contours")
assert.ok(contours.geojson.features.length > 10 && contours.geojson.features.every((f) => f.properties.ele % 200 === 0 && f.properties.ele > 2500 && f.properties.ele < 4600), JSON.stringify(contours.summary))
const mounds = (await call("terrain_features", { west: 5.84, south: 52.195, east: 5.86, north: 52.205, kind: "mounds", source: "custom-nl-ahn-dtm" })).structuredContent
assertValidGeoJson(mounds.geojson, "terrain_features mounds")
assert.ok(mounds.geojson.features.length > 0 && mounds.geojson.features.every((f) => f.geometry.type === "Point" && f.properties.a > 0 && f.geometry.coordinates[0] > 5.84 && f.geometry.coordinates[0] < 5.86), JSON.stringify(mounds.summary))
console.log(`terrain_features: ${contours.summary.returned} contour lines at zoom ${contours.summary.tileZoom}; ${mounds.summary.returned} mound candidates on AHN at zoom ${mounds.summary.tileZoom}`)

const stac = (await call("search_stac", { endpoint: "https://earth-search.aws.element84.com/v1", collection: "sentinel-2-l2a", lat: 36.2, lng: 36.16, from: "2023-02-01", to: "2023-02-20", limit: 2 })).structuredContent
assert.ok(stac.count > 0 && stac.items[0].imageryUrl, JSON.stringify(stac).slice(0, 200))
console.log(`search_stac: ${stac.count} Sentinel-2 items, newest ${stac.items[0].date}`)

const dates = (await call("imagery_dates", { lat: 36.2, lng: 36.16 })).structuredContent
assert.ok(dates["ge-historical"].dates?.length > 5, JSON.stringify(dates["ge-historical"]).slice(0, 200))
console.log(`imagery_dates Antakya: Google Earth ${dates["ge-historical"].dates.length} dates (newest ${dates["ge-historical"].dates[0]}), Wayback ${dates.wayback.dates?.length ?? dates.wayback.error}, OAM ${dates.catalogs["stac-oam"].dates?.length ?? dates.catalogs["stac-oam"].error}, Maxar ${dates.catalogs["stac-maxar"].dates?.length ?? dates.catalogs["stac-maxar"].error}`)
// The STAC catalogs of the schema: Maxar's Kahramanmaraş passes, each day with its COG under the place.
assert.ok(dates.catalogs["stac-maxar"].dates?.some((d) => d.date === "2023-02-11" && d.items > 1 && /^https:\/\//.test(d.imageryUrl)), JSON.stringify(dates.catalogs["stac-maxar"]).slice(0, 300))

const cmp = (await call("compare_sources", { lat: 36.2, lng: 36.16, zoom: 16, place: "Antakya", a: { imagerySource: "wayback", imageryDate: "2022-12-08" }, b: { imagerySource: "wayback", imageryDate: "2023-04-26" } })).structuredContent
assert.ok(cmp.url.includes("historicalActiveSourceB=wayback") && cmp.url.includes("dateA=") && cmp.url.includes("splitStyle=side-by-side"), cmp.url)
const exact = (await call("open_view", { lat: 45.9763, lng: 7.6586, viewMode: "3d", modes: ["hillshade", "basemap"] })).structuredContent
assert.ok(exact.app?.js?.startsWith("https://") && exact.app.css.some((u) => u.includes("maplibre-gl-geocoder")) && exact.app.origins.includes("https://unpkg.com"), JSON.stringify(exact.app))
assert.equal(exact.map, undefined)
console.log(`compare_sources: ${cmp.label}`)

if (!process.env.NO_SCREENSHOT) {
  const shot = await call("screenshot", { lat: 45.9763, lng: 7.6586, zoom: 12, modes: ["hillshade", "slope"], width: 800, height: 500 })
  const img = shot.content.find((c) => c.type === "image")
  assert.ok(img && img.data.length > 20000, "a picture came back")
  const { writeFileSync } = await import("node:fs")
  writeFileSync(new URL("../tile-server/generated/test-shot.jpg", import.meta.url), Buffer.from(img.data, "base64"))
  console.log(`screenshot: ${(img.data.length * 0.75 / 1024).toFixed(0)} KB -> tile-server/generated/test-shot.jpg`)
  // A view with marks: drawn by the app in the browser, the marks answered from their address.
  const withMarks = await call("screenshot", { ...marked.structuredContent.view, width: 900, height: 600 })
  const marksImg = withMarks.content.find((c) => c.type === "image")
  assert.ok(marksImg && marksImg.data.length > 20000, "a picture with marks came back")
  writeFileSync(new URL("../tile-server/generated/test-marks.jpg", import.meta.url), Buffer.from(marksImg.data, "base64"))
  console.log("screenshot with marks -> tile-server/generated/test-marks.jpg")
}

await client.close()
console.log("ok")
// The bundled app code (colour ramps) keeps a handle open.
process.exit(0)
