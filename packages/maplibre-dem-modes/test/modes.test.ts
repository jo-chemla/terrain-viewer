// node scripts/test-lib.mjs packages/maplibre-dem-modes/test/modes.test.ts
// The modes without a map: a stand-in for `maplibregl` that keeps the
// registered protocols, a DEM whose tiles are computed (no network), and the
// few browser classes the core reads pixels with.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createDemCore, demSource, terrariumToElevation, type TileImage } from "@iconem/dem-core"
import { analysisMode, lightingMode, reliefMode, rampTable, type MapLibreProtocols } from "../src/index.ts"
import { metricLocalReliefPlan } from "../src/relief.ts"

// ---------- the browser, as far as the core needs it ----------
interface FakeBitmap { width: number; height: number; data: Uint8ClampedArray; close(): void }
class FakeImageData {
  data: Uint8ClampedArray; width: number; height: number
  constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height }
}
class FakeCanvas {
  private bitmap: FakeBitmap | null = null
  width: number; height: number
  constructor(width: number, height: number) { this.width = width; this.height = height }
  getContext() {
    return {
      drawImage: (bitmap: FakeBitmap) => { this.bitmap = bitmap },
      getImageData: () => new FakeImageData(this.bitmap!.data, this.width, this.height),
    }
  }
}
const bitmapOf = (data: Uint8ClampedArray, width: number, height: number): FakeBitmap => ({ width, height, data, close() {} })
Object.assign(globalThis, {
  ImageData: FakeImageData,
  OffscreenCanvas: FakeCanvas,
  createImageBitmap: async (image: FakeImageData) => bitmapOf(image.data, image.width, image.height),
})

// ---------- a DEM of computed tiles ----------
const N = 64, Z = 12
/** Ground resolution of a tile's pixels at its central row, in metres. */
function pixelSizeM(z: number, y: number): number {
  const lat = Math.atan(Math.sinh(Math.PI - (2 * Math.PI * (y + 0.5)) / 2 ** z))
  return (2 * Math.PI * 6378137 * Math.cos(lat)) / (N * 2 ** z)
}
/** Heights from a function of the pixel's column and row in the world at zoom Z. */
function demOf(height: (col: number, row: number) => number) {
  let fetched = 0
  const core = createDemCore({
    loadTile: async (url) => {
      fetched++
      const [z, x, y] = url.split("/").slice(-3).map(Number)
      const step = 2 ** (Z - z) // an ancestor's pixel covers `step` pixels of zoom Z
      const data = new Uint8ClampedArray(N * N * 4)
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        const v = height((x * N + c + 0.5) * step - 0.5, (y * N + r + 0.5) * step - 0.5) + 32768
        const p = (r * N + c) * 4
        data[p] = Math.floor(v / 256); data[p + 1] = Math.floor(v) % 256; data[p + 2] = Math.floor((v - Math.floor(v)) * 256); data[p + 3] = 255
      }
      return bitmapOf(data, N, N) as unknown as ImageBitmap
    },
  })
  const dem = demSource({ tiles: "https://dem.test/{z}/{x}/{y}", encoding: "terrarium", tileSize: N, maxzoom: Z, core })
  return { dem, fetched: () => fetched }
}

// ---------- a stand-in for maplibregl ----------
type Handler = (params: { url: string }, abortController: AbortController) => Promise<{ data: TileImage }>
function fakeMapLibre() {
  const protocols = new Map<string, Handler>()
  const maplibregl: MapLibreProtocols = {
    addProtocol: (scheme, handler) => { protocols.set(scheme, handler as Handler) },
    removeProtocol: (scheme) => { protocols.delete(scheme) },
  }
  /** What MapLibre does with a source's tile address. */
  const request = async (template: string, z: number, x: number, y: number) => {
    const url = template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
    const { data } = await protocols.get(url.split("://")[0])!({ url }, new AbortController())
    return (data as unknown as FakeBitmap).data
  }
  return { maplibregl, protocols, request }
}

// The tile under test, just north of the equator, and a point in its middle.
const X = 2048, Y = 2047
const lngLatOf = (col: number, row: number) => {
  const fx = (X + (col + 0.5) / N) / 2 ** Z, fy = (Y + (row + 0.5) / N) / 2 ** Z
  return { lng: fx * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * fy))) * 180) / Math.PI }
}
const close = (got: number | null, want: number, tol: number, what = "") => assert.ok(got !== null && Math.abs(got - want) <= tol, `${what} ${got} is not ${want} (within ${tol})`)

test("analysisMode: slope of a plane, as tiles and under a point", async () => {
  const { dem } = demOf((col) => 1000 + 8 * col) // rises 8 m per pixel to the east
  const { maplibregl, protocols, request } = fakeMapLibre()
  const slope = analysisMode(maplibregl, dem, { type: "slope" })
  assert.equal(protocols.size, 1)
  const source = slope.source
  assert.equal(source.type, "raster-dem")
  assert.equal(source.encoding, "terrarium")
  assert.equal(source.tileSize, N)
  assert.equal(source.maxzoom, Z)
  assert.ok(source.tiles[0].startsWith(`${slope.scheme}://1/`))

  const want = (Math.atan(8 / pixelSizeM(Z, Y)) * 180) / Math.PI
  const pixels = await request(source.tiles[0], Z, X, Y)
  assert.equal(pixels.length, N * N * 4)
  const p = (20 * N + 30) * 4
  close(terrariumToElevation(pixels[p], pixels[p + 1], pixels[p + 2]), want, 0.01, "slope in the tile")
  close(await slope.valueAt(lngLatOf(30, 20)), want, 0.01, "slope under the point")
  close(await slope.valueAt([lngLatOf(5, 60).lng, lngLatOf(5, 60).lat], Z), want, 0.01, "slope under a [lng, lat]")
  assert.equal(await slope.valueAt({ lng: 0, lat: 89.9 }), null, "beyond the Mercator square")
  assert.equal(slope.measure?.unit, "degrees")

  slope.remove()
  assert.equal(protocols.size, 0)
})

test("set: a new tile address, the old one refused, the elevation not fetched again", async () => {
  const { dem, fetched } = demOf((col, row) => 500 + 3 * col + 2 * row)
  const { maplibregl, request } = fakeMapLibre()
  const mode = analysisMode(maplibregl, dem, { type: "slope" })
  const first = mode.source.tiles[0]
  await request(first, Z, X, Y)
  const afterFirst = fetched()
  assert.equal(afterFirst, 9, "the tile and its eight neighbours")

  // A map that was given the source: set() hands it the new address.
  const given: string[][] = []
  const map = { sources: new Map<string, unknown>(), addSource(id: string, s: unknown) { this.sources.set(id, s) }, getSource: () => ({ setTiles: (t: string[]) => given.push(t) }) }
  mode.addTo(map as never, "m")
  assert.equal(map.sources.size, 1)

  mode.set({ type: "aspect" })
  const second = mode.source.tiles[0]
  assert.notEqual(second, first)
  assert.deepEqual(given, [[second]])
  assert.equal(mode.options.type, "aspect")
  assert.equal(mode.measure?.unit, "degrees clockwise from north")
  await assert.rejects(request(first, Z, X, Y), { name: "AbortError" })

  // Downhill is to the north-west: the bearing of (-3 east, +2 north).
  const want = (Math.atan2(-3, 2) * 180) / Math.PI + 360
  close(await mode.valueAt(lngLatOf(32, 32)), want, 0.05, "aspect")
  await request(second, Z, X, Y)
  assert.equal(fetched(), afterFirst, "decoded tiles are kept by the core")
  mode.remove()
})

test("ramp and colored tiles", async () => {
  const { dem } = demOf((col) => 1000 + 8 * col)
  const { maplibregl, request } = fakeMapLibre()
  const mode = analysisMode(maplibregl, dem, { type: "slope" })
  assert.deepEqual(mode.ramp("greys"), ["interpolate", ["linear"], ["elevation"], 0, "#000000", 60, "#ffffff"])
  assert.deepEqual(mode.ramp("greys", { min: 10, max: 20, reverse: true }), ["interpolate", ["linear"], ["elevation"], 10, "#ffffff", 20, "#000000"])

  // A curvature's tiles carry it scaled: the ramp's stops are in tile numbers.
  const curvature = analysisMode(maplibregl, dem, { type: "curvature", curvature: "profile" })
  const stops = curvature.ramp("greys", { min: -0.01, max: 0.01 })
  close(stops[3] as number, -1000, 1e-9); close(stops[5] as number, 1000, 1e-9)
  close(await curvature.valueAt(lngLatOf(32, 32)), 0, 1e-5, "a plane has no curvature")
  curvature.remove()

  mode.set({ colored: { ramp: "greys", min: 0, max: 24 } })
  assert.equal(mode.source.type, "raster")
  assert.equal(mode.source.encoding, undefined)
  const pixels = await request(mode.source.tiles[0], Z, X, Y)
  const slope = (Math.atan(8 / pixelSizeM(Z, Y)) * 180) / Math.PI
  const grey = rampTable("greys")[Math.round((slope / 24) * 255) * 4]
  const p = (10 * N + 10) * 4
  assert.deepEqual([...pixels.slice(p, p + 4)], [grey, grey, grey, 255])
  mode.remove()
})

test("reliefMode: flat ground, a pit, and the local relief of a bump", async () => {
  const flat = demOf(() => 250)
  const { maplibregl } = fakeMapLibre()
  const centre = lngLatOf(32, 32)

  const svf = reliefMode(maplibregl, flat.dem, { type: "sky-view-factor", radius: 8, precision: "precise" })
  close(await svf.valueAt(centre), 1, 1e-6, "sky-view factor of flat ground")
  const open = reliefMode(maplibregl, flat.dem, { type: "openness", radius: 8 })
  close(await open.valueAt(centre), 90, 1e-6, "openness of flat ground")
  const dominance = reliefMode(maplibregl, flat.dem, { type: "local-dominance" })
  const flatDominance = await dominance.valueAt(centre)
  assert.ok(flatDominance !== null && Number.isFinite(flatDominance))

  // A pit 2000 m deep (the pixels are 150 m), 6 pixels across, under the centre of the tile.
  const pitCol = X * N + 32, pitRow = Y * N + 32
  const pit = demOf((col, row) => 2500 - 2000 * Math.exp(-((col - pitCol) ** 2 + (row - pitRow) ** 2) / 18))
  const svfPit = reliefMode(maplibregl, pit.dem, { type: "sky-view-factor", radius: 8, precision: "precise" })
  const inPit = await svfPit.valueAt(centre), away = await svfPit.valueAt(lngLatOf(5, 5))
  assert.ok(inPit !== null && inPit < 0.9, `the bottom of the pit sees less sky (${inPit})`)
  close(away, 1, 0.01, "far from the pit")
  svfPit.set({ type: "openness", negative: true })
  const negative = await svfPit.valueAt(centre)
  assert.ok(negative !== null && negative > 95, `negative openness is above 90 degrees in a pit (${negative})`)

  // The local relief model: the bottom of the pit is below its smoothed surroundings.
  const lrm = reliefMode(maplibregl, pit.dem, { type: "local-relief-model", radius: 16 })
  const depth = await lrm.valueAt(centre)
  assert.ok(depth !== null && depth < -1000 && depth > -2020, `local relief in the pit (${depth})`)
  close(await lrm.valueAt(lngLatOf(4, 4)), 0, 0.5, "local relief away from the pit")
  assert.equal(lrm.source.type, "raster-dem")
  // The metric model: radii in metres (the pixels are about 150 m here). A
  // pit of sigma 3 pixels under a Gaussian of sigma 5 pixels keeps
  // 1 - 9 / (9 + 25) of its depth.
  const px = metricLocalReliefPlan(Z, Y, N, { scalesM: [1] }).pixelM
  const metric = reliefMode(maplibregl, pit.dem, { type: "local-relief-model", scalesM: [10 * px] })
  const metricDepth = await metric.valueAt(centre)
  assert.ok(metricDepth !== null && Math.abs(metricDepth - -2000 * (1 - 9 / 34)) < 80, `metric local relief in the pit (${metricDepth})`)
  close(await metric.valueAt(lngLatOf(4, 4)), 0, 0.5, "metric local relief away from the pit")
  assert.equal(metricLocalReliefPlan(Z, Y, N, { scalesM: [10 * px] }).haloPx, 15)
  metric.remove()
  for (const mode of [svf, open, dominance, svfPit, lrm]) mode.remove()

  assert.throws(() => reliefMode(maplibregl, flat.dem, { type: "nothing" as never }), /unknown type/)
})

test("lightingMode: a wall's shadow, the normal map of flat ground, Phong", async () => {
  // A wall 1500 m high (the pixels are 150 m) along a north-south line, east of the tile's centre.
  const wallCol = X * N + 40
  const { dem } = demOf((col) => (Math.abs(col - wallCol) <= 1 ? 1500 : 0))
  const { maplibregl, request } = fakeMapLibre()

  // Sun in the east, 30 degrees up: the shadow falls to the west of the wall,
  // 1500 / tan(30°) metres long.
  const shadow = lightingMode(maplibregl, dem, { type: "shadow", azimuth: 90, altitude: 30, radius: 32 })
  assert.equal(shadow.source.type, "raster")
  assert.equal(shadow.measure, null)
  assert.throws(() => shadow.ramp(), /no ramp/)
  const reach = 1500 / Math.tan(Math.PI / 6) / pixelSizeM(Z, Y) // in pixels
  assert.ok(reach > 4 && reach < 30, `the test's shadow fits its radius (${reach} px)`)
  assert.equal(await shadow.valueAt(lngLatOf(38 - Math.floor(reach / 2), 32)), 1, "in the shadow")
  assert.equal(await shadow.valueAt(lngLatOf(Math.floor(38 - reach - 4), 32)), 0, "beyond the shadow")
  assert.equal(await shadow.valueAt(lngLatOf(50, 32)), 0, "on the sunny side")
  // The sun moved to the west: the other side is in shadow.
  shadow.set({ azimuth: 270 })
  assert.equal(await shadow.valueAt(lngLatOf(42 + Math.floor(reach / 2), 32)), 1, "in the shadow, sun in the west")
  assert.equal(await shadow.valueAt(lngLatOf(30, 32)), 0)
  shadow.remove()

  const flat = demOf(() => 100)
  const normals = lightingMode(maplibregl, flat.dem, { type: "normals" })
  const pixels = await request(normals.source.tiles[0], Z, X, Y)
  assert.deepEqual([...pixels.slice(0, 4)], [128, 128, 255, 255], "flat ground looks up")
  normals.remove()

  // Phong on flat ground, light straight above: ambient 0.35 + diffuse 0.5,
  // drawn as black of alpha 1 - 0.85.
  const phong = lightingMode(maplibregl, flat.dem, { type: "phong", azimuth: 0, altitude: 90, diffuse: 0.5, specular: 0 })
  const lit = await request(phong.source.tiles[0], Z, X, Y)
  assert.deepEqual([...lit.slice(0, 3)], [0, 0, 0])
  assert.ok(Math.abs(lit[3] - Math.round(0.15 * 255)) <= 1, `alpha ${lit[3]}`)
  phong.remove()

  const matcap = lightingMode(maplibregl, flat.dem, { type: "matcap" })
  await assert.rejects(request(matcap.source.tiles[0], Z, X, Y), /texture/)
  matcap.remove()
})

test("each mode has a scheme of its own", () => {
  const { dem } = demOf(() => 0)
  const { maplibregl, protocols } = fakeMapLibre()
  const a = analysisMode(maplibregl, dem, { type: "slope" }), b = analysisMode(maplibregl, dem, { type: "slope" }), c = reliefMode(maplibregl, dem, { type: "openness" })
  assert.equal(new Set([a.scheme, b.scheme, c.scheme]).size, 3)
  assert.equal(protocols.size, 3)
  a.remove(); b.remove(); c.remove()
  assert.equal(protocols.size, 0)
})
