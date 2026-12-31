// Placing a model on its building's outline (scripts/landmark-placement.mjs), on hand-made shapes.
//   node scripts/test-lib.mjs lib/landmark-placement.test.ts   (offline)
import { test } from "node:test"
import assert from "node:assert/strict"
import { areaOf, fitPlan, glbTriangles, plan, polygonsOf, sameTurned, toLngLat, toMetres, turnBetween, turned } from "../scripts/landmark-placement.mjs"
import { turnedXZ } from "./glb-turn"

type Point = [number, number]
type Triangle = number[]
const close = (a: number, b: number, within: number, what = "") => assert.ok(Math.abs(a - b) <= within, `${what} ${a} is not ${b} within ${within}`)

/** A block as triangles (x east, y up, z south): its plan a rectangle from (x0, n0) to (x1, n1), east and north. */
function block(x0: number, n0: number, x1: number, n1: number, height: number): Triangle[] {
  const roof = (y: number) => [[x0, y, -n0, x1, y, -n0, x1, y, -n1], [x0, y, -n0, x1, y, -n1, x0, y, -n1]]
  const wall = (ax: number, an: number, bx: number, bn: number) => [[ax, 0, -an, bx, 0, -bn, bx, height, -bn], [ax, 0, -an, bx, height, -bn, ax, height, -an]]
  return [...roof(height), ...wall(x0, n0, x1, n0), ...wall(x1, n0, x1, n1), ...wall(x1, n1, x0, n1), ...wall(x0, n1, x0, n0)]
}
/** An L: a long wing to the east of the origin and a short tall one to the north of its west end. */
const L_MODEL = [...block(0, 0, 40, 12, 10), ...block(0, 12, 14, 30, 22)]
const L_OUTLINE: Point[] = [[0, 0], [40, 0], [40, 12], [14, 12], [14, 30], [0, 30]]
/** The outline of a model turned to `heading` with its origin at `at`. */
const placed = (ring: Point[], heading: number, at: Point): Point[][][] => [[ring.map((p) => { const [x, y] = turned(p, heading); return [x + at[0], y + at[1]] as Point })]]

test("a heading turns clockwise from north, the same way as the model's own file is turned", () => {
  const [e, n] = turned([0, 10], 90) // what is to the north goes to the east
  close(e, 10, 1e-9); close(n, 0, 1e-9)
  for (const heading of [0, 37, 90, 200, 333.5]) {
    const [x, z] = turnedXZ(3, -7, heading), [east, north] = turned([3, 7], heading)
    close(x, east, 1e-9); close(-z, north, 1e-9)
  }
  assert.equal(turnBetween(350, 10), 20)
  assert.equal(turnBetween(10, 350), -20)
  assert.equal(turnBetween(0, 180), -180)
})

test("metres around a point and back", () => {
  const origin: Point = [2.2945, 48.8583]
  const [x, y] = toMetres(origin, toLngLat(origin, [120, -45]) as Point)
  close(x, 120, 1e-6); close(y, -45, 1e-6)
  close(toMetres(origin, [2.2945, 48.8593])[1], 111.32, 0.01, "a thousandth of a degree north")
})

test("the plan of a model: the cells it covers from above, with the highest point over each", () => {
  const cells = plan(L_MODEL, 1)
  close(cells.length, 40 * 12 + 14 * 18, 80, "cells") // the walls' cells along the edges come on top
  const at = (x: number, y: number) => cells.find((c: number[]) => Math.abs(c[0] - x) < 0.5 && Math.abs(c[1] - y) < 0.5)?.[2]
  assert.equal(at(30.5, 5.5), 10)
  assert.equal(at(5.5, 20.5), 22)
  assert.equal(at(30.5, 20.5), undefined)
  // What stays under the height asked for is ground: only the tall wing over 12 m.
  close(plan(L_MODEL, 1, { lowM: 12 }).length, 14 * 18, 70, "tall cells")
})

test("the fit finds the heading and the place of a model on its outline", () => {
  const cells = plan(L_MODEL, 1)
  for (const [heading, at] of [[37, [25, -60]], [211.5, [-8, 14]], [0, [0, 0]]] as [number, Point][]) {
    const fit = fitPlan(cells, placed(L_OUTLINE, heading, at), 1)!
    close(turnBetween(fit.heading, heading), 0, 1.5, "heading")
    close(fit.origin[0], at[0], 1.5, "east"); close(fit.origin[1], at[1], 1.5, "north")
    assert.ok(fit.likeness > 0.85, `likeness ${fit.likeness}`)
    // An L fits one way only: every other quarter is clearly worse.
    for (const other of fit.others) assert.ok(other.likeness < fit.likeness - 0.2, `turned ${other.turn}: ${other.likeness}`)
  }
})

test("a rectangle fits as well turned half a turn, a square every quarter: the fit says so", () => {
  const hall = plan(block(-20, -6, 20, 6, 9), 1)
  const fit = fitPlan(hall, placed([[-20, -6], [20, -6], [20, 6], [-20, 6]], 60, [5, 5]), 1)!
  close(Math.abs(turnBetween(fit.heading % 180, 60)), 0, 1.5, "heading, either way")
  const half = fit.others.find((o: { turn: number }) => o.turn === 180)!, quarter = fit.others.find((o: { turn: number }) => o.turn === 90)!
  close(half.likeness, fit.likeness, 0.03)
  assert.ok(quarter.likeness < 0.5)
  const tower = plan(block(-8, -8, 8, 8, 40), 1)
  const square = fitPlan(tower, placed([[-8, -8], [8, -8], [8, 8], [-8, 8]], 20, [0, 0]), 1)!
  for (const other of square.others) close(other.likeness, square.likeness, 0.04)
})

test("a model that looks the same turned: the hall half a turn, the L never", () => {
  const hall = plan(block(-20, -6, 20, 6, 9), 1)
  assert.ok(sameTurned(hall, 1, 180).plan > 0.95 && sameTurned(hall, 1, 180).height < 0.01)
  assert.ok(sameTurned(hall, 1, 90).plan < 0.5)
  assert.ok(sameTurned(plan(L_MODEL, 1), 1, 180).plan < 0.6)
  // The same plan with a tower at one end: the plan agrees, the heights do not.
  const church = plan([...block(-20, -6, 20, 6, 9), ...block(12, -6, 20, 6, 40)], 1)
  const turnedChurch = sameTurned(church, 1, 180)
  assert.ok(turnedChurch.plan > 0.95 && turnedChurch.height > 0.1, JSON.stringify(turnedChurch))
})

test("OpenStreetMap elements as polygons: a closed way, a relation of ways joined, a line", () => {
  const g = (pts: Point[]) => pts.map(([lon, lat]) => ({ lon, lat }))
  const way = polygonsOf({ type: "way", geometry: g([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]) })
  assert.deepEqual(way, [[[[0, 0], [1, 0], [1, 1], [0, 1]]]])
  assert.deepEqual(polygonsOf({ type: "way", geometry: g([[0, 0], [1, 0], [1, 1]]) }), [])
  assert.deepEqual(polygonsOf({ type: "node", lon: 0, lat: 0 }), [])
  const relation = polygonsOf({ type: "relation", members: [
    { type: "way", role: "outer", geometry: g([[0, 0], [4, 0], [4, 4]]) },
    { type: "way", role: "outer", geometry: g([[0, 0], [0, 4], [4, 4]]) }, // drawn the other way round
    { type: "way", role: "inner", geometry: g([[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]) },
    { type: "node", role: "label", lon: 2, lat: 2 },
  ] })
  assert.equal(relation.length, 1)
  assert.equal(relation[0].length, 2)
  assert.equal(areaOf(relation), 15)
})

test("the triangles of a plain GLB", () => {
  const positions = [0, 0, -10, 4, 0, 0, 0, 3, 0]
  const json = { asset: { version: "2.0" }, nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }] }
  const text = new TextEncoder().encode(JSON.stringify(json)), padded = Math.ceil(text.length / 4) * 4
  const glb = new Uint8Array(28 + padded + 36), view = new DataView(glb.buffer)
  view.setUint32(0, 0x46546c67, true); view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true)
  glb.fill(0x20, 20, 20 + padded); glb.set(text, 20)
  positions.forEach((v, i) => view.setFloat32(28 + padded + i * 4, v, true))
  assert.deepEqual(glbTriangles(glb), [positions])
})
