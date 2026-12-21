// The golden outputs of the elevation FORMAT protocols (lib/formats-golden.test.ts):
// float32dem:// (a WMS, a WCS or an ImageServer that answers a Float32
// GeoTIFF), lerc://, quantized-mesh:// and vrt://, run in Node on the
// fixtures of packages/maplibre-dem-formats/test/fixtures, with `fetch`
// answering from those files. What each returns is hashed, with the
// addresses it asked for; lib/fixtures/formats-golden.json was recorded
// before the formats moved to packages/maplibre-dem-formats and a refactor
// must leave it unchanged.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { installGoldenShim } from "./dem-golden-harness"
import { fetchFloat32Raster, float32demProtocol } from "./float32dem-protocol"
import { lercProtocol } from "./lerc-protocol"
import { quantizedMeshProtocol, setCesiumIonToken, setQuantizedMeshDetailOffset, withQuantizedMeshDetail } from "./quantized-mesh-protocol"
import { vrtProtocol, getVrtInfo, readVrtRegion, buildVrtUrl } from "./vrt-protocol"

const FIXTURES = "packages/maplibre-dem-formats/test/fixtures"
const sha = (bytes: Uint8Array | Uint8ClampedArray) => createHash("sha256").update(bytes).digest("hex")
const bytesOf = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

// ---------------------------------------------------------------------------
// fetch, answered from the fixture files. `https://golden.test/<file>`; a
// few other hosts and folders behave as a server in trouble does.
// ---------------------------------------------------------------------------

let asked: string[] = []
const attempts = new Map<string, number>()

function fileResponse(name: string, init?: RequestInit): Response {
  let bytes: Uint8Array
  try { bytes = new Uint8Array(readFileSync(`${FIXTURES}/${name}`)) } catch { return new Response(null, { status: 404 }) }
  const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get("range") ?? "")
  if (range) {
    const from = Number(range[1]), to = Math.min(bytes.length - 1, range[2] ? Number(range[2]) : bytes.length - 1)
    return new Response(bytes.slice(from, to + 1), { status: 206, headers: { "content-range": `bytes ${from}-${to}/${bytes.length}`, "content-length": String(to - from + 1) } })
  }
  if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(bytes.length) } })
  return new Response(bytes.slice())
}

async function formatsFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const auth = new Headers(init?.headers).get("authorization")
  asked.push(auth ? `${url} [${auth}]` : url)
  const n = (attempts.get(url) ?? 0) + 1
  attempts.set(url, n)
  if (url === "https://api.cesium.com/v1/assets/777/endpoint") {
    return new Response(JSON.stringify({ url: "https://golden.test/qm/", accessToken: `session-${n}` }), { headers: { "content-type": "application/json" } })
  }
  const u = new URL(url)
  // A server that fails once, then answers.
  if (u.host === "flaky.golden.test" && n === 1) return new Response(null, { status: 503 })
  if (u.host === "busy.golden.test" && n === 1) return new Response(null, { status: 429 })
  if (!u.host.endsWith("golden.test")) return new Response(null, { status: 404 })
  const path = u.pathname.slice(1)
  // Quantized mesh: <folder>/<level>/<col>/<row>.terrain
  const mesh = /^(qm|qm-hole|qm-coarse|qm-expired)\/(\d+)\/(\d+)\/(\d+)\.terrain$/.exec(path)
  if (mesh) {
    const [, folder, level, col, row] = mesh
    if (folder === "qm-hole" && level === "12" && col === "4261" && row === "3099") return new Response(null, { status: 404 })
    if (folder === "qm-coarse" && level !== "11") return new Response(null, { status: 404 })
    return fileResponse(`mesh-${level}-${col}-${row}.terrain`, init)
  }
  if (path.startsWith("lerc/tile/")) return path.endsWith("/12/1454/2130") ? fileResponse("tile.lerc", init) : path.endsWith("/12/0/0") ? new Response("{\"error\":{\"code\":404}}") : new Response(null, { status: 404 })
  return fileResponse(path, init)
}

// ---------------------------------------------------------------------------
// The XML reader the VRT index needs, for Node (the tile service has the
// same, tile-server/browser-shim.mjs): elements, attributes, text,
// querySelector and querySelectorAll by tag names.
// ---------------------------------------------------------------------------

class XmlElement {
  nodes: (XmlElement | string)[] = []
  constructor(public tagName: string, public attributes: Record<string, string>) {}
  getAttribute(name: string) { return this.attributes[name] ?? null }
  get textContent(): string { return this.nodes.map((c) => (typeof c === "string" ? c : c.textContent)).join("") }
  descendants(): XmlElement[] { return this.nodes.flatMap((c) => (typeof c === "string" ? [] : [c, ...c.descendants()])) }
  querySelectorAll(selector: string) { const tags = new Set(selector.split(",").map((t) => t.trim())); return this.descendants().filter((e) => tags.has(e.tagName)) }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null }
}
class GoldenDOMParser {
  parseFromString(xml: string) {
    const doc = new XmlElement("#document", {}), stack = [doc]
    const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g
    for (const m of xml.matchAll(re)) {
      const top = stack[stack.length - 1]
      if (m[5] != null) top.nodes.push(m[5])
      else if (m[2] != null) {
        if (m[1]) { if (stack.length > 1) stack.pop(); continue }
        const attrs: Record<string, string> = {}
        for (const a of m[3].matchAll(/([^\s=]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2]
        const el = new XmlElement(m[2], attrs)
        top.nodes.push(el)
        if (!m[4]) stack.push(el)
      }
    }
    return doc
  }
}

export function installFormatsShim(): void {
  installGoldenShim()
  Object.assign(globalThis, { fetch: formatsFetch, DOMParser: GoldenDOMParser })
}

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

export type FormatRecord = Record<string, unknown>

/** A tile handler's answer: the pixels' hash, the size, a few pixels. */
function tileRecord(data: unknown): FormatRecord {
  const d = data as { width: number; height: number; data: Uint8ClampedArray }
  if (!d || !(d.data instanceof Uint8ClampedArray)) throw new Error("formats golden: a protocol returned no pixels")
  const { width: w, height: h, data: px } = d
  const at = (fx: number, fy: number) => { const p = (Math.min(h - 1, Math.floor(fy * h)) * w + Math.min(w - 1, Math.floor(fx * w))) * 4; return [px[p], px[p + 1], px[p + 2], px[p + 3]] }
  let holes = 0
  for (let p = 3; p < px.length; p += 4) if (px[p] !== 255) holes++
  return { sha256: sha(px), width: w, height: h, holes, samples: [...at(0, 0), ...at(0.5, 0.5), ...at(0.99, 0.2), ...at(0.3, 0.6), ...at(0.99, 0.99)] }
}

/** A raster of floats: the array's type and bytes, the mask. */
function rasterRecord(r: { data: ArrayLike<number>; width: number; height: number; hole?: Uint8Array }): FormatRecord {
  const view = r.data as unknown as ArrayBufferView
  let holes = 0
  if (r.hole) for (const h of r.hole) if (h) holes++
  return {
    type: (r.data as object).constructor.name, sha256: sha(bytesOf(view)), width: r.width, height: r.height,
    hole: r.hole ? sha(r.hole) : null, holes,
    samples: [0, 0.31, 0.5, 0.77, 0.999].map((f) => { const v = r.data[Math.floor(f * (r.data.length - 1))]; return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : String(v) }),
  }
}

async function run(out: Record<string, FormatRecord>, name: string, f: () => Promise<FormatRecord>): Promise<void> {
  asked = []
  let result: FormatRecord
  try { result = await f() } catch (error) {
    const e = error as Error & { status?: number }
    result = { error: String(e?.message ?? e), ...(e?.status ? { status: e.status } : {}) }
  }
  out[name] = { ...result, asked }
}

const HALF = Math.PI * 6378137
function tileBbox(z: number, x: number, y: number): [number, number, number, number] {
  const span = (2 * HALF) / 2 ** z
  return [-HALF + x * span, HALF - (y + 1) * span, -HALF + (x + 1) * span, HALF - y * span]
}

export async function runFormatsGolden(): Promise<Record<string, FormatRecord>> {
  installFormatsShim()
  const out: Record<string, FormatRecord> = {}
  const bbox = tileBbox(12, 2130, 1454).join(",")

  // --- float32dem:// -------------------------------------------------------
  const wms = (host: string, file: string, size: number, extra = "") =>
    `float32dem://${host}/${file}?SERVICE=WMS&REQUEST=GetMap&LAYERS=dem&FORMAT=image/geotiff&CRS=EPSG:3857&BBOX=${bbox}&WIDTH=${size}&HEIGHT=${size}${extra}`
  const cases: [string, string][] = [
    ["plain", wms("golden.test", "wms-64.tif", 64)],
    ["nodata-floor-fill", wms("golden.test", "wms-64.tif", 64, "&__nodatafill=0&__nodatafloor=-20")],
    ["nodata-fill-only", wms("golden.test", "wms-64.tif", 64, "&__nodatafill=-20")],
    ["nodata-floor-only", wms("golden.test", "wms-64.tif", 64, "&__nodatafloor=-100")],
    ["drift", wms("golden.test", "wms-drift-64.tif", 64)],
    ["drift-nodata", wms("golden.test", "wms-drift-64.tif", 64, "&__nodatafill=0&__nodatafloor=-20")],
    // The server is asked twice the size: the 128 px file answers a 64 px request.
    ["supersample", wms("golden.test", "wms-128.tif", 64, "&__supersample=2")],
    ["supersample-nodata", wms("golden.test", "wms-128.tif", 64, "&__supersample=2&__nodatafill=0&__nodatafloor=-20")],
    ["supersample-1", wms("golden.test", "wms-64.tif", 64, "&__supersample=1")],
    ["sparse", wms("golden.test", "sparse-64.tif", 64)],
    ["sparse-nodata", wms("golden.test", "sparse-64.tif", 64, "&__nodatafill=5&__nodatafloor=-20")],
    ["wcs2-ogc", wms("golden.test", "wms-64.tif", 64, "&__wcs2subset=X,Y")],
    ["wcs2-axis-nodata", wms("golden.test", "wms-64.tif", 64, "&__wcs2subset=x,y,axis&__nodatafill=0&__nodatafloor=-20")],
    ["wcs2-ij-supersample", wms("golden.test", "wms-128.tif", 64, "&__supersample=2&__wcs2subset=Long,Lat,ij")],
    ["retry-503", wms("flaky.golden.test", "wms-64.tif", 64, "&__nodatafill=0&__nodatafloor=-20")],
    ["retry-429", wms("busy.golden.test", "wms-64.tif", 64)],
    ["not-a-tiff", wms("golden.test", "mosaic.vrt", 64)],
  ]
  for (const [name, url] of cases) {
    await run(out, `float32dem/raster/${name}`, async () => rasterRecord(await fetchFloat32Raster(url, new AbortController().signal)))
    await run(out, `float32dem/tile/${name}`, async () => tileRecord((await float32demProtocol({ url }, new AbortController())).data))
  }

  // --- lerc:// --------------------------------------------------------------
  for (const [name, tile] of [["tile", "12/1454/2130"], ["json-error-body", "12/0/0"], ["http-404", "12/9/9"]] as const) {
    await run(out, `lerc/${name}`, async () => tileRecord((await lercProtocol({ url: `lerc://golden.test/lerc/tile/${tile}` }, new AbortController())).data))
  }

  // --- quantized-mesh:// ----------------------------------------------------
  const qm = (prefix: string, tile: string, detail?: number) => {
    const template = `quantized-mesh://${prefix}/{z}/{x}/{y}`
    return (detail === undefined ? template : withQuantizedMeshDetail(template, detail)).replace("{z}/{x}/{y}", tile)
  }
  setQuantizedMeshDetailOffset(1)
  const meshCases: [string, string][] = [
    ["direct", qm("golden.test/qm", "12/2130/1454")],
    ["direct-detail-0", qm("golden.test/qm", "12/2130/1454", 0)],
    ["hole", qm("golden.test/qm-hole", "12/2130/1454", 1)],
    ["coarser-level", qm("golden.test/qm-coarse", "12/2130/1454", 1)],
    ["zoom-13", qm("golden.test/qm", "13/4260/2908", 0)],
    ["nothing-there", qm("golden.test/qm", "12/100/100", 1)],
    ["ion-token-in-address", `${qm("ion/777", "12/2130/1454")}?t=account`],
    ["ion-no-token", qm("ion/778", "12/2130/1454")],
  ]
  for (const [name, url] of meshCases) {
    await run(out, `quantized-mesh/${name}`, async () => tileRecord((await quantizedMeshProtocol({ url }, new AbortController())).data))
  }
  setCesiumIonToken("module-token")
  await run(out, "quantized-mesh/ion-module-token", async () => tileRecord((await quantizedMeshProtocol({ url: qm("ion/777", "12/2130/1454") }, new AbortController())).data))
  setCesiumIonToken("")

  // --- vrt:// ---------------------------------------------------------------
  const vrtUrl = "https://golden.test/mosaic.vrt"
  const vrt = (tile: string) => buildVrtUrl(vrtUrl).replace("{z}/{x}/{y}", tile)
  for (const tile of ["12/2130/1454", "12/2131/1454", "13/4261/2908", "14/8523/5817", "11/1065/727", "12/2129/1454", "12/2200/1454"]) {
    await run(out, `vrt/tile/${tile}`, async () => tileRecord((await vrtProtocol({ url: vrt(tile) }, new AbortController())).data))
  }
  await run(out, "vrt/info", async () => ({ ...(await getVrtInfo(vrtUrl)) }))
  await run(out, "vrt/region", async () => {
    const [w, s, e, n] = (() => { const a = tileBbox(12, 2130, 1454), b = tileBbox(12, 2131, 1454); const lon = (mx: number) => (mx / HALF) * 180, lat = (my: number) => (Math.atan(Math.exp((my / HALF) * Math.PI)) * 360) / Math.PI - 90; return [lon(a[0]) + 0.01, lat(a[1]) + 0.005, lon(b[2]) - 0.02, lat(a[3]) - 0.004] })()
    const data = await readVrtRegion(vrtUrl, [w, s, e, n], 150, 70, new AbortController().signal)
    return rasterRecord({ data, width: 150, height: 70 })
  })
  await run(out, "vrt/missing-index", async () => tileRecord((await vrtProtocol({ url: buildVrtUrl("https://golden.test/none.vrt").replace("{z}/{x}/{y}", "12/2130/1454") }, new AbortController())).data))
  return out
}
