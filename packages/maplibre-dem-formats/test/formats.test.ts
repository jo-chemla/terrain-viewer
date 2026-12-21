// node scripts/test-lib.mjs packages/maplibre-dem-formats/test/formats.test.ts
// The formats without a map or a network: a stand-in for `maplibregl` that
// keeps the registered protocols, `fetch` answered from test/fixtures (made
// by fixtures/make-fixtures.mjs from one analytic ground, `ground` below),
// and the few browser classes the tile image needs.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { terrariumToElevation, type TileImage } from "@iconem/dem-core"
import { analysisMode } from "@iconem/maplibre-dem-modes/analysis"
import { createFormat, type ElevationRaster, type MapLibreProtocols } from "../src/index.ts"
import { geotiffDem, geotiffInfo, openGeotiff, readGeotiffTile, tileBboxEPSG3857 } from "../src/geotiff.ts"
import { lercDem } from "../src/lerc.ts"
import { quantizedMeshDem } from "../src/quantized-mesh.ts"
import { getVrtInfo, vrtDem } from "../src/vrt.ts"

const FIXTURES = "packages/maplibre-dem-formats/test/fixtures"
const fixture = (name: string) => { const b = readFileSync(`${FIXTURES}/${name}`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }

// ---------- the browser, as far as a tile image needs it ----------
interface FakeBitmap { width: number; height: number; data: Uint8ClampedArray }
class FakeImageData {
  constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
}
/** An XML reader for the VRT index: elements, attributes, text, querySelector by tag names. */
class XmlElement {
  nodes: (XmlElement | string)[] = []
  constructor(public tagName: string, public attributes: Record<string, string>) {}
  getAttribute(name: string) { return this.attributes[name] ?? null }
  get textContent(): string { return this.nodes.map((c) => (typeof c === "string" ? c : c.textContent)).join("") }
  descendants(): XmlElement[] { return this.nodes.flatMap((c) => (typeof c === "string" ? [] : [c, ...c.descendants()])) }
  querySelectorAll(selector: string) { const tags = new Set(selector.split(",").map((t) => t.trim())); return this.descendants().filter((e) => tags.has(e.tagName)) }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null }
}
class FakeDOMParser {
  parseFromString(xml: string) {
    const doc = new XmlElement("#document", {}), stack = [doc]
    for (const m of xml.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
      const top = stack[stack.length - 1]
      if (m[5] != null) { top.nodes.push(m[5]); continue }
      if (m[1]) { if (stack.length > 1) stack.pop(); continue }
      const el = new XmlElement(m[2], Object.fromEntries(Array.from(m[3].matchAll(/([^\s=]+)\s*=\s*"([^"]*)"/g), (a) => [a[1], a[2]])))
      top.nodes.push(el)
      if (!m[4]) stack.push(el)
    }
    return doc
  }
}
let asked: string[] = []
const hostResults: [string, boolean][] = []
Object.assign(globalThis, {
  ImageData: FakeImageData,
  DOMParser: FakeDOMParser,
  createImageBitmap: async (image: FakeImageData): Promise<FakeBitmap> => ({ width: image.width, height: image.height, data: image.data }),
  // https://formats.test/<file>, with Range; meshes at /qm/<level>/<col>/<row>.terrain.
  fetch: async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    asked.push(String(input))
    const mesh = /^\/qm\/(\d+)\/(\d+)\/(\d+)\.terrain$/.exec(url.pathname)
    const name = mesh ? `mesh-${mesh[1]}-${mesh[2]}-${mesh[3]}.terrain` : url.pathname.slice(1)
    let bytes: Uint8Array
    try { bytes = new Uint8Array(readFileSync(`${FIXTURES}/${name}`)) } catch { return new Response(null, { status: 404 }) }
    const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get("range") ?? "")
    if (!range) return init?.method === "HEAD" ? new Response(null, { status: 200 }) : new Response(bytes.slice())
    const from = Number(range[1]), to = Math.min(bytes.length - 1, range[2] ? Number(range[2]) : bytes.length - 1)
    return new Response(bytes.slice(from, to + 1), { status: 206, headers: { "content-range": `bytes ${from}-${to}/${bytes.length}` } })
  },
})

// ---------- a stand-in for maplibregl ----------
type Handler = (params: { url: string }, abortController: AbortController) => Promise<{ data: TileImage }>
function fakeMapLibre() {
  const protocols = new Map<string, Handler>()
  const maplibregl: MapLibreProtocols = {
    addProtocol: (scheme, handler) => { protocols.set(scheme, handler as Handler) },
    removeProtocol: (scheme) => { protocols.delete(scheme) },
  }
  /** What MapLibre does with a source's tile address. */
  const tile = async (source: { tiles: string[] }, z: number, x: number, y: number, controller = new AbortController()) => {
    const url = source.tiles[0].replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
    const handler = protocols.get(url.split("://")[0])
    if (!handler) throw new Error(`no protocol for ${url}`)
    return (await handler({ url }, controller)).data as unknown as FakeBitmap
  }
  return { maplibregl, protocols, tile }
}

// ---------- the fixtures' ground ----------
const HALF = Math.PI * 6378137
function ground(mx: number, my: number): number {
  const u = mx / 1000, v = my / 1000
  return 1200 + 400 * Math.sin(u * 0.9) * Math.cos(v * 0.7) + 150 * Math.sin(u * 3.1 + v * 2.3) + 12 * Math.sin(u * 17) * Math.sin(v * 13)
}
/** The ground at each pixel centre of a tile. */
function groundTile(z: number, x: number, y: number, n: number, shiftPx = 0): Float64Array {
  const span = (2 * HALF) / 2 ** z, out = new Float64Array(n * n)
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) out[r * n + c] = ground(-HALF + x * span + ((c + 0.5 + shiftPx) / n) * span, HALF - y * span - ((r + 0.5) / n) * span)
  return out
}
/** Mean absolute difference over the pixels that are not holes. */
function meanError(raster: ElevationRaster, want: ArrayLike<number>): number {
  let sum = 0, count = 0
  for (let i = 0; i < want.length; i++) if (!raster.hole?.[i]) { sum += Math.abs(raster.data[i] - want[i]); count++ }
  return sum / count
}
const holes = (raster: ElevationRaster) => (raster.hole ? raster.hole.reduce((a, b) => a + b, 0) : 0)
const N = 64

test("a Web Mercator GeoTIFF: the right ground at the right place, from the level that suits the zoom", async () => {
  const file = await openGeotiff(fixture("cog-3857.tif"))
  assert.equal(file.crs, "mercator")
  assert.deepEqual(file.levels.map((l) => l.width), [128, 64])
  const info = geotiffInfo(file)
  assert.ok(info.bounds && info.bounds[0] > 7.1 && info.bounds[2] < 7.5 && info.bounds[1] > 45.9 && info.bounds[3] < 46.3, `bounds ${info.bounds}`)
  // 128 px over two zoom-12 tiles: 256 px tiles are at their finest at zoom 10, 64 px tiles at zoom 12.
  assert.equal(info.maxzoom, 10)
  assert.equal(geotiffInfo(file, N).maxzoom, 12)

  const tile = (await readGeotiffTile(file, 12, 2130, 1454, N))!
  assert.equal(tile.width, N)
  // The 12 m ripple of the ground is finer than the file's pixels: a few metres of error, no more.
  const right = meanError(tile, groundTile(12, 2130, 1454, N))
  assert.ok(right < 12, `mean error ${right.toFixed(2)} m`)
  // Placed to the pixel: the same heights against the ground two pixels east fit worse.
  assert.ok(right < 0.75 * meanError(tile, groundTile(12, 2130, 1454, N, 2)), "the tile is not where it should be")
  // The file starts a tenth of a tile west and north of this tile: no hole here.
  assert.equal(holes(tile), 0)

  // The south-east tile holds the file's NaN corner and its edge.
  const corner = (await readGeotiffTile(file, 12, 2131, 1455, N))!
  assert.ok(holes(corner) > 500, `${holes(corner)} holes`)
  assert.ok(corner.data[N * N - 1] === 0 && corner.hole![N * N - 1] === 1)
  const filled = (await readGeotiffTile(file, 12, 2131, 1455, N, { nodataFill: -5 }))!
  assert.equal(filled.data[N * N - 1], -5)

  // Two zooms out the overview is read: same ground, coarser.
  const far = (await readGeotiffTile(file, 10, 532, 363, N))!
  assert.ok(far.hole && meanError(far, groundTile(10, 532, 363, N)) < 60)
  // Outside the file: no tile.
  assert.equal(await readGeotiffTile(file, 12, 2100, 1454, N), null)
})

test("a GeoTIFF in degrees and one through `project` give the same ground", async () => {
  const mercator = await openGeotiff(fixture("cog-3857.tif"))
  const degrees = await openGeotiff(fixture("cog-4326.tif"))
  assert.equal(degrees.crs, "geographic")
  assert.equal(degrees.nodata, -9999)
  const a = (await readGeotiffTile(mercator, 12, 2131, 1454, N))!
  const b = (await readGeotiffTile(degrees, 12, 2131, 1454, N))!
  assert.ok(meanError(b, groundTile(12, 2131, 1454, N)) < 14, `mean error ${meanError(b, groundTile(12, 2131, 1454, N)).toFixed(2)} m`)
  assert.ok(meanError(a, b.data) < 14)
  // The file's -9999 corner (north-west) is a hole, never blended into its neighbours.
  const nw = (await readGeotiffTile(degrees, 12, 2130, 1454, N))!
  assert.ok(holes(nw) > 100)
  for (let i = 0; i < nw.data.length; i++) assert.ok(nw.hole![i] ? nw.data[i] === 0 : nw.data[i] > 300, `pixel ${i}: ${nw.data[i]}`)

  // The same file declared in a projection of its own, with `project` to Web Mercator.
  const other = { ...mercator, crs: "other" as const }
  await assert.rejects(readGeotiffTile(other, 12, 2130, 1454, N), /project/)
  const toMercator = (lng: number, lat: number): [number, number] => [(lng / 180) * HALF, (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * HALF]
  const projected = (await readGeotiffTile(other, 12, 2130, 1454, N, { project: toMercator }))!
  const direct = (await readGeotiffTile(mercator, 12, 2130, 1454, N))!
  let worst = 0
  for (let i = 0; i < direct.data.length; i++) worst = Math.max(worst, Math.abs(direct.data[i] - projected.data[i]))
  assert.ok(worst < 0.05, `worst difference ${worst} m`)
})

test("geotiffDem: one read serves the map's terrain and a mode", async () => {
  const { maplibregl, protocols, tile } = fakeMapLibre()
  const cog = geotiffDem(maplibregl, { url: fixture("cog-3857.tif"), tileSize: N, maxzoom: 12 })
  assert.equal(cog.source.type, "raster-dem")
  assert.equal(cog.source.encoding, "terrarium")
  assert.equal(cog.source.tileSize, N)
  assert.ok((await cog.info())?.bounds)

  const raster = (await cog.tile(12, 2130, 1454))!
  const picture = await tile(cog.source, 12, 2130, 1454)
  for (const i of [0, 777, 2048, N * N - 1]) {
    const height = terrariumToElevation(picture.data[i * 4], picture.data[i * 4 + 1], picture.data[i * 4 + 2])
    assert.ok(Math.abs(height - raster.data[i]) <= 1 / 256, `pixel ${i}: ${height} for ${raster.data[i]}`)
    assert.equal(picture.data[i * 4 + 3], 255)
  }
  // The same object again: decoded once.
  assert.equal(await cog.tile(12, 2130, 1454), raster)
  const decoded = (await cog.dem.tile(12, 2130, 1454))!
  assert.equal(decoded.data[777], raster.data[777])

  // A hole is alpha 254 for the map and `valid` 0 for a mode.
  const corner = await tile(cog.source, 12, 2131, 1455)
  assert.equal(corner.data[N * N * 4 - 1], 254)
  assert.equal((await cog.dem.tile(12, 2131, 1455))!.valid![N * N - 1], 0)

  // Where the file has nothing: 404 for the map (kept quiet), null for a mode.
  await assert.rejects(tile(cog.source, 12, 2100, 1454), (error: { status?: number }) => error.status === 404)
  assert.equal(await cog.dem.tile(12, 2100, 1454), null)

  // A slope from the same elevation: degrees, steeper than flat, below vertical.
  const slope = analysisMode(maplibregl, cog.dem, { type: "slope" })
  const degrees = await tile(slope.source, 12, 2130, 1454)
  const at = (i: number) => terrariumToElevation(degrees.data[i * 4], degrees.data[i * 4 + 1], degrees.data[i * 4 + 2])
  const values = Array.from({ length: N * N }, (_, i) => at(i))
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  assert.ok(mean > 3 && mean < 45 && Math.max(...values) < 90, `mean slope ${mean}`)

  cog.remove()
  slope.remove()
  assert.equal(protocols.size, 0)
})

test("geotiffDem on a service: the box in the address, the no-data options, the host told", async () => {
  const { maplibregl, tile } = fakeMapLibre()
  asked = []
  const wms = geotiffDem(maplibregl, {
    url: "https://formats.test/wms-64.tif?SERVICE=WMS&REQUEST=GetMap&BBOX={bbox-epsg-3857}&WIDTH=64&HEIGHT=64",
    tileSize: N, nodataFloor: -20, nodataFill: 0, onHostResult: (host, ok) => hostResults.push([host, ok]),
  })
  assert.equal(await wms.info(), null)
  const raster = (await wms.tile(12, 2130, 1454))!
  assert.ok(asked[0].includes(`BBOX=${tileBboxEPSG3857(2130, 1454, 12)}&`), asked[0])
  assert.deepEqual(hostResults, [["formats.test", true]])
  assert.equal(holes(raster), 743)
  // A lake bed below sea level is real, above the floor: kept.
  assert.ok(Array.from(raster.data).some((v) => v === -7.5))
  assert.ok(Array.from(raster.data).every((v) => v > -20 && v < 3000))
  const picture = await tile(wms.source, 12, 2130, 1454)
  let alpha254 = 0
  for (let p = 3; p < picture.data.length; p += 4) if (picture.data[p] === 254) alpha254++
  assert.equal(alpha254, 743)
  wms.remove()
})

test("createFormat: a read is shared, and cancelled only when everyone has left", async () => {
  const { maplibregl } = fakeMapLibre()
  let reads = 0, aborted = 0
  let release!: () => void
  const format = createFormat(maplibregl, {
    kind: "test",
    read: (_z, _x, _y, signal) => {
      reads++
      signal.addEventListener("abort", () => aborted++)
      return new Promise((resolve) => { release = () => resolve({ data: new Float32Array(4).fill(7), width: 2, height: 2 }) })
    },
  }, { tileSize: 2 })
  const first = new AbortController(), second = new AbortController()
  const a = format.tile(1, 0, 0, { signal: first.signal }), b = format.tile(1, 0, 0, { signal: second.signal })
  assert.equal(reads, 1)
  first.abort()
  assert.equal(aborted, 0)
  release()
  assert.equal((await b)!.data[0], 7)
  assert.equal((await a)!.data[0], 7)
  // Every waiter gone before the answer: the read is cancelled and asked again next time.
  const only = new AbortController()
  void format.tile(1, 1, 1, { signal: only.signal })
  only.abort()
  assert.equal(aborted, 1)
  void format.tile(1, 1, 1)
  assert.equal(reads, 3)
  format.remove()
})

test("lercDem: a 257 px tile cut to 256, its mask as holes", async () => {
  const { maplibregl, tile } = fakeMapLibre()
  const lerc = lercDem(maplibregl, { url: "https://formats.test/tile.lerc?{z}/{y}/{x}", wasmUrl: `${process.cwd()}/node_modules/lerc/lerc-wasm.wasm`, maxzoom: 12 })
  const raster = (await lerc.tile(12, 2130, 1454))!
  assert.equal(raster.width, 256)
  assert.equal(holes(raster), 76 * 56)
  // The fixture's heights (make-lerc-fixture.py), to LERC's 0.1 m.
  const want = (x: number, y: number) => 1200 + 400 * Math.sin(x * 0.045) * Math.cos(y * 0.035) + 150 * Math.sin(x * 0.155 + y * 0.115) + 12 * Math.sin(x * 0.85) * Math.sin(y * 0.65)
  for (const [x, y] of [[0, 0], [100, 50], [255, 179], [199, 255]]) assert.ok(Math.abs(raster.data[y * 256 + x] - want(x, y)) < 0.11, `${x},${y}`)
  const picture = await tile(lerc.source, 12, 2130, 1454)
  assert.deepEqual(Array.from(picture.data.subarray((255 * 256 + 255) * 4, (255 * 256 + 256) * 4)), [128, 0, 0, 254])
  lerc.remove()
})

test("quantizedMeshDem: the meshes under a tile rasterised onto it", async () => {
  const { maplibregl } = fakeMapLibre()
  const mesh = quantizedMeshDem(maplibregl, { url: "https://formats.test/qm" })
  assert.equal(mesh.source.maxzoom, 16)
  const raster = (await mesh.tile(12, 2130, 1454))!
  assert.equal(raster.width, 256)
  assert.equal(holes(raster), 0)
  // Triangles of about 20 px over this ground: tens of metres at most, on the right place.
  const right = meanError(raster, groundTile(12, 2130, 1454, 256))
  assert.ok(right < 40, `mean error ${right.toFixed(1)} m`)
  assert.ok(right < 0.8 * meanError(raster, groundTile(12, 2130, 1454, 256, 24)), "the tile is not where it should be")
  assert.equal(await mesh.tile(12, 100, 100), null)
  mesh.remove()
})

test("vrtDem: two files side by side, the mosaic's no-data as holes", async () => {
  const { maplibregl, tile } = fakeMapLibre()
  const url = "https://formats.test/mosaic.vrt"
  const info = await getVrtInfo(url)
  assert.equal(info.sourceCount, 2)
  assert.ok(info.bounds[0] > 7.2 && info.bounds[2] < 7.4)
  const mosaic = vrtDem(maplibregl, { url, tileSize: 96, ...info })
  // Each file is 96 px over one tile: read as it is.
  const west = (await mosaic.tile(12, 2130, 1454))!
  assert.ok(meanError(west, groundTile(12, 2130, 1454, 96)) < 0.01)
  assert.equal(holes(west), 23 * 47)
  const east = (await mosaic.tile(12, 2131, 1454))!
  // The eastern file is 5 m higher and has no data on its west fifth.
  let sum = 0, count = 0
  const want = groundTile(12, 2131, 1454, 96)
  for (let i = 0; i < want.length; i++) if (!east.hole![i]) { sum += east.data[i] - want[i]; count++ }
  assert.ok(Math.abs(sum / count - 5) < 0.01)
  assert.equal(holes(east), 96 * 20)
  await assert.rejects(tile(mosaic.source, 12, 2140, 1454), (error: { status?: number }) => error.status === 404)
  mosaic.remove()
})
