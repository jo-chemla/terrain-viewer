// Run with: node scripts/test-lib.mjs lib/coverage-overlays.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { COVERAGE_ID_ALIASES, TILED3D_KINDS, coverageGroups, i3sServiceKey, parseAsCoverageOverlays, tiled3dServiceKeys } from "./coverage-overlays"

const groups = coverageGroups({ terrains: [], basemaps: [], eliInView: [] })

test("3DTiled: size first under the aggregate, one leaf per format in each", () => {
  const sizes = groups.filter((g) => g.parent === "tiled3d" && g.key !== "tiled3d-sets")
  assert.deepEqual(sizes.map((g) => g.key), ["tiled3d-small", "tiled3d-large"])
  for (const g of sizes) {
    const size = g.key.split("-").pop()
    assert.deepEqual(g.leaves.map((l) => l.id), TILED3D_KINDS.map((k) => `3dtiled-${k.kind}-${size}`))
    // every leaf of Large is opt-in, none of Small
    assert.ok(g.leaves.every((l) => !!l.optIn === (size === "large")))
  }
  // cities stays a leaf of the aggregate itself
  assert.deepEqual(groups.find((g) => g.key === "tiled3d")?.leaves.map((l) => l.id), ["3dtiledCities"])
})

test("the former 3dtiled leaf still parses: the small footprints of every format", () => {
  assert.deepEqual(parseAsCoverageOverlays.parse("3dtiled"), COVERAGE_ID_ALIASES["3dtiled"])
  assert.ok(COVERAGE_ID_ALIASES["3dtiled"].every((id) => id.endsWith("-small")))
})

test("the former format groups (tiled3d-<kind>) still parse: both sizes of that format", () => {
  for (const k of TILED3D_KINDS) assert.deepEqual(parseAsCoverageOverlays.parse(`tiled3d-${k.kind}`), [`3dtiled-${k.kind}-small`, `3dtiled-${k.kind}-large`])
  // never written back: a whole format is two leaf ids now
  assert.equal(parseAsCoverageOverlays.serialize(["3dtiled-i3s-small", "3dtiled-i3s-large"]), "3dtiled-i3s-small,3dtiled-i3s-large")
})

test("URL folding: a whole size group, the aggregate, and back", () => {
  const large = TILED3D_KINDS.map((k) => `3dtiled-${k.kind}-large`)
  assert.equal(parseAsCoverageOverlays.serialize(large), "tiled3d-large")
  assert.deepEqual(parseAsCoverageOverlays.parse("tiled3d-large"), large)
  assert.deepEqual(parseAsCoverageOverlays.parse("tiled3d-small"), COVERAGE_ID_ALIASES["3dtiled"])
  const all = parseAsCoverageOverlays.parse("tiled3d") ?? []
  assert.equal(all.length, 1 + 2 * TILED3D_KINDS.length)
  assert.equal(parseAsCoverageOverlays.serialize(all), "tiled3d")
  // the aggregate without the large ones: cities and the small group
  assert.equal(parseAsCoverageOverlays.serialize(all.filter((id) => !id.endsWith("-large"))), "3dtiledCities,tiled3d-small")
  const partial = all.filter((id) => id !== "3dtiled-copc-large")
  assert.deepEqual(parseAsCoverageOverlays.parse(parseAsCoverageOverlays.serialize(partial)), partial)
})

test("3DTiled: large footprints and by-set leaves are opt-in, nothing else is", () => {
  const optIn = groups.flatMap((g) => g.leaves).filter((l) => l.optIn).map((l) => l.id)
  assert.ok(optIn.length > TILED3D_KINDS.length)
  assert.ok(optIn.every((id) => id.endsWith("-large") || id.startsWith("3dtiled-set-")))
  const sets = groups.find((g) => g.key === "tiled3d-sets")
  assert.ok(sets?.leaves.some((l) => l.id === "3dtiled-set-splats-world"))
})

test("national LiDAR: one leaf per programme, folded in a link", () => {
  const natl = groups.find((g) => g.key === "nationalLidar")?.leaves.map((l) => l.id) ?? []
  assert.equal(natl.length, 5)
  assert.equal(parseAsCoverageOverlays.serialize(natl), "nationalLidar")
})

test("Esri meshes in 3DTiled: the wrapped /stream?url= service matches the bare one", () => {
  const svc = "https://tiles.arcgis.com/tiles/MrNg7in2o1oq0yJk/arcgis/rest/services/3D_Model_Levanger/SceneServer"
  const keys = tiled3dServiceKeys({ type: "FeatureCollection", features: [
    { type: "Feature", geometry: null as never, properties: { tileset: `https://3dtiled.iconem.com/stream/tileset.json?format=i3s&url=${encodeURIComponent(svc)}&cache=none` } },
    { type: "Feature", geometry: null as never, properties: { tileset: "https://example.org/a/tileset.json" } },
  ] })
  assert.ok(keys.has(i3sServiceKey(svc)))
  assert.ok(keys.has(i3sServiceKey(`${svc.replace("https:", "http:")}/layers/0/`)))
  assert.ok(!keys.has(i3sServiceKey(svc.replace("Levanger", "Trondheim"))))
  assert.equal(tiled3dServiceKeys(null).size, 0)
})
