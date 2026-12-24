// The golden outputs of every elevation mode protocol (lib/dem-golden.test.ts):
// a synthetic DEM, the same for every run, goes through the protocols as the
// map calls them, and the bytes each one returns are hashed. The hashes are
// kept in lib/fixtures/dem-golden.json; a refactor of the protocols, of the
// kernels or of the shared core must leave every one of them unchanged.
//
// What runs here is the CPU path: Node has no WebGL (normals, Phong and
// matcap fall back to their JS loops) and no Worker global (the pool's
// kernels run on the calling thread, the same functions the worker runs).
//
// Two ways in, both recorded:
// - "fetch": the browser's path. `fetch` is stubbed and answers raw RGBA
//   tiles; the decode, the 400-tile cache, the shared fetches, the hole
//   mask (alpha below 255) and the hosted-terrain mark (odd blue) all run.
// - "loader": the tile service's path, `setDecodedTileLoader`, with floats
//   that never went through Terrarium bytes.
import { createHash } from "node:crypto"
import {
  setDecodedTileLoader, sharedTileCache, fetchDecodedTile, fetchPaddedElevationGrid, clipToHostedData,
  type DecodedTile, type UpstreamEncoding,
} from "./normal-derived-protocol"
import { buildSlopeProtocolUrl, slopeProtocol } from "./slope-protocol"
import { buildAspectProtocolUrl, aspectProtocol } from "./aspect-protocol"
import { buildCurvatureProtocolUrl, curvatureProtocol, type CurvatureMode } from "./curvature-protocol"
import { buildTpiProtocolUrl, tpiProtocol } from "./tpi-protocol"
import { buildTriProtocolUrl, triProtocol } from "./tri-protocol"
import { buildRoughnessProtocolUrl, roughnessProtocol } from "./roughness-protocol"
import { buildBlobnessProtocolUrl, blobnessProtocol, type BlobnessMode } from "./blobness-protocol"
import { buildSvfProtocolUrl, svfProtocol } from "./svf-protocol"
import { buildOpennessProtocolUrl, opennessProtocol } from "./openness-protocol"
import { buildLocalDominanceProtocolUrl, localDominanceProtocol } from "./local-dominance-protocol"
import { buildLrmProtocolUrl, lrmProtocol } from "./lrm-protocol"
import { normalsProtocol } from "./normals-protocol"
import { buildPhongProtocolUrl, phongProtocol } from "./phong-protocol"
import { buildMatcapProtocolUrl, matcapProtocol } from "./matcap-protocol"
import { buildShadowProtocolUrl, shadowProtocol } from "./shadow-protocol"
import { buildRiverRemProtocolUrl, riverRemProtocol, registerRiverRemTrend } from "./river-rem-protocol"
import { buildDemDiffUrl, demDiffProtocol } from "./demdiff-protocol"
import { buildIsobandProtocolUrl, isobandProtocol } from "./isoband-protocol"
import { MERCATOR_HALF, createTrendGrid, type TrendGrid, type LngLat } from "./river-rem"
import { sampleRiverLines, riverTrendPoints, trendPointsExtent, fillRiverTrend } from "./river-rem-pipeline"
import { buildTellsProtocolUrl, tellsProtocol } from "./tells-protocol"
import { buildLumaProtocolUrl, lumaProtocol } from "./luma-protocol"
import { buildEpsg3395Url, buildEpsg4326Url, epsg3395Protocol, epsg4326Protocol } from "./epsg3395-protocol"

// ---------------------------------------------------------------------------
// The few browser objects the protocols touch, for Node. Pixels are copied,
// never scaled or blended: what a protocol writes is what the hash reads.
// ---------------------------------------------------------------------------

class GoldenImageData {
  data: Uint8ClampedArray; width: number; height: number
  constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
    if (typeof data === "number") { this.width = data; this.height = width; this.data = new Uint8ClampedArray(data * width * 4) }
    else { this.data = data; this.width = width; this.height = height ?? data.length / 4 / width }
  }
}
class GoldenImageBitmap {
  constructor(public width: number, public height: number, public data: Uint8ClampedArray) {}
  close() {}
}
class GoldenContext2D {
  constructor(private canvas: GoldenCanvas) {}
  drawImage(img: { width: number; height: number; data: Uint8ClampedArray }, dx = 0, dy = 0) {
    const c = this.canvas
    for (let j = 0; j < img.height; j++) {
      const y = j + dy
      if (y < 0 || y >= c.height) continue
      const x0 = Math.max(0, dx), x1 = Math.min(c.width, dx + img.width)
      if (x1 <= x0) continue
      c.pixels.set(img.data.subarray((j * img.width + (x0 - dx)) * 4, (j * img.width + (x1 - dx)) * 4), (y * c.width + x0) * 4)
    }
  }
  getImageData(x: number, y: number, w: number, h: number) {
    const out = new GoldenImageData(w, h)
    for (let j = 0; j < h; j++) out.data.set(this.canvas.pixels.subarray(((y + j) * this.canvas.width + x) * 4, ((y + j) * this.canvas.width + x + w) * 4), j * w * 4)
    return out
  }
  putImageData(img: GoldenImageData, x = 0, y = 0) { this.drawImage(img, x, y) }
}
class GoldenCanvas {
  pixels: Uint8ClampedArray
  private ctx?: GoldenContext2D
  constructor(public width: number, public height: number) { this.pixels = new Uint8ClampedArray(width * height * 4) }
  // No WebGL: the GPU paths of normals, Phong and matcap answer null.
  getContext(kind: string) { return kind === "2d" ? (this.ctx ??= new GoldenContext2D(this)) : null }
}

/** A tile on the wire: "RAW1", width and height (uint32, little endian), RGBA. */
function rawImage(width: number, height: number, rgba: Uint8ClampedArray): Blob {
  const head = new Uint8Array(12)
  head.set([82, 65, 87, 49])
  new DataView(head.buffer).setUint32(4, width, true)
  new DataView(head.buffer).setUint32(8, height, true)
  return new Blob([head, rgba as unknown as BlobPart])
}

async function goldenCreateImageBitmap(src: unknown): Promise<GoldenImageBitmap> {
  if (src instanceof GoldenImageData || src instanceof GoldenImageBitmap) return new GoldenImageBitmap(src.width, src.height, new Uint8ClampedArray(src.data))
  if (src instanceof Blob) {
    const bytes = new Uint8Array(await src.arrayBuffer())
    const view = new DataView(bytes.buffer)
    if (bytes[0] !== 82 || bytes[1] !== 65 || bytes[2] !== 87 || bytes[3] !== 49) throw new Error("golden: not a RAW1 image")
    const width = view.getUint32(4, true), height = view.getUint32(8, true)
    return new GoldenImageBitmap(width, height, new Uint8ClampedArray(bytes.buffer.slice(12, 12 + width * height * 4)))
  }
  throw new Error("golden: createImageBitmap of an unknown source")
}

// ---------------------------------------------------------------------------
// The synthetic terrain. A function of the world position (u, v in 0..1,
// Web Mercator, v down), so every zoom shows the same ground and an ancestor
// tile is a coarser sample of it: long waves, short waves, a mound, a pit, a
// cliff, and ripples of a pixel or two.
// ---------------------------------------------------------------------------

const TAU = 2 * Math.PI
/** The block of tiles the cases sit in: zoom 10, around 530/360. */
const U0 = 530.5 / 1024, V0 = 360.5 / 1024, TILE10 = 1 / 1024

export function syntheticElevation(u: number, v: number): number {
  const du = (u - U0) / TILE10, dv = (v - V0) / TILE10
  let e = 2500
  e += 300 * Math.sin(TAU * u * 937) * Math.cos(TAU * v * 811)
  e += 700 * Math.sin(TAU * (u * 4211 + v * 3307))
  e += 60 * Math.sin(TAU * u * 52013) * Math.sin(TAU * v * 47017)
  e += 3 * Math.sin(TAU * (u * 400009 - v * 300007))
  // A mound, 0.3 tile wide, north-west of the block's centre.
  e += 1500 * Math.exp(-((du + 0.2) ** 2 + (dv + 0.25) ** 2) / (2 * 0.15 ** 2))
  // A pit, south-east.
  e -= 1100 * Math.exp(-((du - 0.3) ** 2 + (dv - 0.3) ** 2) / (2 * 0.1 ** 2))
  // A cliff running north-south, 1200 m, east of the centre.
  if (du > 0.62) e += 1200
  // A continental tilt, so far tiles differ from near ones.
  e += 400 * Math.sin(TAU * u * 3) + 250 * Math.cos(TAU * v * 5)
  return e
}

type SourceKind = "terrarium" | "mapbox" | "holes" | "hosted" | "big" | "flat"
const HOST = "https://golden.test"
const template = (kind: SourceKind) => kind === "hosted"
  ? `${HOST}/hosted-terrain/golden.pmtiles/{z}/{x}/{y}.png`
  : `${HOST}/${kind}/{z}/{x}/{y}.png`

/** Whether the "holes" source has no tile there (the end of an archive). */
const missingTile = (z: number, x: number) => z === 10 && x < 529
/** Whether a pixel of the "holes" source is a hole (a rectangle and a disc). */
function isHole(u: number, v: number): boolean {
  const du = (u - U0) / TILE10, dv = (v - V0) / TILE10
  if (du > 0.7 && du < 1.1 && dv > 0.55 && dv < 0.95) return true
  return (du + 0.6) ** 2 + (dv - 0.1) ** 2 < 0.04
}
/** Whether a pixel of the "hosted" source lies outside its survey. */
const isOutside = (u: number, v: number) => ((u - U0) / TILE10) ** 2 + ((v - V0) / TILE10) ** 2 > 0.75 ** 2

function tilePixels(kind: SourceKind, z: number, x: number, y: number, n: number): Uint8ClampedArray | null {
  const world = 2 ** z
  if (x < 0 || y < 0 || x >= world || y >= world) return null
  if (kind === "holes" && missingTile(z, x)) return null
  const size = kind === "big" ? 2 * n : n
  const out = new Uint8ClampedArray(size * size * 4)
  for (let j = 0; j < size; j++) {
    const v = (y + (j + 0.5) / size) / world
    for (let i = 0; i < size; i++) {
      const u = (x + (i + 0.5) / size) / world
      // "flat": a staircase of whole metres, what River REM smooths.
      const e = kind === "flat" ? Math.round(syntheticElevation(u, v) / 20) : syntheticElevation(u, v)
      const p = (j * size + i) * 4
      if (kind === "mapbox") {
        const w = Math.round((e + 10000) * 10)
        out[p] = (w >> 16) & 255; out[p + 1] = (w >> 8) & 255; out[p + 2] = w & 255
      } else {
        const w = e + 32768, whole = Math.floor(w)
        out[p] = whole >> 8; out[p + 1] = whole & 255; out[p + 2] = Math.floor((w - whole) * 256)
      }
      out[p + 3] = 255
      // A hole as titiler writes it: transparent black.
      if (kind === "holes" && isHole(u, v)) out[p] = out[p + 1] = out[p + 2] = out[p + 3] = 0
      if (kind === "hosted") out[p + 2] = isOutside(u, v) ? out[p + 2] | 1 : out[p + 2] & 254
    }
  }
  return out
}

/** The matcap picture: a 48 px sphere-like gradient with a ring. */
function matcapPixels(): Blob {
  const s = 48, out = new Uint8ClampedArray(s * s * 4)
  for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
    const dx = (i + 0.5) / s * 2 - 1, dy = (j + 0.5) / s * 2 - 1, r = Math.hypot(dx, dy), p = (j * s + i) * 4
    out[p] = Math.round(255 * Math.max(0, 1 - r)); out[p + 1] = Math.round(127 + 127 * dx); out[p + 2] = Math.round(127 - 127 * dy)
    if (r > 0.6 && r < 0.7) out[p] = 255
    out[p + 3] = 255
  }
  return rawImage(s, s, out)
}
const MATCAP_URL = `${HOST}/matcap.png`

const TILE_RE = /^https:\/\/golden\.test\/(?:(hosted)-terrain\/golden\.pmtiles|(terrarium|mapbox|holes|big|flat))\/(\d+)\/(-?\d+)\/(-?\d+)\.png$/
/** The tile size the stubbed source serves, set per case. */
let servedSize = 64

async function goldenFetch(input: unknown): Promise<Response> {
  const url = String(input)
  if (url === MATCAP_URL) return new Response(matcapPixels())
  const m = url.match(TILE_RE)
  if (!m) return new Response(null, { status: 404 })
  const kind = (m[1] ?? m[2]) as SourceKind
  const pixels = tilePixels(kind, Number(m[3]), Number(m[4]), Number(m[5]), servedSize)
  if (!pixels) return new Response(null, { status: 404 })
  const size = kind === "big" ? 2 * servedSize : servedSize
  return new Response(rawImage(size, size, pixels))
}

/** The tile service's way in: floats, with a mask where the source has holes. */
async function goldenLoader(url: string, _encoding: UpstreamEncoding): Promise<DecodedTile | null> {
  const m = url.match(TILE_RE)
  if (!m) return null
  const kind = (m[1] ?? m[2]) as SourceKind
  const z = Number(m[3]), x = Number(m[4]), y = Number(m[5]), n = servedSize, world = 2 ** z
  if (x < 0 || y < 0 || x >= world || y >= world) return null
  if (kind === "holes" && missingTile(z, x)) return null
  const data = new Float32Array(n * n)
  let valid: Uint8Array | undefined
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = (x + (i + 0.5) / n) / world, v = (y + (j + 0.5) / n) / world
    data[j * n + i] = syntheticElevation(u, v)
    if (kind === "holes" && isHole(u, v)) { valid ??= new Uint8Array(n * n).fill(1); valid[j * n + i] = 0; data[j * n + i] = 0 }
  }
  return valid ? { data, width: n, height: n, valid } : { data, width: n, height: n }
}

export function installGoldenShim(): void {
  Object.assign(globalThis, {
    ImageData: GoldenImageData, ImageBitmap: GoldenImageBitmap, OffscreenCanvas: GoldenCanvas,
    createImageBitmap: goldenCreateImageBitmap, fetch: goldenFetch,
  })
}

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

type Handler = (params: { url: string }, controller: AbortController) => Promise<{ data: unknown }>
type Mode = { name: string; handler: Handler; url: (tpl: string, enc: UpstreamEncoding, n: number) => string }

const CURVATURES: CurvatureMode[] = ["combined", "profile", "plan", "det-hessian", "casorati", "shape-index"]
const BLOBNESS: BlobnessMode[] = ["blobness", "eigen-ratio", "orientation"]

/** A trend surface over the block (Web Mercator metres), for River REM. */
function goldenTrend(): TrendGrid {
  const w = 24, h = 20
  const mx = (u: number) => (u * 2 - 1) * MERCATOR_HALF, my = (v: number) => (1 - v * 2) * MERCATOR_HALF
  const x0 = mx(U0 - 1.4 * TILE10), x1 = mx(U0 + 1.4 * TILE10), y1 = my(V0 - 1.4 * TILE10), y0 = my(V0 + 1.4 * TILE10)
  const data = new Float32Array(w * h)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = 2300 + 6 * i - 4 * j + 30 * Math.sin(i * 0.7) * Math.cos(j * 0.5)
  return { data, w, h, x0, y0, x1, y1 }
}

function modes(): Mode[] {
  const list: Mode[] = [
    { name: "slope", handler: slopeProtocol, url: (t, e, n) => buildSlopeProtocolUrl(t, e, n) },
    { name: "aspect", handler: aspectProtocol, url: (t, e, n) => buildAspectProtocolUrl(t, e, n) },
    ...CURVATURES.map((mode): Mode => ({ name: `curvature-${mode}`, handler: curvatureProtocol, url: (t, e, n) => buildCurvatureProtocolUrl(t, e, n, mode) })),
    { name: "tpi", handler: tpiProtocol, url: (t, e, n) => buildTpiProtocolUrl(t, e, n) },
    { name: "tri", handler: triProtocol, url: (t, e, n) => buildTriProtocolUrl(t, e, n) },
    { name: "roughness", handler: roughnessProtocol, url: (t, e, n) => buildRoughnessProtocolUrl(t, e, n) },
    ...BLOBNESS.map((mode): Mode => ({ name: `blobness-${mode}`, handler: blobnessProtocol, url: (t, e, n) => buildBlobnessProtocolUrl(t, e, n, mode) })),
    ...([[8, "precise"], [32, "precise"], [4, "fast"], [32, "fast"], [64, "fast"]] as const).map(([r, p]): Mode => ({ name: `svf-${p}-r${r}`, handler: svfProtocol, url: (t, e, n) => buildSvfProtocolUrl(t, e, n, r, p) })),
    ...([[16, "positive", "precise"], [16, "negative", "precise"], [32, "positive", "fast"], [32, "negative", "fast"]] as const).map(([r, m, p]): Mode => ({ name: `openness-${m}-${p}-r${r}`, handler: opennessProtocol, url: (t, e, n) => buildOpennessProtocolUrl(t, e, n, r, m, p) })),
    ...([[8, 32], [2, 64], [16, 16]] as const).map(([a, b]): Mode => ({ name: `local-dominance-${a}-${b}`, handler: localDominanceProtocol, url: (t, e, n) => buildLocalDominanceProtocolUrl(t, e, n, a, b) })),
    ...[4, 16, 64].map((r): Mode => ({ name: `lrm-r${r}`, handler: lrmProtocol, url: (t, e, n) => buildLrmProtocolUrl(t, e, n, r) })),
    // The metric model (Gaussians, radii in metres). The synthetic tiles are
    // coarse (a 64 px tile of zoom 10 has pixels of about 400 m), so the radii
    // are kilometres: sigmas of 1, 2.5 and 7.5 pixels there (the exact kernel
    // and the box passes), and one radius wider than the cap allows.
    { name: "lrm-metric-800-2000-6000", handler: lrmProtocol, url: (t, e, n) => buildLrmProtocolUrl(t, e, n, 16, { scalesM: [800, 2000, 6000], weights: [0.45, 0.35, 0.2] }) },
    { name: "lrm-metric-capped-200000", handler: lrmProtocol, url: (t, e, n) => buildLrmProtocolUrl(t, e, n, 16, { scalesM: [200000], weights: [1] }) },
    { name: "normals", handler: normalsProtocol, url: (t, e, n) => `normals://${e}/${n}/${encodeURIComponent(t)}/{z}/{x}/{y}` },
    { name: "phong", handler: phongProtocol, url: (t, e, n) => buildPhongProtocolUrl(0.8, 0.4, 315, 45, 1, t, e, n) },
    { name: "phong-fresnel", handler: phongProtocol, url: (t, e, n) => buildPhongProtocolUrl(1, 0.9, 120, 20, 2.5, t, e, n, { strength: 0.6, power: 3, dark: true }) },
    { name: "matcap", handler: matcapProtocol, url: (t, e, n) => buildMatcapProtocolUrl(MATCAP_URL, 0, 1, t, e, n) },
    { name: "matcap-rotated", handler: matcapProtocol, url: (t, e, n) => buildMatcapProtocolUrl(MATCAP_URL, 30, 2, t, e, n) },
    { name: "shadow-315-30-r64", handler: shadowProtocol, url: (t, e, n) => buildShadowProtocolUrl(315, 30, 64, t, e, n) },
    { name: "shadow-120-10-r128", handler: shadowProtocol, url: (t, e, n) => buildShadowProtocolUrl(120, 10, 128, t, e, n) },
    { name: "shadow-200-60-r20", handler: shadowProtocol, url: (t, e, n) => buildShadowProtocolUrl(200, 60, 20, t, e, n) },
    { name: "riverrem-absolute", handler: riverRemProtocol, url: (t, e, n) => buildRiverRemProtocolUrl(t, e, n, 0, true) },
    { name: "riverrem-trend", handler: riverRemProtocol, url: (t, e, n) => buildRiverRemProtocolUrl(t, e, n, trendRevision) },
    { name: "isoband-2500", handler: isobandProtocol, url: (t, e, n) => buildIsobandProtocolUrl(t, e, n, 2500) },
    { name: "isoband-3100-smooth", handler: isobandProtocol, url: (t, e, n) => buildIsobandProtocolUrl(t, e, n, 3100, { smooth: 3, minLength: 4 }) },
  ]
  return list
}
let trendRevision = 0

/** The modes run on the sources other than the plain Terrarium one. */
const REDUCED = new Set(["slope", "aspect", "curvature-profile", "tpi", "blobness-blobness", "svf-precise-r8", "svf-fast-r32", "openness-negative-fast-r32", "local-dominance-8-32", "lrm-r16", "lrm-metric-800-2000-6000", "normals", "phong", "shadow-315-30-r64", "riverrem-absolute", "riverrem-trend", "isoband-2500"])

type Tile = [z: number, x: number, y: number]
const BLOCK: Tile[] = [[10, 530, 360], [10, 531, 361]]
const ELSEWHERE: Tile[] = [[12, 2121, 1441], [5, 16, 20], [3, 0, 0], [1, 1, 1], [0, 0, 0], [14, 8480, 5762]]

export interface GoldenRecord {
  /** sha256 of the bytes returned (RGBA pixels, or the vector tile's bytes). */
  sha256: string
  /** Width of the image, or the byte length of a vector tile. */
  size: number
  /** A few values: RGBA at five fixed pixels, or the first bytes. */
  samples: number[]
}

const sha = (bytes: Uint8Array | Uint8ClampedArray) => createHash("sha256").update(bytes).digest("hex")
const bytesOf = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

function record(data: unknown): GoldenRecord {
  if (data instanceof GoldenImageBitmap) {
    const { width: w, height: h, data: px } = data
    const at = (fx: number, fy: number) => { const p = (Math.min(h - 1, Math.floor(fy * h)) * w + Math.min(w - 1, Math.floor(fx * w))) * 4; return [px[p], px[p + 1], px[p + 2], px[p + 3]] }
    return { sha256: sha(px), size: w, samples: [...at(0, 0), ...at(0.5, 0.5), ...at(0.99, 0.2), ...at(0.3, 0.8), ...at(0.99, 0.99)] }
  }
  if (data instanceof Uint8Array) return { sha256: sha(data), size: data.length, samples: Array.from(data.subarray(0, 20)) }
  throw new Error("golden: a protocol returned neither a bitmap nor bytes")
}

async function runMode(mode: Mode, kind: SourceKind, enc: UpstreamEncoding, n: number, [z, x, y]: Tile): Promise<GoldenRecord | { error: string }> {
  servedSize = n
  const url = mode.url(template(kind), enc, n).replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  try {
    return record((await mode.handler({ url }, new AbortController())).data)
  } catch (error) {
    // A mode that refuses a tile (no centre tile) is an output too.
    return { error: String((error as Error)?.message ?? error) }
  }
}

/** Every case, in a fixed order. `via` names the way in. */
export async function runGolden(): Promise<Record<string, GoldenRecord | { error: string }>> {
  installGoldenShim()
  const out: Record<string, GoldenRecord | { error: string }> = {}
  const all = modes()
  trendRevision = registerRiverRemTrend(goldenTrend())
  const reduced = all.filter((m) => REDUCED.has(m.name))
  const key = (via: string, kind: string, n: number, t: Tile, name: string) => `${via}/${kind}/${n}/${t.join("-")}/${name}`

  for (const via of ["fetch", "loader"] as const) {
    // Each way in starts from an empty cache and its own tile size.
    sharedTileCache.clear()
    setDecodedTileLoader(via === "loader" ? (url, encoding) => goldenLoader(url, encoding) : null)
    const fetchOnly = via === "fetch"

    // Every mode on the plain Terrarium source, in the block (neighbours all
    // there) and elsewhere (other zooms and latitudes, the world's edge).
    for (const tile of fetchOnly ? [...BLOCK, ...ELSEWHERE] : BLOCK) {
      for (const mode of fetchOnly ? all : reduced) out[key(via, "terrarium", 64, tile, mode.name)] = await runMode(mode, "terrarium", "terrarium", 64, tile)
    }
    // Holes and a missing column of tiles (10/529 is the archive's edge).
    for (const tile of [[10, 529, 360], [10, 531, 361], [10, 530, 360], [10, 528, 360]] as Tile[]) {
      for (const mode of reduced) out[key(via, "holes", 64, tile, mode.name)] = await runMode(mode, "holes", "terrarium", 64, tile)
    }
    if (!fetchOnly) continue
    // The Mapbox encoding.
    for (const mode of reduced) out[key(via, "mapbox", 64, BLOCK[0], mode.name)] = await runMode(mode, "mapbox", "mapbox", 64, BLOCK[0])
    // The hosted-terrain mark (odd blue = outside the data), and the clip of
    // a computed tile to it.
    for (const tile of BLOCK) {
      for (const mode of reduced) out[key(via, "hosted", 64, tile, mode.name)] = await runMode(mode, "hosted", "terrarium", 64, tile)
    }
    for (const tile of BLOCK) {
      servedSize = 64
      const [z, x, y] = tile
      const url = buildSlopeProtocolUrl(template("hosted"), "terrarium", 64).replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
      const controller = new AbortController()
      const clipped = await clipToHostedData(url, await slopeProtocol({ url }, controller) as { data: ImageBitmap }, controller.signal)
      out[key(via, "hosted", 64, tile, "slope-clipped")] = record(clipped.data)
    }
    // A rounded DEM (whole metres), what River REM smooths before it subtracts.
    for (const mode of all.filter((m) => m.name.startsWith("riverrem") || m.name === "slope")) out[key(via, "flat", 64, BLOCK[0], mode.name)] = await runMode(mode, "flat", "terrarium", 64, BLOCK[0])
    // DEM difference: two encodings, an offset and a dead band, an operand with holes.
    for (const [name, a, b, offset, band] of [["plain", "terrarium", "mapbox", 0, 0], ["offset-band", "mapbox", "terrarium", 0.3, 0.2], ["holes", "terrarium", "holes", 0, 0], ["flat", "terrarium", "flat", -2300, 0]] as const) {
      for (const tile of [BLOCK[0], [10, 529, 360] as Tile]) {
        servedSize = 64
        const [z, x, y] = tile
        const enc = (k: SourceKind): UpstreamEncoding => (k === "mapbox" ? "mapbox" : "terrarium")
        const url = buildDemDiffUrl({ template: template(a), encoding: enc(a) }, { template: template(b), encoding: enc(b) }, 64, offset, band)
          .replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
        try { out[key(via, "demdiff", 64, tile, name)] = record((await demDiffProtocol({ url }, new AbortController())).data) }
        catch (error) { out[key(via, "demdiff", 64, tile, name)] = { error: String((error as Error).message) } }
      }
    }
    // A source declared 128 px that serves 256 px tiles, at the app's usual 256.
    sharedTileCache.clear()
    for (const mode of reduced) out[key(via, "big", 128, BLOCK[0], mode.name)] = await runMode(mode, "big", "terrarium", 128, BLOCK[0])
    sharedTileCache.clear()
    for (const mode of all) out[key(via, "terrarium", 256, BLOCK[0], mode.name)] = await runMode(mode, "terrarium", "terrarium", 256, BLOCK[0])

    // The shared core itself: a decoded tile, and padded grids (the tile and
    // its border) at several halos, with their masks.
    sharedTileCache.clear()
    servedSize = 64
    const signal = new AbortController().signal
    for (const kind of ["terrarium", "mapbox", "holes", "hosted"] as SourceKind[]) {
      const enc: UpstreamEncoding = kind === "mapbox" ? "mapbox" : "terrarium"
      const tile = await fetchDecodedTile(sharedTileCache, template(kind).replace("{z}", "10").replace("{x}", "531").replace("{y}", "361"), enc, signal)
      out[`core/decoded/${kind}`] = tile ? { sha256: sha(bytesOf(tile.data)), size: tile.width, samples: [tile.data[0], tile.data[2080], tile.data[4095], tile.valid ? tile.valid.reduce((a, b) => a + b, 0) : -1] } : { error: "null" }
      for (const [halo, tz, tx, ty] of [[1, 10, 530, 360], [2, 10, 531, 361], [48, 10, 529, 360], [70, 10, 530, 360], [128, 10, 531, 361], [1, 3, 0, 0], [5, 0, 0, 0], [1, 6, 33, 22]] as const) {
        try {
          const grid = await fetchPaddedElevationGrid(sharedTileCache, template(kind), enc, tz, tx, ty, 64, signal, halo)
          out[`core/padded/${kind}/${tz}-${tx}-${ty}/halo${halo}`] = {
            sha256: sha(bytesOf(grid.padded)) + (grid.paddedValid ? `+${sha(grid.paddedValid)}` : ""), size: grid.stride,
            samples: [grid.padded[0], grid.padded[grid.stride * grid.stride - 1], grid.padded[(grid.stride * grid.stride) >> 1], grid.paddedValid ? grid.paddedValid.reduce((a, b) => a + b, 0) : -1],
          }
        } catch (error) { out[`core/padded/${kind}/${tz}-${tx}-${ty}/halo${halo}`] = { error: String((error as Error).message) } }
      }
    }
  }
  setDecodedTileLoader(null)
  sharedTileCache.clear()
  await runExtras(out)
  sharedTileCache.clear()
  return out
}

/** What was added on 2026-12-23, before these moved to packages/: the mound
 *  detector's vector tiles (both methods), the luminance of a colour tile,
 *  tiles cut on the EPSG:3395 and EPSG:4326 grids, and the River REM's steps
 *  from a line to a trend grid. Run after the rest, from an empty cache, so
 *  the 642 outputs recorded before are not touched. */
async function runExtras(out: Record<string, GoldenRecord | { error: string }>): Promise<void> {
  const fill = (u: string, [z, x, y]: Tile) => u.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))
  const run = async (name: string, handler: Handler, url: string) => {
    try { out[name] = record((await handler({ url }, new AbortController())).data) }
    catch (error) { out[name] = { error: String((error as Error)?.message ?? error) } }
  }
  // The mound detector. z14: about 27 m a pixel at 64 px.
  const TELLS: [string, Parameters<typeof buildTellsProtocolUrl>[3]][] = [
    ["lrm", {}],
    ["lrm-fine-both", { vetoResolution: "fine", polarity: "both", measureScale: true, minReliefMeters: 0.5, radiusPx: 16, tellSizeMeters: 300, blobnessMin: 0.01, planMin: 0.001, detHessianMin: 0.001 }],
    ["lrm-pits", { polarity: "pits", radiusPx: 8, minReliefMeters: 5 }],
    ["dog", { method: "dog", dogMinDiameterM: 100, dogMaxDiameterM: 600, dogThresholdM: 0.5 }],
    ["dog-both", { method: "dog", polarity: "both", dogMinDiameterM: 60, dogMaxDiameterM: 2000, dogThresholdM: 5, dogEdgeRatio: 3 }],
  ]
  for (const [kind, n, tiles] of [["terrarium", 64, [...BLOCK, [14, 8480, 5762], [12, 2121, 1441]]], ["holes", 64, [[10, 529, 360], [10, 530, 360]]], ["terrarium", 256, [BLOCK[0]]]] as [SourceKind, number, Tile[]][]) {
    sharedTileCache.clear()
    servedSize = n
    for (const tile of tiles) for (const [name, opts] of TELLS) {
      await run(`extra/tells/${kind}/${n}/${tile.join("-")}/${name}`, tellsProtocol, fill(buildTellsProtocolUrl(template(kind), "terrarium", n, opts), tile))
    }
  }
  // Luminance of a colour tile (any RGBA picture: here the DEM's own bytes,
  // and a source with transparent pixels).
  sharedTileCache.clear()
  servedSize = 64
  for (const kind of ["terrarium", "holes", "mapbox"] as SourceKind[]) for (const tile of [BLOCK[0], [10, 529, 360] as Tile]) {
    await run(`extra/luma/${kind}/${tile.join("-")}`, lumaProtocol, fill(buildLumaProtocolUrl(template(kind), 64), tile))
  }
  servedSize = 128
  await run("extra/luma/terrarium-128-as-64/10-530-360", lumaProtocol, fill(buildLumaProtocolUrl(template("terrarium"), 64), BLOCK[0]))
  // Tiles cut on another grid (256 px pictures: the DEM's bytes again).
  servedSize = 256
  for (const tile of [BLOCK[0], [10, 530, 300], [5, 16, 9], [3, 0, 0], [1, 1, 1], [0, 0, 0]] as Tile[]) {
    await run(`extra/epsg3395/${tile.join("-")}`, epsg3395Protocol, fill(buildEpsg3395Url(template("terrarium")), tile))
  }
  // The geographic grid has 2 x 1 tiles at level 0: columns the stub serves.
  for (const tile of [[10, 300, 360], [10, 300, 200], [5, 7, 9], [3, 0, 0], [1, 0, 0], [0, 0, 0]] as Tile[]) {
    await run(`extra/epsg4326/${tile.join("-")}`, epsg4326Protocol, fill(buildEpsg4326Url(template("mapbox")), tile))
  }
  await run("extra/epsg3395/holes/10-529-360", epsg3395Protocol, fill(buildEpsg3395Url(template("holes")), [10, 529, 360]))
  // River REM, from a line to a trend grid: the heights read along a line
  // across the block, the levels, and the grid by each method.
  sharedTileCache.clear()
  servedSize = 64
  const lngOf = (u: number) => u * 360 - 180, latOf = (v: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI
  const line: LngLat[] = Array.from({ length: 41 }, (_, i) => [lngOf(U0 + (-0.9 + 0.045 * i) * TILE10), latOf(V0 + (-0.7 + 0.035 * i + 0.08 * Math.sin(i / 4)) * TILE10)])
  const f64 = (a: Float64Array | Float32Array) => ({ sha256: sha(bytesOf(a)), size: a.length, samples: [a[0], a[a.length >> 1], a[a.length - 1]].map((v) => (Number.isFinite(v) ? v : -1)) })
  for (const [kind, maxzoom] of [["terrarium", 12], ["holes", 10], ["flat", 11]] as [SourceKind, number][]) {
    const signal = new AbortController().signal
    const samples = await sampleRiverLines([line], { template: template(kind), encoding: "terrarium", tileSize: 64, minzoom: 0, maxzoom }, 0, signal)
    out[`extra/rem/${kind}/samples`] = { ...f64(samples.elevations), samples: [samples.zoom, samples.spacingM, samples.lengthM, samples.banks, samples.perStation, samples.pixelM, samples.tiles] }
    for (const monotone of ["min", "fit", "none"] as const) {
      const p = riverTrendPoints(samples, { monotone, smooth: monotone === "min", drawn: false })
      if (!p) { out[`extra/rem/${kind}/points-${monotone}`] = { error: "null" }; continue }
      out[`extra/rem/${kind}/points-${monotone}`] = { sha256: sha(bytesOf(p.points.x)) + sha(bytesOf(p.points.y)) + sha(bytesOf(p.points.z)), size: p.points.x.length, samples: [p.levelHigh, p.levelLow, p.corrected] }
      if (monotone !== "min") continue
      for (const [method, blend] of [["edt", 0.5], ["edt", 0], ["idw", 0], ["nearest", 1], ["jfa", 0.5]] as const) {
        const grid = createTrendGrid(trendPointsExtent(p.points), 96)
        const r = await fillRiverTrend(grid, p.points, { method, power: 2, neighborsSetting: 0, blend, lines: [line] })
        out[`extra/rem/${kind}/trend-${method}-${blend}`] = { ...f64(grid.data), samples: [grid.w, grid.h, r?.neighbors ?? -1, grid.data[0], grid.data[grid.data.length >> 1], grid.data[grid.data.length - 1]] }
      }
    }
  }
}
