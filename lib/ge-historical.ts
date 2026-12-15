// Thin wrapper around the local Google Earth "Time Machine" historical
// imagery library (lib/ge-timemachine/ge-historical.js — Iconem's own
// reverse-engineered client, https://github.com/Iconem/GE_TimeMachine),
// mirroring the shape of lib/wayback.ts and lib/hls.ts so it slots into the
// same RasterBasemapSource / historical-timeline-panel pattern.
//
// Unlike Wayback's global release catalog or HLS's synthetic monthly ticks,
// GE genuinely has one real per-tile capture-date list (Google's own
// IMAGERY_HISTORY quadtree layer) — no separate "local changes" query needed.
//
// GE_TimeMachine's own docs assume khmdb.google.com/kh.google.com need a CORS
// proxy, but a direct browser fetch() against both (confirmed 2026-08-01,
// including a full dbRoot+tile round-trip) succeeds — they already send a
// permissive Access-Control-Allow-Origin. No proxy needed, in dev OR
// production, so none is used here.
import { registerProtocol } from "./protocol-registry"
import { useEffect, useState } from "react"
import * as maplibregl from "maplibre-gl"
import { registerGEHistorical } from "./ge-timemachine/ge-historical.js"
import { quantizeLocation } from "./wayback"
import { STATIC_BASEMAP_ATTRIBUTIONS } from "./basemap-attribution"
import { useAtomValue } from "jotai"
import { geHiDpiTilesAtom } from "./settings-atoms"

let geInstance: ReturnType<typeof registerGEHistorical> | null = null

/** Registers the `gehist://` MapLibre protocol exactly once, module-wide —
 *  mirrors the other in-house protocols' single addProtocol registration
 *  (see TerrainViewer.tsx), just lazily on first use instead of on mount. */
/** A date record of ge-historical.js's getDatesForPath (packed 0: no history). */
type GeDate = { year: number; month: number; day: number; packed: number }

function getGe() {
  if (!geInstance) {
    // The library registers its scheme by calling `addProtocol` on the object
    // it is given. Handing it the registry instead of maplibregl means every
    // consumer reaches gehist:// too (the basemap export failed with "No
    // protocol registered for gehist://").
    geInstance = registerGEHistorical({ addProtocol: registerProtocol } as unknown as typeof maplibregl, {})
  }
  return geInstance
}

/** `hd`: 512 px tiles built from Keyhole level z + 1 (Settings → Streaming,
 *  geHiDpiTilesAtom), see _buildMercatorTile in the library. The flag rides
 *  in the tile URL, so toggling it changes `tiles` and MapLibre refetches. */
export function geHistoricalTileSource(dateMs: number, hd = false): { tiles: string[]; tileSize: number; maxzoom: number; attribution: string } {
  const ge = getGe()
  const d = new Date(dateMs)
  const spec = ge.makeRasterSource({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }, { hd })
  // A constant pointer, not makeRasterSource's own generic "Imagery ©
  // Google" — the REAL per-tile provider (e.g. "Google Earth - CNES /
  // Airbus", resolved from Google's own dbRoot, see
  // useGeHistoricalDynamicAttribution below) can only show in the sidebar's
  // Source Info section, not here: a <Source>'s `attribution` prop can never
  // be live-updated post-mount (react-map-gl's updateSource has no case for
  // it), so a value that changes per tile/date could never reach the map
  // through this prop regardless.
  return { tiles: spec.tiles, tileSize: spec.tileSize, maxzoom: spec.maxzoom, attribution: STATIC_BASEMAP_ATTRIBUTIONS["ge-historical"] }
}

/** One Google Earth Historical tile as PNG bytes, resolved in-process — the
 *  same path the gehist:// protocol handler takes, minus MapLibre. For the
 *  Export Multi mosaic, which cannot fetch() a custom scheme. Throws when
 *  Google has no tile for that date/level, so the caller's zoom step-down
 *  can try a coarser level rather than writing a transparent frame. Always
 *  the 256 px build: the mosaic lays tiles out at that size. */
export async function fetchGeHistoricalTileBlob(z: number, x: number, y: number, dateMs: number, signal?: AbortSignal): Promise<Blob> {
  const ge = getGe()
  const d = new Date(dateMs)
  // Same shared target-date state the protocol handler sets per request.
  ;(ge.source as { targetDate: { year: number; month: number; day: number } }).targetDate = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
  const data: Uint8Array | null = await (ge.source as { getMercatorTile: (z: number, x: number, y: number, signal?: AbortSignal) => Promise<Uint8Array | null> }).getMercatorTile(z, x, y, signal)
  if (!data) throw new Error(`Google Earth has no tile at z${z} for ${d.toISOString().slice(0, 10)}`)
  return new Blob([data as BlobPart], { type: "image/png" })
}

const LOCAL_DATES_DEBOUNCE_MS = 400

/** The Keyhole level the tiles on screen are built from at a viewport zoom:
 *  MapLibre requests tile zoom round(zoom) + 1 for a 256 px raster source
 *  (RasterTileSource.roundZoom, covering_tiles.ts), and the HiDPI build
 *  takes one level more (_buildMercatorTile). The date lists are read at
 *  this level, not at the viewport zoom, or the timeline kept the yearly
 *  mosaics' ticks while the tiles were already the sharp captures from a
 *  finer node, and the snap to the capture drawn came two zooms late. */
export function geKeyholeLevelForZoom(zoom: number, hd: boolean): number {
  return Math.max(1, Math.min(23, Math.round(zoom) + 1 + (hd ? 1 : 0)))
}

/** Real per-location capture dates from Google's own IMAGERY_HISTORY layer
 *  for the Keyhole tile at (latitude, longitude, zoom) — not synthetic,
 *  unlike lib/hls.ts's placeholder ticks. */
export function useGeHistoricalDates(latitudeRaw: number, longitudeRaw: number, zoomRaw: number, enabled = true): { items: { dateMs: number; label: string }[]; coarserDates: Set<number>; loading: boolean } {
  // Quarter-tile input quantization — same "don't re-query center metadata
  // for a move too small to change it" reasoning as lib/wayback.ts's
  // quantizeLocation (see its comment).
  const { latitude, longitude, zoom } = quantizeLocation(latitudeRaw, longitudeRaw, zoomRaw)
  const hd = useAtomValue(geHiDpiTilesAtom)
  const [items, setItems] = useState<{ dateMs: number; label: string }[]>([])
  // The dates the ancestors of this node list and this node does not: a
  // selected date found only there means the view zoomed in past the
  // imagery's own levels (the protocol would climb to it and upscale), which
  // is when the timeline snaps the date to this level's newest capture on or
  // before it. A date listed nowhere up the chain (a sharp capture, seen from
  // a coarse zoom) is kept, and the protocol draws the newest mosaic on or
  // before it. The ancestors' packets were loaded by the walk to this node,
  // so reading them costs no request.
  const [coarserDates, setCoarserDates] = useState<Set<number>>(() => new Set())
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    // Disabled (no timeline view lists Google Earth): no database requests.
    if (!enabled) { setItems([]); setCoarserDates(new Set()); setLoading(false); return }
    let cancelled = false
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        const ge = getGe()
        await ge.ready()
        const level = geKeyholeLevelForZoom(zoom, hd)
        const { path } = ge.keyholePathAtLngLat(longitude, latitude, level)
        const dated = await ge.getDatesForPath(path)
        if (cancelled) return
        // packed === 0 is the "current default imagery, no history" sentinel
        // (see ge-historical.js's _computeDatesForPath) — not a real date.
        const mapped = (dated as GeDate[])
          .filter((d) => d.packed)
          .map((d) => ({
            dateMs: Date.UTC(d.year, d.month - 1, d.day),
            label: `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`,
          }))
          .sort((a, b) => a.dateMs - b.dateMs)
        const own = new Set(mapped.map((d: { dateMs: number }) => d.dateMs))
        const above = new Set<number>()
        for (let up = 1; path.length - up >= 2; up++) {
          const anc = await ge.getDatesForPath(path.slice(0, path.length - up))
          for (const d of anc as GeDate[]) {
            if (!d.packed) continue
            const ms = Date.UTC(d.year, d.month - 1, d.day)
            if (!own.has(ms)) above.add(ms)
          }
        }
        if (cancelled) return
        setItems(mapped)
        setCoarserDates(above)
        setLoading(false)
      } catch {
        if (!cancelled) setLoading(false)
      }
    }, LOCAL_DATES_DEBOUNCE_MS)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [latitude, longitude, zoom, hd, enabled])

  return { items, coarserDates, loading }
}

/**
 * Plain (non-hook) equivalent of useGeHistoricalDates, filtered to a date
 * range — used by export-multi (lib/export-multi.ts) to enumerate every
 * real GE Historical capture within [startMs, endMs] at a location, outside
 * of a mounted component.
 */
export async function listGeHistoricalTicksInRange(
  latitude: number, longitude: number, zoom: number, startMs: number, endMs: number,
): Promise<{ dateMs: number; label: string }[]> {
  const ge = getGe()
  await ge.ready()
  // The caller's zoom is the tile zoom of its own 256 px build, so the
  // level is read as is, not through geKeyholeLevelForZoom.
  const level = Math.max(1, Math.min(23, Math.round(zoom)))
  const { path } = ge.keyholePathAtLngLat(longitude, latitude, level)
  const dated = await ge.getDatesForPath(path)
  return (dated as GeDate[])
    .filter((d) => d.packed)
    .map((d) => ({
      dateMs: Date.UTC(d.year, d.month - 1, d.day),
      label: `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`,
    }))
    .filter((t: { dateMs: number }) => t.dateMs >= startMs && t.dateMs <= endMs)
    .sort((a: { dateMs: number }, b: { dateMs: number }) => a.dateMs - b.dateMs)
}

const GE_FALLBACK_ATTRIBUTION = "Imagery © Google"

/** Real, current-tile attribution for GE Historical — Google's own dbRoot
 *  ships a providerId → copyright table (see registerGEHistorical's
 *  getProviderCopyright, reverse-engineered from Open GEE's own
 *  dbroot_v2.proto/CesiumJS's GoogleEarthEnterpriseMetadata, both of which
 *  confirm this exact field), and each dated tile from getDatesForPath
 *  already carries which provider id captured IT specifically — so unlike
 *  the generic static "Imagery © Google" previously used everywhere, this
 *  resolves to the real capturing provider (e.g. "Google Earth - CNES /
 *  Airbus") for the tile actually on screen, and updates as the view pans
 *  or a different historical date is picked. Falls back to the generic
 *  string while loading, on any failure, or if this particular tile/date
 *  has no provider info (dbRoot doesn't cover every provider it lists a
 *  historical tile for). */
export function useGeHistoricalDynamicAttribution(latitudeRaw: number, longitudeRaw: number, zoomRaw: number, dateMs: number): string {
  const { latitude, longitude, zoom } = quantizeLocation(latitudeRaw, longitudeRaw, zoomRaw)
  const hd = useAtomValue(geHiDpiTilesAtom)
  const [attribution, setAttribution] = useState(GE_FALLBACK_ATTRIBUTION)

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const ge = getGe()
        await ge.ready()
        const level = geKeyholeLevelForZoom(zoom, hd)
        const { path } = ge.keyholePathAtLngLat(longitude, latitude, level)
        const dated = await ge.getDatesForPath(path)
        if (cancelled || !dated.length) return
        // dated is newest-first (see _computeDatesForPath) — a fine default
        // when dateMs isn't known yet; otherwise pick the closest packed
        // (real) date, same nearest-match spirit as useResolvedWaybackRelease.
        let best = dated[0]
        if (dateMs) {
          let bestDist = Infinity
          for (const d of dated) {
            if (!d.packed) continue
            const dist = Math.abs(Date.UTC(d.year, d.month - 1, d.day) - dateMs)
            if (dist < bestDist) { bestDist = dist; best = d }
          }
        }
        const copyright = best.provider ? ge.getProviderCopyright(best.provider) : null
        if (!cancelled) setAttribution(copyright ? `Google Earth - ${copyright}` : GE_FALLBACK_ATTRIBUTION)
      } catch {
        if (!cancelled) setAttribution(GE_FALLBACK_ATTRIBUTION)
      }
    }, LOCAL_DATES_DEBOUNCE_MS)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [latitude, longitude, zoom, dateMs, hd])

  return attribution
}
