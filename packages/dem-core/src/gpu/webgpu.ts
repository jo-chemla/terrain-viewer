// The WebGPU path: one device for the page, asked for at the first job. A
// job's grids go into storage buffers, a compute shader writes one float a
// pixel into another, and that buffer is copied out and mapped. Without
// `navigator.gpu`, an adapter or a device this path answers null and the
// caller computes another way. A lost device answers null for the jobs in
// flight; the next job asks for a new one. A device that does not answer
// (no adapter after START_TIMEOUT_MS, no values after READ_TIMEOUT_MS) and a
// job the device refuses (a validation or out-of-memory error, which WebGPU
// reports apart and does not throw) answer null too: never a tile of zeros,
// never a tile that waits for good.
//
// The coarse levels of a job (ancestor grids, shared by the tiles under one
// ancestor) are kept in buffers of their own between tiles: see
// ./kept-levels.ts. They belong to the device: a new device starts with none.
import type { GpuJob, GpuKernel } from "./jobs.ts"
import { COMPUTE_WGSL } from "./wgsl.ts"
import { KeptLevels, levelBytes as levelBytesOf, levelStats, levelsKey } from "./kept-levels.ts"
import { LADDER_PARAM_FLOATS, LADDER_WEIGHTS_AT, LADDER_WGSL, ladderRadius, ladderWeights, type LadderJob } from "./ladder.ts"

// The few parts of WebGPU used here (TypeScript's DOM library has no WebGPU
// types yet, and the package takes no dependency for them).
interface GpuBuffer { size: number; mapAsync(mode: number): Promise<void>; getMappedRange(): ArrayBuffer; unmap(): void; destroy(): void }
interface GpuBindGroupLayout { readonly __layout?: never }
interface GpuComputePipeline { readonly __pipeline?: never }
interface GpuComputePass {
  setPipeline(pipeline: GpuComputePipeline): void
  setBindGroup(index: number, group: unknown): void
  dispatchWorkgroups(x: number, y: number): void
  end(): void
}
interface GpuCommandEncoder {
  beginComputePass(): GpuComputePass
  copyBufferToBuffer(source: GpuBuffer, sourceOffset: number, target: GpuBuffer, targetOffset: number, size: number): void
  finish(): unknown
}
interface GpuDevice {
  lost: Promise<{ message: string }>
  destroy(): void
  queue: { writeBuffer(buffer: GpuBuffer, offset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void; submit(commands: unknown[]): void }
  createBuffer(descriptor: { size: number; usage: number }): GpuBuffer
  createShaderModule(descriptor: { code: string }): unknown
  createBindGroupLayout(descriptor: { entries: { binding: number; visibility: number; buffer: { type: string } }[] }): GpuBindGroupLayout
  createPipelineLayout(descriptor: { bindGroupLayouts: GpuBindGroupLayout[] }): unknown
  createComputePipelineAsync(descriptor: { layout: unknown; compute: { module: unknown; entryPoint: string } }): Promise<GpuComputePipeline>
  createBindGroup(descriptor: { layout: GpuBindGroupLayout; entries: { binding: number; resource: { buffer: GpuBuffer; offset?: number; size?: number } }[] }): unknown
  createCommandEncoder(): GpuCommandEncoder
  pushErrorScope(filter: "validation" | "out-of-memory"): void
  popErrorScope(): Promise<{ message: string } | null>
  limits: { maxStorageBufferBindingSize: number }
}
interface GpuAdapter {
  requestDevice(): Promise<GpuDevice>
  /** A software adapter (SwiftShader, WARP, llvmpipe): on `info` in today's
   *  browsers, on the adapter itself in older ones. */
  info?: { isFallbackAdapter?: boolean }
  isFallbackAdapter?: boolean
}
interface GpuRoot { requestAdapter(options?: { powerPreference?: string }): Promise<GpuAdapter | null> }

const MAP_READ = 0x0001, COPY_SRC = 0x0004, COPY_DST = 0x0008, STORAGE = 0x0080
const MAP_MODE_READ = 0x0001
const STAGE_COMPUTE = 0x4
const WORKGROUP = 8

/** How long a job waits for the device, and for its values, before it is
 *  given up (the caller computes another way). The same 5 s as the WebGL 2
 *  read. A test shortens them. */
export const webgpuTimeouts = { startMs: 10000, readMs: 5000 }

const LATE = Symbol("late")
function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof LATE> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(LATE), ms)
    promise.then((value) => { clearTimeout(timer); resolve(value) }, (error) => { clearTimeout(timer); reject(error) })
  })
}

interface State {
  device: GpuDevice
  /** The adapter computes on the CPU (a software fallback). */
  software: boolean
  layout: GpuBindGroupLayout
  pipelineLayout: unknown
  pipelines: Map<GpuKernel, Promise<GpuComputePipeline>>
  /** The input and output buffers, grown when a job needs more. */
  buffers: (GpuBuffer | null)[]
  /** The levels kept between jobs, one buffer an entry. */
  kept: KeptLevels<GpuBuffer>
  /** Mapped-read buffers free for a job, by size. */
  readBuffers: Map<number, GpuBuffer[]>
  /** The blur ladder's own layout, pipeline and buffers (./ladder.ts). */
  ladder?: { layout: GpuBindGroupLayout; pipeline: Promise<GpuComputePipeline>; buffers: (GpuBuffer | null)[] }
}

/** undefined: not asked yet. A promise of null: this browser cannot. */
let state: Promise<State | null> | undefined

function gpuRoot(): GpuRoot | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as unknown as { gpu?: GpuRoot }).gpu
}

async function start(): Promise<State | null> {
  // Chrome ignores the preference on Windows and says so in the console at
  // every page load (crbug.com/369219127): not asked there.
  const windows = /Win/.test((navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "")
  const adapter = await gpuRoot()?.requestAdapter(windows ? undefined : { powerPreference: "high-performance" })
  if (!adapter) return null
  const device = await adapter.requestDevice()
  const layout = device.createBindGroupLayout({
    entries: [0, 1, 2, 3, 4].map((binding) => ({ binding, visibility: STAGE_COMPUTE, buffer: { type: binding === 4 ? "storage" : "read-only-storage" } })),
  })
  const software = !!(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter)
  const mine: State = { device, software, layout, pipelineLayout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), pipelines: new Map(), buffers: [null, null, null, null, null], kept: new KeptLevels<GpuBuffer>((buffer) => buffer.destroy()), readBuffers: new Map() }
  return mine
}

function ready(): Promise<State | null> {
  if (!state) {
    const mine: Promise<State | null> = gpuRoot() ? start().catch(() => null) : Promise.resolve(null)
    state = mine
    // A lost device: forget it, so the next job asks for a new one. Its kept
    // buffers went with it.
    void mine.then((s) => s?.device.lost.then(() => { s.kept.clear(false); if (state === mine) state = undefined; if (current === s) current = undefined }))
    void mine.then((s) => { if (s && state === mine) current = s })
  }
  return state
}

/** The state of the device in use, once it has answered. */
let current: State | undefined

/** The levels kept in buffers now. */
export function webgpuLevelCache(): { entries: number; bytes: number } {
  return current ? { entries: current.kept.size, bytes: current.kept.bytes } : { entries: 0, bytes: 0 }
}

/** The device, or null when there is none or it has not answered in time
 *  (it may still answer a later job). */
async function readyInTime(): Promise<State | null> {
  const s = await within(ready(), webgpuTimeouts.startMs)
  return s === LATE ? null : s
}

/** Whether `navigator.gpu` gives a device (asks for it). */
export async function webgpuSupported(): Promise<boolean> {
  return (await readyInTime()) !== null
}

/** Whether the device computes on the CPU (a software adapter, as Chrome
 *  gives when the graphics card is blocked): "auto" then tries WebGL 2
 *  first. False without a device. */
export async function webgpuSoftware(): Promise<boolean> {
  return (await readyInTime())?.software ?? false
}

/** Forgets the device, as when the page loads (for a test). */
export function resetWebgpu(): void {
  state = undefined
  current = undefined
}

/** The page's device, for a test that loses it (`destroy()`). */
export async function webgpuDevice(): Promise<{ destroy(): void } | null> {
  return (await ready())?.device ?? null
}

function pipelineOf(s: State, kind: GpuKernel): Promise<GpuComputePipeline> {
  let pipeline = s.pipelines.get(kind)
  if (!pipeline) {
    pipeline = s.device.createComputePipelineAsync({
      layout: s.pipelineLayout,
      compute: { module: s.device.createShaderModule({ code: COMPUTE_WGSL[kind] }), entryPoint: "main" },
    })
    s.pipelines.set(kind, pipeline)
  }
  return pipeline
}

/** Buffer `slot`, at least `bytes` long (kept from job to job). */
function bufferOf(s: State, slot: number, bytes: number, usage: number): GpuBuffer {
  const have = s.buffers[slot]
  if (have && have.size >= bytes) return have
  // Destroyed once the commands already sent have run.
  have?.destroy()
  // Sizes are multiples of 4; a little room so that tiles of one size share it.
  const buffer = s.device.createBuffer({ size: Math.max(16, Math.ceil(bytes / 4) * 4), usage })
  s.buffers[slot] = buffer
  return buffer
}

/** Runs a blur ladder (./ladder.ts): one grid a level, or null when WebGPU
 *  cannot (as runWebgpu). Every pass of every level is sent in one go and the
 *  levels come back in one mapped buffer. */
export async function runWebgpuLadder(job: LadderJob): Promise<Float32Array[] | null> {
  const s = await readyInTime()
  if (!s) return null
  const { device } = s
  const { w, h } = job, count = w * h, levels = job.sigmas.length
  const outBytes = levels * count * 4
  if (outBytes > device.limits.maxStorageBufferBindingSize) return null
  try {
    if (!s.ladder) {
      const layout = device.createBindGroupLayout({
        entries: [0, 1, 2].map((binding) => ({ binding, visibility: STAGE_COMPUTE, buffer: { type: binding === 2 ? "storage" : "read-only-storage" } })),
      })
      s.ladder = {
        layout, buffers: [null, null, null, null],
        pipeline: device.createComputePipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
          compute: { module: device.createShaderModule({ code: LADDER_WGSL }), entryPoint: "main" },
        }),
      }
    }
    const ladder = s.ladder
    const pipeline = await ladder.pipeline
    // From here to submit nothing awaits (see runWebgpu).
    device.pushErrorScope("out-of-memory")
    device.pushErrorScope("validation")
    const buffer = (slot: number, bytes: number, usage: number): GpuBuffer => {
      const have = ladder.buffers[slot]
      if (have && have.size >= bytes) return have
      have?.destroy()
      return (ladder.buffers[slot] = device.createBuffer({ size: Math.max(16, Math.ceil(bytes / 4) * 4), usage }))
    }
    // Two passes a level: along the rows into `tmp`, along the columns of it
    // into the level's place in `out`.
    const params = new Float32Array(levels * 2 * LADDER_PARAM_FLOATS)
    job.sigmas.forEach((sigma, j) => {
      const weights = ladderWeights(sigma), rad = ladderRadius(sigma)
      for (let axis = 0; axis < 2; axis++) {
        const at = (j * 2 + axis) * LADDER_PARAM_FLOATS
        params.set([w, h, axis === 0 ? 1 : 0, axis, rad, axis === 0 ? 0 : j * count], at)
        params.set(weights, at + LADDER_WEIGHTS_AT)
      }
    })
    const paramBuffer = buffer(0, params.byteLength, STORAGE | COPY_DST)
    const base = buffer(1, count * 4, STORAGE | COPY_DST)
    const tmp = buffer(2, count * 4, STORAGE)
    const out = buffer(3, outBytes, STORAGE | COPY_SRC)
    device.queue.writeBuffer(paramBuffer, 0, params)
    device.queue.writeBuffer(base, 0, job.base)
    const free = s.readBuffers.get(outBytes) ?? []
    s.readBuffers.set(outBytes, free)
    const read = free.pop() ?? device.createBuffer({ size: outBytes, usage: MAP_READ | COPY_DST })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    const stride = LADDER_PARAM_FLOATS * 4
    for (let i = 0; i < levels * 2; i++) {
      pass.setBindGroup(0, device.createBindGroup({
        layout: ladder.layout,
        entries: [
          { binding: 0, resource: { buffer: paramBuffer, offset: i * stride, size: stride } },
          { binding: 1, resource: { buffer: i % 2 ? tmp : base } },
          { binding: 2, resource: { buffer: i % 2 ? out : tmp } },
        ],
      }))
      pass.dispatchWorkgroups(Math.ceil(w / WORKGROUP), Math.ceil(h / WORKGROUP))
    }
    pass.end()
    encoder.copyBufferToBuffer(out, 0, read, 0, outBytes)
    device.queue.submit([encoder.finish()])
    const refused = Promise.all([device.popErrorScope(), device.popErrorScope()])
    const mapped = read.mapAsync(MAP_MODE_READ)
    refused.catch(() => {})
    mapped.catch(() => {})
    const done = await within(Promise.all([refused, mapped]), webgpuTimeouts.readMs)
    if (done === LATE) { read.destroy(); return null }
    if (done[0][0] || done[0][1]) { read.unmap(); free.push(read); return null }
    const values = new Float32Array(read.getMappedRange().slice(0))
    read.unmap()
    free.push(read)
    return job.sigmas.map((_, j) => values.subarray(j * count, (j + 1) * count))
  } catch {
    return null
  }
}

/** Runs a job: n × n values, or null when WebGPU cannot (unsupported, the
 *  device lost or silent, a grid above the device's limit, a job the device
 *  refuses). */
export async function runWebgpu(job: GpuJob): Promise<Float32Array | null> {
  const s = await readyInTime()
  if (!s) return null
  const { device } = s
  const levelBytes = levelBytesOf(job)
  if (Math.max(job.grid.byteLength, levelBytes) > device.limits.maxStorageBufferBindingSize) return null
  try {
    const pipeline = await pipelineOf(s, job.kind)
    // From here to submit nothing awaits: jobs share the input buffers, and
    // the queue runs each job's writes and its pass in the order given.
    const outBytes = job.n * job.n * 4
    // WebGPU does not throw on a call it refuses: the commands are dropped
    // and the read would then hold the values of another tile, or zeros.
    // The two scopes catch it (popped below, before anything awaits).
    device.pushErrorScope("out-of-memory")
    device.pushErrorScope("validation")
    const params = bufferOf(s, 0, job.params.byteLength, STORAGE | COPY_DST)
    const grid = bufferOf(s, 1, job.grid.byteLength, STORAGE | COPY_DST)
    const aux = bufferOf(s, 2, job.aux.byteLength, STORAGE | COPY_DST)
    s.kept.trim()
    const key = levelsKey(job)
    let levels = key ? s.kept.get(key) : undefined
    const send = !levels
    if (levels) levelStats.kept++
    else if (key) {
      // Kept grids go to a buffer of their own, kept for the next tile. An
      // older one freed here has served: its jobs are already in the queue.
      levels = device.createBuffer({ size: Math.max(16, levelBytes), usage: STORAGE | COPY_DST })
      s.kept.add(key, levels, levelBytes)
    } else levels = bufferOf(s, 3, levelBytes, STORAGE | COPY_DST)
    const out = bufferOf(s, 4, outBytes, STORAGE | COPY_SRC)
    device.queue.writeBuffer(params, 0, job.params)
    device.queue.writeBuffer(grid, 0, job.grid)
    device.queue.writeBuffer(aux, 0, job.aux)
    if (send) {
      const into = levels
      job.levels.forEach((level, i) => device.queue.writeBuffer(into, i * job.levelW * job.levelH * 4, level))
      if (job.levels.length) levelStats.sent++
    }
    const group = device.createBindGroup({
      layout: s.layout,
      entries: [params, grid, aux, levels, out].map((buffer, binding) => ({ binding, resource: { buffer } })),
    })
    const free = s.readBuffers.get(outBytes) ?? []
    s.readBuffers.set(outBytes, free)
    const read = free.pop() ?? device.createBuffer({ size: outBytes, usage: MAP_READ | COPY_DST })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    const groups = Math.ceil(job.n / WORKGROUP)
    pass.dispatchWorkgroups(groups, groups)
    pass.end()
    encoder.copyBufferToBuffer(out, 0, read, 0, outBytes)
    device.queue.submit([encoder.finish()])
    const refused = Promise.all([device.popErrorScope(), device.popErrorScope()])
    const mapped = read.mapAsync(MAP_MODE_READ)
    // Whatever happens to one, the other is not left without a handler.
    refused.catch(() => {})
    mapped.catch(() => {})
    const done = await within(Promise.all([refused, mapped]), webgpuTimeouts.readMs)
    if (done === LATE) {
      // A device that no longer answers: the buffer is not used again.
      read.destroy()
      return null
    }
    if (done[0][0] || done[0][1]) {
      // Refused: these kept levels may never have been written.
      if (key) s.kept.delete(key)
      read.unmap()
      free.push(read)
      return null
    }
    const values = new Float32Array(read.getMappedRange().slice(0))
    read.unmap()
    free.push(read)
    return values
  } catch {
    // A device lost mid-job, or a shader the driver refuses.
    return null
  }
}
