// The WebGPU path: one device for the page, asked for at the first job. A
// job's grids go into storage buffers, a compute shader writes one float a
// pixel into another, and that buffer is copied out and mapped. Without
// `navigator.gpu`, an adapter or a device this path answers null and the
// caller computes another way. A lost device answers null for the jobs in
// flight; the next job asks for a new one.
import type { GpuJob, GpuKernel } from "./jobs.ts"
import { COMPUTE_WGSL } from "./wgsl.ts"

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
  createBindGroup(descriptor: { layout: GpuBindGroupLayout; entries: { binding: number; resource: { buffer: GpuBuffer } }[] }): unknown
  createCommandEncoder(): GpuCommandEncoder
  limits: { maxStorageBufferBindingSize: number }
}
interface GpuRoot { requestAdapter(options?: { powerPreference?: string }): Promise<{ requestDevice(): Promise<GpuDevice> } | null> }

const MAP_READ = 0x0001, COPY_SRC = 0x0004, COPY_DST = 0x0008, STORAGE = 0x0080
const MAP_MODE_READ = 0x0001
const STAGE_COMPUTE = 0x4
const WORKGROUP = 8

interface State {
  device: GpuDevice
  layout: GpuBindGroupLayout
  pipelineLayout: unknown
  pipelines: Map<GpuKernel, Promise<GpuComputePipeline>>
  /** The input and output buffers, grown when a job needs more. */
  buffers: (GpuBuffer | null)[]
  /** Mapped-read buffers free for a job, by size. */
  readBuffers: Map<number, GpuBuffer[]>
}

/** undefined: not asked yet. A promise of null: this browser cannot. */
let state: Promise<State | null> | undefined

function gpuRoot(): GpuRoot | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as unknown as { gpu?: GpuRoot }).gpu
}

async function start(): Promise<State | null> {
  const adapter = await gpuRoot()?.requestAdapter({ powerPreference: "high-performance" })
  if (!adapter) return null
  const device = await adapter.requestDevice()
  const layout = device.createBindGroupLayout({
    entries: [0, 1, 2, 3, 4].map((binding) => ({ binding, visibility: STAGE_COMPUTE, buffer: { type: binding === 4 ? "storage" : "read-only-storage" } })),
  })
  const mine: State = { device, layout, pipelineLayout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), pipelines: new Map(), buffers: [null, null, null, null, null], readBuffers: new Map() }
  return mine
}

function ready(): Promise<State | null> {
  if (!state) {
    const mine: Promise<State | null> = gpuRoot() ? start().catch(() => null) : Promise.resolve(null)
    state = mine
    // A lost device: forget it, so the next job asks for a new one.
    void mine.then((s) => s?.device.lost.then(() => { if (state === mine) state = undefined }))
  }
  return state
}

/** Whether `navigator.gpu` gives a device (asks for it). */
export async function webgpuSupported(): Promise<boolean> {
  return (await ready()) !== null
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

/** Runs a job: n × n values, or null when WebGPU cannot (unsupported, the
 *  device lost, a grid above the device's limit). */
export async function runWebgpu(job: GpuJob): Promise<Float32Array | null> {
  const s = await ready()
  if (!s) return null
  const { device } = s
  const levelBytes = Math.max(1, job.levels.length) * job.levelW * job.levelH * 4
  if (Math.max(job.grid.byteLength, levelBytes) > device.limits.maxStorageBufferBindingSize) return null
  try {
    const pipeline = await pipelineOf(s, job.kind)
    // From here to submit nothing awaits: jobs share the input buffers, and
    // the queue runs each job's writes and its pass in the order given.
    const outBytes = job.n * job.n * 4
    const params = bufferOf(s, 0, job.params.byteLength, STORAGE | COPY_DST)
    const grid = bufferOf(s, 1, job.grid.byteLength, STORAGE | COPY_DST)
    const aux = bufferOf(s, 2, job.aux.byteLength, STORAGE | COPY_DST)
    const levels = bufferOf(s, 3, levelBytes, STORAGE | COPY_DST)
    const out = bufferOf(s, 4, outBytes, STORAGE | COPY_SRC)
    device.queue.writeBuffer(params, 0, job.params)
    device.queue.writeBuffer(grid, 0, job.grid)
    device.queue.writeBuffer(aux, 0, job.aux)
    job.levels.forEach((level, i) => device.queue.writeBuffer(levels, i * job.levelW * job.levelH * 4, level))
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
    await read.mapAsync(MAP_MODE_READ)
    const values = new Float32Array(read.getMappedRange().slice(0))
    read.unmap()
    free.push(read)
    return values
  } catch {
    // A device lost mid-job, or a shader the driver refuses.
    return null
  }
}
