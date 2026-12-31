// A GLB turned about its vertical axis (lib/glb-turn.ts), on a hand-made file.
//   node scripts/test-lib.mjs lib/glb-turn.test.ts   (offline)
import { test } from "node:test"
import assert from "node:assert/strict"
import { turnedXZ, turnGlb } from "./glb-turn"

/** A GLB of one triangle: positions and normals as given, three numbers a corner. */
function tinyGlb(positions: number[], normals: number[], node: Record<string, unknown> = {}): ArrayBuffer {
  const count = positions.length / 3
  const min = [0, 1, 2].map((k) => Math.min(...positions.filter((_, i) => i % 3 === k)))
  const max = [0, 1, 2].map((k) => Math.max(...positions.filter((_, i) => i % 3 === k)))
  const json = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, ...node }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count, type: "VEC3" },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: count * 12 }, { buffer: 0, byteOffset: count * 12, byteLength: count * 12 }],
    buffers: [{ byteLength: count * 24 }],
  }
  const text = new TextEncoder().encode(JSON.stringify(json)), padded = Math.ceil(text.length / 4) * 4
  const out = new Uint8Array(28 + padded + count * 24), view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true)
  view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true)
  out.fill(0x20, 20, 20 + padded); out.set(text, 20)
  view.setUint32(20 + padded, count * 24, true); view.setUint32(24 + padded, 0x004e4942, true)
  ;[...positions, ...normals].forEach((v, i) => view.setFloat32(28 + padded + i * 4, v, true))
  return out.buffer
}

/** What a GLB of tinyGlb holds: its JSON, its positions, its normals. */
function read(glb: ArrayBuffer) {
  const view = new DataView(glb), jsonLength = view.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)))
  const count = json.accessors[0].count, at = 28 + jsonLength
  const floats = (from: number) => Array.from({ length: count * 3 }, (_, i) => view.getFloat32(from + i * 4, true))
  return { json, length: view.getUint32(8, true), positions: floats(at), normals: floats(at + count * 12) }
}
const near = (a: number[], b: number[], within = 1e-5) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= within), `${a} is not ${b}`)

// A corner 10 m to the north (-Z), one 4 m to the east, one 3 m up; the normals point north.
const POSITIONS = [0, 0, -10, 4, 0, 0, 0, 3, 0], NORMALS = [0, 0, -1, 0, 0, -1, 0, 0, -1]

test("a heading is clockwise from north: north goes to the east at 90, to the south at 180", () => {
  near(turnedXZ(0, -10, 90), [10, 0])
  near(turnedXZ(0, -10, 180), [0, 10])
  near(turnedXZ(4, 0, 90), [0, 4]) // east goes to the south
  near(turnedXZ(0, -10, 45), [Math.SQRT1_2 * 10, -Math.SQRT1_2 * 10]) // north-east
})

test("a GLB turned: positions, normals and the stated limits, heights untouched", () => {
  const turned = read(turnGlb(tinyGlb(POSITIONS, NORMALS), 90))
  near(turned.positions, [10, 0, 0, 0, 0, 4, 0, 3, 0])
  near(turned.normals, [1, 0, 0, 1, 0, 0, 1, 0, 0])
  near(turned.json.accessors[0].min, [0, 0, 0]); near(turned.json.accessors[0].max, [10, 3, 4])
  assert.equal(turned.json.accessors[1].min, undefined)
  assert.equal(turned.length % 4, 0)
})

test("turned four times a quarter, or by nothing: the same model", () => {
  const glb = tinyGlb(POSITIONS, NORMALS)
  assert.equal(turnGlb(glb, 0), glb)
  assert.equal(turnGlb(glb, 360), glb)
  let again = glb
  for (let i = 0; i < 4; i++) again = turnGlb(again, 90)
  near(read(again).positions, POSITIONS, 1e-4)
  near(read(turnGlb(glb, -90)).positions, read(turnGlb(glb, 270)).positions)
  // The file given is left as it was.
  near(read(glb).positions, POSITIONS)
})

test("what it cannot turn is refused, not drawn askew", () => {
  assert.throws(() => turnGlb(tinyGlb(POSITIONS, NORMALS, { rotation: [0, 0, 0, 1] }), 30), /transform/)
  assert.throws(() => turnGlb(new ArrayBuffer(40), 30), /not a GLB/)
})
