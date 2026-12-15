// Reads a GeoTIFF's capture date from its header (range requests: the IFD
// and the few tags read, never the pixels), then from a STAC item beside it
// (scene.json next to scene.tif) when the header has none. The rules are in
// lib/capture-date.ts (pure, tested); this file only fetches.
import { captureDateFromStac, captureDateFromTiffTags, stacSidecarUrl, type CaptureDateFound } from "./capture-date"

type Ifd = { hasTag(t: string): boolean; loadValue(t: string): Promise<unknown> }
const tagText = async (ifd: Ifd, tag: string): Promise<string | null> => {
  if (!ifd.hasTag(tag)) return null
  const v = await ifd.loadValue(tag).catch(() => null)
  return typeof v === "string" ? v : null
}

/** The capture date of the GeoTIFF at `url` (an http(s) address, or the
 *  blob address of a local file), or null when nothing says one. Never
 *  throws: an unreadable file (no CORS, not a TIFF) is null. */
export const readCogCaptureDate = async (url: string, signal?: AbortSignal): Promise<CaptureDateFound | null> => (await readCogHeaderDate(url, signal)).found

/** The same, with whether the file itself could be read: "no date in it" is
 *  an answer to keep, "not reachable" one to ask again. */
export async function readCogHeaderDate(url: string, signal?: AbortSignal): Promise<{ found: CaptureDateFound | null; read: boolean; /** The file's projection, when its header names one. */ epsg?: number }> {
  try {
    const { fromUrl } = await import("geotiff")
    const tiff = await fromUrl(url, {}, signal)
    const image = await tiff.getImage()
    const epsg = (image.getGeoKeys() as { ProjectedCSTypeGeoKey?: number } | null)?.ProjectedCSTypeGeoKey
    const ifd = image.fileDirectory as unknown as Ifd
    const found = captureDateFromTiffTags({
      gdalMetadata: await tagText(ifd, "GDAL_METADATA"),
      imageDescription: await tagText(ifd, "ImageDescription"),
      dateTime: await tagText(ifd, "DateTime"),
    })
    // The header's own DateTime is the weakest guess: a STAC item beside
    // the file, when there is one, says better.
    if (found && !found.weak) return { found, read: true, epsg }
    const side = await readSidecar(url, signal)
    return { found: side ?? found, read: true, epsg }
  } catch {
    return { found: await readSidecar(url, signal), read: false }
  }
}

async function readSidecar(url: string, signal?: AbortSignal): Promise<CaptureDateFound | null> {
  const sidecar = stacSidecarUrl(url)
  if (!sidecar) return null
  try {
    const res = await fetch(sidecar, { signal })
    if (!res.ok) return null
    const date = captureDateFromStac(await res.json())
    return date ? { date, from: `the STAC item beside the file (${sidecar.split("/").pop()?.split("?")[0]})` } : null
  } catch {
    return null
  }
}
