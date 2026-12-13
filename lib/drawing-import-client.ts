// The Drawing tool's import, prepared for Terra Draw without holding the main
// thread: the parse and the normalization of a GeoJSON or CSV run in
// lib/drawing-import.worker.ts, and so does the JSON.parse of a layer stored
// in OPFS; the features come back in chunks. KML, GPX, FlatGeobuf and
// Shapefile are parsed here (KML and GPX need the DOM; the loaders.gl ones
// are rare and already async), then normalized in one pass. Without Worker
// (the tests, an old browser) or when the worker fails to start, everything
// runs here, the same code.
//
// Adding the chunks to Terra Draw, yielding between them, is the caller's
// (addFeaturesInChunks in components/TerrainControlPanel/TerraDrawSystem.tsx).
import { v4 as uuidv4 } from "uuid"
import type { Feature, FeatureCollection } from "geojson"
import { chunked, featuresBbox, normalizeDrawingFeatures, type Bbox, type DrawFeature } from "./drawing-normalize"
import { parseVector, type VectorFormat } from "./remote-vector"
import type { DrawingWorkerRequest, DrawingWorkerResponse } from "./drawing-import.worker"

/** Features per chunk: per message from the worker and per addFeatures call.
 *  Terra Draw's cost of one call grows with the store (it copies it whole
 *  and matches the new ids against it, see addFeaturesInChunks), so a chunk
 *  stays small enough to keep one call near a frame or two at 50,000. */
export const DRAW_CHUNK_SIZE = 1000

export interface PreparedDrawing {
  /** The features, in the file's order, cut in chunks of DRAW_CHUNK_SIZE. */
  chunks: DrawFeature[][]
  count: number
  bbox: Bbox | null
  /** Where it was read, for the console (worker or here) and how long it took. */
  where: "worker" | "main"
  ms: number
}

/** What the import starts from: a file's bytes, or GeoJSON already read (a
 *  Shapefile from a URL, read by loaders.gl). */
export type DrawingInput = { data: ArrayBuffer; format: VectorFormat } | { geojson: Feature | FeatureCollection }

// ── The worker ───────────────────────────────────────────────────────────────

type Pending = { chunks: DrawFeature[][]; count: number; bbox: Bbox | null; workerMs: number; t0: number; resolve: (p: PreparedDrawing) => void; reject: (e: Error) => void }
let worker: Worker | null = null
let workerBroken = typeof Worker === "undefined"
let nextId = 1
const pending = new Map<number, Pending>()

function getWorker(): Worker | null {
  if (workerBroken) return null
  if (worker) return worker
  try {
    worker = new Worker(new URL("./drawing-import.worker.ts", import.meta.url), { type: "module" })
  } catch {
    workerBroken = true
    return null
  }
  worker.onmessage = (e: MessageEvent<DrawingWorkerResponse>) => {
    const m = e.data
    const p = pending.get(m.id)
    if (!p) return
    if (m.type === "meta") { p.count = m.count; p.bbox = m.bbox; p.workerMs = m.workerMs }
    else if (m.type === "chunk") p.chunks.push(m.features)
    else if (m.type === "done") { pending.delete(m.id); p.resolve({ chunks: p.chunks, count: p.count, bbox: p.bbox, where: "worker", ms: performance.now() - p.t0 }) }
    else { pending.delete(m.id); p.reject(new Error(m.message)) }
  }
  // A worker that cannot load (a CSP, a broken chunk): every request in
  // flight fails, the next ones run here.
  worker.onerror = (e) => {
    e.preventDefault?.()
    workerBroken = true
    worker?.terminate(); worker = null
    for (const [id, p] of pending) { pending.delete(id); p.reject(new Error("worker-failed")) }
  }
  return worker
}

type WorkerAsk = DrawingWorkerRequest extends infer R ? (R extends DrawingWorkerRequest ? Omit<R, "id"> : never) : never

function ask(req: WorkerAsk, transfer: Transferable[]): Promise<PreparedDrawing> | null {
  const w = getWorker()
  if (!w) return null
  const id = nextId++
  return new Promise<PreparedDrawing>((resolve, reject) => {
    pending.set(id, { chunks: [], count: 0, bbox: null, workerMs: 0, t0: performance.now(), resolve, reject })
    w.postMessage({ ...req, id } as DrawingWorkerRequest, transfer)
  })
}

// ── In-thread ────────────────────────────────────────────────────────────────

function prepareHere(fc: Feature | FeatureCollection, layerId: string, t0: number): PreparedDrawing {
  const { features, bbox } = normalizeDrawingFeatures(fc, layerId, uuidv4)
  return { chunks: chunked(features, DRAW_CHUNK_SIZE), count: features.length, bbox, where: "main", ms: performance.now() - t0 }
}

/** Parses and normalizes `input` for the layer `layerId`. Rejects with a
 *  readable message (the parser's) when it is not what it says it is. */
export async function prepareDrawingFeatures(input: DrawingInput, layerId: string): Promise<PreparedDrawing> {
  const t0 = performance.now()
  if ("geojson" in input) return prepareHere(input.geojson, layerId, t0)
  const { data, format } = input
  if (format === "geojson" || format === "csv") {
    // A copy goes to the worker (transferred, so nothing is copied twice):
    // the original stays readable for the in-thread retry.
    const copy = data.slice(0)
    const asked = ask({ kind: "bytes", data: copy, format, layerId, chunkSize: DRAW_CHUNK_SIZE }, [copy])
    if (asked) {
      try { return await asked } catch (e) { if ((e as Error).message !== "worker-failed") throw e }
    }
  }
  return prepareHere(await parseVector(data, format), layerId, t0)
}

/** A layer's features as stored in OPFS (already normalized), read and
 *  parsed in the worker. Null when the file is not a JSON array. */
export async function prepareStoredLayer(file: Blob): Promise<PreparedDrawing | null> {
  const t0 = performance.now()
  const asked = ask({ kind: "stored", blob: file, chunkSize: DRAW_CHUNK_SIZE }, [])
  if (asked) {
    try { return await asked } catch (e) { if ((e as Error).message !== "worker-failed") return null }
  }
  try {
    const parsed = JSON.parse(await file.text())
    if (!Array.isArray(parsed)) return null
    return { chunks: chunked(parsed as DrawFeature[], DRAW_CHUNK_SIZE), count: parsed.length, bbox: featuresBbox(parsed), where: "main", ms: performance.now() - t0 }
  } catch { return null }
}

/** Gives the main thread back to the browser (input, rendering, the tile
 *  protocols' messages) before the next chunk: scheduler.yield where there
 *  is one, else a message-channel task (no 4 ms clamp of nested timeouts). */
export function yieldToMain(): Promise<void> {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (s?.yield) return s.yield()
  if (typeof MessageChannel !== "undefined") {
    return new Promise((resolve) => {
      const ch = new MessageChannel()
      ch.port1.onmessage = () => { ch.port1.close(); resolve() }
      ch.port2.postMessage(null)
    })
  }
  return new Promise((resolve) => setTimeout(resolve, 0))
}
