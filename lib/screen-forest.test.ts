// The forest screening runner (scripts/screen-forest.mjs): its sheets, its
// measures and score, its blend and its contact sheet. No network.
import test from "node:test"
import assert from "node:assert/strict"
import proj4 from "proj4"
import { boxSize, canopyFactor, contactSheetHtml, DEFAULTS, gridFor, hillshade, inPolygons, keepSheet, landUsePaths, measureGrids, monumentsIn, monumentsOf, parseArgs, pixelToLngLat, rankSheets, ringsOf, scoreSheet, sheetsOf, slopeFactor, vatBlend } from "../scripts/screen-forest.mjs"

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

test("sheets outside France: cells of the UTM zone, ids with the zone", () => {
  assert.equal(gridFor(6.14, 48.64).name, "Lambert-93")
  const grid = gridFor(-82.99, 39.02)
  assert.equal(grid.name, "UTM 17N")
  const sheets = sheetsOf({ bbox: [-83.0, 39.015, -82.985, 39.025], sheetM: 1000, grid }, proj4)
  assert.ok(sheets.length >= 1 && sheets.every((s: { id: string }) => /^17N_\d{4}_\d{4}$/.test(s.id)), JSON.stringify(sheets.map((s: { id: string }) => s.id)))
  const size = boxSize(sheets[0].bbox, 1)
  assert.ok(size.width > 1000 && size.width < 1080, JSON.stringify(size))
  assert.equal(gridFor(6.14, 48.64, "utm").name, "UTM 32N")
})

test("the first version's filter, kept for comparison", () => {
  assert.equal(keepSheet({ canopyShare: 0.76, slopeMedian: 2.7 }).kept, true)
  assert.match(keepSheet({ canopyShare: 0.4, slopeMedian: 2.7 }).reason, /canopy 40% under 55%/)
  assert.match(keepSheet({ canopyShare: 0.9, slopeMedian: 12 }).reason, /median slope 12\.0° over 7\.5°/)
  assert.equal(keepSheet({ canopyShare: NaN, slopeMedian: 1 }).kept, false)
})

/** A sheet of 80 x 80 pixels whose cells (4 x 4) are drawn by `cell(cx, cy)`: slope in degrees, canopy height in metres. */
function sheet(cell: (cx: number, cy: number) => { slope: number; canopy: number; built?: boolean; water?: boolean }) {
  const W = 80, slope = new Float32Array(W * W), canopyHeight = new Float32Array(W * W), built = new Uint8Array(W * W), water = new Uint8Array(W * W)
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const c = cell(Math.floor(x / 20), Math.floor(y / 20)), k = y * W + x
    slope[k] = c.slope; canopyHeight[k] = c.canopy; built[k] = c.built ? 1 : 0; water[k] = c.water ? 1 : 0
  }
  return { slope, canopyHeight, built, water, width: W, height: W }
}

test("measures: the whole sheet and its 16 cells", () => {
  // The west half is forest on a 3 degree slope, the east half a 30 degree bare cliff.
  const m = measureGrids(sheet((cx) => (cx < 2 ? { slope: 3, canopy: 18 } : { slope: 30, canopy: 0 })))
  assert.equal(m.cells.length, 16)
  assert.equal(m.canopyShare, 0.5); assert.equal(m.validShare, 1); assert.equal(m.builtShare, 0)
  assert.ok(Math.abs(m.slopeMedian - 16.5) < 1e-6 && Math.abs(m.slopeMean - 16.5) < 1e-6)
  assert.deepEqual([m.cells[0].canopy, m.cells[0].slope, m.cells[3].canopy, m.cells[3].slope], [1, 3, 0, 30])
  // Without a surface source the canopy is unknown, not zero.
  assert.equal(measureGrids({ ...sheet(() => ({ slope: 3, canopy: 0 })), canopyHeight: null }).canopyShare, null)
})

test("the score: one criterion lowers a rank and does not remove a sheet", () => {
  const score = (cell: Parameters<typeof sheet>[0]) => scoreSheet(measureGrids(sheet(cell)))
  const forest = score(() => ({ slope: 3, canopy: 18 }))
  assert.equal(forest.score, 1); assert.equal(forest.goodCells, 16); assert.deepEqual(forest.low, [])
  // A promontory: one gentle wooded cell beside cliffs. The first filter dropped it (median slope 30 degrees).
  const promontory = score((cx, cy) => (cx === 0 && cy === 0 ? { slope: 3, canopy: 18 } : { slope: 30, canopy: 18 }))
  assert.equal(keepSheet({ canopyShare: 1, slopeMedian: 30 }).kept, false)
  assert.ok(promontory.score > 0.5 && promontory.score < forest.score && !promontory.excluded, JSON.stringify(promontory))
  assert.deepEqual(promontory.low, ["steep"]); assert.equal(promontory.goodCells, 1)
  assert.match(promontory.reasons.join("; "), /median slope 30\.0°, 1 of 16 cells at 7\.5° or less/)
  // Open fields rank low, and are still there with their reason.
  const fields = score(() => ({ slope: 2, canopy: 0 }))
  assert.ok(fields.score > 0 && fields.score < 0.25 && !fields.excluded); assert.deepEqual(fields.low, ["little canopy"])
  // Steep everywhere and wooded: low too, never zero.
  const steep = score(() => ({ slope: 35, canopy: 20 }))
  assert.ok(steep.score > 0 && steep.score < 0.25 && !steep.excluded)
  // A town with a wood in one cell ranks above a town.
  const town = score(() => ({ slope: 2, canopy: 8, built: true }))
  assert.equal(town.excluded, "all built")
  const park = score((cx, cy) => (cx === 1 && cy === 1 ? { slope: 2, canopy: 15 } : { slope: 2, canopy: 8, built: true }))
  assert.ok(!park.excluded && park.score > 0.4, JSON.stringify(park)); assert.deepEqual(park.low, ["built-up"])
  assert.equal(score(() => ({ slope: 1, canopy: 0, water: true })).excluded, "all water")
  // No data: a hole everywhere, or the flat zero a source answers outside its coverage.
  assert.equal(score(() => ({ slope: NaN, canopy: NaN })).excluded, "no data")
  assert.match(score(() => ({ slope: 0, canopy: 0 })).excluded ?? "", /flat zero/)
  // The factors: full at the threshold, a floor of 0.1, 0.6 when unknown.
  assert.equal(canopyFactor(0.55), 1); assert.ok(Math.abs(canopyFactor(0) - 0.1) < 1e-9); assert.equal(canopyFactor(null), 0.6)
  assert.equal(slopeFactor(7.5), 1); assert.ok(Math.abs(slopeFactor(25) - 0.1) < 1e-9); assert.ok(Math.abs(slopeFactor(60) - 0.1) < 1e-9)
})

test("the rank: best first, excluded last, drawn at the score asked or the n best", () => {
  const records = [{ id: "a", score: 0.2 }, { id: "b", score: 0.9 }, { id: "c", score: 0, excluded: "no data" }, { id: "d", score: 0.5 }]
  const ranked = rankSheets(records, { minScore: 0.25 })
  assert.deepEqual(ranked.map((r: { id: string }) => r.id), ["b", "d", "a", "c"])
  assert.deepEqual(ranked.map((r: { kept: boolean }) => r.kept), [true, true, false, false])
  assert.deepEqual(rankSheets(records, { pictures: 1 }).map((r: { kept: boolean }) => r.kept), [true, false, false, false])
  assert.deepEqual(rankSheets(records, { minScore: 0 }).map((r: { kept: boolean }) => r.kept), [true, true, true, false])
})

test("land use: the polygons of a vector tile in the pixels of a box", () => {
  // Tile 14/8192/8191 starts at longitude 0 and ends at the equator; a square over its south-west quarter.
  const tile = { z: 14, x: 8192, y: 8191, layers: { building: [], water: [{ class: "lake", extent: 4096, rings: [[[0, 2048], [2048, 2048], [2048, 4096], [0, 4096]]] }], landuse: [{ class: "residential", extent: 4096, rings: [[[2048, 0], [4096, 0], [4096, 2048], [2048, 2048]]] }, { class: "meadow", extent: 4096, rings: [[[0, 0], [10, 0], [10, 10]]] }] } }
  const east = 360 / 2 ** 14, north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * 8191) / 2 ** 14))) * 180) / Math.PI
  const paths = landUsePaths([tile], [0, 0, east, north], 100, 100)
  assert.equal(paths.water, "M0.0 50.0L50.0 50.0L50.0 100.0L0.0 100.0Z")
  assert.equal(paths.built, "M50.0 0.0L100.0 0.0L100.0 50.0L50.0 50.0Z")
  const [lng, lat] = pixelToLngLat([0, 0, east, north], 100, 100, 49.5, 49.5)
  assert.ok(Math.abs(lng - east / 2) < 1e-9 && Math.abs(lat - north / 2) < 1e-6)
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
  const o: Record<string, unknown> = parseArgs(["--bbox", "6.1,48.6,6.2,48.7", "--out=x", "--max-slope", "5", "--detect", "rings,rectangles"])
  assert.equal(o["max-slope"], 5)
  assert.deepEqual(o.detect, ["rings", "rectangles"])
  assert.deepEqual((parseArgs(["--bbox", "6.1,48.6,6.2,48.7", "--out=x"]) as Record<string, unknown>).detect, [])
  assert.throws(() => parseArgs(["--bbox", "6.1,48.6,6.2,48.7", "--out=x", "--detect", "mounds"]), /--detect/)
  assert.throws(() => parseArgs(["--bbox", "6.1,48.6,6.2,48.7", "--out=x", "--grid", "osgb"]), /--grid/)
  assert.equal(o.terrain, DEFAULTS.terrain)
  assert.throws(() => parseArgs(["--out", "x"]), /--bbox/)
  const monuments = monumentsOf({ keys: { r: "ref", n: "name" }, features: [{ geometry: { type: "Point", coordinates: [6.14, 48.64] }, properties: { r: "PA1", n: "Camp <A>" } }] })
  assert.deepEqual(monuments, [{ ref: "PA1", name: "Camp <A>", lng: 6.14, lat: 48.64 }])
  const cells = Array.from({ length: 16 }, () => ({ valid: 1, canopy: 0.8, slope: 3, flat: 0, built: 0, water: 0 }))
  const records = rankSheets([
    { id: "0932_6843", bbox: [6.15, 48.63, 6.17, 48.65], centre: [6.16, 48.64], canopyShare: 0.1, slopeMedian: 2, slopeMean: 2, builtShare: 0.3, waterShare: 0, cells, score: 0.21, goodCells: 0, reasons: ["canopy 10%"], low: ["little canopy", "built-up"], firstFilter: { kept: false, reason: "canopy 10% under 55%" }, monuments: [], seconds: 9 },
    { id: "0931_6843", bbox: [6.13, 48.63, 6.15, 48.65], centre: [6.14, 48.64], canopyShare: 0.76, slopeMedian: 2.7, slopeMean: 3.5, builtShare: 0, waterShare: 0, cells, score: 0.97, goodCells: 16, reasons: ["canopy 76%", "median slope 2.7°"], low: [], firstFilter: { kept: true, reason: "forested and gentle" }, picture: { width: 3006, height: 1000, panel: 998, gutter: 6 }, monuments: [{ ...monuments[0], commune: "X", protection: "inscrit" }], candidates: [{ kind: "rectangle", polarity: "ditch", lng: 6.14, lat: 48.64, sizeM: 80, score: 0.6 }], seconds: 3, pictureSeconds: 60 },
    { id: "0933_6843", bbox: [6.17, 48.63, 6.19, 48.65], centre: [6.18, 48.64], canopyShare: null, slopeMedian: 0, slopeMean: 0, builtShare: null, waterShare: null, cells, score: 0, goodCells: 0, excluded: "no data", reasons: [], low: [], monuments: [], seconds: 1 },
  ], { minScore: 0.25 })
  const html = contactSheetHtml(records, o)
  assert.match(html, /1 of 3 sheets drawn, 1 excluded/)
  assert.match(html, /candidate, not a discovery/)
  assert.match(html, /notice\/merimee\/PA1">Camp &lt;A&gt;/)
  assert.equal((html.match(/class="mh"/g) ?? []).length, 3, "one ring per panel")
  assert.equal((html.match(/class="cand rectangle"/g) ?? []).length, 1, "a candidate is outlined on the first view")
  // Every sheet is in the table, best first, with why it ranks low or is excluded.
  assert.ok(html.indexOf("<td>1</td>") < html.indexOf("<td>2</td>") && html.indexOf("<td>2</td>") < html.indexOf("<td>3</td>"))
  assert.match(html, /not drawn \(score under 0\.4: little canopy, built-up\)/)
  assert.match(html, /excluded: no data/)
  assert.match(html, /canopy 10% under 55%/)
  // A monument just outside a sheet is listed with it, marked near.
  const [sheet] = sheetsOf({ bbox: [6.135, 48.632, 6.15, 48.643], sheetM: 1000 }, proj4)
  const listed = monumentsIn([{ ref: "A", lng: sheet.centre[0], lat: sheet.centre[1] }, { ref: "B", lng: sheet.centre[0], lat: sheet.bbox[1] - 0.001 }, { ref: "C", lng: sheet.centre[0], lat: sheet.bbox[1] - 0.01 }], sheet)
  assert.deepEqual(listed.map((m: { ref: string; near?: boolean }) => [m.ref, !!m.near]), [["A", false], ["B", true]])
})
