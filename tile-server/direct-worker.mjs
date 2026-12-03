// One worker of the direct engine's pool (direct-pool.mjs). It loads
// direct.mjs and dem.mjs once, then draws what it is sent: the view, the
// app parameters and the keys as plain data, planned again here (a plan
// holds functions, which do not cross threads), and the picture is sent
// back as a transferred buffer.
import { parentPort } from "node:worker_threads"
import { plan, draw, drawViewport, vectorTile, valueTile, quantizedMeshTile, warmUp } from "./direct.mjs"
import { setTileFetcher } from "./dem.mjs"
import { rasterTile } from "./raster.mjs"

// The app's code is loaded as the worker starts, before its first tile.
warmUp().catch(() => {})

// HTTP source tiles are fetched by the server's thread, whose cache every
// worker shares (direct-pool.mjs); decoding stays here.
const fetches = new Map()
let nextFetch = 0
const sharedTileFetch = (url) => new Promise((done) => {
  const fid = ++nextFetch
  fetches.set(fid, done)
  parentPort.postMessage({ fetch: url, fid })
})
setTileFetcher(sharedTileFetch)

// The app's own readers fetch some tiles themselves: a WMS GetMap, a WCS
// GetCoverage, an ArcGIS export (float32dem://, lib/float32dem-protocol.ts,
// which reads only the status and the body). Those plain GETs go through
// the same shared cache, so a GetMap one worker made for a hillshade serves
// another worker's contours. Anything else (COG range reads, manifests)
// keeps Node's fetch.
// The River REM's waterway queries (POSTs to QLever and the Overpass
// mirrors, lib/overpass-rivers.ts) go through the server's thread too: the
// workers drawing tiles of one region ask OpenStreetMap once.
const SHARED_POST = /^https:\/\/(qlever\.dev\/api\/osm-planet|overpass-api\.de\/api\/interpreter|maps\.mail\.ru\/osm\/tools\/overpass\/api\/interpreter|overpass\.private\.coffee\/api\/interpreter|overpass\.kumi\.systems\/api\/interpreter)$/
const posts = new Map()
const sharedPost = (url, body, headers) => new Promise((done) => {
  const fid = ++nextFetch
  posts.set(fid, done)
  parentPort.postMessage({ post: { url, body, headers }, fid })
})
const SHARED_GET = /[?&](request=(getmap|getcoverage))(&|$)|\/(ImageServer\/exportImage|MapServer\/export)\b/i
const nodeFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : null
  const headers = init.headers ? new Headers(init.headers) : null
  if (url && init.method === "POST" && typeof init.body === "string" && SHARED_POST.test(url)) {
    init.signal?.throwIfAborted()
    const r = await sharedPost(url, init.body, headers ? Object.fromEntries(headers) : {})
    init.signal?.throwIfAborted()
    if (!r.status) throw new TypeError("fetch failed")
    return new Response(r.bytes ?? new Uint8Array(0), { status: r.status })
  }
  if (!url || !/^https?:\/\//i.test(url) || !SHARED_GET.test(url) || (init.method && init.method !== "GET") || init.body || headers?.has("range")) return nodeFetch(input, init)
  init.signal?.throwIfAborted()
  const r = await sharedTileFetch(url)
  init.signal?.throwIfAborted()
  if (!r.status) throw new TypeError("fetch failed")
  return new Response(r.status === 204 || r.status === 304 ? null : r.bytes ?? new Uint8Array(0), { status: r.status })
}

parentPort.on("message", async ({ id, op, view, rest, keys, args, fid, status, bytes: fetched }) => {
  if (fid !== undefined) {
    const done = fetches.get(fid) ?? posts.get(fid)
    fetches.delete(fid); posts.delete(fid)
    done?.({ status, bytes: fetched ?? null })
    return
  }
  try {
    // One raster source retiled (raster.mjs): no view to plan; an empty
    // answer is a tile with nothing.
    if (op === "raster") {
      const made = await rasterTile(args.source, args)
      const bytes = made ? new Uint8Array(made.bytes) : new Uint8Array(0)
      parentPort.postMessage({ id, bytes }, [bytes.buffer])
      return
    }
    const how = await plan(view, new URLSearchParams(rest), keys)
    if (how.engine !== "direct") throw Object.assign(new Error(`The direct engine cannot draw this: ${how.why}`), { status: 400 })
    const out = op === "tile" ? await draw(how, args)
      : op === "viewport" ? await drawViewport(how, args)
      : op === "vector" ? await vectorTile(how, args.modes, args.z, args.x, args.y, args.baseUrl)
      : op === "values" ? await valueTile(how, args.mode, args)
      : op === "mesh" ? await quantizedMeshTile(how, args)
      : null
    if (!out) throw new Error(`unknown operation ${op}`)
    // A copy of its own: a Buffer can be a view on a shared pool, which
    // cannot be transferred.
    const bytes = new Uint8Array(out.byteLength)
    bytes.set(out)
    parentPort.postMessage({ id, bytes }, [bytes.buffer])
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message ?? e), status: e?.status })
  }
})
