// node scripts/test-lib.mjs packages/dem-core/test/gpu-auto.test.ts
// "auto": the order the GPU paths are tried in (WebGPU, then WebGL 2, then
// the CPU) and what happens when a path is missing or fails. Node has no
// GPU: the order is checked with stand-in runners, and the WebGPU path
// itself with a stand-in `navigator.gpu` that can have no adapter, refuse a
// device, lose it, refuse a job or never answer.
import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import {
  autoOrder, gpuAutoRetry, gpuRunners, gpuStats, resetGpuAuto, resetWebgpu, runGpuJob, runWebgpu, webgpuSoftware, webgpuSupported, webgpuTimeouts,
  type GpuJob, type GpuPath,
} from "../src/gpu/index.ts"

const N = 4
function job(): GpuJob {
  return { kind: "horizon", n: N, params: new Float32Array(8), grid: new Float32Array(36), gridW: 6, gridH: 6, aux: new Float32Array(4), auxW: 1, auxH: 1, levels: [], levelW: 1, levelH: 1 } as unknown as GpuJob
}
const answer = (value: number) => new Float32Array(N * N).fill(value)

const real = { ...gpuRunners }, realRetry = { ...gpuAutoRetry }, realTimeouts = { ...webgpuTimeouts }
const realWarn = console.warn
afterEach(() => {
  Object.assign(gpuRunners, real)
  Object.assign(gpuAutoRetry, realRetry)
  Object.assign(webgpuTimeouts, realTimeouts)
  console.warn = realWarn
  resetGpuAuto()
  resetWebgpu()
  setGpu(undefined)
})

/** Stand-in runners: each path answers its own number, or what `how` says. */
function runners(how: Partial<Record<GpuPath, "null" | "throw">>, software = false): GpuPath[] {
  const asked: GpuPath[] = []
  const make = (p: GpuPath, value: number) => async () => {
    asked.push(p)
    if (how[p] === "throw") throw new Error(`${p} broke`)
    return how[p] === "null" ? null : answer(value)
  }
  Object.assign(gpuRunners, { webgl2: make("webgl2", 2), webgpu: make("webgpu", 1), webgpuSoftware: async () => software })
  console.warn = () => {}
  return asked
}

test("auto tries WebGPU first, and stops there when it answers", async () => {
  const asked = runners({})
  assert.deepEqual(await autoOrder(), ["webgpu", "webgl2"])
  const before = { ...gpuStats }
  const values = await runGpuJob("auto", job())
  assert.equal(values?.[0], 1)
  assert.deepEqual(asked, ["webgpu"])
  assert.equal(gpuStats.webgpu, before.webgpu + 1)
  assert.equal(gpuStats.webgl2, before.webgl2)
  assert.equal(gpuStats.lastPath, "webgpu")
})

test("auto: WebGPU missing or failing hands the same job to WebGL 2", async () => {
  for (const how of ["null", "throw"] as const) {
    resetGpuAuto()
    const asked = runners({ webgpu: how })
    const before = { ...gpuStats }
    const values = await runGpuJob("auto", job())
    assert.equal(values?.[0], 2, how)
    assert.deepEqual(asked, ["webgpu", "webgl2"])
    assert.equal(gpuStats.webgl2, before.webgl2 + 1)
    assert.equal(gpuStats.fallback, before.fallback)
    assert.equal(gpuStats.lastPath, "webgl2")
  }
})

test("auto: no GPU path answers, the caller is told to use the CPU", async () => {
  const asked = runners({ webgpu: "throw", webgl2: "null" })
  const before = gpuStats.fallback
  assert.equal(await runGpuJob("auto", job()), null)
  assert.deepEqual(asked, ["webgpu", "webgl2"])
  assert.equal(gpuStats.fallback, before + 1)
  assert.equal(gpuStats.lastPath, "cpu")
})

test("a path asked by name is the only one tried", async () => {
  for (const [path, other] of [["webgpu", "webgl2"], ["webgl2", "webgpu"]] as const) {
    const asked = runners({ [path]: "null" })
    assert.equal(await runGpuJob(path, job()), null)
    assert.deepEqual(asked, [path], `${other} must not be tried`)
  }
})

test("auto: a software WebGPU adapter goes behind WebGL 2", async () => {
  const asked = runners({}, true)
  assert.deepEqual(await autoOrder(), ["webgl2", "webgpu"])
  assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  assert.deepEqual(asked, ["webgl2"])
})

test("auto: WebGPU failing three jobs in a row goes behind WebGL 2 for a while, then is tried first again", async () => {
  gpuAutoRetry.retryMs = 60
  const how: Partial<Record<GpuPath, "null">> = { webgpu: "null" }
  const asked = runners(how)
  for (let i = 0; i < 3; i++) assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  assert.deepEqual(asked, ["webgpu", "webgl2", "webgpu", "webgl2", "webgpu", "webgl2"])
  asked.length = 0
  assert.deepEqual(await autoOrder(), ["webgl2", "webgpu"])
  assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  assert.deepEqual(asked, ["webgl2"])
  // Still the second choice meanwhile: WebGL 2 loses its context.
  how.webgl2 = "null"; delete how.webgpu
  asked.length = 0
  assert.equal((await runGpuJob("auto", job()))?.[0], 1)
  assert.deepEqual(asked, ["webgl2", "webgpu"])
  delete how.webgl2
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(await autoOrder(), ["webgpu", "webgl2"])
  // One success does not make a row: two failures later it is still first.
  how.webgpu = "null"
  await runGpuJob("auto", job()); await runGpuJob("auto", job())
  assert.deepEqual(await autoOrder(), ["webgpu", "webgl2"])
})

// ── The WebGPU path on a stand-in navigator.gpu ──────────────────────────

function setGpu(gpu: unknown): void {
  Object.defineProperty(globalThis.navigator, "gpu", { value: gpu, configurable: true, writable: true })
}

interface FakeOptions { adapter?: "none" | "software"; device?: "refused"; pipeline?: "refused"; map?: "never" | "lost"; scope?: "validation" }
/** A device that computes nothing: a read holds `fill` in every float. */
function fakeGpu(options: FakeOptions, fill = 7) {
  const log = { adapters: 0, devices: 0, submits: 0, destroyedReads: 0 }
  let lose: (info: { message: string }) => void = () => {}
  const makeDevice = () => {
    log.devices++
    const lost = new Promise<{ message: string }>((resolve) => { lose = resolve })
    const scopes: string[] = []
    return {
      lost,
      destroy() { lose({ message: "destroyed" }) },
      limits: { maxStorageBufferBindingSize: 1 << 27 },
      queue: { writeBuffer() {}, submit() { log.submits++ } },
      createBuffer({ size, usage }: { size: number; usage: number }) {
        const read = (usage & 1) !== 0
        return {
          size,
          mapAsync() {
            if (options.map === "never") return new Promise<void>(() => {})
            if (options.map === "lost") { lose({ message: "gone" }); return Promise.reject(new Error("device lost")) }
            return Promise.resolve()
          },
          getMappedRange() { return new Float32Array(size / 4).fill(fill).buffer },
          unmap() {},
          destroy() { if (read) log.destroyedReads++ },
        }
      },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createComputePipelineAsync: () => (options.pipeline === "refused" ? Promise.reject(new Error("shader refused")) : Promise.resolve({})),
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({ beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }), copyBufferToBuffer() {}, finish: () => ({}) }),
      pushErrorScope(filter: string) { scopes.push(filter) },
      popErrorScope() { const filter = scopes.pop(); return Promise.resolve(filter === options.scope ? { message: "refused" } : null) },
    }
  }
  const gpu = {
    async requestAdapter() {
      log.adapters++
      if (options.adapter === "none") return null
      return {
        info: { isFallbackAdapter: options.adapter === "software" },
        async requestDevice() { if (options.device === "refused") throw new Error("no device"); return makeDevice() },
      }
    },
  }
  setGpu(gpu)
  return { log, options, lose: () => lose({ message: "lost" }) }
}

test("WebGPU: a device answers the job's values", async () => {
  fakeGpu({})
  assert.equal(await webgpuSupported(), true)
  assert.equal(await webgpuSoftware(), false)
  const values = await runWebgpu(job())
  assert.equal(values?.length, N * N)
  assert.equal(values?.[5], 7)
})

test("WebGPU: no navigator.gpu, no adapter, a refused device: null, and auto lands on WebGL 2", async () => {
  const cases: [string, () => void][] = [
    ["no navigator.gpu", () => setGpu(undefined)],
    ["no adapter", () => { fakeGpu({ adapter: "none" }) }],
    ["device refused", () => { fakeGpu({ device: "refused" }) }],
  ]
  for (const [name, arrange] of cases) {
    resetWebgpu(); resetGpuAuto()
    arrange()
    assert.equal(await webgpuSupported(), false, name)
    assert.equal(await runWebgpu(job()), null, name)
    // The real WebGPU runner in "auto", WebGL 2 stood in.
    gpuRunners.webgl2 = async () => answer(2)
    assert.equal((await runGpuJob("auto", job()))?.[0], 2, name)
    assert.equal(gpuStats.lastPath, "webgl2", name)
  }
})

test("WebGPU: a shader the driver refuses, a job the device refuses: null, never the buffer's old values", async () => {
  fakeGpu({ pipeline: "refused" })
  assert.equal(await runWebgpu(job()), null)
  resetWebgpu()
  for (const scope of ["validation", "out-of-memory"] as const) {
    resetWebgpu()
    const fake = fakeGpu({ scope } as FakeOptions)
    assert.equal(await runWebgpu(job()), null, scope)
    assert.equal(fake.log.submits, 1)
    // The device is still good for the next job.
    delete fake.options.scope
    assert.equal((await runWebgpu(job()))?.[0], 7, scope)
    assert.equal(fake.log.devices, 1)
  }
})

test("WebGPU: a device lost during a job answers null; auto computes that tile with WebGL 2; the next job gets a new device", async () => {
  const fake = fakeGpu({ map: "lost" })
  gpuRunners.webgl2 = async () => answer(2)
  assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  assert.equal(gpuStats.lastPath, "webgl2")
  // The loss is seen a moment later.
  await new Promise((resolve) => setTimeout(resolve, 0))
  delete fake.options.map
  assert.equal((await runGpuJob("auto", job()))?.[0], 7)
  assert.equal(gpuStats.lastPath, "webgpu")
  assert.equal(fake.log.devices, 2)
})

test("WebGPU: a device lost between two jobs", async () => {
  const fake = fakeGpu({})
  assert.equal((await runWebgpu(job()))?.[0], 7)
  fake.lose()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal((await runWebgpu(job()))?.[0], 7)
  assert.equal(fake.log.devices, 2)
})

test("WebGPU: values that never come are given up, and auto stops trying WebGPU first", async () => {
  webgpuTimeouts.readMs = 30
  const fake = fakeGpu({ map: "never" })
  const started = performance.now()
  assert.equal(await runWebgpu(job()), null)
  assert.ok(performance.now() - started < 1000)
  assert.equal(fake.log.destroyedReads, 1)
  let webgl2 = 0
  gpuRunners.webgl2 = async () => { webgl2++; return answer(2) }
  for (let i = 0; i < 3; i++) assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  const submits = fake.log.submits
  // From now WebGL 2 answers at once, WebGPU is not asked.
  const t = performance.now()
  assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  assert.ok(performance.now() - t < 25, "no wait for WebGPU")
  assert.equal(fake.log.submits, submits)
  assert.equal(webgl2, 4)
})

test("WebGPU: a device that never comes does not hold the tile", async () => {
  webgpuTimeouts.startMs = 30
  setGpu({ requestAdapter: () => new Promise(() => {}) })
  gpuRunners.webgl2 = async () => answer(2)
  const started = performance.now()
  assert.equal((await runGpuJob("auto", job()))?.[0], 2)
  assert.ok(performance.now() - started < 1000)
})

test("WebGPU: a software adapter is told apart, and auto then tries WebGL 2 first", async () => {
  fakeGpu({ adapter: "software" })
  assert.equal(await webgpuSoftware(), true)
  assert.deepEqual(await autoOrder(), ["webgl2", "webgpu"])
  // Alone, it still computes.
  assert.equal((await runGpuJob("webgpu", job()))?.[0], 7)
})
