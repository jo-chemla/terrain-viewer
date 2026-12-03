// `tvlandmarks://` : Overture tiles rewritten for the Landmarks layers, in a
// worker (lib/landmarks-worker.ts, lib/landmarks-tiles.ts).
//
//   tvlandmarks://roofs/{z}/{x}/{y}?src=<PMTiles address>   buildings with inferred roofs
//   tvlandmarks://trees/{z}/{x}/{y}?src=<PMTiles address>   Overture's trees in Protomaps' names
//
// Past a source's maxzoom MapLibre asks for the maxzoom tile again for each
// deeper tile it cuts out of it, so the rewritten tiles are kept (the last
// few, by address) and each answer is a copy: MapLibre transfers it to its
// worker, which detaches the buffer.
import { registerProtocol } from "./protocol-registry"
import type { LandmarksTileKind, LandmarksTileRequest, LandmarksTileResponse } from "./landmarks-worker"

export const LANDMARKS_SCHEME = "tvlandmarks"
const KEPT = 24

let worker: Worker | null = null
let nextId = 0
const pending = new Map<number, { resolve: (d: ArrayBuffer) => void; reject: (e: Error) => void }>()
const kept = new Map<string, Promise<ArrayBuffer>>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./landmarks-worker.ts", import.meta.url), { type: "module" })
    worker.onmessage = (e: MessageEvent<LandmarksTileResponse>) => {
      const entry = pending.get(e.data.id)
      if (!entry) return
      pending.delete(e.data.id)
      if (e.data.error !== undefined || !e.data.data) entry.reject(new Error(e.data.error ?? "no data"))
      else entry.resolve(e.data.data)
    }
  }
  return worker
}

const URL_RE = /^tvlandmarks:\/\/(roofs|trees)\/(\d+)\/(\d+)\/(\d+)\?src=(.+)$/

function rewritten(url: string): Promise<ArrayBuffer> {
  const hit = kept.get(url)
  if (hit) { kept.delete(url); kept.set(url, hit); return hit }
  const m = URL_RE.exec(url)
  if (!m) return Promise.reject(new Error(`tvlandmarks: bad address ${url.slice(0, 120)}`))
  const req: LandmarksTileRequest = { id: nextId++, kind: m[1] as LandmarksTileKind, z: +m[2], x: +m[3], y: +m[4], src: decodeURIComponent(m[5]) }
  const job = new Promise<ArrayBuffer>((resolve, reject) => {
    pending.set(req.id, { resolve, reject })
    getWorker().postMessage(req)
  })
  kept.set(url, job)
  job.catch(() => kept.delete(url))
  while (kept.size > KEPT) kept.delete(kept.keys().next().value!)
  return job
}

/** The address template of a rewritten source. */
export function landmarksTileTemplate(kind: LandmarksTileKind, pmtilesUrl: string): string {
  return `${LANDMARKS_SCHEME}://${kind}/{z}/{x}/{y}?src=${encodeURIComponent(pmtilesUrl.replace(/^pmtiles:\/\//, ""))}`
}

let registered = false
/** Registers the scheme (once; the Landmarks call it before adding such a source). */
export function ensureLandmarksProtocol(): void {
  if (registered) return
  registered = true
  // A job is shared by every request of its tile, so an abort leaves it running.
  registerProtocol(LANDMARKS_SCHEME, async (params) => ({ data: (await rewritten(params.url)).slice(0) }))
}
