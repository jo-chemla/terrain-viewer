// The forest screening runner (scripts/screen-forest.mjs): its sheets, its
// filter, its blend and its contact sheet. No network.
import test from "node:test"
import assert from "node:assert/strict"
import proj4 from "proj4"
import { boxSize, contactSheetHtml, DEFAULTS, hillshade, inPolygons, keepSheet, monumentsIn, monumentsOf, parseArgs, ringsOf, sheetsOf, vatBlend } from "../scripts/screen-forest.mjs"

test("sheets: 1 km cells of the Lambert-93 grid whose centre is in the box", () => {
  const sheets = sheetsOf({ bbox: [6.135, 48.632, 6.15, 48.643], sheetM: 1000 }, proj4)
  assert.deepEqual(sheets.map((s: { id: string }) => s.id), ["0931_6843", "0931_6842"])
  const s = sheets[0]
  assert.deepEqual(s.l93, [931000, 6842000, 932000, 6843000])
  assert.ok(s.bbox[0] < s.centre[0] && s.centre[0] < s.bbox[2] && s.bbox[1] < s.centre[1] && s.centre[1] < s.bbox[3])
  // About 1 km at 1 m per pixel (the lon/lat box of a turned square is a little wider).
  const size = boxSize(s.bbox, 1)
  assert.ok(size.width > 1000 && size.width < 1080 && size.height > 1000 && size.height < 1080, JSON.stringify(size))
})

test("sheets: a polygon keeps the cells it touches", () => {
  const polygon = { type: "Feature", geometry: { type: "Polygon", coordinates: [[[6.136, 48.637], [6.149, 48.637], [6.149, 48.645], [6.136, 48.645], [6.136, 48.637]]] } }
  const polygons = ringsOf(polygon)
  assert.ok(inPolygons(6.14, 48.64, polygons) && !inPolygons(6.2, 48.64, polygons))
  const ids = sheetsOf({ polygons, sheetM: 1000 }, proj4).map((s: { id: string }) => s.id)
  assert.ok(ids.includes("0931_6843"))
  assert.ok(ids.length <= 4)
})

test("the filter: forested and gentle", () => {
  assert.equal(keepSheet({ canopyShare: 0.76, slopeMedian: 2.7 }).kept, true)
  assert.match(keepSheet({ canopyShare: 0.4, slopeMedian: 2.7 }).reason, /canopy 40% under 55%/)
  assert.match(keepSheet({ canopyShare: 0.9, slopeMedian: 12 }).reason, /median slope 12\.0° over 7\.5°/)
  assert.equal(keepSheet({ canopyShare: NaN, slopeMedian: 1 }).kept, false)
})

test("hillshade and the archaeology blend on plain cases", () => {
  // Flat ground: the sine of the sun's altitude.
  const flat = hillshade(new Float32Array(25).fill(100), 5, 5, 1, { altitude: 35 })
  assert.ok(Math.abs(flat[12] - Math.sin((35 * Math.PI) / 180)) < 1e-6)
  // A slope rising to the south-east faces the north-west sun: brighter than flat.
  const tilt = new Float32Array(25)
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) tilt[y * 5 + x] = (x + y) * 0.3
  assert.ok(hillshade(tilt, 5, 5, 1)[12] > flat[12])
  // Open flat ground: hillshade h, slope white, openness 90° (0.88), sky all visible.
  const h = 0.6
  const [v] = vatBlend({ hillshade: new Float32Array([h]), slope: new Float32Array([0]), openness: new Float32Array([90]), svf: new Float32Array([1]) })
  const x1 = 0.5 * h + 0.5, op = (90 - 68) / 25, x2 = 0.5 * x1 + 0.5 * (1 - 2 * (1 - x1) * (1 - op))
  assert.ok(Math.abs(v - x2) < 1e-6)
  // A hollow (little sky, low openness) is darker; a hole stays a hole.
  const [dark, hole] = vatBlend({ hillshade: new Float32Array([h, h]), slope: new Float32Array([30, NaN]), openness: new Float32Array([70, 90]), svf: new Float32Array([0.7, 1]) })
  assert.ok(dark < v && Number.isNaN(hole))
})

test("arguments, monuments and the contact sheet", () => {
  const o = parseArgs(["--bbox", "6.1,48.6,6.2,48.7", "--out=x", "--max-slope", "5"])
  assert.equal(o["max-slope"], 5)
  assert.equal(o.terrain, DEFAULTS.terrain)
  assert.throws(() => parseArgs(["--out", "x"]), /--bbox/)
  const monuments = monumentsOf({ keys: { r: "ref", n: "name" }, features: [{ geometry: { type: "Point", coordinates: [6.14, 48.64] }, properties: { r: "PA1", n: "Camp <A>" } }] })
  assert.deepEqual(monuments, [{ ref: "PA1", name: "Camp <A>", lng: 6.14, lat: 48.64 }])
  const html = contactSheetHtml([
    { id: "0931_6843", bbox: [6.13, 48.63, 6.15, 48.65], centre: [6.14, 48.64], canopyShare: 0.76, slopeMedian: 2.7, slopeMean: 3.5, kept: true, reason: "forested and gentle", picture: { width: 3006, height: 1000, panel: 998, gutter: 6 }, monuments: [{ ...monuments[0], commune: "X", protection: "inscrit" }], seconds: 60 },
    { id: "0932_6843", bbox: [6.15, 48.63, 6.17, 48.65], centre: [6.16, 48.64], canopyShare: 0.1, slopeMedian: 2, slopeMean: 2, kept: false, reason: "canopy 10% under 55%", monuments: [], seconds: 9 },
  ], o)
  assert.match(html, /1 of 2 sheets kept/)
  assert.match(html, /candidate, not a discovery/)
  assert.match(html, /notice\/merimee\/PA1">Camp &lt;A&gt;/)
  assert.equal((html.match(/class="mh"/g) ?? []).length, 3, "one ring per panel")
  // A monument just outside a sheet is listed with it, marked near.
  const [sheet] = sheetsOf({ bbox: [6.135, 48.632, 6.15, 48.643], sheetM: 1000 }, proj4)
  const listed = monumentsIn([{ ref: "A", lng: sheet.centre[0], lat: sheet.centre[1] }, { ref: "B", lng: sheet.centre[0], lat: sheet.bbox[1] - 0.001 }, { ref: "C", lng: sheet.centre[0], lat: sheet.bbox[1] - 0.01 }], sheet)
  assert.deepEqual(listed.map((m: { ref: string; near?: boolean }) => [m.ref, !!m.near]), [["A", false], ["B", true]])
})
