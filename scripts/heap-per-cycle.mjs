// Prints the page's JavaScript heap after a forced collection, once per cycle
// of layout and visualisation-mode switches, to tell a leak from a cache that
// fills to its cap. Headed system Chrome through playwright-core (the map does
// not draw without a window).
//
//   pnpm app                       (a dev build: window.__tv is required)
//   node scripts/heap-per-cycle.mjs http://localhost:5173 --kind=both --cycles=20
//
// --kind=layout | mode | both | noop   which switches a cycle makes (noop: wait only)
// --cycles=N                    how many cycles (default 20)
// --snap=5,25                   write a heap snapshot after these cycles to .cache/heap/
// --query="&k=v"                appended to the start URL
// --settle=2500 --maxwait=8000  least and most time to wait after a switch, ms
// --no-react-scan              dev server only: the page does not load react-scan (its event log
//                               keeps every render's props and state, which hides the rest)
// --local=key=value             a localStorage entry set before the page loads
//                               (reactScanNotifications=1 keeps react-scan's log: the growth of 2026-12-31)
// --out=file.json               the per-cycle rows as JSON
// --fail-above=1                exit 1 when the second half of the run grows by more MB a cycle
//                               (the first cycles fill caches; 2026-12-31: 0.0 to 0.2 once fixed)
// Heap: CDP Runtime.getHeapUsage after HeapProfiler.collectGarbage (main thread
// only, workers not counted). Textures: createTexture minus deleteTexture over the
// WebGL contexts still alive (a removed map loses its context).
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { mkdirSync, writeFileSync, createWriteStream } from "node:fs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(join(root, "slides/package.json"))
const { chromium } = require("playwright-core")

const args = process.argv.slice(2)
const base = args.find((a) => !a.startsWith("--")) || "http://localhost:5173"
const opt = (name, def) => (args.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${def}`).slice(name.length + 3)
const kind = opt("kind", "both")
const cycles = Number(opt("cycles", 20))
const snaps = new Set(opt("snap", "").split(",").filter(Boolean).map(Number))
const extraQuery = opt("query", "")
const out = opt("out", "")
const settleMs = Number(opt("settle", 2500))
const maxWaitMs = Number(opt("maxwait", 8000))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const LAYOUT_STEPS = [
  { splitStyle: "side-by-side", gridLayout: "2x2" },
  { gridLayout: "3x1" },
  { gridLayout: "2x1" },
  { splitStyle: "off" },
]
const MODE_STEPS = [
  { showTerrainAnalysis: true, showSlope: true },
  { showTerrainAnalysis: false, showColorRelief: true },
  { viewMode: "2d" },
  { showColorRelief: false, showReliefVisualization: true, showLrm: true },
  { viewMode: "3d" },
  { showReliefVisualization: false },
]
// The order of the first check (2026-12-31): grid of four, slope, three
// columns, colour relief, 2D, local relief, 3D, split off.
const BOTH_STEPS = [
  { splitStyle: "side-by-side", gridLayout: "2x2" },
  { showTerrainAnalysis: true, showSlope: true },
  { gridLayout: "3x1" },
  { showTerrainAnalysis: false, showColorRelief: true },
  { viewMode: "2d" },
  { showColorRelief: false, showReliefVisualization: true, showLrm: true },
  { viewMode: "3d" },
  { splitStyle: "off", showReliefVisualization: false },
]
const steps = kind === "layout" ? LAYOUT_STEPS : kind === "mode" ? MODE_STEPS : kind === "noop" ? [{}, {}, {}, {}] : BOTH_STEPS

const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--window-size=1600,1000", "--js-flags=--expose-gc", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion"],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
await page.addInitScript(() => {
  // Textures and buffers of the WebGL contexts still alive: a removed map
  // loses its context and its textures with it, without a deleteTexture each.
  const live = []
  let made = 0
  Object.defineProperty(window, "__glCounts", { get: () => {
    const alive = live.filter((c) => !c.gl.isContextLost())
    return { textures: alive.reduce((n, c) => n + c.textures, 0), buffers: alive.reduce((n, c) => n + c.buffers, 0), contexts: alive.length, contextsMade: made }
  } })
  const orig = HTMLCanvasElement.prototype.getContext
  const seen = new WeakSet()
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const gl = orig.call(this, type, ...rest)
    if (gl && /webgl/.test(type) && !seen.has(gl)) {
      seen.add(gl)
      made++
      const c = { gl, textures: 0, buffers: 0 }
      live.push(c)
      for (let i = live.length - 1; i >= 0; i--) if (live[i].gl.isContextLost()) live.splice(i, 1)
      const wrap = (make, del, key) => {
        const m = gl[make].bind(gl), d = gl[del].bind(gl)
        gl[make] = (...a) => { c[key]++; return m(...a) }
        gl[del] = (o) => { if (o) c[key]--; return d(o) }
      }
      wrap("createTexture", "deleteTexture", "textures")
      wrap("createBuffer", "deleteBuffer", "buffers")
    }
    return gl
  }
})
if (args.includes("--no-react-scan")) await page.route(/\/react-scan(\.js)?(\?|$)|\/deps\/react-scan/, (r) => r.abort())
const local = opt("local", "")
if (local) await page.addInitScript(([k, v]) => { try { localStorage.setItem(k, v) } catch {} }, [local.slice(0, local.indexOf("=")), local.slice(local.indexOf("=") + 1)])
const cdp = await page.context().newCDPSession(page)
await cdp.send("HeapProfiler.enable")

const heap = async () => {
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage")
  const u = await cdp.send("Runtime.getHeapUsage")
  return { used: u.usedSize, backing: u.backingStorageSize ?? 0, embedder: u.embedderHeapUsedSize ?? 0 }
}
const snapshot = async (name) => {
  mkdirSync(join(root, ".cache/heap"), { recursive: true })
  const file = join(root, ".cache/heap", name)
  const ws = createWriteStream(file)
  const onChunk = ({ chunk }) => ws.write(chunk)
  cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk)
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false, captureNumericValue: false })
  cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk)
  await new Promise((r) => ws.end(r))
  console.log(`  snapshot ${file}`)
}
const settle = async () => {
  // Every view's style and tiles loaded, or the settle time, whichever is longer.
  const t0 = Date.now()
  await sleep(600)
  while (Date.now() - t0 < maxWaitMs) {
    const ok = await page.evaluate(() => {
      const refs = window.__tv?.mapRefs
      if (!refs) return true
      return Object.values(refs).every((r) => { const m = r.current?.getMap?.(); return !m || (m.isStyleLoaded() && m.areTilesLoaded()) })
    }).catch(() => false)
    if (ok) break
    await sleep(250)
  }
  const left = settleMs - (Date.now() - t0)
  if (left > 0) await sleep(left)
}
const setState = (s) => page.evaluate((s) => (window.__tv ? window.__tv.setState(s) : window.__heapSetState?.(s)), s)

await page.goto(`${base}/?lat=45.9763&lng=7.6586&zoom=12.2&pitch=60&viewMode=3d&exaggeration=1${extraQuery}`)
await page.waitForFunction(() => !!window.__tv?.mapRefs || !!window.__heapSetState, null, { timeout: 120000 })
await settle()
await sleep(4000)

const rows = []
const row = async (cycle) => {
  const h = await heap()
  const gl = await page.evaluate(() => {
    // What a leak of ours would show in: listeners, sources, layers and images
    // of view A's map, the finished-tile cache (dev build), the GPU level cache.
    const m = window.__tv?.mapRefs?.A?.current?.getMap?.()
    const count = (o) => Object.values(o ?? {}).reduce((n, l) => n + (l?.length ?? 0), 0)
    const cache = window.__tileResultCacheStats?.()
    const extra = !m ? window.__heapExtra?.() : {
      listeners: count(m._listeners) + count(m._oneTimeListeners),
      sources: Object.keys(m.style?.tileManagers ?? {}).length,
      layers: m.style?._order?.length,
      images: m.listImages?.().length,
      ...(cache ? { resultCache: cache.entries, resultCacheMB: +(cache.totalBytes / 1048576).toFixed(1), inflight: cache.inflight } : {}),
      gpuLevelsMB: (() => { try { const l = window.__tv.gpu().levels; return +((l.webgl2.bytes + l.webgpu.bytes) / 1048576).toFixed(1) } catch { return undefined } })(),
    }
    return { ...window.__glCounts, extra }
  })
  const r = { cycle, heapMB: +(h.used / 1048576).toFixed(1), buffersMB: +(h.backing / 1048576).toFixed(1), domMB: +(h.embedder / 1048576).toFixed(1), textures: gl.textures, buffers: gl.buffers, contexts: gl.contexts, extra: gl.extra }
  rows.push(r)
  const prev = rows.length > 1 ? rows[rows.length - 2].heapMB : r.heapMB
  console.log(`cycle ${String(cycle).padStart(3)}  heap ${r.heapMB.toFixed(1).padStart(7)} MB  (${(r.heapMB - prev >= 0 ? "+" : "") + (r.heapMB - prev).toFixed(1)})  array buffers ${r.buffersMB} MB  dom ${r.domMB} MB  textures ${gl.textures}  contexts ${gl.contexts}${gl.extra ? "  " + JSON.stringify(gl.extra) : ""}`)
}
console.log(`kind=${kind} cycles=${cycles} ${base}`)
await row(0)
if (snaps.has(0)) await snapshot(`${kind}-0.heapsnapshot`)
for (let c = 1; c <= cycles; c++) {
  for (const s of steps) { await setState(s); await settle() }
  await row(c)
  if (snaps.has(c)) await snapshot(`${kind}-${c}.heapsnapshot`)
}
const first = rows[0].heapMB, last = rows[rows.length - 1].heapMB
const mid = Math.floor(cycles / 2)
const lateRate = (last - rows[mid].heapMB) / (cycles - mid)
console.log(`\nheap ${first} -> ${last} MB, ${((last - first) / cycles).toFixed(2)} MB a cycle; second half ${lateRate.toFixed(2)} MB a cycle`)
if (out) writeFileSync(out, JSON.stringify({ kind, cycles, base, rows }, null, 1))
await browser.close()
const failAboveRaw = opt("fail-above", "")
const failAbove = failAboveRaw === "" ? NaN : Number(failAboveRaw)
if (failAboveRaw !== "" && !Number.isFinite(failAbove)) { console.error(`FAIL: --fail-above=${failAboveRaw} is not a number`); process.exit(2) }
if (lateRate > failAbove) { console.error(`FAIL: ${lateRate.toFixed(2)} MB a cycle in the second half, above ${failAbove}`); process.exit(1) }
