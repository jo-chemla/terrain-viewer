import test from "node:test"
import assert from "node:assert/strict"
import { drawingLabelPoints, labelAnchor, sharedFeatureColor } from "./drawing-labels"

test("label anchors: a point, the middle of a line, a polygon's centroid", () => {
  assert.deepEqual(labelAnchor({ type: "Point", coordinates: [2, 3] }), [2, 3])
  assert.deepEqual(labelAnchor({ type: "LineString", coordinates: [[0, 0], [4, 0], [4, 4]] }), [4, 0])
  assert.deepEqual(labelAnchor({ type: "LineString", coordinates: [[0, 0], [2, 0], [10, 0]] }), [5, 0])
  assert.deepEqual(labelAnchor({ type: "Polygon", coordinates: [[[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]]] }), [2, 1])
})

test("only features with a label get one, hidden layers none", () => {
  const features = [
    { geometry: { type: "Point", coordinates: [1, 1] }, properties: { label: "A", layerId: "x" } },
    { geometry: { type: "Point", coordinates: [2, 2] }, properties: { name: "no label", layerId: "x" } },
    { geometry: { type: "Point", coordinates: [3, 3] }, properties: { label: 7, layerId: "y" } },
    { geometry: { type: "Point", coordinates: [4, 4] }, properties: { label: "", layerId: "x" } },
  ]
  assert.deepEqual(drawingLabelPoints(features).map((f) => f.properties!.label), ["A", "7"])
  assert.deepEqual(drawingLabelPoints(features, new Set(["y"])).map((f) => f.properties!.label), ["A"])
})

test("a layer takes the colour its features share", () => {
  assert.equal(sharedFeatureColor([{ properties: { color: "#E11D48" } }, { properties: { color: "#E11D48" } }]), "#e11d48")
  assert.equal(sharedFeatureColor([{ properties: { color: "#e11d48" } }, { properties: { color: "#000000" } }]), null)
  assert.equal(sharedFeatureColor([{ properties: { color: "red" } }]), null)
  assert.equal(sharedFeatureColor([]), null)
})
