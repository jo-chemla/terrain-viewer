// Reads an Overture tile and rewrites it for the Landmarks (lib/landmarks-tiles.ts),
// off the main thread: a z14 building tile of central Paris is 1.6 MB, a z13
// base tile 17 MB decoded. Asked by lib/landmarks-protocol.ts.
import { PMTiles } from "pmtiles"
import { buildingsWithInferredRoofs, overtureTreesTile } from "./landmarks-tiles"

export type LandmarksTileKind = "roofs" | "trees"
export interface LandmarksTileRequest { id: number; kind: LandmarksTileKind; src: string; z: number; x: number; y: number }
export interface LandmarksTileResponse { id: number; data?: ArrayBuffer; error?: string }

// One reader per archive: its header and directories are fetched once.
const readers = new Map<string, PMTiles>()
const reader = (src: string) => {
  let r = readers.get(src)
  if (!r) readers.set(src, (r = new PMTiles(src)))
  return r
}

self.onmessage = async (e: MessageEvent<LandmarksTileRequest>) => {
  const { id, kind, src, z, x, y } = e.data
  try {
    const tile = await reader(src).getZxy(z, x, y)
    // No tile there (sea, desert): an empty tile.
    const bytes = !tile ? new Uint8Array(0) : kind === "roofs" ? buildingsWithInferredRoofs(tile.data, z, y) : overtureTreesTile(tile.data)
    const data = bytes.buffer.byteLength === bytes.byteLength ? bytes.buffer as ArrayBuffer : bytes.slice().buffer as ArrayBuffer
    ;(self as unknown as Worker).postMessage({ id, data } satisfies LandmarksTileResponse, [data])
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: String((err as Error)?.message ?? err) } satisfies LandmarksTileResponse)
  }
}
