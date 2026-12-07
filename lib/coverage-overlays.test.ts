// Run with: node scripts/test-lib.mjs lib/coverage-overlays.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { COVERAGE_ID_ALIASES, TILED3D_KINDS, coverageGroups, parseAsCoverageOverlays } from "./coverage-overlays"

const groups = coverageGroups({ terrains: [], basemaps: [], eliInView: [] })

test("3DTiled: one group per format under the aggregate, each split small / large", () => {
  const formats = groups.filter((g) => g.parent === "tiled3d" && g.key !== "tiled3d-sets")
  assert.deepEqual(formats.map((g) => g.key), TILED3D_KINDS.map((k) => `tiled3d-${k.kind}`))
  for (const g of formats) assert.deepEqual(g.leaves.map((l) => l.id.split("-").pop()), ["small", "large"])
  // cities stays a leaf of the aggregate itself
  assert.deepEqual(groups.find((g) => g.key === "tiled3d")?.leaves.map((l) => l.id), ["3dtiledCities"])
})

test("the former 3dtiled leaf still parses: the small footprints of every format", () => {
  assert.deepEqual(parseAsCoverageOverlays.parse("3dtiled"), COVERAGE_ID_ALIASES["3dtiled"])
  assert.ok(COVERAGE_ID_ALIASES["3dtiled"].every((id) => id.endsWith("-small")))
})

test("URL folding: a whole format group, the aggregate, and back", () => {
  const i3s = ["3dtiled-i3s-small", "3dtiled-i3s-large"]
  assert.equal(parseAsCoverageOverlays.serialize(i3s), "tiled3d-i3s")
  assert.deepEqual(parseAsCoverageOverlays.parse("tiled3d-i3s"), i3s)
  const all = parseAsCoverageOverlays.parse("tiled3d") ?? []
  assert.equal(all.length, 1 + 2 * TILED3D_KINDS.length)
  assert.equal(parseAsCoverageOverlays.serialize(all), "tiled3d")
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
