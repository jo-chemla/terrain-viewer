// The Animation panel's exported videos, kept in IndexedDB (a video is far
// too large for localStorage): name, date, duration, size and, for a still
// top-down render, the four corners of the view it was rendered from, so
// "Place on map" can drape it back where it belongs. Every call is wrapped:
// a private window or blocked site data leaves the list empty, never throws.

export type LngLat = [number, number]

/** One timeline date a timelapse shows: its epoch ms and the tick label. */
export interface VideoDate { ms: number; label: string }

export interface VideoRecord {
  id: string
  name: string
  createdAt: number
  durationSec: number
  sizeBytes: number
  mimeType: string
  width: number
  height: number
  fps: number
  /** Top left, top right, bottom right, bottom left (MapLibre's video source
   *  order). Null when the camera moved, tilted or turned. */
  corners: [LngLat, LngLat, LngLat, LngLat] | null
  /** The timeline dates the video steps through, in order; the export
   *  spreads them evenly over the duration. Absent on older records and on
   *  animations with no timeline steps. */
  dates?: VideoDate[]
  blob: Blob
}

export type VideoMeta = Omit<VideoRecord, "blob">

const DB_NAME = "terrain-viewer-videos"
const STORE = "videos"

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = run(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error ?? req.error)
      tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"))
    })
  } finally {
    db.close()
  }
}

/** Every video, newest first, without their blobs. */
export async function listVideos(): Promise<VideoMeta[]> {
  try {
    const all = await withStore<VideoRecord[]>("readonly", (s) => s.getAll() as IDBRequest<VideoRecord[]>)
    return all.map(({ blob: _blob, ...meta }) => meta).sort((a, b) => b.createdAt - a.createdAt)
  } catch (e) {
    console.warn("Video library unavailable:", e)
    return []
  }
}

export async function getVideo(id: string): Promise<VideoRecord | null> {
  try {
    return (await withStore<VideoRecord | undefined>("readonly", (s) => s.get(id) as IDBRequest<VideoRecord | undefined>)) ?? null
  } catch (e) {
    console.warn("Video library read failed:", e)
    return null
  }
}

/** False when the browser refused it (quota, private window). */
export async function saveVideo(rec: VideoRecord): Promise<boolean> {
  try {
    await withStore("readwrite", (s) => s.put(rec))
    return true
  } catch (e) {
    console.warn("Video library save failed:", e)
    return false
  }
}

/** Renames a saved video in place (the blob is read and written back in one
 *  transaction). False when the video is gone or the write was refused. */
export async function renameVideo(id: string, name: string): Promise<boolean> {
  try {
    const db = await openDb()
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite")
        const store = tx.objectStore(STORE)
        let found = false
        const req = store.get(id) as IDBRequest<VideoRecord | undefined>
        req.onsuccess = () => {
          const rec = req.result
          if (!rec) return
          found = true
          store.put({ ...rec, name })
        }
        tx.oncomplete = () => resolve(found)
        tx.onerror = () => reject(tx.error ?? req.error)
        tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"))
      })
    } finally {
      db.close()
    }
  } catch (e) {
    console.warn("Video library rename failed:", e)
    return false
  }
}

/** A file name from a video's name: no path or reserved characters, spaces
 *  folded, at most 120 characters; `fallback` when nothing is left. */
export function videoFileName(name: string, fallback: string): string {
  const base = name
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/×/g, "x").replace(/[→·]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .trim()
    .replace(/^[.\- ]+|[.\- ]+$/g, "")
    .slice(0, 120)
    .trim()
  return base || fallback
}

export async function deleteVideo(id: string): Promise<boolean> {
  try {
    await withStore("readwrite", (s) => s.delete(id))
    return true
  } catch (e) {
    console.warn("Video library delete failed:", e)
    return false
  }
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "?"
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
