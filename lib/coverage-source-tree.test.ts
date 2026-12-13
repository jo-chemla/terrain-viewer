// Run with: node scripts/test-lib.mjs lib/coverage-source-tree.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { coverageSourcePath, coverageSourceTree, toggleTreeGroup, treeCheckState, treeLeafKeys, visibleTreeRows, type CoverageTreeGroup } from "./coverage-source-tree.ts"

const sources = [
  { key: "catalog:cat-ign", label: "IGN Remonter le temps (France)", count: 4 },
  { key: "mapterhorn", label: "Mapterhorn", count: 1 },
  { key: "catalog:cat-oam", label: "OpenAerialMap", count: 2 },
  { key: "3d:FLAI", label: "FLAI", count: 3 },
  { key: "eli", label: "ELI coverage", count: 5 },
  { key: "qms", label: "NextGIS QMS", count: 6 },
  { key: "allmaps", label: "Old maps (Allmaps)", count: 7 },
  { key: "catalog:cat-maxar", label: "Maxar Open Data", count: 1 },
]

test("each source sits where Sources Coverage puts it", () => {
  assert.deepEqual(coverageSourcePath("mapterhorn"), ["Terrain"])
  assert.deepEqual(coverageSourcePath("3d:FLAI"), ["Terrain", "3D and LiDAR coverage"])
  assert.deepEqual(coverageSourcePath("tiled3d"), ["Terrain", "3D and LiDAR coverage"])
  assert.deepEqual(coverageSourcePath("yourBasemaps"), ["Basemaps · Static"])
  assert.deepEqual(coverageSourcePath("qms"), ["Basemaps · Historical", "Community indexes"])
  assert.deepEqual(coverageSourcePath("allmaps"), ["Basemaps · Historical", "Old maps, digitised and warped"])
  assert.deepEqual(coverageSourcePath("catalog:cat-oam"), ["Basemaps · Historical", "Open data for post-crisis response"])
  assert.deepEqual(coverageSourcePath("catalog:cat-ign"), ["Basemaps · Historical", "Mapping agencies national catalogs", "Europe", "FRA · France"])
  assert.deepEqual(coverageSourcePath("catalog:eli"), ["Basemaps · Historical", "Community indexes"])
  assert.deepEqual(coverageSourcePath("catalog:nope"), ["Basemaps · Historical"])
  assert.deepEqual(coverageSourcePath("whatever"), ["Other sources"])
})

test("the tree: the sections in order, groups before leaves, counts summed", () => {
  const tree = coverageSourceTree(sources)
  assert.deepEqual(tree.map((g) => [g.label, g.count]), [["Terrain", 4], ["Basemaps · Static", 5], ["Basemaps · Historical", 20]])
  const hist = tree[2]
  // The historical roots in the historical tree's order.
  assert.deepEqual(hist.children.map((c) => c.label), ["Open data for post-crisis response", "Community indexes", "Mapping agencies national catalogs", "Old maps, digitised and warped"])
  const open = hist.children[0] as CoverageTreeGroup
  assert.deepEqual(open.children.map((c) => c.label), ["Maxar Open Data", "OpenAerialMap"])
  const terrain = tree[0]
  assert.deepEqual(terrain.children.map((c) => `${c.kind}:${c.label}`), ["group:3D and LiDAR coverage", "leaf:Mapterhorn"])
  assert.deepEqual(treeLeafKeys(hist).sort(), ["allmaps", "catalog:cat-ign", "catalog:cat-maxar", "catalog:cat-oam", "qms"])
})

test("a group's box: tri-state, and a press takes every leaf on or off", () => {
  const hist = coverageSourceTree(sources)[2]
  assert.equal(treeCheckState(hist, new Set()), "off")
  assert.equal(treeCheckState(hist, new Set(["qms"])), "some")
  const all = toggleTreeGroup(hist, ["qms", "mapterhorn"])
  assert.equal(treeCheckState(hist, new Set(all)), "on")
  assert.ok(all.includes("mapterhorn"))
  assert.deepEqual(toggleTreeGroup(hist, all), ["mapterhorn"])
})

test("rows: folds without a query, matching leaves under their headers with one", () => {
  const tree = coverageSourceTree(sources)
  const labels = (rows: ReturnType<typeof visibleTreeRows>) => rows.map((r) => `${r.depth}:${r.node.label}`)
  assert.deepEqual(labels(visibleTreeRows(tree, () => false)), ["0:Terrain", "0:Basemaps · Static", "0:Basemaps · Historical"])
  assert.deepEqual(labels(visibleTreeRows(tree, (id) => id === "Terrain")), ["0:Terrain", "1:3D and LiDAR coverage", "1:Mapterhorn", "0:Basemaps · Static", "0:Basemaps · Historical"])
  // A search opens the way to every match, folds ignored, other groups gone.
  assert.deepEqual(labels(visibleTreeRows(tree, () => false, "ign")), ["0:Basemaps · Historical", "1:Mapping agencies national catalogs", "2:Europe", "3:FRA · France", "4:IGN Remonter le temps (France)"])
  // A group's name matches its leaves.
  assert.deepEqual(labels(visibleTreeRows(tree, () => false, "post-crisis")), ["0:Basemaps · Historical", "1:Open data for post-crisis response", "2:Maxar Open Data", "2:OpenAerialMap"])
  assert.deepEqual(visibleTreeRows(tree, () => true, "zzz"), [])
})
