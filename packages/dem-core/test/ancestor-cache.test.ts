// node scripts/test-lib.mjs packages/dem-core/test/ancestor-cache.test.ts
// The ancestor grids a core keeps between tiles (AncestorGridCache): the
// same grid for the tiles under one ancestor, made again as soon as one of
// the decoded tiles behind it is another object, bounded in bytes. And the
// names the GPU paths find their kept levels by (src/gpu/kept-levels.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { createDemCore, fetchAncestorGrid, fetchPaddedElevationGrid, type DecodedTile, type DemCore } from "../src/dem-core.ts"
import { keptGridId } from "../src/kept-grids.ts"
import { localReliefJob } from "../src/gpu/jobs.ts"
import { KeptLevels, levelsKey, setGpuLevelCacheBytes } from "../src/gpu/kept-levels.ts"

const N = 8
const TEMPLATE = "test://{z}/{x}/{y}"
const never = new AbortController().signal

/** A source of decoded tiles: each address answers one object until
 *  `reload()` (the source read again) or `drop(address)`. `scale` changes
 *  the heights, as another decoding would. */
function source() {
  const tiles = new Map<string, DecodedTile | null>()
  const state = { scale: 1, missing: new Set<string>(), asked: 0 }
  const core: DemCore = createDemCore()
  core.decodedTileLoader = async (url) => {
    state.asked++
    if (state.missing.has(url)) return null
    let tile = tiles.get(url)
    if (!tile) {
      const [z, x, y] = url.slice("test://".length).split("/").map(Number)
      const data = new Float32Array(N * N)
      for (let i = 0; i < data.length; i++) data[i] = (z * 1000 + x * 37 + y * 11 + i) * state.scale
      tile = { data, width: N, height: N }
      tiles.set(url, tile)
    }
    return tile
  }
  return { core, state, reload: () => tiles.clear(), drop: (url: string) => tiles.delete(url) }
}

const ancestor = (core: DemCore, x: number, y: number, levels = 2, signal = never) => fetchAncestorGrid(core, TEMPLATE, "terrarium", 5, x, y, N, levels, signal)

test("the tiles under one ancestor are given the same grid, equal to a grid made afresh", async () => {
  const { core } = source()
  const a = await ancestor(core, 8, 8), b = await ancestor(core, 9, 10), other = await ancestor(core, 12, 8)
  assert.equal(a.grid, b.grid)
  assert.notEqual(a.grid, other.grid)
  assert.deepEqual([b.xOffsetTiles, b.yOffsetTiles, b.scale], [1, 2, 4])
  assert.deepEqual([core.ancestors.hits, core.ancestors.builds, core.ancestors.size], [1, 2, 2])
  // What fetchPaddedElevationGrid answers for the ancestor tile, value for value.
  const fresh = await fetchPaddedElevationGrid(core, TEMPLATE, "terrarium", 3, 2, 2, N, never, 1)
  assert.notEqual(fresh.padded, a.grid.padded)
  assert.deepEqual(a.grid.padded, fresh.padded)
  assert.equal(a.grid.stride, fresh.stride)
  // Only the ancestor grids are kept and named.
  assert.equal(typeof keptGridId(a.grid.padded), "number")
  assert.equal(keptGridId(fresh.padded), undefined)
  // Another level of the same tile is another grid.
  const level3 = await ancestor(core, 8, 8, 3)
  assert.notEqual(level3.grid, a.grid)
})

test("a source read again, or decoded another way, gives a new grid, never the kept one", async () => {
  const { core, state, reload } = source()
  const before = await ancestor(core, 8, 8)
  reload()
  const same = await ancestor(core, 8, 8)
  assert.notEqual(same.grid, before.grid, "other decoded tiles: made again")
  assert.deepEqual(same.grid.padded, before.grid.padded)
  state.scale = 2
  reload()
  const after = await ancestor(core, 9, 9)
  assert.notEqual(after.grid, same.grid)
  assert.equal(after.grid.padded[N + 3], same.grid.padded[N + 3] * 2)
  assert.equal(core.ancestors.size, 1, "the old grid left with its key")
  assert.equal(core.ancestors.bytes, after.grid.padded.byteLength + after.grid.centerTile.data.byteLength)
})

test("one neighbour that failed, then came back: the grid is made again with it", async () => {
  const { core, state } = source()
  state.missing.add("test://3/3/2")
  const without = await ancestor(core, 8, 8)
  assert.equal((await ancestor(core, 8, 8)).grid, without.grid, "still missing: the same grid")
  state.missing.clear()
  const withIt = await ancestor(core, 8, 8)
  assert.notEqual(withIt.grid, without.grid)
  const stride = withIt.grid.stride
  // The east column of the border: the centre's own edge, then the neighbour's.
  assert.notEqual(withIt.grid.padded[2 * stride - 1], without.grid.padded[2 * stride - 1])
})

test("bounded in bytes, least recently used out first; 0 keeps none", async () => {
  const { core } = source()
  const one = (await ancestor(core, 0, 0)).grid
  const bytes = one.padded.byteLength + one.centerTile.data.byteLength
  core.ancestors.maxBytes = 2 * bytes
  await ancestor(core, 4, 0)
  await ancestor(core, 0, 0) // used again: now the newest
  await ancestor(core, 8, 0)
  assert.equal(core.ancestors.size, 2)
  assert.equal(core.ancestors.bytes, 2 * bytes)
  assert.equal((await ancestor(core, 0, 0)).grid, one, "the one used last stayed")
  const builds = core.ancestors.builds
  await ancestor(core, 4, 0)
  assert.equal(core.ancestors.builds, builds + 1, "the oldest had left")

  core.ancestors.maxBytes = 0
  const a = await ancestor(core, 0, 0), b = await ancestor(core, 0, 0)
  assert.notEqual(a.grid, b.grid)
  assert.deepEqual(a.grid.padded, b.grid.padded)
  assert.deepEqual([core.ancestors.size, core.ancestors.bytes], [0, 0])
  assert.equal(keptGridId(a.grid.padded), undefined)
})

test("a cancelled read keeps nothing", async () => {
  const { core } = source()
  const controller = new AbortController()
  const pending = ancestor(core, 8, 8, 2, controller.signal)
  controller.abort()
  await assert.rejects(pending)
  assert.equal(core.ancestors.size, 0)
})

test("a job's levels are named only when every one is a kept grid", async () => {
  const { core } = source()
  const { grid, scale } = await ancestor(core, 8, 8)
  const fine = new Float32Array(N * N)
  const job = (coarse: Float32Array) => localReliefJob({ fine, fineWidth: N, n: N, coarse, coarseStride: grid.stride, coarseRows: grid.stride, scale, xOffsetPx: 0, yOffsetPx: 0 })!
  setGpuLevelCacheBytes(1 << 20)
  const key = levelsKey(job(grid.padded))
  assert.equal(typeof key, "string")
  assert.equal(levelsKey(job((await ancestor(core, 9, 9)).grid.padded)), key, "the same grid, the same name")
  assert.notEqual(levelsKey(job((await ancestor(core, 12, 8)).grid.padded)), key)
  assert.equal(levelsKey(job(new Float32Array(grid.padded))), null, "a copy is not a kept grid")
  setGpuLevelCacheBytes(0)
  assert.equal(levelsKey(job(grid.padded)), null)

  // The list of a path: bounded, the freed ones told.
  setGpuLevelCacheBytes(250)
  const freed: string[] = []
  const kept = new KeptLevels<string>((resource) => freed.push(resource))
  kept.add("a", "A", 100)
  kept.add("b", "B", 100)
  assert.equal(kept.get("a"), "A")
  kept.add("c", "C", 100)
  assert.deepEqual(freed, ["B"], "the least recently used one")
  assert.deepEqual([kept.size, kept.bytes], [2, 200])
  kept.add("big", "BIG", 240)
  assert.deepEqual(freed, ["B", "A", "C"])
  assert.equal(kept.get("big"), "BIG", "the one just added is never the one freed")
  setGpuLevelCacheBytes(0)
  kept.trim()
  assert.deepEqual([kept.size, kept.bytes, freed.length], [0, 0, 4])
  kept.add("d", "D", 10)
  kept.clear(false)
  assert.deepEqual([kept.size, kept.bytes, freed.length], [0, 0, 4], "a lost context: nothing to free")
  setGpuLevelCacheBytes(32 * 1024 * 1024)
})
