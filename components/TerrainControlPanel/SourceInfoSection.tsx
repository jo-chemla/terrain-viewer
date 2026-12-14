import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import { SourceGridToggle } from "./controls-components"
import type React from "react"
import { useState, useCallback, useRef, useEffect, useMemo } from "react"
import type { MapRef } from "react-map-gl/maplibre"
import { Section, GroupHeading, SliderControl } from "./controls-components"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import {
  fetchSourceProvenance,
  type ProvenanceResult,
  type ProvenanceSourceKind,
} from "@/lib/source-provenance"
import { STATIC_BASEMAP_ATTRIBUTIONS, useEsriDynamicAttribution } from "@/lib/basemap-attribution"
import { useGeHistoricalDynamicAttribution } from "@/lib/ge-historical"
import { useBingDynamicAttribution } from "@/lib/bing"
import { useWaybackDynamicAttribution } from "@/lib/wayback"
import { resolveActiveHistoricalSource } from "@/lib/historical-sources"
import { SOURCE_CONFIG } from "./historical-timeline-panel"
import { BUILTIN_BASEMAP_OPTIONS } from "./raster-basemap-section"
import { GRID_LAYOUTS, viewFieldName, type GridLayoutId, type ViewId } from "@/lib/grid-layouts"
import { useAtomValue, useAtom, useSetAtom } from "jotai"
import { coverageInViewAtom, coverageGroupOfLeaf, overlapLabel, bboxOverlapStats, byOverlap, type OverlapStats } from "@/lib/coverage-in-view"
import { coverageUseRequestAtom } from "@/lib/use-coverage-use-request"
import { ExternalLink, ChevronDown, Maximize2, Info, ChevronsDownUp, ChevronsUpDown, Copy, Check } from "lucide-react"
import { allmapsTileUrl } from "@/lib/tile-service-urls"
import { ownTileUrl } from "@/lib/source-tile-urls"
import { pushToast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { coverageOverlaysAtom, coverageLoadingAtom, coverageCountsAtom, coverageGroups, coverageGainsIds, tickCoverageOverlaysAtom, type EliLike } from "@/lib/coverage-overlays"
import { HistoricalCatalogTree, catalogTreeKeys, catalogSearchText, useCatalogEntries, catalogLeafProgress, ItemCountBadge } from "./historical-catalog-tree"
import { footprintLeafItems } from "@/lib/catalog-progress"
import { searchLibrary } from "@/lib/library-search"
import { SourceMetadataDialog, TileUrlRows, useSourceInfoDialog } from "./source-metadata"
import { BuiltinSourceInfoDialog, hasBuiltinSourceInfo } from "./builtin-source-info"
import { TimelineOverlapFilters } from "./timeline-overlap-filters"
import { coverageVisibleAtom, coverageFootprintsDrawnAtom, coverageOutlineOnlyAtom, coverageLineWidthAtom, COVERAGE_LINE_WIDTH_MIN, COVERAGE_LINE_WIDTH_MAX, coverageHideEsriIn3dtiledAtom, timelineFootprintsAtom, timelineFollowViewportAtom, timelineWindowFilterAtom, coverageFoldsAtom, tickPicksKeepAtom, activeExtentsAtom, activeExtentIdsAtom, timelineItemOutlinesOnAtom, timelineShowUndatedAtom } from "@/lib/settings-atoms"
import { sourceFieldName } from "@/lib/grid-layouts"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { customBasemapSourcesAtom, customTerrainSourcesAtom, type CustomTerrainSource, type CustomBasemapSource } from "@/lib/settings-atoms"
import { catalogStatusAtom, catalogItemsAtom, catalogUndatedAtom, catalogPickRequestAtom, catalogTick, catalogBasemap, HISTORICAL_TREE_ROOTS, searchCatalogs, COVERAGE_ONLY_ENTRIES, timelineCatalogsAtom, type CatalogItem, type CatalogSearchResult, type UndatedCatalogItem } from "@/lib/timeline-catalogs"
import { Input } from "@/components/ui/input"
import { Search, X, Loader2 } from "lucide-react"
import { compareWithMapterhorn, formatRes } from "@/lib/mapterhorn-compare"
import { sourceGsd, gsdText } from "@/lib/gsd"
import { terrainKindOf } from "./sample-sources-modal"
import customSources from "@/lib/custom-sources.json"
import { SourceCite, hasCitation } from "./source-cite"
import { findDatedImagery } from "@/lib/dated-imagery"
import { BUILTIN_TERRAIN_SOURCES } from "@/lib/terrain-sources"
import { Tip } from "@/components/ui/tooltip"

const SAMPLE_TERRAIN_BY_ID: Record<string, CustomTerrainSource> = Object.fromEntries(
  (customSources.SAMPLE_TERRAIN_SOURCES as CustomTerrainSource[]).map((s) => [s.id, s]),
)
const TERRAIN_SERVING: Record<string, string> = {
  "wms-raw": "WMS / WCS / ImageServer, raw Float32 decoded in the browser",
  terrainrgb: "XYZ tiles, Terrain-RGB", terrarium: "XYZ tiles, Terrarium", cog: "Cloud Optimized GeoTIFF",
  "cog-local": "Local COG file", vrt: "VRT via titiler", tilejson: "TileJSON", stac: "STAC", mosaicjson: "MosaicJSON",
}
const hostOf = (u: string) => u.replace(/^[a-z]+:\/\/\/vsicurl\//i, "").replace(/^WMS:/i, "").replace(/^https?:\/\//, "").split(/[/?]/)[0]
const PROVIDER_SHORT: Record<string, string> = { qms: "QMS", eli: "ELI", allmaps: "Allmaps" }

/** A catalog row's tile URL: a tick or hit whose basemap has a public
 *  address (a georeferenced IIIF map through Allmaps' tile server, a Map
 *  Warper or Wikimaps template, a WMS...), or an Allmaps footprint
 *  ("allmaps:<map id>"). */
function catalogRowTileUrl(ref: string | undefined, overlay?: string): string | undefined {
  const b = ref ? catalogBasemap(ref) : undefined
  const own = b ? ownTileUrl(b, "raster").value : null
  if (own) return own
  const m = overlay ? /^allmaps:([0-9a-f]{16})$/.exec(overlay) : null
  return m ? allmapsTileUrl(`https://annotations.allmaps.org/maps/${m[1]}`) : undefined
}

/** Copies a catalog row's tile URL. */
const CopyTileUrlButton: React.FC<{ url: string }> = ({ url }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      pushToast({ key: "clipboard", tone: "alert", title: "Could not copy to the clipboard", body: "The browser refused the write. Select the text and copy it by hand." })
    }
  }
  return (
    <Tip content={copied ? "Copied" : <span className="break-all">Copy the tile URL: {url}</span>}>
      <button aria-label="Copy the tile URL" type="button" className="cursor-pointer shrink-0 text-muted-foreground hover:text-foreground" onClick={copy}>
        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      </button>
    </Tip>
  )
}

/** What we know about a custom terrain source — for the shipped national
 *  datasets that is a lot more than an id: grid, DTM/DSM, how it compares to
 *  Mapterhorn, licence page, extent. A stored copy that predates a field
 *  falls back to the shipped sample definition of the same id. */
const CustomTerrainInfo: React.FC<{ source: CustomTerrainSource }> = ({ source }) => {
  const shipped = SAMPLE_TERRAIN_BY_ID[source.id]
  const merged = { ...shipped, ...source, resolutionM: source.resolutionM ?? shipped?.resolutionM, infoUrl: source.infoUrl ?? shipped?.infoUrl, bounds: source.bounds ?? shipped?.bounds, description: source.description || shipped?.description, citation: source.citation ?? shipped?.citation, doi: source.doi ?? shipped?.doi }
  const kind = terrainKindOf(merged.name)
  const cmp = compareWithMapterhorn(merged)
  const VERDICT: Record<string, string> = { new: "not in Mapterhorn", finer: "finer than Mapterhorn", bareearth: "bare-earth model where Mapterhorn has the GLO-30 surface", same: "same grid as Mapterhorn", coarser: "coarser than Mapterhorn" }
  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
    <div className="flex items-start justify-between gap-3 text-xs"><span className="text-muted-foreground shrink-0">{k}</span><span className="text-right min-w-0 break-words">{v}</span></div>
  )
  const gsd = sourceGsd(merged)
  return (
    <div className="px-2 py-1.5 rounded bg-muted/50 space-y-1">
      <div className="text-xs font-medium break-words">{merged.name}</div>
      {kind && <Row k="Model" v={`${kind.label} — ${kind.title.split(":")[1]?.trim() ?? kind.title}`} />}
      {merged.resolutionM !== undefined ? (
        <Row k="Resolution" v={cmp ? `${formatRes(cmp.ours)}${cmp.verdict === "same" ? "" : ` vs ${formatRes(cmp.theirs)}`} · ${VERDICT[cmp.verdict]}` : formatRes(merged.resolutionM)} />
      ) : gsd ? <Row k="Resolution" v={`${gsdText(gsd)}, from the max zoom`} /> : null}
      <Row k="Served as" v={TERRAIN_SERVING[merged.type] ?? merged.type} />
      {(merged.minzoom !== undefined || merged.maxzoom !== undefined) && <Row k="Zoom" v={`${merged.minzoom ?? 0} – ${merged.maxzoom ?? "native"}`} />}
      {merged.bounds && <Row k="Extent" v={merged.bounds.map((b) => b.toFixed(1)).join(", ")} />}
      <Row k="Endpoint" v={<a href={merged.url.startsWith("http") ? merged.url : `https://${merged.url.replace(/^[a-z]+:\/\/\/vsicurl\//i, "")}`} target="_blank" rel="noopener noreferrer" className="underline">{hostOf(merged.url)}</a>} />
      {merged.infoUrl && (
        <Row k="Dataset page" v={<a href={merged.infoUrl} target="_blank" rel="noopener noreferrer" className="underline inline-flex items-center gap-1">{hostOf(merged.infoUrl)} <ExternalLink className="h-3 w-3" /></a>} />
      )}
      {hasCitation(merged) && <Row k="Cite" v={<SourceCite citation={merged.citation} doi={merged.doi} label={false} className="inline-flex flex-wrap items-center justify-end gap-x-1.5 min-w-0" />} />}
      <TileUrlGrid tileRef={{ kind: "terrain", source: merged }} />
      {merged.description && <p className="text-[11px] text-muted-foreground leading-snug pt-0.5">{merged.description}</p>}
    </div>
  )
}

/** A card's tile addresses: its own and the tile service's, copyable. */
const TileUrlGrid: React.FC<{ tileRef: React.ComponentProps<typeof TileUrlRows>["tileRef"] }> = ({ tileRef }) => (
  <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs pt-0.5">
    <TileUrlRows tileRef={tileRef} />
  </dl>
)

/** True for every basemap id whose real attribution is resolved dynamically
 *  (as opposed to a fixed string) — shared between the sidebar list below and
 *  the imperative live-push effect, so both agree on exactly which ids need
 *  it. */
function isDynamicBasemap(id: string): boolean {
  return id === "wayback" || id === "esri" || id === "ge-historical" || id === "bing"
}

function basemapLabel(id: string): string {
  return SOURCE_CONFIG[id]?.label ?? BUILTIN_BASEMAP_OPTIONS.find((o) => o.value === id)?.label ?? id
}

function sourceKindOf(sourceA: string): ProvenanceSourceKind | null {
  if (sourceA === "aws") return "aws"
  if (sourceA === "mapterhorn") return "mapterhorn"
  return null
}

const MOVE_DEBOUNCE_MS = 400

// The basemap actually on screen, on whichever side(s) — dynamic (real per-
// location/zoom, per-date for GE Historical, per-tile-date-range for Bing)
// for Esri/Wayback/GE Historical/Bing, static for every other basemap.
// Independent of terrain-vs-historical app mode: a raster basemap can be
// active in EITHER (it's just the only thing historical mode shows), so
// this renders whenever state.showRasterBasemap is on, alongside the
// terrain-provenance block above rather than instead of it.
const BasemapAttributionList: React.FC<{ state: AppState; mapRef: React.RefObject<MapRef | null> }> = ({ state, mapRef }) => {
  const customBasemaps = useAtomValue(customBasemapSourcesAtom)
  const customBasemapById = (id: string): CustomBasemapSource | undefined => customBasemaps.find((b) => b.id === id)
  const info = useSourceInfoDialog()
  // A built-in basemap or a dated source (Wayback, HLS, Google Earth
  // historical, Planet, EOX, Bing, a national series, a STAC catalog): no
  // record to edit, but its tile addresses at the view's date.
  const [builtinInfo, setBuiltinInfo] = useState<{ id: string; dateMs: number } | null>(null)
  // Every active view (A-F), not just A/B — generalizes the old fixed pair
  // the same way TerrainViewer.tsx's own perViewResolved does. "overlay"
  // always compares exactly 2 views regardless of state.gridLayout's own
  // value, same policy as everywhere else this distinction matters.
  const effectiveGridLayout: GridLayoutId = state.splitStyle === "overlay" ? "2x1" : (state.gridLayout ?? "2x1")
  const activeViews: ViewId[] = state.splitStyle !== "off" ? GRID_LAYOUTS[effectiveGridLayout].grid.flat() : ["A"]

  const activeSourceFor = (side: ViewId) => resolveActiveHistoricalSource(
    stateField<string>(state, viewFieldName(side, "basemapSource", state.basemapPerView))!,
    stateField<string>(state, viewFieldName(side, "historicalActiveSource", state.basemapPerView))!,
  )
  const dateFor = (side: ViewId) => stateField<number>(state, viewFieldName(side, "date", state.basemapPerView))!

  // Fixed eight calls (rules of hooks forbid a variable count) — cheap/
  // debounced regardless of which sides are actually active, same "call
  // unconditionally" convention the original A/B version already used.
  const esriAttribution = useEsriDynamicAttribution(state.lat, state.lng, state.zoom)
  const bingAttribution = useBingDynamicAttribution(state.lat, state.lng, state.zoom)
  const geAttributionA = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("A"))
  const geAttributionB = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("B"))
  const geAttributionC = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("C"))
  const geAttributionD = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("D"))
  const geAttributionE = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("E"))
  const geAttributionF = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("F"))
  const geAttributionG = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("G"))
  const geAttributionH = useGeHistoricalDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("H"))
  const geAttributionBySide: Record<ViewId, string> = {
    A: geAttributionA, B: geAttributionB, C: geAttributionC, D: geAttributionD, E: geAttributionE, F: geAttributionF, G: geAttributionG, H: geAttributionH,
  }
  // Wayback's own real per-RELEASE attribution — distinct from esriAttribution
  // above (which is a location-only "who covers this region today" lookup,
  // still correct for the plain LIVE "esri" basemap, but wrong for a
  // Wayback tick pinned to a past date: it used to resolve to the exact
  // same "today" value regardless of which historical date was picked).
  // Only for a shown view on Wayback that draws the basemap: each walks the
  // releases at the place.
  const waybackShownFor = (side: ViewId) =>
    (state.appMode === "historical" || state.showRasterBasemap) && activeViews.includes(side) && activeSourceFor(side) === "wayback"
  const waybackAttributionA = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("A"), waybackShownFor("A"))
  const waybackAttributionB = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("B"), waybackShownFor("B"))
  const waybackAttributionC = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("C"), waybackShownFor("C"))
  const waybackAttributionD = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("D"), waybackShownFor("D"))
  const waybackAttributionE = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("E"), waybackShownFor("E"))
  const waybackAttributionF = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("F"), waybackShownFor("F"))
  const waybackAttributionG = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("G"), waybackShownFor("G"))
  const waybackAttributionH = useWaybackDynamicAttribution(state.lat, state.lng, state.zoom, dateFor("H"), waybackShownFor("H"))
  const waybackAttributionBySide: Record<ViewId, { srcDesc: string; niceDesc: string }> = {
    A: waybackAttributionA, B: waybackAttributionB, C: waybackAttributionC, D: waybackAttributionD,
    E: waybackAttributionE, F: waybackAttributionF, G: waybackAttributionG, H: waybackAttributionH,
  }

  const textFor = (id: string, geAttribution: string, waybackAttribution: { srcDesc: string; niceDesc: string }) =>
    // Short "Provider (Source)" label only (e.g. "Maxar (WV03_VNIR)") — the
    // fuller NICE_DESC-style sentence read as too much noise in this list.
    id === "wayback" ? waybackAttribution.srcDesc
    : id === "esri" ? esriAttribution
    : id === "ge-historical" ? geAttribution
    : id === "bing" ? bingAttribution
    : STATIC_BASEMAP_ATTRIBUTIONS[id] ?? customBasemapById(id)?.attribution ?? "—"

  const activeA = activeSourceFor("A")
  const textA = textFor(activeA, geAttributionA, waybackAttributionA)

  // Pushes view A's resolved dynamic text directly onto the LIVE maplibre
  // source object (bypassing react-map-gl's <Source> entirely — see the
  // long comment on MapSources.tsx's wayback branch for why that
  // component's own `attribution` prop can never carry a value that changes
  // post-mount), then fires a synthetic 'sourcedata' event so the corner
  // AttributionControl actually redraws with it. Confirmed against
  // maplibre-gl-js's own source (attribution_control.ts): its _updateData
  // listener only recomputes when e.sourceDataType is 'metadata' or
  // 'visibility' (or a style-level event) — firing exactly that shape is
  // Map's normal PUBLIC fire() (Evented.fire, not a private method), so this
  // needs no undocumented API at all. Every other active view (B-F) isn't
  // covered — this component only ever receives view A's own ref, and
  // TerrainViewer.tsx only ever mounts ONE AttributionControl in the whole
  // grid anyway (on whichever view sits bottom-right); the sidebar list
  // below is unaffected either way since it reads these hooks' values
  // directly rather than through this imperative push.
  useEffect(() => {
    if (!isDynamicBasemap(activeA)) return
    const map = mapRef.current?.getMap()
    const source = map?.getSource("raster-basemap-source") as { attribution?: string } | undefined
    if (!map || !source || source.attribution === textA) return
    source.attribution = textA
    // Shaped like a real MapSourceDataEvent (dataType/sourceId/isSourceLoaded
    // included, not just the one field _updateData checks) so any OTHER
    // 'sourcedata' listener that destructures more of it — this app's own
    // applyTerrain effect (TerrainViewer.tsx) already tolerates a bare event
    // fine since it ignores the argument entirely, but a future listener
    // might not — sees a shape it can actually work with instead of a
    // half-real event.
    map.fire("sourcedata", { dataType: "source", sourceId: "raster-basemap-source", sourceDataType: "metadata", isSourceLoaded: true })
  }, [mapRef, activeA, textA])

  if (!state.showRasterBasemap) return <p className="text-xs text-muted-foreground">Raster basemap off: no basemap attribution to show.</p>

  // The dynamic hooks' own return values are self-contained strings meant to
  // stand alone (e.g. the map corner, with no adjacent label) — "Esri - Vantor",
  // "Google Earth - CNES / Airbus". This table already names the source in
  // its own left-hand column, so repeating it in the value column too just
  // reads as noise; strip it here only, not from textFor's return value
  // itself (still used as-is for the corner-attribution push above).
  const stripSourcePrefix = (text: string) => text.replace(/^(Esri|Google Earth) - /, "")

  const row = (id: string, geAttribution: string, waybackAttribution: { srcDesc: string; niceDesc: string }, prefix: string, dateMs: number) => {
    const custom = customBasemapById(id)
    // A provider prefix on the left: the index it came from (QMS, ELI,
    // Allmaps) or a library name's "FRA - IGN …" country code.
    const fullName = custom?.name ?? basemapLabel(id)
    const codeMatch = !custom?.provider ? fullName.match(/^([A-Z]{2,4}) - (.+)$/) : null
    const providerShort = custom?.provider ? PROVIDER_SHORT[custom.provider] ?? custom.provider : codeMatch ? codeMatch[1] : null
    const name = codeMatch ? codeMatch[2] : fullName
    const gsd = custom ? sourceGsd(custom, state.lat) : null
    // A built-in dated source (HLS) carries its citation in the registry.
    const cite = custom ?? findDatedImagery(id)
    const builtinKnown = !custom && hasBuiltinSourceInfo(id)
    return (
      <div key={prefix || "single"} className="px-2 py-1.5 rounded bg-muted/50 text-xs space-y-0.5">
        <div className="flex items-start gap-2">
          <span className="min-w-0 truncate" title={fullName}>{prefix}{providerShort && <span className="text-muted-foreground">{providerShort} · </span>}{name}</span>
          <span className="text-muted-foreground text-right flex-1 min-w-0 truncate">{stripSourcePrefix(textFor(id, geAttribution, waybackAttribution))}</span>
          {custom && (
            <Tooltip>
              <TooltipTrigger render={<Button size="icon" variant="ghost" className="h-5 w-5 shrink-0 cursor-pointer -my-0.5" onClick={() => info.open(custom.id)}><Info className="h-3.5 w-3.5" /></Button>} />
              <TooltipContent><p>Every field this source carries</p></TooltipContent>
            </Tooltip>
          )}
          {builtinKnown && (
            <Tooltip>
              <TooltipTrigger render={<Button size="icon" variant="ghost" className="h-5 w-5 shrink-0 cursor-pointer -my-0.5" aria-label={`${fullName}: tile URLs`} onClick={() => setBuiltinInfo({ id, dateMs })}><Info className="h-3.5 w-3.5" /></Button>} />
              <TooltipContent><p>Its tile URL and the tile service's</p></TooltipContent>
            </Tooltip>
          )}
        </div>
        {custom && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
            <span>{custom.type}{custom.role === "overlay" ? " overlay" : ""}</span>
            {gsd && <span>{gsdText(gsd)}</span>}
            {(custom.licenseName || custom.licenseUrl) && (
              custom.licenseUrl
                ? <a href={custom.licenseUrl} target="_blank" rel="noopener noreferrer" className="underline">{custom.licenseName || "licence"}</a>
                : <span>{custom.licenseName}</span>
            )}
            {custom.infoUrl && <a href={custom.infoUrl} target="_blank" rel="noopener noreferrer" className="underline inline-flex items-center gap-0.5">page <ExternalLink className="h-3 w-3" /></a>}
            {hasCitation(custom) && <SourceCite citation={custom.citation} doi={custom.doi} />}
          </div>
        )}
        {!custom && hasCitation(cite) && (
          <div className="text-[11px] text-muted-foreground"><SourceCite citation={cite!.citation} doi={cite!.doi} /></div>
        )}
      </div>
    )
  }

  // Dedup consecutive views that resolved to the exact same basemap id AND
  // the exact same resolved attribution TEXT (e.g. a 3x1 grid where B and C
  // both happen to be on plain ESRI World Imagery) — no reason to repeat an
  // identical attribution row per letter; the surviving row's prefix lists
  // every letter it covers instead of just one. Comparing the resolved text
  // itself means two views only ever collapse into one row when they'd
  // genuinely show the same line anyway (GE Historical's attribution varies
  // by capture date).
  const grouped: { ids: ViewId[]; source: string; ge: string; wayback: { srcDesc: string; niceDesc: string }; text: string }[] = []
  for (const side of activeViews) {
    const source = activeSourceFor(side)
    const ge = geAttributionBySide[side]
    const wayback = waybackAttributionBySide[side]
    const text = textFor(source, ge, wayback)
    const last = grouped[grouped.length - 1]
    if (last && last.source === source && last.text === text) last.ids.push(side)
    else grouped.push({ ids: [side], source, ge, wayback, text })
  }
  const infoSource = info.infoId ? customBasemapById(info.infoId) ?? null : null
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        Esri/Wayback, Google Earth and Bing resolve live for the current view; every other source is fixed. The info button opens every field a source carries.
      </p>
      {grouped.map((g) => row(g.source, g.ge, g.wayback, activeViews.length > 1 ? `${g.ids.join("/")}: ` : "", dateFor(g.ids[0])))}
      <BuiltinSourceInfoDialog info={builtinInfo} onClose={() => setBuiltinInfo(null)} />
      <SourceMetadataDialog source={infoSource} onClose={info.close} onFit={(s) => { const b = s.bounds; if (b) mapRef.current?.getMap()?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 600 }) }} />
    </div>
  )
}

/** The coverage tree, always open: Terrain (Mapterhorn, 3D and LiDAR, the
 *  library, your sources), Basemaps · Static (the community indexes: the
 *  Editor Layer Index, QMS, ArcGIS Online; the library, your basemaps) and
 *  Basemaps · Historical, the timeline's catalogs tree (historical-catalog-
 *  tree.tsx, the same one the timeline's Catalogs select shows). A group
 *  checkbox takes the whole group; a master switch hides every footprint at
 *  once, the selection kept. Every group starts folded; what the user opens
 *  is kept across sessions (coverageFoldsAtom). One filter box on top runs
 *  over all three (terrain, static basemaps, historical catalogs) with the
 *  Library's matcher (lib/library-search.ts: separators ignored, typos
 *  tolerated, exact matches first across the whole list): while it holds
 *  text the groups with a match are open and the rest hidden. */
type CoverageGroupT = ReturnType<typeof coverageGroups>[number]
type CoverageLeafT = CoverageGroupT["leaves"][number]
const CoverageOverlayPicker: React.FC<{ mapRef: React.RefObject<MapRef | null>; state: AppState; setState?: SetAppState }> = ({ mapRef, state, setState }) => {
  const [selected, setSelected] = useAtom(coverageOverlaysAtom)
  const [visible, setVisible] = useAtom(coverageVisibleAtom)
  const [outlineOnly, setOutlineOnly] = useAtom(coverageOutlineOnlyAtom)
  const [lineWidth, setLineWidth] = useAtom(coverageLineWidthAtom)
  const [hideEsriIn3dtiled, setHideEsriIn3dtiled] = useAtom(coverageHideEsriIn3dtiledAtom)
  const [footprints, setFootprints] = useAtom(timelineFootprintsAtom)
  const [itemOutlines, setItemOutlines] = useAtom(timelineItemOutlinesOnAtom)
  const [follow, setFollow] = useAtom(timelineFollowViewportAtom)
  const [windowFilter, setWindowFilter] = useAtom(timelineWindowFilterAtom)
  const [showUndated, setShowUndated] = useAtom(timelineShowUndatedAtom)
  const [folds, setFolds] = useAtom(coverageFoldsAtom)
  const [picksKeep, setPicksKeep] = useAtom(tickPicksKeepAtom)
  const [activeExtents, setActiveExtents] = useAtom(activeExtentsAtom)
  const setActiveExtentIds = useSetAtom(activeExtentIdsAtom)
  const terrains = useAtomValue(customTerrainSourcesAtom)
  const basemaps = useAtomValue(customBasemapSourcesAtom)
  const [eliInView, setEliInView] = useState<EliLike[]>([])
  // The active views' sources' declared extents: their coverage leaves,
  // selected while the switch is on (and dashed on the map), released after.
  const effectiveGridLayout: GridLayoutId = state.splitStyle === "overlay" ? "2x1" : (state.gridLayout ?? "2x1")
  const activeViews: ViewId[] = state.splitStyle !== "off" ? GRID_LAYOUTS[effectiveGridLayout].grid.flat() : ["A"]
  const activeIds = useMemo(() => {
    if (!activeExtents) return [] as string[]
    const ids = new Set<string>()
    for (const side of activeViews) {
      const t = terrains.find((x) => x.id === stateField(state, sourceFieldName(side)))
      if (t?.bounds) ids.add(`terrain:${t.id}`)
      const bid = resolveActiveHistoricalSource(stateField<string>(state, viewFieldName(side, "basemapSource", state.basemapPerView))!, stateField<string>(state, viewFieldName(side, "historicalActiveSource", state.basemapPerView))!)
      const b = basemaps.find((x) => x.id === bid)
      if (b?.bounds) ids.add(`basemap:${b.id}`)
      for (const oid of stateField<string[]>(state, side === "A" ? "overlayBasemapIds" : `overlayBasemapIds${side}`) ?? []) {
        const o = basemaps.find((x) => x.id === oid)
        if (o?.bounds) ids.add(`basemap:${o.id}`)
      }
    }
    return [...ids].sort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeExtents, activeViews.join(","), terrains, basemaps, state])
  const activeKey = activeIds.join(",")
  const prevActiveRef = useRef<string[]>([])
  useEffect(() => {
    const prev = prevActiveRef.current
    prevActiveRef.current = activeIds
    setActiveExtentIds(activeIds)
    const gone = prev.filter((id) => !activeIds.includes(id))
    setSelected((cur) => {
      const next = cur.filter((id) => !gone.includes(id))
      for (const id of activeIds) if (!next.includes(id)) next.push(id)
      return next.length === cur.length && next.every((id, i) => id === cur[i]) ? cur : next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])
  const isOpenKey = (key: string, fallback = false) => folds[key] ?? fallback
  // ELI leaves follow the view (the package is lazy: its locator, names and
  // boxes without polygons, 580 kB raw and 78 kB gzip, loads once the group
  // is opened; each footprint then fetches its own polygon, lib/eli-geometry.ts).
  // Also wanted when the group's own box is ticked while folded (eliArmed:
  // the leaves load, then all get selected), and when stored overlays
  // already name ELI layers (their footprints need the index).
  const [eliArmed, setEliArmed] = useState(false)
  const [query, setQuery] = useState("")
  const q = query.trim()
  // A search that names the ELI group loads its leaves, as opening it does.
  const [eliSearched, setEliSearched] = useState(false)
  const eliWanted = isOpenKey("cov:eli") || eliArmed || eliSearched || selected.some((id) => id.startsWith("eli:"))
  useEffect(() => {
    if (!eliArmed || !eliInView.length) return
    setEliArmed(false)
    setMany(eliInView.filter((l) => l.countryCodes.length > 0).map((l) => `eli:${l.id}`), true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eliArmed, eliInView])
  useEffect(() => {
    if (!eliWanted) return
    const map = mapRef.current?.getMap()
    if (!map) return
    let cancelled = false
    import("@osm-editor-kit/maplibre-editor-layer-index").then((eli) => {
      if (cancelled) return
      const rows = eli.layersInViewport(map.getBounds(), { includeWorldwide: false })
        .sort((a, b) => (a.best ? 0 : 1) - (b.best ? 0 : 1) || a.name.localeCompare(b.name))
      setEliInView(rows)
      // The locator rows carry no address: each layer's attribution page
      // (its info link) is in the detail shards, loaded for these rows only.
      // Until 2026-12-03 this read r.attributionUrl off the locator row, which
      // never has it, so no ELI entry had an info link.
      return eli.ensureDetailsForLayers(rows).then(() => {
        if (cancelled) return
        const info = new Map(eli.hydrateLayers(rows).map((l) => [l.id, l.attributionUrl]))
        setEliInView(rows.map((r) => ({ ...r, infoUrl: info.get(r.id) || undefined })))
      })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [eliWanted, mapRef, state.lat, state.lng, state.zoom])
  const groups = useMemo(() => coverageGroups({ terrains, basemaps, eliInView }), [terrains, basemaps, eliInView])
  const set = new Set(selected)
  // A user tick: switching a footprint on also turns the master switch on.
  const tickSelected = useSetAtom(tickCoverageOverlaysAtom)
  const setMany = (ids: string[], on: boolean) => tickSelected((prev) => {
    const next = new Set(prev)
    for (const id of ids) on ? next.add(id) : next.delete(id)
    return [...next]
  })
  const timelineCatalogs: string[] = state.timelineCatalogs ?? []
  // The historical catalogs ticked here: their items' footprints are drawn
  // under the same master switch, so a catalog switched on turns it on.
  // The items are drawn by "Items' footprints", which goes on too.
  const setTimelineCatalogs = (ids: string[]) => {
    setState?.({ timelineCatalogs: ids })
    if (!coverageGainsIds(timelineCatalogs, ids)) return
    if (!visible) setVisible(true)
    if (!footprints) setFootprints(true)
  }
  // The two layer switches draw under the master switch: turning one on
  // turns the master on.
  const switchLayerOn = (setter: (v: boolean) => void) => (on: boolean) => {
    setter(on)
    if (on && !visible) setVisible(true)
  }
  // The styling controls only show while the master is on: dimmed otherwise.
  const dimWhenHidden = visible ? "" : "opacity-50"
  const leavesOf = (g: (typeof groups)[number]): (typeof g.leaves) => [...g.leaves, ...groups.filter((c) => c.parent === g.key).flatMap(leavesOf)]
  // Spinners: a leaf fetching its footprints, every group above it, and the
  // section; the historical section while any of its catalogs is at work.
  const coverageLoading = useAtomValue(coverageLoadingAtom)
  const coverageCounts = useAtomValue(coverageCountsAtom)
  const catalogStatus = useAtomValue(catalogStatusAtom)
  const catalogLoading = catalogStatus.loading
  const leafLoading = (id: string) => set.has(id) && !!coverageLoading[id]
  const groupLoading = (g: (typeof groups)[number]) => leavesOf(g).some((l) => leafLoading(l.id))
  // The item count on the right of a Terrain or Static header: the
  // footprints of the leaves on below it ("42/42+" while one still loads).
  const footprintItems = (leaves: CoverageLeafT[]) => leaves.map((l) => footprintLeafItems(set.has(l.id), leafLoading(l.id), coverageCounts[l.id]))
  const spinner = <Loader2 className="h-3 w-3 animate-spin text-muted-foreground shrink-0" />
  // Opt-in leaves (the 3DTiled large footprints and by-set leaves) are left
  // off by a group or section tick, unless the group holds nothing else: a
  // box reads as ticked once every other leaf is on, and unticking clears all.
  const autoLeaves = (leaves: CoverageLeafT[]) => { const auto = leaves.filter((l) => !l.optIn); return auto.length ? auto : leaves }
  const renderGroup = (g: (typeof groups)[number], depth: number) => {
    const leaves = leavesOf(g)
    const on = leaves.filter((l) => set.has(l.id)).length
    const all = autoLeaves(leaves).every((l) => set.has(l.id))
    const isOpen = search ? true : isOpenKey(`cov:${g.key}`)
    const mixed = g.leaves.some((l) => l.color !== g.color)
    const children = groups.filter((c) => c.parent === g.key && (!search || search.has(c)))
    const shownLeaves = search ? g.leaves.filter((l) => search.leaves.has(`${g.key}\u0000${l.id}`)) : g.leaves
    return (
      <div key={g.key} className={depth ? "pl-[21px] min-w-0" : "min-w-0"}>
        <div className="flex items-center gap-1.5 py-0.5 min-w-0">
          <button type="button" className="cursor-pointer text-muted-foreground hover:text-foreground p-0.5 shrink-0" aria-label={isOpen ? "Collapse" : "Expand"}
            onClick={() => setFolds((prev) => ({ ...prev, [`cov:${g.key}`]: !isOpen }))}>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? "" : "-rotate-90"}`} />
          </button>
          <Checkbox id={`cov-g-${g.key}`} checked={all && leaves.length > 0} indeterminate={!all && on > 0} disabled={leaves.length === 0 && !(g.key === "eli" && !eliWanted)}
            onCheckedChange={(v) => {
              // ELI folded and not loaded yet: ticking the group loads the index for the view and selects what it lists.
              if (g.key === "eli" && !leaves.length) { if (v === true) { setEliArmed(true); setFolds((prev) => ({ ...prev, "cov:eli": true })) }; return }
              setMany((v === true ? autoLeaves(leaves) : leaves).map((l) => l.id), v === true)
            }} className="cursor-pointer" />
          {!mixed && !children.length && <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: g.color }} />}
          {groupLoading(g) && spinner}
          <Label htmlFor={`cov-g-${g.key}`} className="text-[10px] uppercase tracking-wide text-muted-foreground cursor-pointer block truncate flex-1 min-w-0" title={g.note ? `${g.label}: ${g.note}` : g.label}>{g.label}</Label>
          <ItemCountBadge leaves={footprintItems(leaves)} />
        </div>
        {isOpen && (
          <>
            {shownLeaves.length > 0 && (
              <div className="pl-[42px] space-y-0.5 min-w-0">
                {/* A row never grows past the tree (ui-overflow-rules): the
                    label shrinks and truncates, the detail takes what is
                    left, and the zoom button keeps the right edge. */}
                {shownLeaves.map((l) => (
                  <div key={l.id} className="flex items-center gap-1.5 min-w-0">
                    <Checkbox id={`cov-${l.id}`} checked={set.has(l.id)} onCheckedChange={(v) => setMany([l.id], v === true)} className="cursor-pointer" />
                    {(mixed || children.length > 0) && <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: l.color }} />}
                    <Label htmlFor={`cov-${l.id}`} className="text-xs cursor-pointer block truncate min-w-0" title={l.label}>{l.label}</Label>
                    {leafLoading(l.id) && spinner}
                    {l.detail && <span className="text-[10px] text-muted-foreground truncate min-w-0 flex-1" title={l.detail}>{l.detail}</span>}
                    {l.bounds && (
                      <Tip content="Zoom to its extent"><button aria-label="Zoom to its extent" type="button" className="cursor-pointer ml-auto shrink-0 text-muted-foreground hover:text-foreground"
                        onClick={() => { const b = l.bounds!; mapRef.current?.getMap()?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 600 }) }}>
                        <Maximize2 className="h-3 w-3" />
                      </button></Tip>
                    )}
                  </div>
                ))}
              </div>
            )}
            {g.leaves.length === 0 && children.length === 0 && <p className="pl-[42px] text-xs text-muted-foreground italic">{g.key === "eli" && !eliWanted ? "Open to list the layers in view" : "None"}</p>}
            {children.map((c) => renderGroup(c, depth + 1))}
          </>
        )}
      </div>
    )
  }
  const terrainGroups = groups.filter((g) => g.section === "Terrain" && !g.parent)
  const staticGroups = groups.filter((g) => g.section === "Basemaps" && !g.parent && g.key !== "allmaps" && g.key !== "qms")
  // The search: one list of rows (every leaf of the two static trees, a
  // group that has no leaves yet by its name, every historical catalog),
  // matched in one pass so the exact-before-typos rule holds across all.
  const catalogEntries = useCatalogEntries(timelineCatalogs, HISTORICAL_TREE_ROOTS)
  const search = useMemo(() => {
    if (!q) return null
    const byKey = new Map(groups.map((g) => [g.key, g]))
    type Row = { kind: "leaf" | "group" | "cat"; key: string; text: string }
    const rows: Row[] = []
    const walk = (g: CoverageGroupT, path: string[]) => {
      const here = [...path, g.label]
      if (!g.leaves.length) rows.push({ kind: "group", key: g.key, text: here.join(" ") })
      for (const l of g.leaves) rows.push({ kind: "leaf", key: `${g.key}\u0000${l.id}`, text: [...here, l.label, l.detail].filter(Boolean).join(" ") })
      for (const c of groups) if (c.parent === g.key) walk(c, here)
    }
    for (const g of terrainGroups) walk(g, ["Terrain"])
    for (const g of staticGroups) walk(g, ["Basemaps", "Static"])
    for (const c of catalogEntries) rows.push({ kind: "cat", key: c.id, text: `Basemaps Historical ${catalogSearchText(c)}` })
    const hits = searchLibrary(rows, (r) => r.text, q)
    const leaves = new Set(hits.filter((h) => h.kind === "leaf").map((h) => h.key))
    const emptyGroups = new Set(hits.filter((h) => h.kind === "group").map((h) => h.key))
    const catalogs = new Set(hits.filter((h) => h.kind === "cat").map((h) => h.key))
    const has = (g: CoverageGroupT): boolean => emptyGroups.has(g.key) || g.leaves.some((l) => leaves.has(`${g.key}\u0000${l.id}`)) || groups.some((c) => c.parent === g.key && has(byKey.get(c.key)!))
    return { leaves, emptyGroups, catalogs, has, total: hits.length }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, groups, catalogEntries])
  const eliHit = !!search?.emptyGroups.has("eli")
  useEffect(() => { if (eliHit) setEliSearched(true) }, [eliHit])
  const shownTerrain = search ? terrainGroups.filter(search.has) : terrainGroups
  const shownStatic = search ? staticGroups.filter(search.has) : staticGroups
  // The historical root takes every catalog of the tree: the dated ones are
  // state.timelineCatalogs, the footprint-only ones (Allmaps, QMS) coverage
  // overlays; a catalog a browser cannot query (disabled) is left out.
  const allTimelineCatalogs = useAtomValue(timelineCatalogsAtom)
  const historicalTicks = allTimelineCatalogs.filter((c) => !c.disabled).map((c) => c.id)
  const historicalCov = COVERAGE_ONLY_ENTRIES.map((c) => c.id)
  const sectionState = (key: string): { on: number; total: number; all?: boolean; toggle: (on: boolean) => void } => {
    if (key === "Historical") {
      const on = historicalTicks.filter((id) => timelineCatalogs.includes(id)).length + historicalCov.filter((id) => set.has(id)).length
      return { on, total: historicalTicks.length + historicalCov.length, toggle: (v) => { setTimelineCatalogs(v ? [...new Set([...timelineCatalogs, ...historicalTicks])] : timelineCatalogs.filter((id) => !historicalTicks.includes(id))); setMany(historicalCov, v) } }
    }
    const leaves = (key === "Terrain" ? terrainGroups : staticGroups).flatMap(leavesOf)
    const auto = autoLeaves(leaves)
    const on = leaves.filter((l) => set.has(l.id)).length
    return { on, total: leaves.length, all: auto.length > 0 && auto.every((l) => set.has(l.id)), toggle: (v) => setMany((v ? auto : leaves).map((l) => l.id), v) }
  }
  // A section header: its fold, and a box that takes every leaf under it
  // (indeterminate while only some are on), so a whole section can be
  // switched without opening it.
  // The three roots (Terrain, Basemaps · Static, Basemaps · Historical) are
  // parted by a solid rule, heavier than the dashed ones the historical
  // tree draws between its own groups, so the levels read apart.
  const sectionLoading = (key: string) => key === "Historical"
    ? Object.entries(catalogLoading).some(([id, on]) => on && timelineCatalogs.includes(id)) || historicalCov.some(leafLoading)
    : (key === "Terrain" ? terrainGroups : staticGroups).some(groupLoading)
  // The historical rows' items, for the item count of the section header.
  const historicalLeafProgress = () => catalogEntries.map((c) => catalogLeafProgress(c, c.coverageOnly ? set.has(c.id) : timelineCatalogs.includes(c.id), catalogStatus, coverageLoading, coverageCounts))
  const sectionHeader = (key: string, label: string) => {
    const { on, total, all, toggle } = sectionState(key)
    const checked = all ?? (total > 0 && on === total)
    return (
      <div className={`flex w-full min-w-0 items-center gap-1 py-0.5 ${key === "Terrain" ? "" : "mt-1.5 border-t-2 pt-1.5"}`}>
        <button type="button" className="cursor-pointer text-muted-foreground hover:text-foreground p-0.5 shrink-0" aria-label={secOpen(key) ? "Collapse" : "Expand"} disabled={!!search} onClick={() => setFolds((prev) => ({ ...prev, [`sec:${key}`]: !(prev[`sec:${key}`] ?? true) }))}>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${secOpen(key) ? "" : "-rotate-90"}`} />
        </button>
        <Checkbox id={`cov-sec-${key}`} checked={checked} indeterminate={!checked && on > 0} disabled={total === 0} onCheckedChange={(v) => toggle(v === true)} className="cursor-pointer" />
        {sectionLoading(key) && spinner}
        <Label htmlFor={`cov-sec-${key}`} className="text-[11px] font-semibold uppercase tracking-wide text-foreground/80 cursor-pointer block truncate flex-1 min-w-0" title={label}>{label}</Label>
        <ItemCountBadge leaves={key === "Historical" ? historicalLeafProgress() : footprintItems((key === "Terrain" ? terrainGroups : staticGroups).flatMap(leavesOf))} />
      </div>
    )
  }
  // Expand all: the three sections and the four historical roots open,
  // every group and continent under them folded (one screen, not a wall).
  // Fold all: everything folded, the sections included.
  const expandKeys = ["sec:Terrain", "sec:Static", "sec:Historical", ...catalogTreeKeys(HISTORICAL_TREE_ROOTS, 0)]
  const deeperKeys = [...groups.map((g) => `cov:${g.key}`), ...catalogTreeKeys(HISTORICAL_TREE_ROOTS).filter((k) => !expandKeys.includes(k))]
  const allOpen = expandKeys.every((k) => (folds[k] ?? k.startsWith("sec:")) === true)
  const foldAll = (fold: boolean) => setFolds((prev) => ({ ...prev, ...Object.fromEntries(expandKeys.map((k) => [k, !fold])), ...Object.fromEntries(deeperKeys.map((k) => [k, false])) }))
  // Two folds of their own: the controls (the master switch and the flags),
  // then the catalogs (the three trees); Search results below is the third.
  // While searching, every section with a match is open (folds untouched).
  const secOpen = (key: string) => (search ? true : isOpenKey(`sec:${key}`, true))
  const partHeader = (key: string, label: string, right?: React.ReactNode) => (
    <div className="flex items-center justify-between gap-2">
      <button type="button" className="flex items-center gap-1 cursor-pointer text-xs font-medium" onClick={() => setFolds((prev) => ({ ...prev, [`sec:${key}`]: !(prev[`sec:${key}`] ?? true) }))}>
        <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${(key === "catalogs" ? secOpen(key) : isOpenKey(`sec:${key}`, true)) ? "" : "-rotate-90"}`} />
        {label}
        {key === "catalogs" && ["Terrain", "Static", "Historical"].some(sectionLoading) && spinner}
      </button>
      {right}
    </div>
  )
  return (
    <div id="tour-coverage-overlays" className="space-y-1.5 scroll-mt-[100px] min-w-0">
      <div className="relative min-w-0">
        <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter terrain, basemaps and catalogs…" aria-label="Filter the coverage sources" className="h-7 pl-6 text-xs md:text-xs cursor-text" />
      </div>
      {partHeader("controls", "Controls", (
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted-foreground tabular-nums">{selected.length ? `${selected.length} shown` : "none"}</span>
          {selected.length > 0 && <button type="button" className="text-[11px] underline text-muted-foreground hover:text-foreground cursor-pointer" onClick={() => setSelected([])}>clear</button>}
        </div>
      ))}
      {isOpenKey("sec:controls", true) && <>
      {/* The switches that apply to every footprint and every catalog, above the tree. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        <Tooltip>
          <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={follow} onCheckedChange={setFollow} className="cursor-pointer scale-75 origin-left" />Follow the view</label>} />
          <TooltipContent><p>Off: the catalogs are not asked again as the map moves, so the historical items stay as they are; on again asks them for the current view</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={windowFilter} onCheckedChange={setWindowFilter} className="cursor-pointer scale-75 origin-left" />Within the timeline window</label>} />
          <TooltipContent><p>Only items dated within the timeline's current window (STAC searches pass it to the server); the catalogs are asked again when this changes</p></TooltipContent>
        </Tooltip>
        {windowFilter && (
          <Tooltip>
            <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={showUndated} onCheckedChange={setShowUndated} className="cursor-pointer scale-75 origin-left" />Unknown dates too</label>} />
            <TooltipContent><p>With the window filter on, also the items with no known date (a map with no year): their footprints and list rows. Off: only items dated within the window</p></TooltipContent>
          </Tooltip>
        )}
        <TimelineOverlapFilters className="w-full" />
        <Tooltip>
          <TooltipTrigger render={<label className={`flex items-center gap-1.5 cursor-pointer ${dimWhenHidden}`}><Switch checked={outlineOnly} onCheckedChange={setOutlineOnly} className="cursor-pointer scale-75 origin-left" />Outlines only</label>} />
          <TooltipContent><p>No fill, borders twice as bold</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={picksKeep} onCheckedChange={setPicksKeep} className="cursor-pointer scale-75 origin-left" />Picks join my sources</label>} />
          <TooltipContent><p>On: a timeline pick is added to your basemaps as well as set on the view. Off: it only becomes the view's basemap, listed nowhere else</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={footprints} onCheckedChange={switchLayerOn(setFootprints)} className="cursor-pointer scale-75 origin-left" />Items' footprints</label>} />
          <TooltipContent><p>Every item the historical catalogs found for the view, drawn as an outline in its catalog's colour</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={itemOutlines} onCheckedChange={setItemOutlines} className="cursor-pointer scale-75 origin-left" />Timeline items' outlines</label>} />
          <TooltipContent><p>The catalog items in the timeline's window outlined on the map, in their catalog's colour; the one under the pointer on the timeline is drawn bolder. Independent of the coverage switch</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<label className="flex items-center gap-1.5 cursor-pointer"><Switch checked={activeExtents} onCheckedChange={switchLayerOn(setActiveExtents)} className="cursor-pointer scale-75 origin-left" />Active sources' extents</label>} />
          <TooltipContent><p>The declared extents of the sources on the views (terrain, basemap, overlays), dashed; a source row shows z≥N while the view is below the zoom it serves</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<label className={`flex items-center gap-1.5 cursor-pointer ${dimWhenHidden}`}><Switch checked={hideEsriIn3dtiled} onCheckedChange={setHideEsriIn3dtiled} className="cursor-pointer scale-75 origin-left" />Esri meshes not in 3DTiled</label>} />
          <TooltipContent><p>Leave out the Esri Integrated Mesh footprints whose service the 3DTiled aggregates already hold (about 1 220 of 1 730), so the two overlays together draw each mesh once</p></TooltipContent>
        </Tooltip>
      </div>
      <Tip content="Width of every footprint's outline, filled or hollow (doubled under Outlines only). Wide outlines let small footprints show from far away.">
        <div className={`min-w-0 ${dimWhenHidden}`}>
          <SliderControl label="Outline width" value={lineWidth} onChange={setLineWidth} min={COVERAGE_LINE_WIDTH_MIN} max={COVERAGE_LINE_WIDTH_MAX} step={0.5} decimals={1} suffix=" px" sliderId="coverage-line-width" />
        </div>
      </Tip>
      </>}
      {partHeader("catalogs", "Catalogs", (
        <Tooltip>
          <TooltipTrigger render={
            <button type="button" className="cursor-pointer shrink-0 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-accent-foreground inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-default" disabled={!!search} onClick={() => foldAll(allOpen)}>
              {allOpen ? <ChevronsDownUp className="h-3 w-3" /> : <ChevronsUpDown className="h-3 w-3" />}{allOpen ? "Fold all" : "Expand all"}
            </button>
          } />
          <TooltipContent><p>{allOpen ? "Fold the three sections" : "Open Terrain, Basemaps · Static and the historical tree's four groups, everything under them folded"}</p></TooltipContent>
        </Tooltip>
      ))}
      {secOpen("catalogs") && <div className="pl-1 space-y-0.5 min-w-0">
      {search && search.total === 0 && <p className="px-0.5 text-xs text-muted-foreground break-words">Nothing matches “{q}”.</p>}
      {shownTerrain.length > 0 && sectionHeader("Terrain", "Terrain")}
      {shownTerrain.length > 0 && secOpen("Terrain") && <div className="pl-1 min-w-0">{shownTerrain.map((g) => renderGroup(g, 0))}</div>}
      {shownStatic.length > 0 && sectionHeader("Static", "Basemaps · Static")}
      {shownStatic.length > 0 && secOpen("Static") && <div className="pl-1 min-w-0">{shownStatic.map((g) => renderGroup(g, 0))}</div>}
      {(!search || search.catalogs.size > 0) && sectionHeader("Historical", "Basemaps · Historical")}
      {(!search || search.catalogs.size > 0) && secOpen("Historical") && (
        <div className="pl-1 min-w-0">
          <HistoricalCatalogTree compact roots={HISTORICAL_TREE_ROOTS} selected={timelineCatalogs} onChange={setTimelineCatalogs} center={state.lng != null && state.lat != null ? [state.lng, state.lat] : undefined}
            filter={search ? { query: q, ids: search.catalogs } : undefined} />
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">Hover the map to list the sources covering a point; click a footprint for the dataset's page and to put it on the map.</p>
      </div>}
    </div>
  )
}

/** Everything the shown overlays and the checked catalogs hold for the
 *  view, live, as one tree: a block per group, best-matching footprint first
 *  (intersection over union with the view), the whole view or only what
 *  lies under its centre. The same rows the map's click modal gives,
 *  without clicking; one scroll for the whole list. */
/** A text search over the checked catalogs, wherever their items are (Map
 *  Warper, Wikimaps, David Rumsey through Allmaps, ArcGIS Online, QMS, the
 *  USGS quads, IGN and the national catalogs' layer names): "Cassini" finds
 *  the Cassini sheets outside the view. The field only; the hits are listed
 *  by CoverageInViewList in place of the view's rows. */
type TextSearchResult = CatalogSearchResult & { query: string }
const CatalogTextSearch: React.FC<{ state: AppState; result: TextSearchResult | null; onResult: (r: TextSearchResult | null) => void }> = ({ state, result, onResult }) => {
  const coverage = useAtomValue(coverageOverlaysAtom)
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const ctrlRef = useRef<AbortController | null>(null)
  const ids: string[] = [...(state.timelineCatalogs ?? []), ...COVERAGE_ONLY_ENTRIES.map((e) => e.id).filter((id) => coverage.includes(id))]
  const run = () => {
    const q = text.trim()
    if (q.length < 2) return
    ctrlRef.current?.abort()
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    setBusy(true)
    searchCatalogs(ids, q, ctrl.signal)
      .then((r) => { if (!ctrl.signal.aborted) onResult({ ...r, query: q }) })
      .finally(() => { if (ctrlRef.current === ctrl) setBusy(false) })
  }
  const clear = () => { ctrlRef.current?.abort(); setBusy(false); onResult(null); setText("") }
  return (
    <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); run() }}>
      <div className="relative flex-1">
        <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={ids.length ? `Search the ${ids.length} checked catalogs by name, anywhere` : "Check catalogs in the tree to search them"} disabled={!ids.length} className="h-7 pl-6 text-xs md:text-xs" />
      </div>
      <Tooltip>
        <TooltipTrigger render={<span className="cursor-help shrink-0 text-muted-foreground"><Info className="h-3.5 w-3.5" /></span>} />
        <TooltipContent className="max-w-80"><p>Searches the catalogs checked in the tree by name, outside the view too: Map Warper and Wikimaps titles, David Rumsey's catalog (the maps georeferenced in Allmaps), ArcGIS Online, NextGIS QMS, the USGS quads, IGN and the national catalogs' layers. Enter to search; the hits replace the view's rows below until cleared.</p></TooltipContent>
      </Tooltip>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground shrink-0" /> : result ? (
        <Tip content="Clear the search: back to what is in view"><button aria-label="Clear the search: back to what is in view" type="button" className="cursor-pointer text-muted-foreground hover:text-foreground shrink-0" onClick={clear}><X className="h-3.5 w-3.5" /></button></Tip>
      ) : null}
    </form>
  )
}

const CoverageInViewList: React.FC<{ mapRef: React.RefObject<MapRef | null>; state: AppState }> = ({ mapRef, state }) => {
  const inView = useAtomValue(coverageInViewAtom)
  const catalogItems = useAtomValue(catalogItemsAtom)
  const catalogUndated = useAtomValue(catalogUndatedAtom)
  const requestUse = useSetAtom(coverageUseRequestAtom)
  const requestPick = useSetAtom(catalogPickRequestAtom)
  const [centreOnly, setCentreOnly] = useState(false)
  const [folds, setFolds] = useAtom(coverageFoldsAtom)
  // A text search's hits, shown instead of the view's rows until cleared.
  const [search, setSearch] = useState<TextSearchResult | null>(null)
  const fit = (b: [number, number, number, number]) => mapRef.current?.getMap()?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 600 })
  // The catalog items' overlap with the view, from their extents: the dated
  // ones, best match first, then the undated maps (Map Warper, Wikimaps),
  // which have no tick, in the same order among themselves.
  const catalogRows = useMemo(() => {
    const m = mapRef.current?.getMap()
    if (!m || (!catalogItems.length && !catalogUndated.length)) return []
    const b = m.getBounds(), c = m.getCenter()
    const view: [number, number, number, number] = [Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())]
    const rowsOf = (items: (CatalogItem | UndatedCatalogItem)[]) => {
      const rows: { item: CatalogItem | UndatedCatalogItem; stats: OverlapStats; gsdM: number }[] = []
      for (const item of items) {
        const stats = bboxOverlapStats(item.bounds, view, [c.lng, c.lat])
        if (!stats || stats.cover <= 0) continue
        rows.push({ item, stats, gsdM: item.meta?.gsd ?? Infinity })
      }
      return rows.sort(byOverlap)
    }
    return [...rowsOf(catalogItems), ...rowsOf(catalogUndated)]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogItems, catalogUndated, state.lat, state.lng, state.zoom, mapRef])
  type Row = { key: string; label: string; detail: string; url?: string; tileUrl?: string; thumb?: string; stats?: OverlapStats; bounds?: [number, number, number, number]; use?: () => void; useLabel?: string; needsKey?: boolean
    /** Split views: put it on one view from a grid (the row's Use otherwise). */
    useOn?: (side: ViewId) => void; isOn?: (side: ViewId) => boolean }
  const picksKeep = useAtomValue(tickPicksKeepAtom)
  const splitGrid: GridLayoutId | null = state.splitStyle && state.splitStyle !== "off" ? (state.splitStyle === "overlay" ? "2x1" : (state.gridLayout ?? "2x1")) : null
  const overlaysOn = (side: ViewId): string[] => stateField<string[]>(state, side === "A" ? "overlayBasemapIds" : `overlayBasemapIds${side}`) ?? []
  const basemapOn = (side: ViewId) => stateField<string>(state, viewFieldName(side, "basemapSource", true)) ?? state.basemapSource
  const groups: { key: string; label: string; color: string; rows: Row[] }[] = []
  const push = (g: { key: string; label: string; color: string }, r: Row) => {
    let entry = groups.find((x) => x.key === g.key)
    if (!entry) { entry = { ...g, rows: [] }; groups.push(entry) }
    entry.rows.push(r)
  }
  for (const h of search?.hits ?? []) {
    // A hit goes on the view as an overlay (a dated tick's basemap or an
    // undated map), a QMS service as the basemap.
    const cfg = SOURCE_CONFIG[h.catalog]
    const label = h.catalog === "qmsAll" ? "NextGIS QMS" : h.catalog === "cat-allmaps" ? "David Rumsey, georeferenced in Allmaps" : cfg?.label ?? h.catalog
    // As an overlay that joins your sources with "Picks join my sources"
    // (on by default), as the view's transient basemap otherwise.
    const asOverlay = picksKeep
    const ref = h.ref ?? (h.use?.startsWith("catalog-basemap:") ? h.use.slice("catalog-basemap:".length) : undefined)
    const overlay = ref ? (asOverlay ? `catalog-overlay:${ref}` : (h.ref ? `catalog:${ref}` : `catalog-basemap:${ref}`)) : h.use
    push({ key: `search:${h.catalog}`, label, color: cfg?.color ?? (h.catalog === "qmsAll" ? "#0891b2" : h.catalog === "cat-allmaps" ? "#d946ef" : "#888") }, {
      key: `${h.ref ?? h.use ?? h.label}`, label: h.label, detail: h.detail, url: h.url, tileUrl: catalogRowTileUrl(ref), bounds: h.bounds, thumb: h.thumb ?? (h.ref ? catalogTick(h.ref)?.meta?.thumb : undefined),
      use: overlay ? () => { requestUse({ overlay, nonce: Date.now() }); if (h.bounds) fit(h.bounds) } : undefined,
      useLabel: overlay?.startsWith("catalog-overlay:") ? "Add as an overlay on the basemap" : "Use as the view's basemap",
      useOn: overlay && ref ? (side) => { requestUse({ overlay, nonce: Date.now(), side }); if (h.bounds) fit(h.bounds) } : undefined,
      isOn: ref ? (side) => (asOverlay ? overlaysOn(side).includes(ref) : basemapOn(side) === ref) : undefined,
    })
  }
  for (const it of (search ? [] : centreOnly ? (inView?.items ?? []).filter((i) => i.stats.atCentre) : inView?.items ?? [])) {
    push(coverageGroupOfLeaf(it.leaf), { key: `${it.leaf}|${it.label}|${it.detail}`, label: it.label, detail: it.detail, url: it.url, tileUrl: catalogRowTileUrl(undefined, it.overlay), thumb: it.thumb, stats: it.stats, needsKey: it.needsKey,
      use: it.overlay && it.useAs ? () => requestUse({ overlay: it.overlay!, nonce: Date.now() }) : undefined, useLabel: it.useAs ? `Use as ${it.useAs}` : undefined })
  }
  for (const { item, stats } of (search ? [] : catalogRows)) {
    if (centreOnly && !stats.atCentre) continue
    const cfg = SOURCE_CONFIG[item.source]
    if (!("dateMs" in item)) {
      // An undated map: no tick for the timeline to pick, so it goes on the
      // view as the text search's undated hits do (an overlay that joins
      // your sources, or the view's transient basemap).
      const overlay = picksKeep ? `catalog-overlay:${item.ref}` : `catalog-basemap:${item.ref}`
      push({ key: `cat:${item.source}`, label: cfg?.label ?? item.source, color: cfg?.color ?? "#888" }, {
        key: item.ref, label: item.label, detail: "undated", url: item.meta?.url, tileUrl: catalogRowTileUrl(item.ref), thumb: item.meta?.thumb, stats, bounds: item.bounds,
        use: () => requestUse({ overlay, nonce: Date.now() }), useLabel: picksKeep ? "Add as an overlay on the basemap" : "Use as the view's basemap",
        useOn: (side) => requestUse({ overlay, nonce: Date.now(), side }),
        isOn: (side) => (picksKeep ? overlaysOn(side).includes(item.ref) : basemapOn(side) === item.ref),
      })
      continue
    }
    push({ key: `cat:${item.source}`, label: cfg?.label ?? item.source, color: cfg?.color ?? "#888" }, {
      key: item.ref, label: item.label, detail: [item.meta?.date, item.meta?.gsd ? `${item.meta.gsd < 1 ? `${Math.round(item.meta.gsd * 100)} cm` : `${+item.meta.gsd.toFixed(1)} m`}/px` : null].filter(Boolean).join(" · "),
      url: item.meta?.url, tileUrl: catalogRowTileUrl(item.ref), thumb: item.meta?.thumb, stats, use: () => requestPick({ ref: item.ref, nonce: Date.now() }), useLabel: picksKeep ? "Add as an overlay on the view" : "Put on the view as its basemap",
      useOn: (side) => requestPick({ ref: item.ref, nonce: Date.now(), side }),
      isOn: (side) => (picksKeep ? overlaysOn(side).includes(item.ref) : basemapOn(side) === item.ref),
    })
  }
  // The overlay tree's order: terrain groups, then basemaps, then the catalogs.
  const ORDER = ["mapterhorn", "sources3d", "opentopo", "tiled3d", "nationalLidar", "library", "yourTerrain", "eli", "qms", "allmaps", "yourBasemaps", "basemapLibrary"]
  groups.sort((a, b) => (ORDER.indexOf(a.key) === -1 ? 99 : ORDER.indexOf(a.key)) - (ORDER.indexOf(b.key) === -1 ? 99 : ORDER.indexOf(b.key)))
  const total = groups.reduce((n, g) => n + g.rows.length, 0)
  const open = folds["sec:results"] ?? true
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="flex items-center gap-1 cursor-pointer text-xs font-medium" onClick={() => setFolds((prev) => ({ ...prev, "sec:results": !open }))}>
          <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${open ? "" : "-rotate-90"}`} />
          Search results · {total} {search ? `for “${search.query}”` : centreOnly ? "in the view's centre" : "in view"}
        </button>
        {!search && (
          <div className="flex items-center gap-1.5">
            <Label htmlFor="coverage-centre-only" className="text-[11px] text-muted-foreground">Centre only</Label>
            <Switch id="coverage-centre-only" checked={centreOnly} onCheckedChange={setCentreOnly} className="cursor-pointer" />
          </div>
        )}
      </div>
      {open && <CatalogTextSearch state={state} result={search} onResult={setSearch} />}
      {open && search && (
        <div className="text-[10px] text-muted-foreground space-y-0.5">
          <p>Searched {search.searched.join(", ") || "no catalog"}{search.unsupported.length > 0 ? `; no text search in ${search.unsupported.join(", ")}` : ""}.</p>
          {search.notes.map((n, i) => <p key={i}>{n}</p>)}
          {Object.entries(search.errors).map(([k, v]) => <p key={k} className="text-destructive">{k}: {v}</p>)}
        </div>
      )}
      {open && groups.length === 0 && <p className="text-xs text-muted-foreground">{search ? "No item of that name in the checked catalogs." : `Nothing from the shown overlays or the checked catalogs ${centreOnly ? "under the centre" : "in view"}.`}</p>}
      {open && groups.length > 0 && (
        <div className="max-h-80 overflow-y-auto space-y-1.5 pr-1">
          {groups.map((g) => {
            const isOpen = folds[`res:${g.key}`] ?? true
            return (
              <div key={g.key} className="space-y-0.5">
                <button type="button" className="flex w-full items-center gap-1.5 text-xs font-medium cursor-pointer" onClick={() => setFolds((prev) => ({ ...prev, [`res:${g.key}`]: !isOpen }))}>
                  <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${isOpen ? "" : "-rotate-90"}`} />
                  <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: g.color }} />
                  <span className="flex-1 text-left truncate">{g.label}</span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">{g.rows.length}</span>
                </button>
                {isOpen && (
                  <ul className="pl-5 space-y-1">
                    {g.rows.slice(0, 100).map((it) => (
                      <li key={it.key} className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                          {it.thumb ? (
                            <Tooltip>
                              <TooltipTrigger render={<div className="text-xs truncate" title={it.label}>{it.url ? <a href={it.url} target="_blank" rel="noopener noreferrer" className="underline">{it.label}</a> : it.label}</div>} />
                              <TooltipContent className="max-w-[min(16rem,calc(100vw-2rem))] p-1"><img src={it.thumb} alt="" className="max-h-48 max-w-full rounded object-contain" loading="lazy" /></TooltipContent>
                            </Tooltip>
                          ) : (
                            <div className="text-xs truncate" title={it.label}>{it.url ? <a href={it.url} target="_blank" rel="noopener noreferrer" className="underline">{it.label}</a> : it.label}</div>
                          )}
                          <div className="text-[10px] text-muted-foreground truncate" title={it.detail}>{[it.stats ? overlapLabel(it.stats) : null, it.detail].filter(Boolean).join(" · ")}</div>
                        </div>
                        {it.tileUrl && <CopyTileUrlButton url={it.tileUrl} />}
                        {it.bounds && (
                          <Tip content="Frame its extent"><button aria-label="Frame its extent" type="button" className="cursor-pointer shrink-0 text-muted-foreground hover:text-foreground" onClick={() => fit(it.bounds!)}><Maximize2 className="h-3 w-3" /></button></Tip>
                        )}
                        {splitGrid && it.useOn && it.isOn ? (
                          <Tip content={it.useLabel}><span className="shrink-0">
                            <SourceGridToggle gridLayout={splitGrid} isActive={it.isOn} onSelect={it.useOn} allowUnpress={picksKeep} />
                          </span></Tip>
                        ) : it.use && (
                          <Tip content={it.needsKey ? "Needs an API key: add it from the Editor Layer Index search" : it.useLabel}><Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px] cursor-pointer shrink-0" disabled={it.needsKey} onClick={it.use}>
                            Use
                          </Button></Tip>
                        )}
                      </li>
                    ))}
                    {g.rows.length > 100 && <li className="text-[10px] text-muted-foreground">+{g.rows.length - 100} more</li>}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export const SourceInfoSection: React.FC<{
  state: AppState
  setState?: SetAppState
  mapRef: React.RefObject<MapRef | null>
  historicalMode?: boolean
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  withSeparator?: boolean
}> = ({ state, setState, mapRef, historicalMode = false, isOpen, onOpenChange, withSeparator = true }) => {
  const [isActive, setIsActive] = useState(false)
  const [result, setResult] = useState<ProvenanceResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A quiet hint (not a failure): shown in muted text.
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const requestIdRef = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const sourceKind = sourceKindOf(state.sourceA)
  const [folds, setFolds] = useAtom(coverageFoldsAtom)
  // The master switch of every coverage footprint, in the section's title
  // row (left of its chevron), so it is reachable with the section folded.
  const [coverageVisible, setCoverageVisible] = useAtom(coverageVisibleAtom)
  const [footprintsDrawn, setFootprintsDrawn] = useAtom(coverageFootprintsDrawnAtom)
  const part = (key: string, fallback = true) => folds[`sec:${key}`] ?? fallback
  const setPart = (key: string, open: boolean) => setFolds((prev) => ({ ...prev, [`sec:${key}`]: open }))
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const customTerrain = customTerrainSources.find((t) => t.id === state.sourceA)
  // A Worldwide Default with a dataset DOI (AWS Terrain Tiles).
  const builtinTerrain = customTerrain ? undefined : BUILTIN_TERRAIN_SOURCES.find((t) => t.id === state.sourceA)

  // Drive the "show data provenance at map center" probe from the section's own
  // expand/collapse: expanding turns it on, collapsing turns it off (per
  // request). The manual switch still lets you override it while expanded — the
  // sync only fires on an actual open/close transition.
  useEffect(() => {
    setIsActive(isOpen)
    if (!isOpen) {
      setResult(null)
      setError(null)
    }
  }, [isOpen])

  const refresh = useCallback((kind: ProvenanceSourceKind) => {
    const map = mapRef.current?.getMap()
    if (!map) return
    const { lng, lat } = map.getCenter()
    const zoom = Math.round(map.getZoom())
    const requestId = ++requestIdRef.current
    // One coverage tile at the view centre: below zoom 5 it spans a
    // continent and lists dozens of datasets that say nothing about what is
    // on screen.
    if (zoom < 5) {
      setResult(null); setLoading(false); setError(null)
      setNotice("Zoom in past level 5: at this scale the lookup tile covers a whole region and lists every dataset in it.")
      return
    }
    setNotice(null)
    setLoading(true)
    setError(null)
    fetchSourceProvenance(kind, lng, lat, zoom)
      .then((res) => {
        if (requestIdRef.current !== requestId) return
        setResult(res)
        setLoading(false)
      })
      .catch((err) => {
        if (requestIdRef.current !== requestId) return
        setError(err instanceof Error ? err.message : "Lookup failed")
        setLoading(false)
      })
  }, [mapRef])

  useEffect(() => {
    if (!isActive || !sourceKind) return
    refresh(sourceKind)

    const map = mapRef.current?.getMap()
    if (!map) return
    const onMoveEnd = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => refresh(sourceKind), MOVE_DEBOUNCE_MS)
    }
    map.on("moveend", onMoveEnd)
    return () => {
      map.off("moveend", onMoveEnd)
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [isActive, sourceKind, mapRef, refresh])

  const handleToggle = useCallback((checked: boolean) => {
    setIsActive(checked)
    if (!checked) {
      setResult(null)
      setError(null)
    }
  }, [])

  const subHeader = (key: string, label: string) => (
    <CollapsibleTrigger className="flex items-center gap-1 w-full py-0.5 cursor-pointer">
      <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${part(key) ? "" : "-rotate-90"}`} />
      <span className="text-[11px] font-semibold uppercase tracking-wide text-foreground/80">{label}</span>
    </CollapsibleTrigger>
  )

  return (
    <Section title="Sources Coverage" isOpen={isOpen} onOpenChange={onOpenChange} withSeparator={withSeparator} headerExtra={
      <div className="flex items-center gap-2">
        {/* Footprints: the outlines on the map only; the lists, counts and
            timeline ticks stay. Dimmed while the master switch is off. */}
        <Tooltip>
          <TooltipTrigger render={<label className={`flex items-center gap-1 text-[11px] font-normal text-muted-foreground cursor-pointer ${coverageVisible ? "" : "opacity-50"}`} onClick={(e) => e.stopPropagation()}><Switch aria-label="Draw the footprints on the map" checked={footprintsDrawn} onCheckedChange={setFootprintsDrawn} className="cursor-pointer scale-75" />Footprints</label>} />
          <TooltipContent><p>Draw the footprints on the map. Off: no outlines on the map (and nothing to click there), the lists, counts and timeline ticks kept</p></TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<Switch id="coverage-visible" aria-label="Show the coverage footprints" checked={coverageVisible} onCheckedChange={setCoverageVisible} className="cursor-pointer" />} />
          <TooltipContent><p>Coverage on or off: every footprint, its list and its counts at once, the selection kept</p></TooltipContent>
        </Tooltip>
      </div>
    }>
      {/* Two parts: the coverage footprints (terrain and basemaps) with the
          search results, then the provenance of what is on screen, the
          basemap first, then the terrain (meaningless in historical mode,
          where no elevation source is shown). The section is not gated on a
          queryable source: the picker is useful whatever the terrain. */}
      <Collapsible open={part("coverage")} onOpenChange={(o) => setPart("coverage", o)}>
        <CollapsibleTrigger className="flex items-center justify-between w-full py-1 cursor-pointer">
          <GroupHeading>Coverage overlays</GroupHeading>
          <ChevronDown className={`h-4 w-4 transition-transform ${part("coverage") ? "rotate-180" : ""}`} />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2">
          <CoverageOverlayPicker mapRef={mapRef} state={state} setState={setState} />
          <CoverageInViewList mapRef={mapRef} state={state} />
        </CollapsibleContent>
      </Collapsible>
      <Collapsible open={part("info")} onOpenChange={(o) => setPart("info", o)}>
        <CollapsibleTrigger className="flex items-center justify-between w-full py-1 cursor-pointer">
          <GroupHeading>Source info</GroupHeading>
          <ChevronDown className={`h-4 w-4 transition-transform ${part("info") ? "rotate-180" : ""}`} />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-1.5 pl-1">
          <Collapsible open={part("basemap")} onOpenChange={(o) => setPart("basemap", o)}>
            {subHeader("basemap", "Basemap")}
            <CollapsibleContent className="space-y-2">
              <BasemapAttributionList state={state} mapRef={mapRef} />
            </CollapsibleContent>
          </Collapsible>
          {!historicalMode && (
            <Collapsible open={part("terrain")} onOpenChange={(o) => setPart("terrain", o)}>
              {subHeader("terrain", "Terrain")}
              <CollapsibleContent className="space-y-2">
                {customTerrain && <CustomTerrainInfo source={customTerrain} />}
                {builtinTerrain && (
                  <div className="px-2 py-1.5 rounded bg-muted/50 text-xs text-muted-foreground space-y-1">
                    <div>
                      <span className="font-medium text-foreground/80">{builtinTerrain.name}</span>{" "}
                      {hasCitation(builtinTerrain) && <SourceCite citation={builtinTerrain.citation} doi={builtinTerrain.doi} />}
                    </div>
                    <TileUrlGrid tileRef={{ kind: "terrain", source: builtinTerrain }} />
                  </div>
                )}
                {!sourceKind && (
                  <p className="text-xs text-muted-foreground">This terrain source publishes no per-location lookup; its page and licence are above, when it has them.</p>
                )}
                {sourceKind && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="source-info-toggle" className="text-sm font-medium">
                        Show data provenance at map center
                      </Label>
                      <Switch
                        id="source-info-toggle"
                        checked={isActive}
                        onCheckedChange={handleToggle}
                        className="cursor-pointer"
                      />
                    </div>
                    {isActive && (
                      <div className="space-y-2">
                        {loading && <p className="text-xs text-muted-foreground">Looking up…</p>}
                        {error && <p className="text-xs text-destructive">{error}</p>}
                        {notice && <p className="text-xs text-muted-foreground">{notice}</p>}

                        {result?.kind === "aws" && (
                          <div className="space-y-1">
                            <p className="text-xs text-muted-foreground">
                              Tile z{result.tile.z}/{result.tile.x}/{result.tile.y} — dataset(s) mosaicked into this tile:
                            </p>
                            {result.sources.length === 0 && (
                              <p className="text-xs text-muted-foreground">No imagery-sources metadata on this tile.</p>
                            )}
                            {result.sources.map(({ name, resolutionM }) => (
                              <div key={name} className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-muted/50 text-xs">
                                <span>{name}</span>
                                {resolutionM !== null && <span className="font-mono">{resolutionM}m</span>}
                              </div>
                            ))}
                          </div>
                        )}

                        {result?.kind === "mapterhorn" && (
                          <div className="space-y-1">
                            <p className="text-xs text-muted-foreground">
                              Tile z{result.tile.z}/{result.tile.x}/{result.tile.y} — dataset(s) covering this area:
                            </p>
                            {result.sources.length === 0 && (
                              <p className="text-xs text-muted-foreground">No coverage data at this tile.</p>
                            )}
                            {result.sources.map(({ code, attribution }) => (
                              <div key={code} className="px-2 py-1.5 rounded bg-muted/50 text-xs space-y-0.5">
                                <div className="font-medium">{attribution?.name ?? code}</div>
                                {attribution && (
                                  <>
                                    <div className="text-muted-foreground">{attribution.producer}</div>
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-muted-foreground">{attribution.license}</span>
                                      <span className="font-mono">{attribution.resolution}m</span>
                                    </div>
                                  </>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </CollapsibleContent>
            </Collapsible>
          )}
        </CollapsibleContent>
      </Collapsible>
    </Section>
  )
}
