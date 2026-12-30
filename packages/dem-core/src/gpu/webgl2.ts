// The WebGL 2 path: one context for the page, made at the first job. A job's
// grids are uploaded as R32F textures, one fragment shader writes the measure
// to an R32F target, and the floats are read back.
//
// Why a float target and not a colour: the values must be the kernel's own
// numbers (for color-relief, valueAt, iso-lines, a GeoTIFF). A float target
// returns them as computed; the Terrarium bytes are then written by the same
// code as the CPU tiles. It needs EXT_color_buffer_float: without it (or
// without WebGL 2) this path answers null and the caller computes on the CPU.
//
// The read: `readPixels` into a pixel buffer, a fence, and the buffer read
// once the GPU has finished, so the page is not frozen while the GPU works
// ("async", the default). "sync" reads at once and blocks the thread for the
// GPU's time.
//
// The coarse levels of a job (ancestor grids, shared by the tiles under one
// ancestor) are kept as textures between tiles: see ./kept-levels.ts. The
// tile's own grid is sent for each tile.
//
// A lost context (the driver restarts, the tab is evicted) answers null until
// the browser restores it; everything is then made again, the kept textures
// (gone with the context) forgotten.
import { PARAM_COUNT, type GpuJob, type GpuKernel } from "./jobs.ts"
import { FRAGMENT_GLSL, VERTEX_GLSL } from "./glsl.ts"
import { KeptLevels, levelBytes, levelStats, levelsKey } from "./kept-levels.ts"
import { LADDER_GLSL, ladderRadius, ladderWeights, type LadderJob } from "./ladder.ts"

export type Webgl2Readback = "async" | "sync"

interface Program { program: WebGLProgram; params: WebGLUniformLocation | null }

/** What the blur ladder (./ladder.ts) keeps in the context. */
interface Ladder {
  program: WebGLProgram
  weights: WebGLUniformLocation | null
  rad: WebGLUniformLocation | null
  dir: WebGLUniformLocation | null
  max: WebGLUniformLocation | null
  base: WebGLTexture | null
  tmp: WebGLTexture | null
  out: WebGLTexture | null
  fboTmp: WebGLFramebuffer | null
  fboOut: WebGLFramebuffer | null
  w: number
  h: number
  readRed: boolean
}

interface State {
  canvas: OffscreenCanvas | HTMLCanvasElement
  gl: WebGL2RenderingContext
  lost: boolean
  programs: Map<GpuKernel, Program>
  vao: WebGLVertexArrayObject | null
  fbo: WebGLFramebuffer | null
  target: WebGLTexture | null
  targetSize: number
  /** Whether the target reads back as one float a pixel (else four). */
  readRed: boolean
  grid: WebGLTexture | null
  aux: WebGLTexture | null
  /** The levels of a job that has no kept grids: sent for each job. */
  levels: WebGLTexture | null
  /** The levels kept between jobs, one texture array an entry. */
  kept: KeptLevels<WebGLTexture>
  packBuffers: WebGLBuffer[]
  ladder: Ladder | null
}

/** undefined: not tried yet. null: this browser cannot. */
let state: State | null | undefined
let readback: Webgl2Readback = "async"

export function setWebgl2Readback(mode: Webgl2Readback): void { readback = mode }

// A plain task, not scheduler.yield(): Chrome lets a fence change state only
// from a task of its own, which the prioritised continuations of
// scheduler.yield() starve (the wait then never ends). A MessageChannel task
// has no minimum delay, where a nested setTimeout waits 4 ms.
let channel: MessageChannel | undefined
const waiting: (() => void)[] = []
function nextTask(): Promise<void> {
  if (typeof MessageChannel === "undefined") return new Promise((resolve) => setTimeout(resolve, 0))
  if (!channel) {
    channel = new MessageChannel()
    channel.port1.onmessage = () => waiting.shift()?.()
  }
  const port = channel.port2
  return new Promise((resolve) => { waiting.push(resolve); port.postMessage(0) })
}
/** A read that has not come back after this long is given up (the CPU answers). */
const READ_TIMEOUT_MS = 5000

function makeTexture(gl: WebGL2RenderingContext, target: number): WebGLTexture | null {
  const texture = gl.createTexture()
  gl.bindTexture(target, texture)
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

/** Everything that lives in the context: made at start and after a restore. */
function makeResources(s: State): void {
  const gl = s.gl
  // Extensions go with the context: asked for again after a restore.
  gl.getExtension("EXT_color_buffer_float")
  s.programs = new Map()
  // The textures of a lost context are gone with it: nothing to delete.
  s.kept.clear(false)
  s.packBuffers = []
  s.ladder = null
  s.vao = gl.createVertexArray()
  s.fbo = gl.createFramebuffer()
  s.target = makeTexture(gl, gl.TEXTURE_2D)
  s.targetSize = 0
  s.grid = makeTexture(gl, gl.TEXTURE_2D)
  s.aux = makeTexture(gl, gl.TEXTURE_2D)
  s.levels = makeTexture(gl, gl.TEXTURE_2D_ARRAY)
}

function start(): State | null {
  let canvas: OffscreenCanvas | HTMLCanvasElement
  if (typeof OffscreenCanvas !== "undefined") canvas = new OffscreenCanvas(1, 1)
  else if (typeof document !== "undefined") canvas = document.createElement("canvas")
  else return null
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: "high-performance" }) as WebGL2RenderingContext | null
  // A float colour target is an extension of WebGL 2.
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null
  const s: State = {
    canvas, gl, lost: false, programs: new Map(), vao: null, fbo: null, target: null, targetSize: 0, readRed: false,
    grid: null, aux: null, levels: null, kept: new KeptLevels<WebGLTexture>((texture) => gl.deleteTexture(texture)), packBuffers: [], ladder: null,
  }
  canvas.addEventListener("webglcontextlost", (event) => {
    // Without preventDefault the browser never restores the context.
    event.preventDefault()
    s.lost = true
    s.kept.clear(false)
  })
  canvas.addEventListener("webglcontextrestored", () => {
    makeResources(s)
    s.lost = false
  })
  makeResources(s)
  return s
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`dem-core webgl2: shader: ${log}`)
  }
  return shader
}

function programOf(s: State, kind: GpuKernel): Program {
  let entry = s.programs.get(kind)
  if (entry) return entry
  const gl = s.gl
  const program = gl.createProgram()!
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_GLSL))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_GLSL[kind]))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`dem-core webgl2: link: ${gl.getProgramInfoLog(program)}`)
  gl.useProgram(program)
  gl.uniform1i(gl.getUniformLocation(program, "u_grid"), 0)
  gl.uniform1i(gl.getUniformLocation(program, "u_aux"), 1)
  gl.uniform1i(gl.getUniformLocation(program, "u_levels"), 2)
  entry = { program, params: gl.getUniformLocation(program, "u_p") }
  s.programs.set(kind, entry)
  return entry
}

/** The n × n float target, bound for drawing. False when the browser will
 *  not draw to it. */
function bindTarget(s: State, n: number): boolean {
  const gl = s.gl
  gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo)
  if (s.targetSize !== n) {
    gl.bindTexture(gl.TEXTURE_2D, s.target)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, n, n, 0, gl.RED, gl.FLOAT, null)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.target, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false
    s.targetSize = n
    // RED / FLOAT is not a read every implementation offers; RGBA / FLOAT is.
    s.readRed = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RED && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.FLOAT
  }
  return true
}

function draw(s: State, job: GpuJob): boolean {
  const gl = s.gl
  const { program, params } = programOf(s, job.kind)
  if (!bindTarget(s, job.n)) return false
  gl.viewport(0, 0, job.n, job.n)
  gl.disable(gl.BLEND)
  gl.disable(gl.DEPTH_TEST)
  gl.disable(gl.SCISSOR_TEST)
  gl.useProgram(program)
  gl.bindVertexArray(s.vao)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)

  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, s.grid)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, job.gridW, job.gridH, 0, gl.RED, gl.FLOAT, job.grid)
  gl.activeTexture(gl.TEXTURE1)
  gl.bindTexture(gl.TEXTURE_2D, s.aux)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, job.auxW, job.auxH, 0, gl.RGBA, gl.FLOAT, job.aux)
  gl.activeTexture(gl.TEXTURE2)
  s.kept.trim()
  const key = levelsKey(job)
  const kept = key ? s.kept.get(key) : undefined
  if (kept) {
    // Another tile under the same ancestors has sent them.
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, kept)
    levelStats.kept++
  } else {
    // Kept grids go to a texture of their own, kept for the next tile.
    const own = key ? makeTexture(gl, gl.TEXTURE_2D_ARRAY) : null
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, own ?? s.levels)
    // A sampler must have a texture even when the shader reads none of it.
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32F, job.levelW, job.levelH, Math.max(1, job.levels.length), 0, gl.RED, gl.FLOAT, null)
    job.levels.forEach((level, i) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, job.levelW, job.levelH, 1, gl.RED, gl.FLOAT, level))
    if (own && key) s.kept.add(key, own, levelBytes(job))
    if (job.levels.length) levelStats.sent++
  }

  const p = job.params.length === PARAM_COUNT ? job.params : Float32Array.from({ length: PARAM_COUNT }, (_, i) => job.params[i] ?? 0)
  gl.uniform1fv(params, p)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  return true
}

function unpack(n: number, floats: Float32Array, red: boolean): Float32Array {
  if (red) return floats
  const out = new Float32Array(n * n)
  for (let i = 0; i < out.length; i++) out[i] = floats[i * 4]
  return out
}

async function readAsync(s: State, n: number): Promise<Float32Array | null> {
  const gl = s.gl, red = s.readRed
  const floats = new Float32Array(n * n * (red ? 1 : 4))
  // The buffer belongs to this job until it is read: another job may draw
  // to the target meanwhile (the read is already in the GPU's queue).
  const buffer = s.packBuffers.pop() ?? gl.createBuffer()
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
  gl.bufferData(gl.PIXEL_PACK_BUFFER, floats.byteLength, gl.STREAM_READ)
  gl.readPixels(0, 0, n, n, red ? gl.RED : gl.RGBA, gl.FLOAT, 0)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  gl.flush()
  if (!sync) return null
  const started = performance.now()
  for (let polls = 0; ; polls++) {
    // The fence is only ever seen signalled from a later task. After a
    // while, a timer: the page gets its turn between two looks.
    if (polls < 200) await nextTask()
    else await new Promise((resolve) => setTimeout(resolve, 1))
    if (s.lost) return null
    const status = gl.clientWaitSync(sync, 0, 0)
    if (status === gl.WAIT_FAILED || performance.now() - started > READ_TIMEOUT_MS) { gl.deleteSync(sync); return null }
    if (status !== gl.TIMEOUT_EXPIRED) break
  }
  gl.deleteSync(sync)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
  gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, floats)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  if (buffer) s.packBuffers.push(buffer)
  return unpack(n, floats, red)
}

function readSync(s: State, n: number): Float32Array {
  const gl = s.gl, red = s.readRed
  const floats = new Float32Array(n * n * (red ? 1 : 4))
  gl.readPixels(0, 0, n, n, red ? gl.RED : gl.RGBA, gl.FLOAT, floats)
  return unpack(n, floats, red)
}

function ladderOf(s: State): Ladder {
  if (s.ladder) return s.ladder
  const gl = s.gl
  const program = gl.createProgram()!
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_GLSL))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, LADDER_GLSL))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`dem-core webgl2: link: ${gl.getProgramInfoLog(program)}`)
  gl.useProgram(program)
  gl.uniform1i(gl.getUniformLocation(program, "u_src"), 0)
  s.ladder = {
    program, weights: gl.getUniformLocation(program, "u_w"), rad: gl.getUniformLocation(program, "u_rad"),
    dir: gl.getUniformLocation(program, "u_dir"), max: gl.getUniformLocation(program, "u_max"),
    base: makeTexture(gl, gl.TEXTURE_2D), tmp: makeTexture(gl, gl.TEXTURE_2D), out: makeTexture(gl, gl.TEXTURE_2D),
    fboTmp: gl.createFramebuffer(), fboOut: gl.createFramebuffer(), w: 0, h: 0, readRed: false,
  }
  return s.ladder
}

/** Runs a blur ladder (./ladder.ts): one grid a level, or null when WebGL 2
 *  cannot (as runWebgl2). Each level is read as soon as it is drawn, with a
 *  blocking read: this is made for a worker, whose thread may wait for the
 *  GPU. On the page's thread it would hold the page for the whole ladder. */
export function runWebgl2Ladder(job: LadderJob): Float32Array[] | null {
  if (!webgl2Supported()) return null
  const s = state!, gl = s.gl
  if (s.lost || gl.isContextLost()) return null
  const L = ladderOf(s), { w, h } = job
  gl.useProgram(L.program)
  gl.bindVertexArray(s.vao)
  gl.viewport(0, 0, w, h)
  gl.disable(gl.BLEND)
  gl.disable(gl.DEPTH_TEST)
  gl.disable(gl.SCISSOR_TEST)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  gl.activeTexture(gl.TEXTURE0)
  if (L.w !== w || L.h !== h) {
    for (const [texture, fbo] of [[L.tmp, L.fboTmp], [L.out, L.fboOut]] as const) {
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { L.w = 0; return null }
    }
    L.readRed = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RED && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.FLOAT
    L.w = w
    L.h = h
  }
  gl.bindTexture(gl.TEXTURE_2D, L.base)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, job.base)
  gl.uniform2i(L.max, w - 1, h - 1)
  const levels: Float32Array[] = []
  for (const sigma of job.sigmas) {
    gl.uniform1fv(L.weights, ladderWeights(sigma))
    gl.uniform1i(L.rad, ladderRadius(sigma))
    // Along the rows, into the grid in between.
    gl.bindFramebuffer(gl.FRAMEBUFFER, L.fboTmp)
    gl.bindTexture(gl.TEXTURE_2D, L.base)
    gl.uniform2i(L.dir, 1, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    // Along the columns of it.
    gl.bindFramebuffer(gl.FRAMEBUFFER, L.fboOut)
    gl.bindTexture(gl.TEXTURE_2D, L.tmp)
    gl.uniform2i(L.dir, 0, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const floats = new Float32Array(w * h * (L.readRed ? 1 : 4))
    gl.readPixels(0, 0, w, h, L.readRed ? gl.RED : gl.RGBA, gl.FLOAT, floats)
    if (L.readRed) levels.push(floats)
    else {
      const level = new Float32Array(w * h)
      for (let i = 0; i < level.length; i++) level[i] = floats[i * 4]
      levels.push(level)
    }
  }
  // A context lost meanwhile reads zeros: not an answer.
  if (s.lost || gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null
  return levels
}

/** Whether this browser has WebGL 2 with a float target (makes the context). */
export function webgl2Supported(): boolean {
  if (state === undefined) {
    try { state = start() } catch { state = null }
  }
  return state !== null
}

/** The levels kept as textures now. */
export function webgl2LevelCache(): { entries: number; bytes: number } {
  return state ? { entries: state.kept.size, bytes: state.kept.bytes } : { entries: 0, bytes: 0 }
}

/** The page's context, for a test that loses it (WEBGL_lose_context). */
export function webgl2Context(): WebGL2RenderingContext | null {
  return webgl2Supported() ? state!.gl : null
}

/** Runs a job: n × n values, or null when WebGL 2 cannot (unsupported, the
 *  context lost, a shader the driver refuses). */
export async function runWebgl2(job: GpuJob): Promise<Float32Array | null> {
  if (!webgl2Supported()) return null
  const s = state!
  if (s.lost || s.gl.isContextLost()) return null
  if (!draw(s, job)) return null
  const values = readback === "sync" ? readSync(s, job.n) : await readAsync(s, job.n)
  // A context lost during the job reads zeros: not an answer.
  if (!values || s.lost || s.gl.isContextLost()) return null
  return values
}
