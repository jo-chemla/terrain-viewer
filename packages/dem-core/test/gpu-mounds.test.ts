// node scripts/test-lib.mjs packages/dem-core/test/gpu-mounds.test.ts
// The mound detector's GPU steps, as far as Node can check them: the shaders'
// arithmetic written as plain 32-bit functions (the blur ladder of
// src/gpu/ladder.ts, the "moundLrm" job of src/gpu/reference.ts) against the
// CPU kernels, on recorded elevation (test/fixtures/mound-*.i32.gz, written
// by make-mound-fixture.mjs: real Terrarium tiles, mountains and a plain).
//
// Stated tolerances:
//  - a blurred level: within 2e-7 of the largest height above the grid's
//    mean (measured: 6.3e-8 to 7.1e-8, one step of a float32 at that height);
//  - the first grid of the local relief method: within 1e-6 m (measured: 0,
//    the same float32 on every pixel of Terrarium heights);
//  - the points: the same on both sides, none missing; at most 1 in 200 has a
//    tag that differs, and then by one unit of its last digit written
//    (measured: 5 of 4289);
//  - a path whose compiler reorders the sum (Firefox 162, WebGPU, before the
//    shader kept each step) is found by the check run before a path is used,
//    and the CPU blurs.
import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { detectDogBlobs, dogGaussianBlur, dogHaloPx, dogSetup, type DogBlob, type DogBlobOptions } from "../src/mounds/dog-blobs.ts"
import { computeMoundLrm, MOUND_LRM_FIELDS, type MoundLrmKernelInput, type MoundScaleGrid } from "../src/mounds/mound-lrm.ts"
import { moundDogOn, moundLrmOn } from "../src/mounds/mound-gpu.ts"
import { gpuRunners, gpuStats, ladderError, ladderJob, ladderReference, ladderWeights, ladderRadius, moundLrmJob, resetGpuAuto, resetLadderCheck, runReference, type LadderJob } from "../src/gpu/index.ts"

const SIZE = 256
/** A recorded crop: heights in metres, SIZE × SIZE, and its pixel on the ground. */
function recorded(name: string): Float32Array {
  const bytes = gunzipSync(readFileSync(`packages/dem-core/test/fixtures/${name}.i32.gz`))
  const deltas = new Int32Array(bytes.buffer, bytes.byteOffset, SIZE * SIZE)
  const heights = new Float32Array(SIZE * SIZE)
  let units = 0
  for (let i = 0; i < heights.length; i++) { units += deltas[i]; heights[i] = units / 256 }
  return heights
}
const PLACES = [
  { name: "mound-alps", resM: 13.3 },
  { name: "mound-khabur", resM: 15.3 },
].map((p) => ({ ...p, heights: recorded(p.name) }))

const real = { ...gpuRunners }
afterEach(() => { Object.assign(gpuRunners, real); resetGpuAuto(); resetLadderCheck() })
/** The paths as the shaders' arithmetic in plain functions. */
function standIn(): void {
  gpuRunners.webgl2 = async (job) => runReference(job)
  gpuRunners.webgpu = async (job) => runReference(job)
  gpuRunners.ladderWebgl2 = async (job) => ladderReference(job)
  gpuRunners.ladderWebgpu = async (job) => ladderReference(job)
  gpuRunners.webgpuSoftware = async () => false
}

test("a blurred level in 32 bits is the CPU's within 2e-7 of the largest height", () => {
  for (const place of PLACES) {
    let mean = 0
    for (const v of place.heights) mean += v / place.heights.length
    const base = place.heights.map((v) => v - mean)
    let top = 0
    for (const v of base) top = Math.max(top, Math.abs(v))
    const sigmas = [0.6, 1.3, 2.9, 5.1, 9.4]
    const job = ladderJob(base, SIZE, SIZE, sigmas)
    assert.ok(job)
    const levels = ladderReference(job)
    sigmas.forEach((sigma, j) => {
      const want = dogGaussianBlur(base, SIZE, SIZE, sigma)
      let max = 0
      for (let i = 0; i < want.length; i++) max = Math.max(max, Math.abs(levels[j][i] - want[i]))
      if (process.env.MOUND_TEST_NUMBERS) console.log(place.name, sigma, max, top, max / top)
      assert.ok(max <= 2e-7 * top, `${place.name}, sigma ${sigma}: ${max} m apart, heights up to ${top} m`)
    })
  }
})

test("a blur wider than the shaders' table has no job", () => {
  const base = new Float32Array(64)
  assert.equal(ladderJob(base, 8, 8, [1, 22]), null)
  assert.equal(ladderJob(base, 8, 8, []), null)
  assert.ok(ladderJob(base, 8, 8, [21]))
})

/** The tags moundTile writes for a blob (maplibre-dem-modes, mound-tiles.ts). */
function tags(b: DogBlob, n: number) {
  return {
    key: `${Math.round((b.col / n) * 4096)},${Math.round((b.row / n) * 4096)},${b.pit ? 1 : 0}`,
    a: Math.round(b.reliefM * 100), scaleM: Math.round(b.diameterM * 10), sigmaM: Math.round(b.sigmaM * 10), round: Math.round(b.roundness * 100),
  }
}

const RANGES: [number, number][] = [[10, 60], [30, 200], [100, 600]]

test("difference of Gaussians: the points of a 32-bit ladder are the CPU's", async () => {
  standIn()
  let points = 0, differ = 0
  for (const place of PLACES) {
    for (const [minDiameterM, maxDiameterM] of RANGES) {
      const options: DogBlobOptions = { minDiameterM, maxDiameterM, thresholdM: 0.2, edgeRatio: 6, polarity: "both" }
      // The largest tile the crop holds with its halo.
      const halo = dogHaloPx(options, place.resM), n = SIZE - 2 * halo
      assert.ok(n >= 64, `${place.name}: a tile of ${n}`)
      const input = { padded: place.heights, stride: SIZE, halo, n, groundResM: place.resM, options }
      const want = detectDogBlobs(place.heights, SIZE, halo, n, place.resM, options)
      for (const path of ["webgl2", "webgpu", "auto"] as const) {
        const before = { ...gpuStats }
        const got = await moundDogOn(path, input)
        assert.equal(got.path, path === "auto" ? "webgpu" : path)
        assert.equal(gpuStats[got.path as "webgl2" | "webgpu"], before[got.path as "webgl2" | "webgpu"] + 1)
        if (path !== "webgl2") continue
        assert.ok(want.length > 20, `${place.name} ${minDiameterM} to ${maxDiameterM} m: ${want.length} points`)
        const mine = new Map(got.blobs.map((b) => [tags(b, n).key, tags(b, n)]))
        assert.equal(got.blobs.length, want.length, `${place.name} ${minDiameterM} to ${maxDiameterM} m: as many points`)
        for (const b of want) {
          const w = tags(b, n), g = mine.get(w.key)
          assert.ok(g, `${place.name} ${minDiameterM} to ${maxDiameterM} m: a point of the CPU is missing at ${w.key}`)
          points++
          let off = 0
          for (const k of ["a", "scaleM", "sigmaM", "round"] as const) {
            assert.ok(Math.abs(w[k] - g[k]) <= 1, `${place.name}: ${k} ${g[k]} against ${w[k]}`)
            if (w[k] !== g[k]) off = 1
          }
          differ += off
        }
      }
    }
  }
  if (process.env.MOUND_TEST_NUMBERS) console.log(`${differ} points of ${points} differ in a tag`)
  assert.ok(differ <= points / 200, `${differ} points of ${points} differ in a tag`)
})

/** An ancestor tile of the crop's middle tile: means over \`scale\` pixels,
 *  as steps of 1/256 m, with one pixel around it. */
function ancestor(heights: Float32Array, n: number, scale: number, at: number): MoundScaleGrid {
  const stride = n + 2
  const padded = new Float32Array(stride * stride)
  // The ancestor starts \`scale\` pixels before a multiple of n × scale that holds the tile.
  const offsetTiles = 1 % scale, origin = at - offsetTiles * n
  for (let r = 0; r < stride; r++) for (let c = 0; c < stride; c++) {
    let sum = 0
    for (let dr = 0; dr < scale; dr++) for (let dc = 0; dc < scale; dc++) {
      const y = Math.min(SIZE - 1, Math.max(0, origin + (r - 1) * scale + dr)), x = Math.min(SIZE - 1, Math.max(0, origin + (c - 1) * scale + dc))
      sum += heights[y * SIZE + x]
    }
    padded[r * stride + c] = Math.round((sum / (scale * scale)) * 256) / 256
  }
  return { padded, stride, scale, xOffsetTiles: offsetTiles, yOffsetTiles: offsetTiles }
}

function lrmInput(place: (typeof PLACES)[number], polarity: "mounds" | "both"): MoundLrmKernelInput {
  const n = 48, at = 104
  return {
    n, groundResM: place.resM, small: ancestor(place.heights, n, 2, at), large: ancestor(place.heights, n, 4, at), native: null,
    polarity, tellSizeMeters: 40, minReliefMeters: 0.1, blobnessMin: 0, planMin: 0, detHessianMin: 0, measureScale: true, vetoResolution: "coarse",
  }
}

test("local relief method: the first grid in 32 bits is the CPU's within 1e-6 m, and the points are the same", async () => {
  standIn()
  for (const place of PLACES) {
    for (const polarity of ["mounds", "both"] as const) {
      const input = lrmInput(place, polarity)
      const n = input.n, strideA = n + 2
      const job = moundLrmJob(input)
      assert.ok(job)
      const grid = runReference(job)
      // The CPU's grid, by its own lines.
      let max = 0
      const cpuGrid = new Float32Array(strideA * strideA)
      const sample = (a: MoundScaleGrid, row: number, col: number) => {
        const gy = (a.yOffsetTiles * n + row + 0.5) / a.scale + 0.5, gx = (a.xOffsetTiles * n + col + 0.5) / a.scale + 0.5
        const x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0
        const cl = (v: number) => Math.min(Math.max(v, 0), a.stride - 1)
        const at = (y: number, x: number) => a.padded[cl(y) * a.stride + cl(x)]
        return at(y0, x0) * (1 - fx) * (1 - fy) + at(y0, x0 + 1) * fx * (1 - fy) + at(y0 + 1, x0) * (1 - fx) * fy + at(y0 + 1, x0 + 1) * fx * fy
      }
      for (let pr = 0; pr < strideA; pr++) for (let pc = 0; pc < strideA; pc++) {
        cpuGrid[pr * strideA + pc] = sample(input.small, pr - 1, pc - 1) - sample(input.large, pr - 1, pc - 1)
        max = Math.max(max, Math.abs(grid[pr * strideA + pc] - cpuGrid[pr * strideA + pc]))
      }
      if (process.env.MOUND_TEST_NUMBERS) console.log(place.name, polarity, max, computeMoundLrm(input).length / MOUND_LRM_FIELDS)
      assert.ok(max <= 1e-6, `${place.name}: ${max} m apart`)
      // The grid given to the kernel is the kernel's own when it is the CPU's.
      assert.deepEqual(computeMoundLrm(input, cpuGrid), computeMoundLrm(input))

      const want = computeMoundLrm(input)
      const got = await moundLrmOn("webgl2", { ...input, compute: "webgl2" })
      assert.equal(got.path, "webgl2")
      assert.ok(want.length / MOUND_LRM_FIELDS >= 5, `${place.name} ${polarity}: ${want.length / MOUND_LRM_FIELDS} points`)
      assert.equal(got.values.length, want.length, `${place.name} ${polarity}: as many points`)
      for (let i = 0; i < want.length; i++) {
        const field = i % MOUND_LRM_FIELDS
        // Row and column: the same pixel. The others: the same number written.
        if (field < 2) assert.equal(got.values[i], want[i])
        else if (!Number.isNaN(want[i])) assert.ok(Math.abs(got.values[i] - want[i]) <= 1e-4 * Math.max(1, Math.abs(want[i])), `${place.name}: field ${field}, ${got.values[i]} against ${want[i]}`)
      }
    }
  }
})

test("a path that fails hands the tile to the CPU kernel: the CPU's points exactly", async () => {
  gpuRunners.webgl2 = async () => null
  gpuRunners.webgpu = async () => { throw new Error("refused") }
  gpuRunners.ladderWebgl2 = async () => null
  gpuRunners.ladderWebgpu = async () => { throw new Error("refused") }
  gpuRunners.webgpuSoftware = async () => false
  const place = PLACES[0]
  const options: DogBlobOptions = { minDiameterM: 30, maxDiameterM: 200, thresholdM: 0.5, edgeRatio: 6, polarity: "mounds" }
  const halo = dogHaloPx(options, place.resM), n = SIZE - 2 * halo
  for (const path of ["webgl2", "webgpu", "auto"] as const) {
    const before = gpuStats.fallback
    const dog = await moundDogOn(path, { padded: place.heights, stride: SIZE, halo, n, groundResM: place.resM, options })
    assert.equal(dog.path, "cpu")
    assert.deepEqual(dog.blobs, detectDogBlobs(place.heights, SIZE, halo, n, place.resM, options))
    const lrm = await moundLrmOn(path, lrmInput(place, "both"))
    assert.equal(lrm.path, "cpu")
    assert.deepEqual(lrm.values, computeMoundLrm(lrmInput(place, "both")))
    assert.equal(gpuStats.fallback, before + 2)
  }
})

test("the search reads the levels it is given, in order, once each", () => {
  const place = PLACES[1]
  const options: DogBlobOptions = { minDiameterM: 30, maxDiameterM: 200, thresholdM: 0.2, edgeRatio: 6, polarity: "both" }
  const halo = dogHaloPx(options, place.resM), n = SIZE - 2 * halo
  const setup = dogSetup(place.heights, SIZE, halo, n, place.resM, options)
  assert.ok(setup)
  const asked: number[] = []
  const blobs = setup.search((j) => { asked.push(j); return dogGaussianBlur(setup.base, setup.m, setup.m, setup.sigmas[j]) })
  assert.deepEqual(asked, setup.sigmas.map((_, j) => j))
  assert.deepEqual(blobs, detectDogBlobs(place.heights, SIZE, halo, n, place.resM, options))
})

/** The blur as Firefox 162 compiled the first WGSL: (x1 + x0) - 2c for
 *  (x1 - c) + (x0 - c), and the multiply-add fused. */
function reordered(job: LadderJob): Float32Array[] {
  const f = Math.fround, { w, h } = job
  return job.sigmas.map((sigma) => {
    const weights = ladderWeights(sigma), rad = ladderRadius(sigma)
    const pass = (src: Float32Array, dx: number, dy: number) => {
      const out = new Float32Array(w * h)
      for (let r = 0; r < h; r++) for (let c0 = 0; c0 < w; c0++) {
        const c = src[r * w + c0]
        let a = 0
        for (let t = rad; t >= 1; t--) {
          const x1 = src[Math.min(h - 1, r + dy * t) * w + Math.min(w - 1, c0 + dx * t)]
          const x0 = src[Math.max(0, r - dy * t) * w + Math.max(0, c0 - dx * t)]
          a = f(a + weights[t] * f(f(x1 + x0) - 2 * c))
        }
        out[r * w + c0] = f(a + c)
      }
      return out
    }
    return pass(pass(job.base, 1, 0), 0, 1)
  })
}

test("a path that reorders the sum fails the check, and the CPU blurs", async () => {
  standIn()
  assert.equal(await ladderError("webgl2"), 0)
  gpuRunners.ladderWebgpu = async (job) => reordered(job)
  const differ = await ladderError("webgpu")
  assert.ok(differ !== null && differ > 100, `${differ} cells differ`)
  resetLadderCheck()
  const place = PLACES[0], options: DogBlobOptions = { minDiameterM: 30, maxDiameterM: 200, thresholdM: 0.2, edgeRatio: 6, polarity: "both" }
  const halo = dogHaloPx(options, place.resM), n = SIZE - 2 * halo
  const before = { ...gpuStats }
  const got = await moundDogOn("webgpu", { padded: place.heights, stride: SIZE, halo, n, groundResM: place.resM, options })
  assert.equal(got.path, "cpu")
  assert.deepEqual(got.blobs, detectDogBlobs(place.heights, SIZE, halo, n, place.resM, options))
  assert.equal(gpuStats.webgpu, before.webgpu)
})
