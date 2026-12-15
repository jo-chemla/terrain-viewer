import { useEffect } from "react"
import { stateField, type AppStateUpdater } from "./app-state"
import { viewFieldName, type ViewId } from "./grid-layouts"
import { atom, useAtom, useSetAtom } from "jotai"
import customSources from "./custom-sources.json"
import { allmapsMeta, ALLMAPS_API } from "./coverage-overlays"
import { QMS_API, qmsDetailToBasemap, type QmsDetail } from "./qms"
import { eliLayerAsBasemap } from "./eli-timeline"
import { catalogPickRequestAtom, catalogBasemap } from "./timeline-catalogs"
import { glihtTemplate } from "./gliht-kmz"
import { customTerrainSourcesAtom, customBasemapSourcesAtom, type CustomTerrainSource, type CustomBasemapSource } from "./settings-atoms"
import { withRasterBasemapOn } from "./raster-auto-on"
import { allmapsItemId } from "./catalog-item-ref"

/**
 * "Use this source for view A" from the coverage click modal (see
 * CoverageOverlayLayer). The modal lives inside a map view with no access to
 * the URL state, so it posts a request here and the control panel, which
 * owns setState, applies it: library entries are added to the BYOD list
 * first, Editor Layer Index layers are turned into a basemap the same way
 * the ELI search panel does, then the view-A field is pointed at the id.
 */
export const coverageUseRequestAtom = atom<{ overlay: string; nonce: number; side?: ViewId } | null>(null)

/** Which side of the app an overlay id selects. */
export const coverageUseKind = (overlay: string): "terrain" | "basemap" | null =>
  overlay === "mapterhorn" || overlay.startsWith("lib:") || overlay.startsWith("terrain:") ? "terrain"
  : overlay.startsWith("gliht:") || overlay.startsWith("blib:") || overlay.startsWith("basemap:") || overlay.startsWith("eli:") || overlay.startsWith("allmaps:") || overlay.startsWith("qms:") || overlay.startsWith("catalog:") || overlay.startsWith("catalog-basemap:") || overlay.startsWith("catalog-overlay:") ? "basemap"
  : null

/** Overlay-role sources stack on the active basemap (overlayBasemapIds)
 *  instead of replacing it: selecting one as the basemap would point the
 *  picker at an id its list does not contain and look like nothing happened. */
export function activateBasemapSource(
  setState: AppStateUpdater,
  source: Pick<CustomBasemapSource, "id" | "role">,
  /** A view picked on a row's view grid: an overlay toggles on that view, a
   *  basemap becomes that view's (per-view basemaps on). */
  side?: ViewId,
) {
  if (source.role === "overlay") {
    const field = !side || side === "A" ? "overlayBasemapIds" : `overlayBasemapIds${side}`
    setState((prev) => {
      const ids = stateField<string[]>(prev, field) ?? []
      return withRasterBasemapOn(prev, { [field]: side && ids.includes(source.id) ? ids.filter((x) => x !== source.id) : ids.includes(source.id) ? ids : [...ids, source.id] })
    })
  } else if (side && side !== "A") {
    setState((prev) => withRasterBasemapOn(prev, { [viewFieldName(side, "basemapSource", true)]: source.id, basemapPerView: true }))
  } else {
    setState((prev) => withRasterBasemapOn(prev, { basemapSource: source.id, basemapSourceA: source.id }))
  }
}

/** `<campaign>:<1 per cell | 0 one KMZ>:<w,s,e,n>` (the G-LiHT coverage
 *  overlay's use id, lib/coverage-overlays.ts) as an overlay source. */
export function glihtCampaignOverlay(key: string): CustomBasemapSource | null {
  const [campaign, cells, bbox] = key.split(":")
  if (!campaign || !/^[A-Za-z0-9_.-]+$/.test(campaign)) return null
  const b = bbox?.split(",").map(Number)
  return {
    id: `gliht-${campaign}`, name: `G-LiHT ${campaign} DTM (greyscale elevation, NASA KMZ)`,
    url: glihtTemplate(campaign, { cells: cells === "1" }), type: "tms", role: "overlay", stack: "top", opacity: 100,
    minzoom: 10, maxzoom: 19, ...(b?.length === 4 && b.every(Number.isFinite) ? { bounds: b as [number, number, number, number] } : {}),
    resolutionM: 1,
    description: "NASA Goddard G-LiHT airborne LiDAR: the campaign's DTM KMZ read in place (gliht://). The grey is the 1 m bare-earth elevation, stretched from the campaign's minimum (black) to about its 99.9th percentile (white), not a hillshade. glihtdata.gsfc.nasa.gov sends no CORS header: use a CORS-unblocking browser extension, or set Settings > G-LiHT address to the tile service's /proxy/gliht.",
    infoUrl: `https://glihtdata.gsfc.nasa.gov/files/G-LiHT/${campaign}/`,
    attribution: "NASA Goddard G-LiHT (Cook et al. 2013)", licenseName: "Public domain (NASA)",
  }
}

export function useCoverageUseRequest(setState: AppStateUpdater) {
  const [request, setRequest] = useAtom(coverageUseRequestAtom)
  const setTerrains = useSetAtom(customTerrainSourcesAtom)
  const [basemaps, setBasemaps] = useAtom(customBasemapSourcesAtom)
  const setCatalogPick = useSetAtom(catalogPickRequestAtom)

  useEffect(() => {
    if (!request) return
    setRequest(null)
    const { overlay, side } = request
    const [kind, ...rest] = overlay.split(":")
    const key = rest.join(":")

    if (overlay === "mapterhorn") { setState({ sourceA: "mapterhorn" }); return }
    // A historical catalog item (its footprint on the map): the timeline
    // panel holds the tick and puts it on the view.
    if (kind === "catalog") { setCatalogPick({ ref: key, nonce: Date.now(), side }); return }
    // A catalog item from the text search: its basemap on the view, or
    // (catalog-overlay) stacked on top of the current basemap as an overlay.
    if (kind === "catalog-basemap" || kind === "catalog-overlay") {
      const found = catalogBasemap(key)
      if (!found) return
      const src: CustomBasemapSource = kind === "catalog-overlay" ? { ...found, role: "overlay", stack: "top", opacity: found.opacity ?? 100, transient: false } : found
      // An entry the user already keeps stays theirs (its name, opacity and
      // capture date, and not transient again): only its slot follows the pick.
      setBasemaps((prev) => (prev.some((x) => x.id === src.id) ? prev.map((x) => (x.id === src.id ? { ...src, ...(x.transient ? {} : x), role: src.role, stack: src.stack ?? x.stack, transient: x.transient ? src.transient : false } : x)) : [...prev, src]))
      activateBasemapSource(setState, src, side)
      return
    }
    if (kind === "terrain") { setState({ sourceA: key }); return }
    if (kind === "basemap") {
      // Built-in ids (esri, google, ...) are not in the custom list: plain basemaps.
      activateBasemapSource(setState, basemaps.find((x) => x.id === key) ?? { id: key })
      return
    }
    if (kind === "lib") {
      const s = (customSources.SAMPLE_TERRAIN_SOURCES as CustomTerrainSource[]).find((x) => x.id === key)
      if (!s) return
      setTerrains((prev) => (prev.some((x) => x.id === key) ? prev : [...prev, s]))
      setState({ sourceA: key })
      return
    }
    if (kind === "blib") {
      const s = (customSources.SAMPLE_BASEMAPS_SOURCES as CustomBasemapSource[]).find((x) => x.id === key)
      if (!s) return
      setBasemaps((prev) => (prev.some((x) => x.id === key) ? prev : [...prev, s]))
      activateBasemapSource(setState, s)
      return
    }
    if (kind === "qms") {
      ;(async () => {
        const res = await fetch(`${QMS_API}${key}/`)
        if (!res.ok) throw new Error(`QMS service ${key}: ${res.status}`)
        const detail = (await res.json()) as QmsDetail
        const id = `custom-basemap-qms-${key}`
        const source: CustomBasemapSource = { id, ...qmsDetailToBasemap(detail), role: "basemap" }
        setBasemaps((prev) => (prev.some((x) => x.id === id) ? prev : [...prev, source]))
        activateBasemapSource(setState, source)
      })().catch((e) => console.error("[coverage] Use as basemap (QMS) failed:", e))
      return
    }
    if (kind === "allmaps") {
      // A georeferenced IIIF map: the annotation URL is the source, drawn by
      // Allmaps' warped layer (AllmapsOverlayLayer.tsx); always an overlay.
      const meta = allmapsMeta(key)
      // The map's one id, the same as its tick on the timeline (Allmaps or
      // David Rumsey catalog): its pill lands there (lib/catalog-item-ref.ts).
      const id = allmapsItemId(key)
      const source: CustomBasemapSource = {
        id, name: meta?.label ?? `Allmaps map ${key}`, url: `${ALLMAPS_API}/maps/${key}`, type: "iiif", role: "overlay", stack: "top",
        description: `Georeferenced IIIF map, Allmaps annotation ${key}${meta ? ` · ${meta.detail}` : ""}`,
        infoUrl: meta?.pageUrl ?? `https://viewer.allmaps.org/?url=${encodeURIComponent(`${ALLMAPS_API}/maps/${key}`)}`, provider: "allmaps",
        bounds: meta?.bounds,
      }
      setBasemaps((prev) => (prev.some((x) => x.id === id) ? prev : [...prev, source]))
      activateBasemapSource(setState, source)
      return
    }
    if (kind === "gliht") {
      // A NASA G-LiHT campaign from its coverage footprint: the DTM KMZ's
      // greyscale elevation through gliht:// (lib/gliht-protocol.ts).
      const source = glihtCampaignOverlay(key)
      if (!source) return
      setBasemaps((prev) => (prev.some((x) => x.id === source.id) ? prev : [...prev, source]))
      activateBasemapSource(setState, source, side)
      return
    }
    if (kind === "eli") {
      eliLayerAsBasemap(key)
        .then((source) => {
          setBasemaps((prev) => (prev.some((x) => x.id === source.id) ? prev : [...prev, source]))
          activateBasemapSource(setState, source)
        })
        .catch((e) => console.error("[coverage] Use as basemap failed:", e))
    }
  }, [request, setRequest, setState, setTerrains, basemaps, setBasemaps, setCatalogPick])
}
