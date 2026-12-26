// The benchmark behind the "Measure" button of gpu.html, and what
// docs/content/docs/dev/performance.mdx reports: for each heavy mode and
// radius, the time of a 512 px tile on the CPU (a worker), in WebGL 2 and in
// WebGPU, and how far the GPU values are from the CPU kernel's on the same
// input. Real tiles (the DEM of the page), elevation already decoded.
import {
  computeHorizonValues, computeLocalDominanceValues, computeLocalRelief, computeShadowTile, fetchAncestorGrid, fetchDecodedTile,
  gpuHorizonValues, gpuLocalDominanceValues, gpuLocalReliefValues, gpuShadowPixels, gpuStats, radiusToLevels, setWebgl2Readback, terrariumTile,
  type DemSource, type GpuPath, type HorizonDirections,
} from "@iconem/dem-core"
import { horizonInput, horizonTile, localDominanceInput, localDominanceTile, localReliefValues, type HorizonTileOptions } from "@iconem/maplibre-dem-modes/relief"
import { shadowInput, shadowTile } from "@iconem/maplibre-dem-modes/lighting"

export type BenchPath = "cpu" | "webgl2" | "webgl2-sync" | "webgpu"

export interface BenchRow {
  mode: string
  path: BenchPath
  /** Milliseconds a tile, the whole tile function: the padded grid put
   *  together from decoded tiles, the kernel, the values read back and
   *  written as Terrarium. */
  median: number
  min: number
  p90: number
  tiles: number
  /** Of which: putting the kernel's input together (the same on every path). */
  inputMs: number
  /** Against the CPU kernel on the same input, in the unit of the tile
   *  (sky view × 100, degrees, metres). Shadows: none. */
  maxDiff?: number
  meanDiff?: number
  /** Share of the pixels whose Terrarium bytes (shadows: lit or not) differ. */
  pixelsDiffer?: number
  /** The path did not run here: these are the CPU's times. */
  fellBack: boolean
}

export interface BenchOptions {
  /** Tiles timed per row, after the warm-up. Default 20. */
  tiles?: number
  /** Only the modes whose name contains this. */
  only?: string
  paths?: BenchPath[]
  /** Tiles compared with the CPU kernel per row. Default 3. */
  compared?: number
}

interface Case {
  mode: string
  /** The whole tile function on a path. */
  tile(compute: "cpu" | GpuPath, z: number, x: number, y: number): Promise<unknown>
  input(z: number, x: number, y: number): Promise<unknown>
  /** CPU kernel and GPU path on one input: the differences. */
  compare(path: GpuPath, z: number, x: number, y: number): Promise<{ max?: number; mean?: number; differ: number } | null>
}

// A signal of its own for each read, as a map gives each tile: a cached
// tile read adds a listener to its signal, and one signal shared by the
// thousands of reads of a run slowed every read down (input from 1 to 100 ms).
const never = () => new AbortController().signal

function valueDiff(cpu: Float64Array, gpu: Float32Array) {
  let max = 0, sum = 0, differ = 0
  const a = terrariumTile(cpu), b = terrariumTile(gpu)
  for (let i = 0; i < cpu.length; i++) {
    const d = Math.abs(cpu[i] - gpu[i])
    if (d > max) max = d
    sum += d
    if (a[i * 4] !== b[i * 4] || a[i * 4 + 1] !== b[i * 4 + 1] || a[i * 4 + 2] !== b[i * 4 + 2]) differ++
  }
  return { max, mean: sum / cpu.length, differ: differ / cpu.length }
}

function cases(dem: DemSource): Case[] {
  const n = dem.tileSize
  const list: Case[] = []
  const horizon = (mode: string, options: HorizonTileOptions) => list.push({
    mode,
    tile: (compute, z, x, y) => horizonTile(dem, z, x, y, { ...options, compute }, never()),
    input: (z, x, y) => horizonInput(dem, z, x, y, options, never()),
    async compare(path, z, x, y) {
      const input = await horizonInput(dem, z, x, y, options, never())
      const gpu = await gpuHorizonValues(path, input)
      if (!gpu) return null
      const cpu = new Float64Array(n * n)
      computeHorizonValues(input, 0, n, cpu)
      return valueDiff(cpu, gpu)
    },
  })
  for (const radiusPx of [8, 32, 64]) {
    for (const precision of ["fast", "precise"] as const) {
      for (const directions of [8, 16] as HorizonDirections[]) {
        horizon(`sky view, ${precision}, r ${radiusPx}, ${directions} dir`, { radiusPx, precision, sign: 1, aggregate: "svf", directions })
      }
      horizon(`openness, ${precision}, r ${radiusPx}, 8 dir`, { radiusPx, precision, sign: 1, aggregate: "openness" })
    }
    horizon(`negative openness, precise, r ${radiusPx}, 16 dir`, { radiusPx, precision: "precise", sign: -1, aggregate: "openness", directions: 16 })
  }
  for (const maxRadiusPx of [8, 32, 64]) {
    const options = { minRadiusPx: Math.min(8, maxRadiusPx), maxRadiusPx }
    list.push({
      mode: `local dominance, r ${options.minRadiusPx} to ${maxRadiusPx}`,
      tile: (compute, z, x, y) => localDominanceTile(dem, z, x, y, { ...options, compute }, never()),
      input: (z, x, y) => localDominanceInput(dem, z, x, y, options, never()),
      async compare(path, z, x, y) {
        const input = await localDominanceInput(dem, z, x, y, options, never())
        const gpu = await gpuLocalDominanceValues(path, input)
        if (!gpu) return null
        const cpu = new Float64Array(n * n)
        computeLocalDominanceValues(input, 0, n, cpu)
        return valueDiff(cpu, gpu)
      },
    })
  }
  for (const radius of [8, 32, 64]) {
    const levels = radiusToLevels(radius)
    const read = async (z: number, x: number, y: number) => {
      const [fine, ancestor] = await Promise.all([
        fetchDecodedTile(dem.core, dem.tiles.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)), dem.encoding, never()),
        fetchAncestorGrid(dem.core, dem.tiles, dem.encoding, z, x, y, n, levels, never()),
      ])
      return { fine: fine!, ancestor }
    }
    list.push({
      mode: `local relief model, r ${radius}`,
      tile: (compute, z, x, y) => localReliefValues(dem, z, x, y, { levels, compute }, never()).then(terrariumTile),
      input: read,
      async compare(path, z, x, y) {
        const { fine, ancestor } = await read(z, x, y)
        const { padded, stride } = ancestor.grid
        const gpu = await gpuLocalReliefValues(path, { fine: fine.data, fineWidth: fine.width, n, coarse: padded, coarseStride: stride, coarseRows: stride, scale: ancestor.scale, xOffsetPx: ancestor.xOffsetTiles * n, yOffsetPx: ancestor.yOffsetTiles * n })
        if (!gpu) return null
        const cpu = new Float64Array(n * n)
        computeLocalRelief(fine.data, fine.width, n, n, padded, stride, stride, ancestor.scale, ancestor.xOffsetTiles * n, ancestor.yOffsetTiles * n, cpu)
        return valueDiff(cpu, gpu)
      },
    })
  }
  for (const radiusPx of [64, 256, 512]) {
    // Not a diagonal: there the march and the sweep read the same pixels.
    const options = { azimuthDeg: 160, altitudeDeg: 20, radiusPx }
    list.push({
      mode: `cast shadows, sun 160/20, r ${radiusPx}`,
      tile: (compute, z, x, y) => shadowTile(dem, z, x, y, { ...options, compute }, never()),
      input: (z, x, y) => shadowInput(dem, z, x, y, options, never()),
      async compare(path, z, x, y) {
        const input = await shadowInput(dem, z, x, y, options, never())
        const gpu = await gpuShadowPixels(path, input)
        if (!gpu) return null
        const cpu = new Uint8ClampedArray(n * n * 4)
        computeShadowTile(input, cpu)
        let differ = 0
        for (let i = 3; i < cpu.length; i += 4) if (cpu[i] !== gpu[i]) differ++
        return { differ: differ / (n * n) }
      },
    })
  }
  return list
}

const median = (sorted: number[]) => sorted[sorted.length >> 1]

/** A block of tiles at the DEM's deepest zoom over the Mont Blanc massif. */
function benchTiles(dem: DemSource, count: number): [number, number, number][] {
  const z = dem.maxzoom, world = 2 ** z
  const x0 = Math.floor(((6.87 + 180) / 360) * world), sin = Math.sin((45.85 * Math.PI) / 180)
  const y0 = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world)
  const tiles: [number, number, number][] = []
  const cols = Math.ceil(Math.sqrt(count))
  for (let i = 0; i < count; i++) tiles.push([z, x0 - (cols >> 1) + (i % cols), y0 - 1 + Math.floor(i / cols)])
  return tiles
}

export async function runBenchmark(dem: DemSource, options: BenchOptions = {}, progress?: (done: string) => void): Promise<BenchRow[]> {
  const tiles = benchTiles(dem, options.tiles ?? 20)
  const paths = options.paths ?? ["cpu", "webgl2", "webgl2-sync", "webgpu"]
  const rows: BenchRow[] = []
  for (const c of cases(dem)) {
    if (options.only && !c.mode.includes(options.only)) continue
    progress?.(c.mode)
    // The elevation of every tile decoded and cached (the network, once).
    for (const [z, x, y] of tiles) await c.input(z, x, y)
    const inputTimes: number[] = []
    for (const [z, x, y] of tiles) { const t = performance.now(); await c.input(z, x, y); inputTimes.push(performance.now() - t) }
    const inputMs = median(inputTimes.sort((a, b) => a - b))
    for (const path of paths) {
      const compute = path === "webgl2-sync" ? "webgl2" : path
      setWebgl2Readback(path === "webgl2-sync" ? "sync" : "async")
      const fallbackBefore = gpuStats.fallback
      // Warm-up: the shader compiled, the workers started.
      for (const [z, x, y] of tiles.slice(0, 3)) await c.tile(compute, z, x, y)
      const times: number[] = []
      for (const [z, x, y] of tiles) { const t = performance.now(); await c.tile(compute, z, x, y); times.push(performance.now() - t) }
      times.sort((a, b) => a - b)
      const row: BenchRow = {
        mode: c.mode, path, median: median(times), min: times[0], p90: times[Math.floor(times.length * 0.9)], tiles: times.length, inputMs,
        fellBack: compute !== "cpu" && gpuStats.fallback > fallbackBefore,
      }
      if (compute !== "cpu" && !row.fellBack) {
        let max: number | undefined, sum = 0, differ = 0, count = 0
        for (const [z, x, y] of tiles.slice(0, options.compared ?? 3)) {
          const d = await c.compare(compute, z, x, y)
          if (!d) continue
          count++
          differ += d.differ
          if (d.max !== undefined) { max = Math.max(max ?? 0, d.max); sum += d.mean ?? 0 }
        }
        if (count) {
          row.pixelsDiffer = differ / count
          if (max !== undefined) { row.maxDiff = max; row.meanDiff = sum / count }
        }
      }
      rows.push(row)
    }
  }
  setWebgl2Readback("async")
  return rows
}

export interface ScreenResult {
  /** From the change to the map at rest with every tile drawn. */
  ms: number
  /** From the change to the last tile computed (no frame needed for it). */
  computedMs: number
  tiles: number
  /** The longest time between two frames meanwhile. */
  longestFrameMs: number
  answeredBy: string
}

/** Times a change that asks every tile on screen again. */
export async function screenTest(
  map: { once(type: string, listener: () => void): unknown; triggerRepaint(): void },
  change: () => void | Promise<void>, tilesDone: () => number, lastTileAt: () => number,
): Promise<ScreenResult> {
  let last = performance.now(), longest = 0, running = true
  const frame = (now: number) => {
    if (!running) return
    longest = Math.max(longest, now - last)
    last = now
    requestAnimationFrame(frame)
  }
  requestAnimationFrame((now) => { last = now; requestAnimationFrame(frame) })
  // Two frames, so that the first gap measured is a frame's own.
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const started = performance.now()
  await change()
  await new Promise<void>((resolve) => map.once("render", resolve))
  map.triggerRepaint()
  await new Promise<void>((resolve) => map.once("idle", resolve))
  const ms = performance.now() - started
  running = false
  return { ms, computedMs: lastTileAt() - started, tiles: tilesDone(), longestFrameMs: longest, answeredBy: gpuStats.lastPath }
}

const fixed = (v: number | undefined, digits: number) => (v === undefined ? "" : v.toFixed(digits))

/** The rows as a table: one line a mode, one group of columns a path. */
export function renderRows(rows: BenchRow[]): HTMLTableElement {
  const table = document.createElement("table")
  const paths = [...new Set(rows.map((r) => r.path))]
  const gpuPaths = paths.filter((p) => p !== "cpu" && p !== "webgl2-sync")
  const head = table.insertRow()
  for (const text of ["512 px tile, ms (median)", "input", ...paths, ...gpuPaths.flatMap((p) => [`${p} max diff`, "mean diff", "pixels differ"])]) {
    const th = document.createElement("th")
    th.textContent = text
    head.append(th)
  }
  for (const mode of [...new Set(rows.map((r) => r.mode))]) {
    const tr = table.insertRow()
    const of = (path: string) => rows.find((r) => r.mode === mode && r.path === path)
    const cells = [mode, fixed(of(paths[0])?.inputMs, 1), ...paths.map((p) => { const r = of(p); return r ? (r.fellBack ? "CPU" : fixed(r.median, 1)) : "" }),
      ...gpuPaths.flatMap((p) => { const r = of(p); return [r?.maxDiff?.toExponential(1) ?? "", r?.meanDiff?.toExponential(1) ?? "", r?.pixelsDiffer === undefined ? "" : `${(r.pixelsDiffer * 100).toFixed(2)} %`] })]
    for (const text of cells) tr.insertCell().textContent = text
  }
  return table
}
