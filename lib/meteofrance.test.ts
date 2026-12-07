// Run with: node scripts/test-lib.mjs lib/meteofrance.test.ts (from the repo root)
// Offline. The BERA is lib/fixtures/bera-mont-blanc-2026-12-05.xml, Météo-France's
// own file for Mont-Blanc issued 2026-12-05, copied from the keyless archive
// (meteofrance.s3.sbg.io.cloud.ovh.net/data/BULLETIN/BRA/2026/12/05/xml/), the
// same format the keyed API serves. The capabilities are Météo-France's own
// documents, read with a key on 2026-12-07 and trimmed to the layers the app
// uses (lib/fixtures/meteofrance-caps-*.xml, no key inside); CAPS below is
// written by hand for the cases the real ones do not have.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import sources from "./custom-sources.json"
import {
  MF_LAYERS, apiOf, beraApiUrl, retryProbe, beraMassifNumber, classifyProbe, createRateLimiter, dimensionValues, getCapabilitiesUrl, getMapUrl,
  intersectBbox, layerDimensions, parseBera, parseMeteoFranceUrl, partRequest, pickDims, MF_MAX_WIDTH, resampleToMercator, tileBbox,
  MF_MAX_HEIGHT, createQueue, domainRequest, firewallPauseMs, isFirewallAnswer, levelForZoom, withKey,
} from "./meteofrance"

test("address: layer id and tile of meteofrance://", () => {
  assert.deepEqual(parseMeteoFranceUrl("meteofrance://arome-snow-depth/7/66/45"), { id: "arome-snow-depth", z: 7, x: 66, y: 45 })
  assert.equal(parseMeteoFranceUrl("meteofrance://arome-snow-depth/{z}/{x}/{y}"), null)
  assert.equal(parseMeteoFranceUrl("rainviewer://1/2/3"), null)
})

test("GetMap: WMS 1.3.0, EPSG:4326 with the bbox lat first, dimensions when known", () => {
  const u = new URL(getMapUrl(MF_LAYERS["arome-gust"], [5, 45, 7, 46], 256, 128, { reference_time: "2026-12-06T00:00:00Z", time: "2026-12-06T12:00:00Z", elevation: "10" }))
  assert.equal(u.origin + u.pathname, "https://public-api.meteofrance.fr/public/arome/1.0/wms/MF-NWP-HIGHRES-AROME-001-FRANCE-WMS/GetMap")
  assert.equal(u.searchParams.get("crs"), "EPSG:4326")
  assert.equal(u.searchParams.get("bbox"), "45,5,46,7")
  assert.equal(u.searchParams.get("layers"), "WIND_SPEED_GUST__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND")
  assert.equal(u.searchParams.get("width"), "256")
  assert.equal(u.searchParams.get("height"), "128")
  assert.equal(u.searchParams.get("format"), "image/png")
  assert.equal(u.searchParams.get("reference_time"), "2026-12-06T00:00:00Z")
  assert.equal(u.searchParams.get("elevation"), "10")
  assert.equal(u.searchParams.has("apikey"), false, "the bare address holds no key: withKey adds it at fetch time only")
  assert.equal(new URL(getMapUrl(MF_LAYERS["arome-snow-depth"], [5, 45, 7, 46], 8, 8)).searchParams.has("time"), false)
  assert.equal(getCapabilitiesUrl(MF_LAYERS["arpege-snow-depth"].service), "https://public-api.meteofrance.fr/public/arpege/1.0/wms/MF-NWP-GLOBAL-ARPEGE-01-EUROPE-WMS/GetCapabilities?service=WMS&version=1.3.0&language=eng")
  assert.equal(apiOf(MF_LAYERS["aromepi-precipitation-rate"].service), "aromepi")
})

test("tiles: extent, overlap with the model domain, the part's pixel size", () => {
  const b = tileBbox(1, 1, 0)
  assert.equal(b[0], 0); assert.equal(b[2], 180); assert.equal(b[1], 0)
  assert.ok(Math.abs(b[3] - 85.0511) < 1e-3)
  const france = MF_LAYERS["arome-snow-depth"].bounds
  assert.deepEqual(intersectBbox([10, 50, 20, 60], france), [10, 50, 16, 55.4])
  assert.equal(intersectBbox([20, 50, 30, 60], france), null)
})

test("GetMap size: pixels square in degrees, the box grown to whole pixels (the service draws no other way)", () => {
  // A square tile in degrees: the tile's own resolution, the part's share of it.
  assert.deepEqual(partRequest([0, 0, 10, 10], [0, 0, 5, 10], 256), { bbox: [0, 0, 5, 10], width: 128, height: 256 })
  // z7 over Mont Blanc: 2.81° wide, 1.96° tall. The finer side sets the pixel,
  // width/height = lon/lat exactly (the old 512 x 512 came back with its top
  // 155 rows empty).
  const tile = tileBbox(7, 66, 45)
  const r = partRequest(tile, tile, 512)
  assert.equal(r.height, 512)
  assert.equal(r.width, 739)
  const degW = (r.bbox[2] - r.bbox[0]) / r.width, degH = (r.bbox[3] - r.bbox[1]) / r.height
  assert.ok(Math.abs(degW - degH) < 1e-12, `${degW} vs ${degH}`)
  assert.ok(r.bbox[2] >= tile[2] && r.bbox[3] >= tile[3] && r.bbox[0] === tile[0] && r.bbox[1] === tile[1])
  // Tiny parts: one pixel at least; huge ones: within the service maximum.
  assert.deepEqual(partRequest([0, 0, 10, 10], [0, 0, 0.001, 0.001], 256).width, 1)
  assert.ok(partRequest([-180, -85, 180, 85], [-180, -85, 180, 85], 8192).width <= MF_MAX_WIDTH)
})

test("styles: the filled style where the layer has isolines by default", () => {
  assert.equal(new URL(getMapUrl(MF_LAYERS["arome-snowfall"], [5, 45, 7, 46], 8, 8)).searchParams.get("styles"), "NEIGE__GROUND__RADAR_SHADING")
  assert.equal(new URL(getMapUrl(MF_LAYERS["arome-snow-depth"], [5, 45, 7, 46], 8, 8)).searchParams.get("styles"), "")
})

const FIX = (f: string) => readFileSync(`lib/fixtures/meteofrance-caps-${f}-2026-12-07.xml`, "utf8")
const FIXTURE_OF: Record<string, string> = {
  "arome/1.0/wms/MF-NWP-HIGHRES-AROME-001-FRANCE-WMS": "arome001", "arome/1.0/wms/MF-NWP-HIGHRES-AROME-0025-FRANCE-WMS": "arome0025",
  "aromepi/1.0/wms/MF-NWP-HIGHRES-AROMEPI-001-FRANCE-WMS": "aromepi001", "arpege/1.0/wms/MF-NWP-GLOBAL-ARPEGE-01-EUROPE-WMS": "arpege01",
}

test("real capabilities (2026-12-07): every layer listed, its style listed, run and hour picked", () => {
  const now = Date.parse("2026-12-07T08:34:00Z")
  for (const [id, layer] of Object.entries(MF_LAYERS)) {
    const xml = FIX(FIXTURE_OF[layer.service])
    const found = layerDimensions(xml, layer.layer)
    assert.ok(found, `${id}: ${layer.layer} not in the capabilities`)
    assert.equal(found.name, layer.layer)
    if (layer.style) {
      const block = xml.slice(xml.indexOf(`<Name>${layer.layer}</Name>`))
      assert.ok(block.slice(0, block.indexOf("</Layer>")).includes(`<Name>${layer.style}</Name>`), `${id}: style ${layer.style} not listed`)
    }
    const d = pickDims(found.dims, now, layer.elevation)
    assert.match(d.reference_time ?? "", /^2026-12-0\dT\d\d:\d\d:00Z$/, id)
    assert.equal(d.reference_time, found.dims.reference_time.default, `${id}: the service's default run`)
    assert.ok(Date.parse(d.time!) >= Date.parse(d.reference_time!), id)
    if (layer.elevation !== undefined) assert.equal(d.elevation, String(layer.elevation), id)
    else assert.equal(d.elevation, undefined, `${id}: no height level sent`)
  }
  const arome = layerDimensions(FIX("arome001"), "SNOW_DEPTH__GROUND_OR_WATER_SURFACE")!
  assert.deepEqual(pickDims(arome.dims, now), { reference_time: "2026-12-07T03:00:00Z", time: "2026-12-07T09:00:00Z" })
  assert.equal(arome.dims.elevation, undefined, "no height dimension borrowed from another layer")
  const pi = layerDimensions(FIX("aromepi001"), "TOTAL_PRECIPITATION_RATE__GROUND_OR_WATER_SURFACE")!
  assert.deepEqual(pickDims(pi.dims, now), { reference_time: "2026-12-07T08:00:00Z", time: "2026-12-07T08:30:00Z" })
  const arpege = layerDimensions(FIX("arpege01"), "WIND_SPEED_GUST__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND")!
  assert.deepEqual(arpege.dims.elevation.values, ["10"])
  assert.equal(pickDims(arpege.dims, now, 10).reference_time, "2026-12-07T00:00:00Z")
})

test("resample: plate carrée rows land on their Mercator latitude, transparent outside", () => {
  // A 1 x 2 source over the whole of tile 1/1/0 (lat 0 to 85.05): top half red, bottom green.
  const src = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255])
  const bb = tileBbox(1, 1, 0)
  const out = resampleToMercator(src, 1, 2, bb, 1, 1, 0, 4)
  // Mercator stretches the north: the half-way latitude (42.5°) is at row ~2.6 of 4.
  const px = (r: number) => Array.from(out.slice(r * 16, r * 16 + 4))
  assert.deepEqual(px(0), [255, 0, 0, 255])
  assert.deepEqual(px(2), [255, 0, 0, 255])
  assert.deepEqual(px(3), [0, 255, 0, 255])
  // A source that covers the west half only: the east columns stay empty.
  const half = resampleToMercator(new Uint8ClampedArray([9, 9, 9, 255]), 1, 1, [0, 0, 90, 85.06], 1, 1, 0, 4)
  assert.equal(half[3], 255)
  assert.equal(half[3 * 4 + 3], 0)
})

test("dimensions: lists and ISO 8601 intervals", () => {
  assert.deepEqual(dimensionValues("2026-12-06T00:00:00Z/2026-12-06T03:00:00Z/PT1H"), ["2026-12-06T00:00:00Z", "2026-12-06T01:00:00Z", "2026-12-06T02:00:00Z", "2026-12-06T03:00:00Z"])
  assert.deepEqual(dimensionValues("2, 10 ,20"), ["2", "10", "20"])
  assert.deepEqual(dimensionValues("2026-12-05T18:00:00Z,2026-12-06T00:00:00Z/2026-12-06T00:15:00Z/PT15M"), ["2026-12-05T18:00:00Z", "2026-12-06T00:00:00Z", "2026-12-06T00:15:00Z"])
  assert.equal(dimensionValues("2026-01-01T00:00:00Z/2027-01-01T00:00:00Z/PT1M", 10).length, 10)
})

const CAPS = `<?xml version="1.0"?><WMS_Capabilities version="1.3.0"><Capability><Layer><Title>AROME</Title>
<Layer queryable="1"><Name>SNOW_DEPTH__GROUND_OR_WATER_SURFACE</Name><Title>Snow depth</Title>
<Dimension name="reference_time" units="ISO8601" default="2026-12-06T00:00:00Z">2026-12-05T18:00:00Z,2026-12-06T00:00:00Z</Dimension>
<Dimension name="time" units="ISO8601" default="2026-12-06T01:00:00Z">2026-12-05T19:00:00Z/2026-12-08T00:00:00Z/PT1H</Dimension>
</Layer>
<Layer queryable="1"><Name>WIND_SPEED_GUST__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND</Name>
<Dimension name="elevation" units="m" default="10">10,20,50</Dimension>
<Dimension name="reference_time" units="ISO8601">2026-12-05T18:00:00Z,2026-12-06T03:00:00Z</Dimension>
<Dimension name="time" units="ISO8601">2026-12-06T03:00:00Z,2026-12-06T04:00:00Z</Dimension>
</Layer></Layer></Capability></WMS_Capabilities>`

test("capabilities: the layer's own dimensions, the service's run, the hour nearest now", () => {
  const snow = layerDimensions(CAPS, "SNOW_DEPTH__GROUND_OR_WATER_SURFACE")!
  assert.equal(snow.name, "SNOW_DEPTH__GROUND_OR_WATER_SURFACE")
  const now = Date.parse("2026-12-06T10:20:00Z")
  assert.deepEqual(pickDims(snow.dims, now), { reference_time: "2026-12-06T00:00:00Z", time: "2026-12-06T10:00:00Z" })
  const gust = layerDimensions(CAPS, "WIND_SPEED_GUST__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND")!
  // No default run: the latest; an instant before the run is never picked.
  assert.deepEqual(pickDims(gust.dims, Date.parse("2026-12-06T01:00:00Z"), 10), { reference_time: "2026-12-06T03:00:00Z", time: "2026-12-06T03:00:00Z", elevation: "10" })
  // A height level the service does not list: the nearest one.
  assert.equal(pickDims(gust.dims, now, 12).elevation, "10")
  assert.equal(layerDimensions(CAPS, "NOPE"), null)
  // WCS-style names with the run appended: the latest run wins.
  const wcs = `<Layer><Name>T___2026-12-05T18.00.00Z</Name></Layer><Layer><Name>T___2026-12-06T00.00.00Z</Name></Layer>`
  assert.equal(layerDimensions(wcs, "T")!.name, "T___2026-12-06T00.00.00Z")
  // No dimensions at all: nothing is sent, the service's defaults apply.
  assert.deepEqual(pickDims({}, now), {})
})

test("rate limit: 50 a minute, the 51st waits for the window", async () => {
  let t = 0
  const waits: number[] = []
  const acquire = createRateLimiter(3, () => t, async (ms) => { waits.push(ms); t += ms })
  await Promise.all([acquire(), acquire(), acquire()])
  assert.deepEqual(waits, [])
  t = 1000
  await acquire()
  assert.equal(waits.length, 1)
  assert.ok(waits[0] >= 59_000 && waits[0] <= 60_010, String(waits[0]))
})

test("rate limit: a request aborted while it waits gives its slot to the next", async () => {
  let t = 0
  const sleeps: (() => void)[] = []
  const acquire = createRateLimiter(1, () => t, (ms) => new Promise((r) => sleeps.push(() => { t += ms; r() })))
  await acquire()
  const ctl = new AbortController()
  const stale = acquire(ctl.signal)
  const fresh = acquire()
  await new Promise((r) => setTimeout(r, 0))
  ctl.abort()
  sleeps.shift()!()
  await assert.rejects(stale)
  // The aborted one never took the slot: the fresh one waits one window, not two.
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(sleeps.length, 0, "fresh got the slot freed by the window")
  await fresh
})

test("key test: what the gateway's answers mean", () => {
  assert.equal(classifyProbe(401, `{"code":"900901","message":"Invalid Credentials"}`), "bad-key")
  assert.equal(classifyProbe(401, `{"code":"900902","message":"Missing Credentials"}`), "bad-key")
  assert.equal(classifyProbe(403, `{"code":"900908","message":"Resource forbidden "}`), "not-subscribed")
  assert.equal(classifyProbe(429), "throttled")
  assert.equal(classifyProbe(200), "ok")
  assert.equal(classifyProbe(400, "<ServiceException>missing layers</ServiceException>"), "ok")
  assert.equal(classifyProbe(503), "error")
  assert.equal(classifyProbe(0), "error")
  // The live answers of 2026-12-07: a GetMap without a layer, the BERA of no massif.
  assert.equal(classifyProbe(400, `<mw:fault><mw:code>868400</mw:code><mw:message>Check parameters error</mw:message></mw:fault>`), "ok")
  assert.equal(classifyProbe(404, `{"detail":"no matching blob"}`), "ok")
  assert.equal(retryProbe("error"), true)
  assert.equal(retryProbe("bad-key"), false)
  assert.equal(retryProbe("not-subscribed"), false)
})

test("BERA: the massif number of an EAWS id, the keyed address", () => {
  assert.equal(beraMassifNumber("FR-03"), 3)
  assert.equal(beraMassifNumber("FR-71"), 71)
  assert.equal(beraMassifNumber("CH-4113"), null)
  assert.equal(beraApiUrl(3, "pdf"), "https://public-api.meteofrance.fr/public/DPBRA/v1/massif/BRA?id-massif=3&format=pdf")
})

test("BERA: the recorded Mont-Blanc bulletin, parsed", () => {
  const b = parseBera(readFileSync("lib/fixtures/bera-mont-blanc-2026-12-05.xml", "utf8"))!
  assert.equal(b.massif, "Mont-Blanc")
  assert.equal(b.issued, "2026-12-05T16:00:00")
  assert.equal(b.validUntil, "2026-12-06T18:00:00")
  assert.deepEqual(b.levels, [{ level: 1, where: "<2700" }, { level: 2, where: ">2700" }])
  assert.equal(b.maxLevel, 2)
  assert.equal(b.altitude, 2700)
  assert.equal(b.riskComment, "Au-dessus de 2700m indice de risque limité, plus bas indice faible.")
  assert.deepEqual(b.aspects, ["N", "NE", "E", "SE", "S", "SW", "W", "NW"])
  assert.equal(b.natural, "plaques de fond")
  assert.equal(b.accidental, "rares instabilités dans la neige froide")
  assert.match(b.stabilityTitle, /^Manteau neigeux assez stable/)
  assert.match(b.stabilityText, /^Déclenchements provoqués/)
  assert.match(b.snowQuality, /^Enneigement/)
  assert.deepEqual(b.snowDepth, [{ altitude: 1500, north: 60, south: 40 }, { altitude: 2000, north: 110, south: 100 }, { altitude: 2500, north: 140, south: 130 }])
  assert.deepEqual(b.snowLimit, { north: 1300, south: 1400 })
  assert.equal(b.nextDay.maxLevel, 2)
  assert.equal(b.nextDay.text, "Indice de risque limité")
  assert.match(b.nextDay.comment, /^Tendance\s*:\s*Lundi/)
  // The bulletin's own forecast, not the past week's (<BSH>).
  assert.deepEqual(b.freezingLevel.map((f) => f.metres), [2800, 2900, 3000, 2900])
  assert.equal(parseBera("<html>401</html>"), null)
  assert.deepEqual(b.problems, ["wind slab", "gliding snow"])
  assert.equal(b.nextDay.date, "2026-12-07T00:00:00")
  assert.equal(b.aspectsComment, "")
  assert.ok(!b.stabilityText.includes("\r"), "line ends normalised")
})

test("BERA: the keyed API's own answer (Pays-Basque, 2026-12-06): one level, no aspect marked", () => {
  // Read from DPBRA/v1/massif/BRA?id-massif=64&format=xml with a key.
  const b = parseBera(readFileSync("lib/fixtures/bera-pays-basque-2026-12-06-api.xml", "utf8"))!
  assert.equal(b.massif, "Pays-Basque")
  assert.deepEqual(b.levels, [{ level: 1, where: "" }])
  assert.equal(b.altitude, undefined)
  assert.deepEqual(b.aspects, [])
  assert.deepEqual(b.problems, ["favourable situation"])
  assert.deepEqual(b.nextDay, { maxLevel: 1, text: "Indice de risque faible", comment: "Pas d'évolution nivologique", date: "2026-12-08T00:00:00" })
  assert.deepEqual(b.snowLimit, { north: 1400, south: 1800 })
  assert.deepEqual(b.freezingLevel.map((f) => f.metres), [2700, 2900, 3100, 3300])
})

test("Library: every meteofrance:// entry names a known layer, needs the key, stays in the snow group", () => {
  const all = (sources as { SAMPLE_BASEMAPS_SOURCES: { id: string; url: string; apiKey?: string; libraryGroup?: string; maxzoom?: number; bounds?: number[] }[] }).SAMPLE_BASEMAPS_SOURCES
  const mf = all.filter((s) => s.url.startsWith("meteofrance://"))
  assert.ok(mf.length >= 7, `${mf.length} entries`)
  for (const s of mf) {
    const id = /^meteofrance:\/\/([a-z0-9-]+)\/\{z\}\/\{x\}\/\{y\}$/.exec(s.url)?.[1]
    assert.ok(id && MF_LAYERS[id], `${s.id}: unknown layer in ${s.url}`)
    assert.equal(s.apiKey, "meteoFranceKey", s.id)
    assert.equal(s.libraryGroup, "snow-weather", s.id)
    assert.ok(s.maxzoom !== undefined && s.maxzoom <= 9, `${s.id}: a maxzoom keeps the 50-a-minute quota`)
    assert.deepEqual(s.bounds, MF_LAYERS[id].bounds, `${s.id}: bounds = the model's domain`)
  }
})

test("one picture per layer: the whole domain, square pixels, within the service maximum", () => {
  const france = MF_LAYERS["arome-temperature"].bounds
  const l0 = domainRequest(france, 0)
  // Checked 2026-12-07: this exact GetMap (3072 x 1964) answers a 2.5 MB PNG
  // filling the box (the AROME grid's curved edges transparent).
  assert.equal(l0.width, 3072); assert.equal(l0.height, 1964)
  assert.ok(l0.width <= MF_MAX_WIDTH && l0.height <= MF_MAX_HEIGHT)
  assert.ok(Math.abs((l0.bbox[2] - l0.bbox[0]) / l0.width - (l0.bbox[3] - l0.bbox[1]) / l0.height) < 1e-9, "square pixels")
  assert.ok(l0.bbox[2] >= france[2] && l0.bbox[3] >= france[3], "covers the domain")
  assert.equal(domainRequest(france, 2).width, 768)
  const eu = domainRequest(MF_LAYERS["arpege-gust"].bounds, 0)
  assert.equal(eu.height, 2048); assert.ok(eu.width <= MF_MAX_WIDTH)
  // The level a zoom needs: coarse at the user's zoom 4, the finest from 6.
  assert.equal(levelForZoom(france, 3, 512), 2)
  assert.equal(levelForZoom(france, 4, 512), 2)
  assert.equal(levelForZoom(france, 5, 512), 1)
  assert.equal(levelForZoom(france, 6, 512), 0)
  assert.equal(levelForZoom(france, 7, 512), 0)
})

test("request budget: the 9 overlays of the user's link (zoom 4, France) fetch 9 pictures and 4 capabilities", () => {
  // Before: one GetMap per tile and layer. 512 px tiles at z4 over the view,
  // France's 2 x 2 tiles for each AROME layer, ARPEGE's Europe for its own.
  const ids = ["arome-snowfall", "arome-snow-depth", "arome-gust", "arome-temperature", "arome-freezing-level", "aromepi-precipitation-rate", "arpege-snow-depth", "arpege-gust", "arpege-freezing-level"]
  const z = 4
  const pictures = new Set<string>(), services = new Set<string>()
  const perApi: Record<string, number> = {}
  for (const id of ids) {
    const l = MF_LAYERS[id]
    services.add(l.service)
    const n = 2 ** z
    for (let x = 6; x <= 9; x++) for (let y = 4; y <= 6; y++) {
      if (!intersectBbox(tileBbox(z, x, y), l.bounds)) continue
      const pic = `${id}|${levelForZoom(l.bounds, z, 512)}`
      if (!pictures.has(pic)) { pictures.add(pic); perApi[apiOf(l.service)] = (perApi[apiOf(l.service)] ?? 0) + 1 }
      assert.ok(x < n)
    }
  }
  for (const s of services) perApi[apiOf(s)]++
  assert.equal(pictures.size, 9)
  assert.equal(services.size, 4)
  assert.deepEqual(perApi, { arome: 7, aromepi: 2, arpege: 4 })
})

test("the key in the query (no CORS preflight), the firewall's page told apart", () => {
  assert.equal(withKey("https://x/GetMap?a=1", "k+/="), "https://x/GetMap?a=1&apikey=k%2B%2F%3D")
  assert.equal(withKey("https://x/BRA", "k"), "https://x/BRA?apikey=k")
  assert.ok(isFirewallAnswer("text/html; charset=utf-8"))
  assert.ok(isFirewallAnswer(null, '<script> window["bobcmn"] = "1011"'))
  assert.ok(!isFirewallAnswer("image/png"))
  assert.ok(!isFirewallAnswer("application/xml; charset=utf-8", "<mw:fault>"))
  assert.equal(classifyProbe(200, "<html>", "text/html"), "blocked")
  assert.equal(classifyProbe(400, "", "application/xml"), "ok")
  assert.equal(retryProbe("blocked"), false)
  assert.deepEqual([1, 2, 3, 4, 9].map((s) => firewallPauseMs(s) / 60_000), [10, 20, 40, 60, 60])
})

test("host queue: two at a time, starts spaced", async () => {
  let t = 0
  const starts: number[] = []
  let live = 0, peak = 0
  const run = createQueue(2, 250, () => t, async (ms) => { t += ms })
  const task = async () => { starts.push(t); live++; peak = Math.max(peak, live); await Promise.resolve(); live-- ; return 1 }
  const out = await Promise.all(Array.from({ length: 5 }, () => run(task)))
  assert.deepEqual(out, [1, 1, 1, 1, 1])
  assert.ok(peak <= 2)
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 250, `start ${i} spaced`)
})
