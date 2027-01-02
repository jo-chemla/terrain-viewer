// One worker of the direct engine's pool (direct-pool.mjs). It loads
// direct.mjs and dem.mjs once, then draws what it is sent: the view, the
// app parameters and the keys as plain data, planned again here (a plan
// holds functions, which do not cross threads), and the picture is sent
// back as a transferred buffer.
import { parentPort } from "node:worker_threads"
import { plan, draw, drawViewport, vectorTile, valueTile, statsTile, quantizedMeshTile, warmUp } from "./direct.mjs"
import { setTileFetcher } from "./dem.mjs"
import { rasterTile } from "./raster.mjs"
import { setRemCellAsk } from "./rem.mjs"
import { deshadowTile, deshadowEstimate, isDeshadowImageUrl, setLightStore } from "./deshadow.mjs"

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
// another worker's contours. So do the image tiles the shadow removal and
// the sharpening read (deshadow.mjs): a tile read as the neighbour of eight
// others, by several workers, is downloaded once. Anything else (COG range
// reads, manifests) keeps Node's fetch.
// The River REM's rivers (rem.mjs): a river cell's waterways asked and its
// river picked in the server's thread, once for every worker.
const cellAsks = new Map()
setRemCellAsk((cell, pick) => new Promise((done, fail) => {
  const fid = ++nextFetch
  cellAsks.set(fid, (rem) => (rem.error ? fail(Object.assign(new Error(rem.error), rem.status ? { status: rem.status } : {})) : done({ lines: rem.lines })))
  parentPort.postMessage({ remCell: { cell, pick }, fid })
}))
// The shadow removal's lights (deshadow.mjs): asked of the server's thread,
// which keeps them for every worker, and handed to it once computed here.
// The server's thread answers one of three: the light, "yours" (this worker
// computes it), or "pending" (another worker is computing it: the light
// comes later, under the same number). A tile asks for its own light and
// the nine of its sunlit reference at once, so the asks are made in turn: a
// worker computes one light at a time, and while it waits for a pending one
// its turn goes to its next ask, which is often a light nobody has taken.
const lightAsks = new Map()
const lightTurns = new Map()
let lightTurn = Promise.resolve()
const askLight = (key) => new Promise((done) => {
  const fid = ++nextFetch
  let later
  lightAsks.set(fid, (m) => {
    if (m.pending) return done({ later: new Promise((r) => { later = r }) })
    lightAsks.delete(fid)
    if (later) later(m.bytes ?? null)
    else done(m.mine ? { mine: true } : { bytes: m.bytes ?? null })
  })
  parentPort.postMessage({ light: { get: key }, fid })
})
setLightStore({
  get: async (key) => {
    let release
    const before = lightTurn
    lightTurn = new Promise((done) => { release = done })
    await before
    const a = await askLight(key)
    if (a.mine) { lightTurns.set(key, release); return null } // the turn ends with set()
    release()
    // A pending light that never came (its worker stopped): computed here.
    return a.later ? a.later : a.bytes
  },
  set: (key, light) => {
    parentPort.postMessage({ light: { set: key, bytes: light ? new Uint8Array(light) : null } })
    lightTurns.get(key)?.()
    lightTurns.delete(key)
  },
})
const SHARED_GET = /[?&](request=(getmap|getcoverage))(&|$)|\/(ImageServer\/exportImage|MapServer\/export)\b/i
const nodeFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : null
  const headers = init.headers ? new Headers(init.headers) : null
  if (!url || !/^https?:\/\//i.test(url) || !(SHARED_GET.test(url) || isDeshadowImageUrl(url)) || (init.method && init.method !== "GET") || init.body || headers?.has("range")) return nodeFetch(input, init)
  init.signal?.throwIfAborted()
  const r = await sharedTileFetch(url)
  init.signal?.throwIfAborted()
  if (!r.status) throw new TypeError("fetch failed")
  return new Response(r.status === 204 || r.status === 304 ? null : r.bytes ?? new Uint8Array(0), { status: r.status })
}

parentPort.on("message", async ({ id, op, view, rest, keys, args, fid, status, bytes: fetched, rem, light }) => {
  if (fid !== undefined) {
    if (light) { lightAsks.get(fid)?.(light); return }
    if (rem) { const answer = cellAsks.get(fid); cellAsks.delete(fid); answer?.(rem); return }
    const done = fetches.get(fid)
    fetches.delete(fid)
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
    // The imagery with its shadows removed or sharpened, and the sun
    // estimate (deshadow.mjs): no view to plan either.
    if (op === "deshadow" || op === "deshadowEstimate") {
      const made = op === "deshadow" ? await deshadowTile({ ...args, keys }, args) : await deshadowEstimate({ ...args, keys }, args)
      const bytes = new Uint8Array(made.byteLength)
      bytes.set(made)
      parentPort.postMessage({ id, bytes }, [bytes.buffer])
      return
    }
    const how = await plan(view, new URLSearchParams(rest), keys)
    if (how.engine !== "direct") throw Object.assign(new Error(`The direct engine cannot draw this: ${how.why}`), { status: 400 })
    const out = op === "tile" ? await draw(how, args)
      : op === "viewport" ? await drawViewport(how, args)
      : op === "vector" ? await vectorTile(how, args.modes, args.z, args.x, args.y, args.baseUrl)
      : op === "values" ? await valueTile(how, args.mode, args)
      : op === "stats" ? await statsTile(how, args.mode, args)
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
