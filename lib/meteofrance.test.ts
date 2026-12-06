// Run with: node scripts/test-lib.mjs lib/meteofrance.test.ts (from the repo root)
// Offline. The BERA is lib/fixtures/bera-mont-blanc-2026-12-05.xml, Météo-France's
// own file for Mont-Blanc issued 2026-12-05, copied from the keyless archive
// (meteofrance.s3.sbg.io.cloud.ovh.net/data/BULLETIN/BRA/2026/12/05/xml/), the
// same format the keyed API serves. The capabilities below are WRITTEN BY
// HAND after the WMS 1.3.0 standard: Météo-France's real document needs a key
// and was not read.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import sources from "./custom-sources.json"
import {
  MF_LAYERS, apiOf, beraApiUrl, beraMassifNumber, classifyProbe, createRateLimiter, dimensionValues, getCapabilitiesUrl, getMapUrl,
  intersectBbox, layerDimensions, parseBera, parseMeteoFranceUrl, partSize, pickDims, resampleToMercator, tileBbox,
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
  assert.equal(u.searchParams.has("apikey"), false, "the key goes in a header, never in the address")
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
  assert.deepEqual(partSize([0, 0, 10, 10], [0, 0, 5, 10], 256), { width: 128, height: 256 })
  assert.deepEqual(partSize([0, 0, 10, 10], [0, 0, 0.001, 0.001], 256), { width: 1, height: 1 })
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

test("key test: what the gateway's answers mean", () => {
  assert.equal(classifyProbe(401, `{"code":"900901","message":"Invalid Credentials"}`), "bad-key")
  assert.equal(classifyProbe(401, `{"code":"900902","message":"Missing Credentials"}`), "bad-key")
  assert.equal(classifyProbe(403, `{"code":"900908","message":"Resource forbidden "}`), "not-subscribed")
  assert.equal(classifyProbe(429), "throttled")
  assert.equal(classifyProbe(200), "ok")
  assert.equal(classifyProbe(400, "<ServiceException>missing layers</ServiceException>"), "ok")
  assert.equal(classifyProbe(503), "error")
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
