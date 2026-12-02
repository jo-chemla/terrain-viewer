// Which modes read the shared elevation cache (dem.mjs): the Mont Blanc
// tiles of bench-direct.mjs read once by a hillshade over a wider ring,
// then each mode drawn on the inner tiles, counting the HTTP fetches of
// source tiles it still makes and the decoded-tile cache's loads. A mode
// that reads the cache fetches nothing more (a mode with a wide reach, SVF
// at r 32 or the shadows, may still read a few tiles past the ring). With
// --before, the app's protocols keep their own fetch and cache (the state
// before 2026-12-02), for comparison.
//
//   node cache-audit.mjs [--before] [--cases slope,svf8] [--source <terrain id>]
import { setTileFetcher, fetchTileBytes, demCacheStats, warmUp } from "./dem.mjs"
import { drawCase, CASES, TILES } from "./bench-direct.mjs"

const argv = process.argv.slice(2)
const before = argv.includes("--before")
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null }
CASES.contours = "modes=contours"
// --source <id>: another terrain source than Mapterhorn (a WMS, say).
if (opt("--source")) for (const k of Object.keys(CASES)) CASES[k] += `&terrainSource=${encodeURIComponent(opt("--source"))}`
const cases = opt("--cases")?.split(",") ?? ["colorRelief", "slope", "aspect", "tri", "curvature", "shapeIndex", "tpi", "roughness", "blobness", "lrm", "svf8", "svf32", "openness", "localDominance", "matcap", "phong", "shadows", "contours", "slope.tif", "svf8.tif"]
let fetched = 0
const http = []
setTileFetcher(async (url) => { fetched++; http.push(url); return fetchTileBytes(url) })
// Node's own fetch, counted too: what the app's protocols use by themselves.
const nodeFetch = globalThis.fetch
let nodeFetched = 0
globalThis.fetch = (u, init) => { nodeFetched++; return nodeFetch(u, init) }
const A = await warmUp()
if (before) A.setDecodedTileLoader(null)
// The ring: hillshade over the 16 tiles.
for (const t of TILES) await drawCase("hillshade", t)
const inner = [TILES[5], TILES[6], TILES[9], TILES[10]]
console.log(`ring read: ${fetched} source tiles fetched, ${nodeFetched} other requests; cache ${JSON.stringify(demCacheStats())}`)
for (const name of cases) {
  const f0 = fetched, n0 = nodeFetched, s0 = demCacheStats()
  const t0 = performance.now()
  for (const t of inner) await drawCase(name, t)
  const ms = Math.round((performance.now() - t0) / inner.length)
  const s1 = demCacheStats()
  console.log(`${name.padEnd(15)} fetched ${String(fetched - f0).padStart(3)} + node ${String(nodeFetched - n0).padStart(3)}, cache loads ${String(s1.loads - s0.loads).padStart(3)} hits ${String(s1.hits - s0.hits).padStart(4)}, ${ms} ms/tile`)
}
process.exit(0)
