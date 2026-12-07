// node scripts/test-lib.mjs lib/tells-dog.test.ts
// The tells:// protocol's DoG method end to end: synthetic DEM tiles through
// setDecodedTileLoader, the protocol's MVT decoded back. A mound near a tile
// edge is reported once, by the tile holding its summit, with its size.
import { test } from "node:test"
import assert from "node:assert/strict"
import { VectorTile } from "@mapbox/vector-tile"
import Pbf from "pbf"
import { setDecodedTileLoader, tileGroundResolutionM } from "./normal-derived-protocol"
import { tellsProtocol, buildTellsProtocolUrl, tellsSourceMaxzoom } from "./tells-protocol"
import { sigmaForDiameter } from "./dog-blobs"

const N = 256, Z = 15, X0 = 16200, Y0 = 10600 // England, about 53° N
const RES = tileGroundResolutionM(N, Z, Y0)

// Mounds in global pixel coordinates of zoom Z.
const MOUNDS = [
  { gx: X0 * N + 250, gy: Y0 * N + 120, h: 1.2, d: 30 }, // 6 px from tile X0's east edge
  { gx: X0 * N + 90, gy: Y0 * N + 60, h: 0.6, d: 16 },
]
function elevation(gx: number, gy: number) {
  let z = 120 + 0.004 * (gx - X0 * N)
  for (const m of MOUNDS) {
    const s = sigmaForDiameter(m.d) / RES
    z += m.h * Math.exp(-((gx - m.gx) ** 2 + (gy - m.gy) ** 2) / (2 * s * s))
  }
  return z
}
setDecodedTileLoader(async (url) => {
  const [, z, x, y] = url.match(/test:\/\/(\d+)\/(\d+)\/(\d+)/)!.map(Number)
  assert.equal(z, Z)
  const data = new Float32Array(N * N)
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) data[r * N + c] = elevation(x * N + c, y * N + r)
  return { data, width: N, height: N }
})

async function candidates(x: number, y: number, opts = {}) {
  const template = buildTellsProtocolUrl("test://{z}/{x}/{y}", "terrarium", N, {
    method: "dog", dogMinDiameterM: 8, dogMaxDiameterM: 60, dogThresholdM: 0.3, dogEdgeRatio: 6, ...opts,
  })
  const url = template.replace("{z}", String(Z)).replace("{x}", String(x)).replace("{y}", String(y))
  const { data } = await tellsProtocol({ url }, new AbortController())
  const layer = new VectorTile(new Pbf(data as Uint8Array)).layers.tells
  const out = []
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i)
    const [[p]] = f.loadGeometry()
    out.push({ col: (p.x / f.extent) * N, row: (p.y / f.extent) * N, ...f.properties } as Record<string, number>)
  }
  return out
}

test("the DoG URL carries only the DoG settings", () => {
  const url = buildTellsProtocolUrl("test://{z}/{x}/{y}", "terrarium", N, { method: "dog", blobnessMin: 5 })
  assert.match(url, /\?method=dog&dMin=10&dMax=60&dThr=0\.3&dEdge=6&polarity=mounds$/)
  assert.doesNotMatch(url, /blobnessMin/)
  assert.doesNotMatch(buildTellsProtocolUrl("test://{z}/{x}/{y}", "terrarium", N), /method=/)
})

test("both mounds come back in their tile with relief and diameter", async () => {
  const found = await candidates(X0, Y0)
  assert.equal(found.length, 2, JSON.stringify(found))
  for (const m of MOUNDS) {
    const f = found.find((c) => Math.abs(c.col - (m.gx - X0 * N)) < 1.5 && Math.abs(c.row - (m.gy - Y0 * N)) < 1.5)
    assert.ok(f, `mound at ${m.gx - X0 * N}, ${m.gy - Y0 * N}: ${JSON.stringify(found)}`)
    assert.ok(Math.abs(f.a - m.h) / m.h < 0.2, `relief ${f.a} for ${m.h}`)
    assert.ok(Math.abs(f.scaleM - m.d) / m.d < 0.2, `diameter ${f.scaleM} for ${m.d}`)
    assert.equal(f.pit, 0)
    assert.ok(f.round > 0.8)
  }
})

test("the eastern neighbour does not report the mound 6 px across its edge", async () => {
  assert.equal((await candidates(X0 + 1, Y0)).length, 0)
})

test("a higher threshold drops the 0.6 m mound, pits-only finds none", async () => {
  assert.equal((await candidates(X0, Y0, { dogThresholdM: 0.9 })).length, 1)
  assert.equal((await candidates(X0, Y0, { polarity: "pits" })).length, 0)
})

test("the detector's maxzoom follows the source's, between 15 and 18", () => {
  assert.equal(tellsSourceMaxzoom(undefined), 15)
  assert.equal(tellsSourceMaxzoom(12), 15)
  assert.equal(tellsSourceMaxzoom(17), 17)
  assert.equal(tellsSourceMaxzoom(22), 18)
})
