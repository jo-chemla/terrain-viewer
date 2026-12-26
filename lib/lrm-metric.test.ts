// node scripts/test-lib.mjs lib/lrm-metric.test.ts
// The metric local relief model's settings (lib/lrm-protocol.ts): lists of
// numbers as text, and the address a view's settings give.
import test from "node:test"
import assert from "node:assert/strict"
import { buildLrmProtocolUrl, lrmMetricOf, parseNumberList } from "./lrm-protocol"

test("a list of numbers: what does not parse is left out, an empty text is an empty list", () => {
  assert.deepEqual(parseNumberList("8, 18,35"), [8, 18, 35])
  assert.deepEqual(parseNumberList("8,x,,35"), [8, 35])
  assert.deepEqual(parseNumberList(""), [])
  assert.deepEqual(parseNumberList(undefined), [])
  assert.deepEqual(parseNumberList(" , "), [])
})

test("the metric settings of a state: defaults, and weights of 1 when none is given", () => {
  assert.equal(lrmMetricOf({ lrmMethod: "pyramid", lrmScalesM: "8,18" }), undefined)
  assert.deepEqual(lrmMetricOf({ lrmMethod: "gaussian" }), { scalesM: [8, 18, 35], weights: [1, 1, 1] })
  // No weights at all (a state without the default, an emptied field): every scale counts, the first one too.
  assert.deepEqual(lrmMetricOf({ lrmMethod: "gaussian", lrmScalesM: "150,300", lrmScaleWeights: "" }), { scalesM: [150, 300], weights: [1, 1] })
  assert.deepEqual(lrmMetricOf({ lrmMethod: "gaussian", lrmScalesM: "150,300", lrmScaleWeights: "0.45,0.35,0.2" }), { scalesM: [150, 300], weights: [0.45, 0.35] })
  assert.deepEqual(lrmMetricOf({ lrmMethod: "gaussian", lrmScalesM: "0.1,9000", lrmScaleWeights: "0,0" }), { scalesM: [0.5, 500], weights: [1, 1] })
})

test("the address of the relief tiles: metres when the metric model is given, pyramid levels otherwise", () => {
  const metric = lrmMetricOf({ lrmMethod: "gaussian", lrmScalesM: "8,18,35", lrmScaleWeights: "0.45,0.35,0.2" })
  assert.match(buildLrmProtocolUrl("https://t/{z}/{x}/{y}.png", "terrarium", 256, 16, metric), /^lrm:\/\/terrarium\/256\/.*\?g=8,18,35&w=0\.45,0\.35,0\.2$/)
  assert.match(buildLrmProtocolUrl("https://t/{z}/{x}/{y}.png", "terrarium", 256, 16), /\?k=4$/)
})
