// node scripts/test-lib.mjs lib/ndsm-mode.test.ts
// The nDSM / DEM difference mode's tiles: the view's terrain minus a
// subtrahend, through demdiff://. Offline: the two operands' tiles are put in
// the decoded-tile cache the protocol reads.
import { test } from "node:test"
import assert from "node:assert/strict"
import { ndsmTileSpec, ndsmRangeForRamp, NDSM_DEFAULT_LOOK, rangeFromSlider, rangeToSlider, NDSM_RANGE_MIN, NDSM_RANGE_SLIDER_STEPS, type NdsmOperand } from "./ndsm-mode"
import { demDiffProtocol } from "./demdiff-protocol"
import { sharedTileCache, type DecodedTile } from "./normal-derived-protocol"
import { colorRampsClassic, extractStops, remapColorRampStops } from "./color-ramps"

// toTileImage's two browser types: hand the pixels straight back.
const g = globalThis as Record<string, unknown>
g.ImageData = class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} }
g.createImageBitmap = async (d: unknown) => d

const DSM: NdsmOperand = { template: "https://dsm.test/{z}/{x}/{y}.png", encoding: "terrarium", tileSize: 256, minzoom: 2, maxzoom: 14 }
const DTM: NdsmOperand = { template: "https://dtm.test/{z}/{x}/{y}.png", encoding: "mapbox", tileSize: 256, minzoom: 0, maxzoom: 12 }

const flat = (value: number, size = 256, valid?: Uint8Array): DecodedTile => ({ data: new Float32Array(size * size).fill(value), width: size, height: size, ...(valid ? { valid } : {}) })
const put = (op: NdsmOperand, z: number, x: number, y: number, tile: DecodedTile | null) =>
  sharedTileCache.set(op.template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)), Promise.resolve(tile))

/** A mode tile's values (Terrain-RGB) and its hole flags (alpha 254). */
async function tile(spec: { template: string; tileSize: number }, z: number, x: number, y: number) {
  const url = spec.template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  const { data } = await demDiffProtocol({ url }, new AbortController()) as unknown as { data: { data: Uint8ClampedArray; width: number } }
  const px = data.data, n = px.length / 4
  const values = new Float64Array(n), holes = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    values[i] = Math.round((-10000 + (px[i * 4] * 65536 + px[i * 4 + 1] * 256 + px[i * 4 + 2]) * 0.1) * 10) / 10
    holes[i] = px[i * 4 + 3] === 254 ? 1 : 0
  }
  return { values, holes, width: data.width }
}

test("the template is a demdiff:// one on the view terrain's grid, Terrain-RGB", () => {
  const spec = ndsmTileSpec(DSM, DTM)
  assert.match(spec.template, /^demdiff:\/\/terrarium\/mapbox\/256~0~0~14~12\/0\//)
  assert.ok(spec.template.endsWith("/{z}/{x}/{y}"))
  assert.equal(spec.encoding, "mapbox")
  assert.equal(spec.tileSize, 256)
})

test("zoom range: the higher floor, the finer operand's ceiling", () => {
  assert.deepEqual([ndsmTileSpec(DSM, DTM).minzoom, ndsmTileSpec(DSM, DTM).maxzoom], [2, 14])
  // Inverting changes the sign, not the range.
  assert.deepEqual([ndsmTileSpec(DSM, DTM, { invert: true }).minzoom, ndsmTileSpec(DSM, DTM, { invert: true }).maxzoom], [2, 14])
  // A 512 px terrain: tiles are 512 px, and a 256 px subtrahend's z12 is this grid's z11.
  const spec = ndsmTileSpec({ ...DSM, tileSize: 512, maxzoom: 13 }, { ...DTM, maxzoom: 16 })
  assert.equal(spec.tileSize, 512)
  assert.equal(spec.maxzoom, 15)
  // No declared range (a WMS on both sides): none invented.
  const open = ndsmTileSpec({ ...DSM, minzoom: undefined, maxzoom: undefined }, { ...DTM, minzoom: undefined, maxzoom: undefined })
  assert.equal(open.minzoom, undefined)
  assert.equal(open.maxzoom, undefined)
})

test("invert swaps the operands, the offset rides in the address", () => {
  const inv = ndsmTileSpec(DSM, DTM, { invert: true, offsetM: -1.234 })
  assert.match(inv.template, /^demdiff:\/\/mapbox\/terrarium\/256~0~0~12~14\/-1\.23\//)
  assert.notEqual(ndsmTileSpec(DSM, DTM).template, ndsmTileSpec(DSM, DTM, { offsetM: 2 }).template, "a new offset is a new cache key")
  assert.match(ndsmTileSpec(DSM, DTM, { offsetM: NaN }).template, /\/256~0~0~14~12\/0\//)
})

test("a tile reads terrain minus subtrahend; invert flips the sign; the offset is added", async () => {
  put(DSM, 10, 5, 6, flat(112.5)); put(DTM, 10, 5, 6, flat(100))
  assert.equal((await tile(ndsmTileSpec(DSM, DTM), 10, 5, 6)).values[1000], 12.5)
  assert.equal((await tile(ndsmTileSpec(DSM, DTM, { invert: true }), 10, 5, 6)).values[1000], -12.5)
  assert.equal((await tile(ndsmTileSpec(DSM, DTM, { offsetM: -2 }), 10, 5, 6)).values[1000], 10.5)
  assert.equal((await tile(ndsmTileSpec(DSM, DTM, { invert: true, offsetM: -2 }), 10, 5, 6)).values[1000], -14.5)
})

test("above the subtrahend's maxzoom its ancestor tile is read, with no request deeper", async () => {
  // DTM stops at z12; the view asks z14 (x 8+2, y 12+1 inside z12 tile 2/3).
  put(DSM, 14, 10, 13, flat(57)); put(DTM, 12, 2, 3, flat(50))
  const before = sharedTileCache.size
  const t = await tile(ndsmTileSpec(DSM, DTM), 14, 10, 13)
  assert.equal(t.values[0], 7)
  assert.equal(t.values[t.values.length - 1], 7)
  assert.equal(sharedTileCache.size, before, "no z14 or z13 tile of the subtrahend was asked for")
})

test("a 512 px terrain over a 256 px subtrahend gives 512 px tiles", async () => {
  const big = { ...DSM, template: "https://dsm512.test/{z}/{x}/{y}.png", tileSize: 512 }
  put(big, 9, 1, 1, flat(30, 512)); put(DTM, 9, 1, 1, flat(10))
  const t = await tile(ndsmTileSpec(big, DTM), 9, 1, 1)
  assert.equal(t.width, 512)
  assert.equal(t.values[512 * 300 + 17], 20)
})

test("where either side has no data the pixel is a hole: 0 m, alpha 254", async () => {
  const valid = new Uint8Array(256 * 256).fill(1); valid[0] = 0
  put(DSM, 8, 3, 3, flat(40)); put(DTM, 8, 3, 3, flat(25, 256, valid))
  const t = await tile(ndsmTileSpec(DSM, DTM), 8, 3, 3)
  assert.deepEqual([t.values[0], t.holes[0]], [0, 1])
  assert.deepEqual([t.values[5000], t.holes[5000]], [15, 0])
})

test("the dead band: a difference smaller than it either way is the floor, alpha 0; larger ones and holes are untouched", async () => {
  const left = new Float32Array(256 * 256).fill(100.3) // +0.3 m
  for (let i = 0; i < 256; i++) left[256 * 10 + i] = 99.25 // -0.75 m (exact in float32 and in Terrain-RGB's 0.1 m steps: 99.2 would read -0.9)
  for (let i = 0; i < 256; i++) left[256 * 20 + i] = 101.5 // +1.5 m
  const valid = new Uint8Array(256 * 256).fill(1); valid[0] = 0
  put(DSM, 9, 7, 7, { data: left, width: 256, height: 256 }); put(DTM, 9, 7, 7, flat(100, 256, valid))
  const raw = async (spec: { template: string }) => {
    const url = spec.template.replace("{z}", "9").replace("{x}", "7").replace("{y}", "7")
    return ((await demDiffProtocol({ url }, new AbortController())) as unknown as { data: { data: Uint8ClampedArray } }).data.data
  }
  // Off: the address is the old one, every value drawn.
  assert.equal(ndsmTileSpec(DSM, DTM, { deadbandM: 0 }).template, ndsmTileSpec(DSM, DTM).template)
  const spec = ndsmTileSpec(DSM, DTM, { deadbandM: 0.5 })
  assert.match(spec.template, /\/256~0~0~14~12\/0~0\.5\//, "the dead band rides in the address: a new cache key")
  const px = await raw(spec), t = await tile(spec, 9, 7, 7)
  const at = (row: number) => 256 * row + 100
  assert.deepEqual([...px.subarray(at(5) * 4, at(5) * 4 + 4)], [0, 0, 0, 0], "+0.3 m: the -10000 m floor, alpha 0")
  assert.deepEqual([t.values[at(10)], px[at(10) * 4 + 3]], [-0.8, 255])
  assert.deepEqual([t.values[at(20)], px[at(20) * 4 + 3]], [1.5, 255])
  assert.deepEqual([t.values[0], t.holes[0]], [0, 1], "a hole stays a hole")
  // After the offset: with -0.5 m and a 1 m band, +0.3 becomes -0.2 (hidden), -0.75 becomes -1.25 and +1.5 becomes +1.0 (drawn: the band is strict).
  const off = await raw(ndsmTileSpec(DSM, DTM, { deadbandM: 1, offsetM: -0.5 }))
  assert.deepEqual([px[at(5) * 4 + 3], off[at(5) * 4 + 3], off[at(10) * 4 + 3], off[at(20) * 4 + 3]], [0, 0, 255, 255])
  // Invert: |value| is what counts, so the same pixels hide.
  const inv = await raw(ndsmTileSpec(DSM, DTM, { deadbandM: 0.5, invert: true }))
  assert.deepEqual([inv[at(5) * 4 + 3], inv[at(10) * 4 + 3]], [0, 255])
})

test("the default look names a ramp that exists; the heights ramp, still listed, leaves the ground untinted", () => {
  assert.ok(NDSM_DEFAULT_LOOK.ndsmColorRamp in colorRampsClassic, NDSM_DEFAULT_LOOK.ndsmColorRamp)
  const stops = colorRampsClassic["ndsm-heights"].colors.slice(3)
  assert.equal(stops[0], 0)
  assert.match(String(stops[1]), /rgba\(.*, 0\)$/)
  assert.equal(NDSM_DEFAULT_LOOK.ndsmMin, -NDSM_DEFAULT_LOOK.ndsmMax)
})

test("negative differences survive the Terrain-RGB encoding (-10000 m base): no clamp at 0", async () => {
  // Raw decode, no rounding: within one 0.1 m step of the true value.
  const raw = async (spec: { template: string }, z: number, x: number, y: number) => {
    const url = spec.template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
    const { data } = await demDiffProtocol({ url }, new AbortController()) as unknown as { data: { data: Uint8ClampedArray } }
    const px = data.data
    return -10000 + (px[4000] * 65536 + px[4001] * 256 + px[4002]) * 0.1
  }
  const cases: [number, number, number][] = [[100, 100.3, -0.3], [100, 112.5, -12.5], [50, 80, -30], [0, 900, -900], [-400, 9000, -9400]]
  let y = 0
  for (const [a, b, want] of cases) {
    put(DSM, 11, 7, y, flat(a)); put(DTM, 11, 7, y, flat(b))
    const got = await raw(ndsmTileSpec(DSM, DTM), 11, 7, y++)
    assert.ok(got < 0, `${want} m stays negative (${got})`)
    assert.ok(Math.abs(got - want) <= 0.1 + 1e-9, `${want} m within 0.1 m (${got})`)
  }
})

test("the default look: diverging, symmetric, ±25 m", () => {
  assert.deepEqual(NDSM_DEFAULT_LOOK, { ndsmColorRamp: "diverging-blue-transparent-red", ndsmMin: -25, ndsmMax: 25, ndsmSymmetric: true, ndsmInvertColorRamp: false })
})

/** The colour a ramp gives `value` once its stops are spread over min..max. */
const colourAt = (rampId: keyof typeof colorRampsClassic, min: number, max: number, value: number) => {
  const remapped = remapColorRampStops(colorRampsClassic[rampId].colors, min, max, false) as unknown[]
  const pairs: [number, string][] = []
  for (let i = 3; i < remapped.length; i += 2) pairs.push([remapped[i] as number, String(remapped[i + 1])])
  return pairs.reduce((best, p) => (Math.abs(p[0] - value) < Math.abs(best[0] - value) ? p : best))[1]
}

test("why the view drew blue: a diverging ramp over 0..30 puts 0 m on its blue end; symmetric puts it in the middle", () => {
  assert.equal(colourAt("diverging-blue-white-red", 0, 30, 0), "rgb(33, 102, 172)")
  assert.equal(colourAt("diverging-blue-white-red", -25, 25, 0), "rgb(255, 255, 255)")
  assert.match(colourAt(NDSM_DEFAULT_LOOK.ndsmColorRamp, NDSM_DEFAULT_LOOK.ndsmMin, NDSM_DEFAULT_LOOK.ndsmMax, 0), /, 0\)$/, "0 m untinted by default")
})

test("picking a diverging ramp over a range that does not cross 0 makes it symmetric", () => {
  const domain = (id: keyof typeof colorRampsClassic) => { const s = extractStops(colorRampsClassic[id].colors); return { min: Math.min(...s), max: Math.max(...s) } }
  const div = domain("diverging-blue-white-red")
  assert.deepEqual(ndsmRangeForRamp(div, { ndsmMin: 0, ndsmMax: 30 }), { ndsmSymmetric: true, ndsmMin: -30, ndsmMax: 30 })
  assert.deepEqual(ndsmRangeForRamp(div, { ndsmMin: -40, ndsmMax: -5 }), { ndsmSymmetric: true, ndsmMin: -40, ndsmMax: 40 })
  assert.deepEqual(ndsmRangeForRamp(div, { ndsmMin: 0, ndsmMax: 0 }), { ndsmSymmetric: true, ndsmMin: -25, ndsmMax: 25 })
  // Already crossing 0: kept (an asymmetric range around 0 is a choice).
  assert.deepEqual(ndsmRangeForRamp(div, { ndsmMin: -5, ndsmMax: 20 }), {})
  // A sequential ramp (the heights one, or any other) keeps the range.
  assert.deepEqual(ndsmRangeForRamp(domain("ndsm-heights"), { ndsmMin: -25, ndsmMax: 25 }), {})
  const other = (Object.keys(colorRampsClassic) as (keyof typeof colorRampsClassic)[]).find((k) => k !== "ndsm-heights" && domain(k).min === 0)!
  assert.deepEqual(ndsmRangeForRamp(domain(other), { ndsmMin: 0, ndsmMax: 30 }), {})
})

test("range slider: log scale from 1 cm to the maximum, round trip", () => {
  assert.equal(rangeFromSlider(0, 100), NDSM_RANGE_MIN)
  assert.equal(rangeFromSlider(NDSM_RANGE_SLIDER_STEPS, 100), 100)
  assert.equal(rangeFromSlider(NDSM_RANGE_SLIDER_STEPS / 2, 100), 1)
  for (const m of [0.01, 0.05, 0.3, 2, 25, 100]) assert.equal(rangeFromSlider(rangeToSlider(m, 100), 100), m, String(m))
  assert.equal(rangeToSlider(0, 100), 0, "0 sits at the 1 cm end")
})
