// node scripts/test-lib.mjs lib/relief-compute.test.ts
// The beta GPU path in the tile addresses of sky view, openness, local
// dominance, cast shadows, the local relief model (pyramid) and the analysis
// modes (slope, aspect, TRI, TPI, roughness, curvature, the structure
// tensor): absent for the CPU (the addresses of before), written and read
// back for WebGL 2, WebGPU and "auto" (the core chooses).
import { test } from "node:test"
import assert from "node:assert/strict"
import { reliefComputeOf, reliefComputePath, setReliefComputePath } from "./relief-compute"
import { buildSvfProtocolUrl, svfProtocol } from "./svf-protocol"
import { buildOpennessProtocolUrl, opennessProtocol } from "./openness-protocol"
import { buildLocalDominanceProtocolUrl, localDominanceProtocol } from "./local-dominance-protocol"
import { buildShadowProtocolUrl, shadowProtocol } from "./shadow-protocol"
import { buildLrmProtocolUrl, lrmProtocol } from "./lrm-protocol"
import { buildSlopeProtocolUrl, slopeProtocol } from "./slope-protocol"
import { buildAspectProtocolUrl, aspectProtocol } from "./aspect-protocol"
import { buildTriProtocolUrl, triProtocol } from "./tri-protocol"
import { buildTpiProtocolUrl, tpiProtocol } from "./tpi-protocol"
import { buildRoughnessProtocolUrl, roughnessProtocol } from "./roughness-protocol"
import { buildCurvatureProtocolUrl, curvatureProtocol } from "./curvature-protocol"
import { buildBlobnessProtocolUrl, blobnessProtocol } from "./blobness-protocol"

const T = "https://example.org/{z}/{x}/{y}.png"
const builders = {
  svf: () => buildSvfProtocolUrl(T, "terrarium", 512, 8, "fast"),
  openness: () => buildOpennessProtocolUrl(T, "terrarium", 512, 8, "negative", "precise"),
  localDominance: () => buildLocalDominanceProtocolUrl(T, "terrarium", 512, 8, 32),
  shadow: () => buildShadowProtocolUrl(315, 45, 256, T, "terrarium", 512),
  lrm: () => buildLrmProtocolUrl(T, "terrarium", 512, 16),
  slope: () => buildSlopeProtocolUrl(T, "terrarium", 512),
  aspect: () => buildAspectProtocolUrl(T, "terrarium", 512),
  tri: () => buildTriProtocolUrl(T, "terrarium", 512),
  tpi: () => buildTpiProtocolUrl(T, "terrarium", 512),
  roughness: () => buildRoughnessProtocolUrl(T, "terrarium", 512),
  curvature: () => buildCurvatureProtocolUrl(T, "terrarium", 512, "shape-index"),
  blobness: () => buildBlobnessProtocolUrl(T, "terrarium", 512, "orientation"),
}
const protocols = {
  svf: svfProtocol, openness: opennessProtocol, localDominance: localDominanceProtocol, shadow: shadowProtocol, lrm: lrmProtocol,
  slope: slopeProtocol, aspect: aspectProtocol, tri: triProtocol, tpi: tpiProtocol, roughness: roughnessProtocol, curvature: curvatureProtocol, blobness: blobnessProtocol,
}

test("the CPU leaves the tile addresses as they were", () => {
  assert.equal(reliefComputePath(), "cpu")
  const before = Object.values(builders).map((build) => build())
  for (const url of before) assert.ok(!url.includes("compute"), url)
  setReliefComputePath("webgl2")
  setReliefComputePath("cpu")
  assert.deepEqual(Object.values(builders).map((build) => build()), before)
})

test("a GPU path is part of the address, and the protocol reads it", async () => {
  // A request already aborted: the address is parsed, nothing is fetched.
  const aborted = new AbortController()
  aborted.abort()
  try {
    for (const path of ["cpu", "auto", "webgl2", "webgpu"] as const) {
      setReliefComputePath(path)
      for (const [name, build] of Object.entries(builders)) {
        const url = build().replace("{z}", "10").replace("{x}", "530").replace("{y}", "360")
        assert.equal(/[?&]compute=(\w+)/.exec(url)?.[1], path === "cpu" ? undefined : path, url)
        await assert.rejects(protocols[name as keyof typeof protocols]({ url }, aborted), (error: Error) => !/Invalid/.test(error.message), `${name} refuses ${url}`)
      }
    }
    // The metric local relief model has no GPU path: its address never names one.
    setReliefComputePath("webgpu")
    assert.ok(!buildLrmProtocolUrl(T, "terrarium", 512, 16, { scalesM: [8, 18], weights: [1, 1] }).includes("compute"))
    // An unknown path is not an address of ours.
    await assert.rejects(svfProtocol({ url: `${builders.svf().replace("{z}", "10").replace("{x}", "1").replace("{y}", "1")}x` }, aborted), /Invalid/)
  } finally {
    setReliefComputePath("cpu")
  }
  assert.equal(reliefComputeOf("webgpu"), "webgpu")
  assert.equal(reliefComputeOf("auto"), "auto")
  assert.equal(reliefComputeOf(undefined), "cpu")
  assert.equal(reliefComputeOf("nonsense"), "cpu")
})
