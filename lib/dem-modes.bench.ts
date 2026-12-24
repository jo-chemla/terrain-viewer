// Time per tile of the elevation mode protocols, in Node, on the synthetic
// terrain of the golden test (lib/dem-golden-harness.ts). Not a test: run by
// hand, to compare two commits on the same machine,
//
//   node scripts/test-lib.mjs lib/dem-modes.bench.ts
//   BENCH_OUT=.cache/bench-modes.json node scripts/test-lib.mjs lib/dem-modes.bench.ts
//   BENCH_ONLY="sky view|TPI" BENCH_RUNS=25 node scripts/test-lib.mjs lib/dem-modes.bench.ts
//
// What it measures: one protocol call for one 512 px tile, the way the tile
// service calls it (`setDecodedTileLoader`: floats in, no picture to decode),
// with the tile, its neighbours and its ancestors already made. So
// the number is the padded grid put together, the kernel, and the bytes
// written. Node has no Worker global and no WebGL: the heavy kernels run on
// the calling thread and normals, Phong and matcap run their JS loops.
// Each case: 2 calls to warm up, then 7 timed; the median and the best.
//
// The file only imports what lib/ has had since 2026-12-20, so it can be
// copied into a checkout of an older commit and run there unchanged.
import { test } from "node:test"
import { writeFileSync } from "node:fs"
import { installGoldenShim, syntheticElevation } from "./dem-golden-harness"
import { setDecodedTileLoader, sharedTileCache, type DecodedTile, type UpstreamEncoding } from "./normal-derived-protocol"
import { buildSlopeProtocolUrl, slopeProtocol } from "./slope-protocol"
import { buildAspectProtocolUrl, aspectProtocol } from "./aspect-protocol"
import { buildCurvatureProtocolUrl, curvatureProtocol } from "./curvature-protocol"
import { buildTpiProtocolUrl, tpiProtocol } from "./tpi-protocol"
import { buildTriProtocolUrl, triProtocol } from "./tri-protocol"
import { buildRoughnessProtocolUrl, roughnessProtocol } from "./roughness-protocol"
import { buildBlobnessProtocolUrl, blobnessProtocol } from "./blobness-protocol"
import { buildSvfProtocolUrl, svfProtocol } from "./svf-protocol"
import { buildOpennessProtocolUrl, opennessProtocol } from "./openness-protocol"
import { buildLocalDominanceProtocolUrl, localDominanceProtocol } from "./local-dominance-protocol"
import { buildLrmProtocolUrl, lrmProtocol } from "./lrm-protocol"
import { normalsProtocol } from "./normals-protocol"
import { buildPhongProtocolUrl, phongProtocol } from "./phong-protocol"
import { buildShadowProtocolUrl, shadowProtocol } from "./shadow-protocol"
import { buildRiverRemProtocolUrl, riverRemProtocol, registerRiverRemTrend } from "./river-rem-protocol"
import { buildDemDiffUrl, demDiffProtocol } from "./demdiff-protocol"
import { buildIsobandProtocolUrl, isobandProtocol } from "./isoband-protocol"
import { buildTellsProtocolUrl, tellsProtocol } from "./tells-protocol"
import { MERCATOR_HALF, type TrendGrid } from "./river-rem"

const N = Number(process.env.BENCH_TILE ?? 512)
const WARM = 2, RUNS = Number(process.env.BENCH_RUNS ?? 7)
const [Z, X, Y] = [12, 2121, 1441]
const HOST = "https://golden.test"
const A = `${HOST}/terrarium/{z}/{x}/{y}.png`, B = `${HOST}/flat/{z}/{x}/{y}.png`
const TILE_RE = /^https:\/\/golden\.test\/(terrarium|flat)\/(\d+)\/(-?\d+)\/(-?\d+)\.png$/

/** Floats of the synthetic terrain ("flat": the same ground lowered and smoothed, a second DEM to subtract). */
const made = new Map<string, DecodedTile | null>()
async function loader(url: string, _encoding: UpstreamEncoding): Promise<DecodedTile | null> {
  // Kept: the loader path does not go through the decoded-tile cache, and the
  // synthetic ground costs 30 ms a tile to make, more than most kernels.
  if (!made.has(url)) made.set(url, makeTile(url))
  return made.get(url) ?? null
}
function makeTile(url: string): DecodedTile | null {
  const m = url.match(TILE_RE)
  if (!m) return null
  const z = Number(m[2]), x = Number(m[3]), y = Number(m[4]), world = 2 ** z
  if (x < 0 || y < 0 || x >= world || y >= world) return null
  const data = new Float32Array(N * N)
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const e = syntheticElevation((x + (i + 0.5) / N) / world, (y + (j + 0.5) / N) / world)
    data[j * N + i] = m[1] === "flat" ? Math.round(e / 4) * 4 - 12 : e
  }
  return { data, width: N, height: N }
}

function trend(): TrendGrid {
  const w = 24, h = 20, t = 1 / 4096, u0 = (X + 0.5) * t, v0 = (Y + 0.5) * t
  const mx = (u: number) => (u * 2 - 1) * MERCATOR_HALF, my = (v: number) => (1 - v * 2) * MERCATOR_HALF
  const data = new Float32Array(w * h)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = 2300 + 6 * i - 4 * j
  return { data, w, h, x0: mx(u0 - 1.4 * t), y0: my(v0 + 1.4 * t), x1: mx(u0 + 1.4 * t), y1: my(v0 - 1.4 * t) }
}

type Handler = (params: { url: string }, controller: AbortController) => Promise<{ data: unknown }>

test(`time per ${N} px tile of each mode`, async () => {
  installGoldenShim()
  setDecodedTileLoader(loader)
  sharedTileCache.clear()
  const rev = registerRiverRemTrend(trend())
  const e = "terrarium" as const
  const cases: [string, Handler, () => string][] = [
    ["slope", slopeProtocol, () => buildSlopeProtocolUrl(A, e, N)],
    ["aspect", aspectProtocol, () => buildAspectProtocolUrl(A, e, N)],
    ["curvature, profile", curvatureProtocol, () => buildCurvatureProtocolUrl(A, e, N, "profile")],
    ["curvature, shape index", curvatureProtocol, () => buildCurvatureProtocolUrl(A, e, N, "shape-index")],
    ["TPI", tpiProtocol, () => buildTpiProtocolUrl(A, e, N)],
    ["TRI", triProtocol, () => buildTriProtocolUrl(A, e, N)],
    ["roughness", roughnessProtocol, () => buildRoughnessProtocolUrl(A, e, N)],
    ["blobness", blobnessProtocol, () => buildBlobnessProtocolUrl(A, e, N, "blobness")],
    ["sky view, fast, radius 8", svfProtocol, () => buildSvfProtocolUrl(A, e, N, 8, "fast")],
    ["sky view, fast, radius 32", svfProtocol, () => buildSvfProtocolUrl(A, e, N, 32, "fast")],
    ["sky view, precise, radius 32", svfProtocol, () => buildSvfProtocolUrl(A, e, N, 32, "precise")],
    ["openness, fast, radius 32", opennessProtocol, () => buildOpennessProtocolUrl(A, e, N, 32, "positive", "fast")],
    ["negative openness, precise, radius 16", opennessProtocol, () => buildOpennessProtocolUrl(A, e, N, 16, "negative", "precise")],
    ["local dominance, 8 to 32", localDominanceProtocol, () => buildLocalDominanceProtocolUrl(A, e, N, 8, 32)],
    ["local relief model, radius 16", lrmProtocol, () => buildLrmProtocolUrl(A, e, N, 16)],
    ["local relief model, radius 64", lrmProtocol, () => buildLrmProtocolUrl(A, e, N, 64)],
    ["normals (JS loop)", normalsProtocol, () => `normals://${e}/${N}/${encodeURIComponent(A)}/{z}/{x}/{y}`],
    ["Phong (JS loop)", phongProtocol, () => buildPhongProtocolUrl(0.8, 0.4, 315, 45, 1, A, e, N)],
    ["cast shadows, radius 64", shadowProtocol, () => buildShadowProtocolUrl(315, 30, 64, A, e, N)],
    ["cast shadows, radius 256", shadowProtocol, () => buildShadowProtocolUrl(120, 10, 256, A, e, N)],
    ["River REM", riverRemProtocol, () => buildRiverRemProtocolUrl(A, e, N, rev)],
    ["DEM difference", demDiffProtocol, () => buildDemDiffUrl({ template: A, encoding: e }, { template: B, encoding: e }, N, 0, 0)],
    ["iso-line at 2500 m", isobandProtocol, () => buildIsobandProtocolUrl(A, e, N, 2500)],
    ["mounds, LRM method", tellsProtocol, () => buildTellsProtocolUrl(A, e, N, {})],
    ["mounds, DoG method", tellsProtocol, () => buildTellsProtocolUrl(A, e, N, { method: "dog", dogMinDiameterM: 100, dogMaxDiameterM: 600, dogThresholdM: 0.5 } as never)],
  ]
  const out: Record<string, { median: number; best: number } | { error: string }> = {}
  const only = process.env.BENCH_ONLY ? new RegExp(process.env.BENCH_ONLY) : null
  for (const [name, handler, build] of cases) {
    if (only && !only.test(name)) continue
    try {
      const url = build().replace("{z}", String(Z)).replace("{x}", String(X)).replace("{y}", String(Y))
      const times: number[] = []
      for (let i = 0; i < WARM + RUNS; i++) {
        const t0 = performance.now()
        await handler({ url }, new AbortController())
        if (i >= WARM) times.push(performance.now() - t0)
      }
      times.sort((a, b) => a - b)
      out[name] = { median: +times[times.length >> 1].toFixed(2), best: +times[0].toFixed(2) }
    } catch (error) { out[name] = { error: String((error as Error)?.message ?? error) } }
    const r = out[name]
    console.log(`${name.padEnd(40)} ${"error" in r ? r.error : `${r.median.toFixed(1).padStart(8)} ms  (best ${r.best.toFixed(1)})`}`)
  }
  setDecodedTileLoader(null)
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify(out, null, 1))
})
