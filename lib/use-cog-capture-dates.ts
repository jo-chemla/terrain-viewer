// Background reading of the capture date of the user's own GeoTIFFs that have
// none, whatever added them: the Library, a link (?addBasemapUrl=, a raw
// address in a view), a project or an embed config, "Load as" on a coverage
// footprint, a dialog saved before its own read ended. One watcher over the
// list rather than a call in each of those paths, so a new one is covered by
// being in the list. Nothing waits for it: the source is added and drawn
// first, its tick appears when the header has been read.
//
// Each file is read once (RasterSourceEntry.captureDateRead, stored), a few
// at a time, header and few tags only. Only what names an acquisition is
// taken (lib/capture-date.ts): the TIFF DateTime may be when the file was
// written, so it stays a suggestion in the edit dialog.
import { useEffect } from "react"
import { getDefaultStore, useAtomValue } from "jotai"
import { customBasemapSourcesAtom, titilerEndpointAtom, useCogProtocolVsTitilerAtom, type CustomBasemapSource } from "./settings-atoms"
import { localFileId, resolveLocalFileUrl } from "./local-file-store"
import { needsCaptureDateRead } from "./capture-date"

const MAX_READS = 3
/** Asked this session, by source and address: a file that could not be read
 *  (offline, no CORS) is asked again on the next load, not in a loop. */
const asked = new Set<string>()
let running = 0
const queue: CustomBasemapSource[] = []

async function read(source: CustomBasemapSource): Promise<void> {
  const url = source.type === "cog-local" ? resolveLocalFileUrl(localFileId(source.url)) : source.url
  if (!url) return
  const { readCogHeaderDate } = await import("./cog-capture-date")
  const { found, read, epsg } = await readCogHeaderDate(url)
  const captureDate = source.captureDate ?? (found && !found.weak ? found.date : undefined)
  if (!read && !captureDate) return
  const store = getDefaultStore()
  // A dated source gets a tick, an outline and an overlap with the view:
  // its extent, when the entry has none. The in-browser reader takes any
  // file's coordinates for Web Mercator metres: only trusted on one that is.
  let bounds: CustomBasemapSource["bounds"]
  const useCogProtocolVsTitiler = store.get(useCogProtocolVsTitilerAtom)
  if (captureDate && !source.bounds && (epsg === 3857 || (source.type === "cog" && (source.cogViaTitiler || !useCogProtocolVsTitiler)))) {
    const { resolveCustomSourceBounds } = await import("./max-bounds")
    const b = await resolveCustomSourceBounds(source, { useCogProtocolVsTitiler, titilerEndpoint: store.get(titilerEndpointAtom) }).catch(() => null)
    if (b && b.every(Number.isFinite) && b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90 && b[2] > b[0] && b[3] > b[1]) bounds = b
  }
  store.set(customBasemapSourcesAtom, (prev) => prev.map((s) =>
    // Edited or dated meanwhile: the user's say stands.
    s.id !== source.id || s.url !== source.url ? s
      : { ...s, ...(needsCaptureDateRead(s) ? { captureDateRead: true, ...(captureDate ? { captureDate } : {}) } : {}), ...(bounds && !s.bounds ? { bounds } : {}) }))
}

function pump(): void {
  while (running < MAX_READS && queue.length) {
    const source = queue.shift()!
    running++
    read(source).catch((e) => console.warn("[capture-date] could not read", source.name, e)).finally(() => { running--; pump() })
  }
}

const isCog = (s: CustomBasemapSource) => s.type === "cog" || s.type === "cog-local"

/** Mounted once (TerrainViewer). */
export function useCogCaptureDates(): void {
  const sources = useAtomValue(customBasemapSourcesAtom)
  useEffect(() => {
    for (const s of sources) {
      const key = `${s.id} ${s.url}`
      // Undated, or dated (in its dialog, by the Library) with no extent.
      if (!(needsCaptureDateRead(s) || (isCog(s) && !s.transient && s.captureDate && !s.bounds)) || asked.has(key)) continue
      // A local file not picked again this session has no bytes to read yet.
      if (s.type === "cog-local" && !resolveLocalFileUrl(localFileId(s.url))) continue
      asked.add(key)
      queue.push(s)
    }
    pump()
  }, [sources])
}
