// The grids a core keeps between tiles (the ancestor grids, see
// fetchAncestorGrid) carry a number here. A kept grid is never written again,
// so the number names its contents: a GPU path that has sent the grid once
// finds its texture by it (./gpu/kept-levels.ts) instead of sending it for
// every tile. The table holds the grids weakly: a grid the core has dropped
// is freed, and its number never comes back.
const ids = new WeakMap<Float32Array, number>()
let nextId = 1

/** Says that `grid` will not be written again and may be shared between tiles. */
export function markKeptGrid(grid: Float32Array): void {
  if (!ids.has(grid)) ids.set(grid, nextId++)
}

/** The number of a kept grid; undefined for any other array. */
export function keptGridId(grid: Float32Array): number | undefined {
  return ids.get(grid)
}
