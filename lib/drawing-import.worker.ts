// Reads a vector file, or a stored drawing layer, off the main thread for the
// Drawing tool (lib/drawing-import-client.ts asks): JSON.parse of a 20 MB
// GeoJSON, a CSV of 50,000 rows, the rounding, splitting and tagging of every
// feature (lib/drawing-normalize.ts). The features go back in chunks, one
// message each, so the main thread receives (deserializes) them a piece at a
// time, between which the map's tile protocols and the UI keep running.
// KML and GPX are not read here: their reader needs the DOM (DOMParser),
// which a worker does not have.
import { v4 as uuidv4 } from "uuid"
import { chunked, featuresBbox, normalizeDrawingFeatures, type Bbox, type DrawFeature } from "./drawing-normalize"
import { parseVector } from "./remote-vector"

export type DrawingWorkerRequest =
  | { id: number; kind: "bytes"; data: ArrayBuffer; format: "geojson" | "csv"; layerId: string; chunkSize: number }
  | { id: number; kind: "stored"; blob: Blob; chunkSize: number }

export type DrawingWorkerResponse =
  | { id: number; type: "meta"; count: number; bbox: Bbox | null; workerMs: number }
  | { id: number; type: "chunk"; features: DrawFeature[] }
  | { id: number; type: "done" }
  | { id: number; type: "error"; message: string }

const post = (m: DrawingWorkerResponse) => (self as unknown as Worker).postMessage(m)

self.onmessage = async (e: MessageEvent<DrawingWorkerRequest>) => {
  const req = e.data
  const t0 = performance.now()
  try {
    let features: DrawFeature[]
    let bbox: Bbox | null
    if (req.kind === "stored") {
      const parsed = JSON.parse(await req.blob.text())
      features = Array.isArray(parsed) ? parsed : []
      bbox = featuresBbox(features)
    } else {
      const fc = await parseVector(req.data, req.format)
      ;({ features, bbox } = normalizeDrawingFeatures(fc, req.layerId, uuidv4))
    }
    post({ id: req.id, type: "meta", count: features.length, bbox, workerMs: performance.now() - t0 })
    for (const c of chunked(features, req.chunkSize)) post({ id: req.id, type: "chunk", features: c })
    post({ id: req.id, type: "done" })
  } catch (err) {
    post({ id: req.id, type: "error", message: String((err as Error)?.message ?? err) })
  }
}
