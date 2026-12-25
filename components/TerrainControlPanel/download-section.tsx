import type { AppState } from "@/lib/app-state"
import type React from "react"
import { useState, useRef, useEffect, useCallback } from "react"
import { useAtom, useSetAtom } from "jotai"
import { Download, Camera, Copy, Loader2, X, Images, ChevronDown, Layers, Check, Printer } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ExportMultiDialog } from "./export-multi-dialog"
import { snapshotIncludeTimelineAtom, isExportSettingsOpenAtom, titilerEndpointAtom, maxResolutionAtom, useClientExportAtom, customTerrainSourcesAtom, activeProjectConfigAtom, mapboxKeyAtom, maptilerKeyAtom, exportResolutionModeAtom, exportCrsAtom, snapshotActionAtom, posterOpenAtom } from "@/lib/settings-atoms"
import { georefForMercatorGrid, parseCrsSetting, worldFileFor, crsWkt, residualWarning } from "@/lib/output-crs"
import { ExportCrsSelect } from "./export-crs-select"
import { displayedTileZoom, exportOutputSize } from "@/lib/map-render-export"
import { MATCAP_TEXTURES, DEFAULT_MATCAP_ID } from "@/lib/matcap-textures"
import { useClientDemUpstream } from "@/components/LayersAndSources/MapSources"
import { buildGdalWmsXml } from "@/lib/build-gdal-xml"
import { fromArrayBuffer } from "geotiff"
import { encodeFloat32GeoTiff, toMercatorBbox } from "@/lib/float-geotiff"
import { terrainrgbToElevation, terrariumToElevation } from "@/lib/elevation-encoding"
import { viewOrigin } from "@/lib/export-origin"
import { terrainFileCredit } from "@/lib/terrain-credit"
import { defaultExportName } from "@/lib/export-names"
import { ExportLayersDialog } from "./export-layers-dialog"
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import saveAs from "file-saver"
import { saveFile } from "@/lib/save-file"
import type { MapRef } from "react-map-gl/maplibre"
import { Section } from "./controls-components"
import { type SourceConfig, captureAndCopyMapToClipboard, captureMapScreenshot, snapshotMatchesViewA } from "@/lib/controls-utils"
import { pushToast } from "@/components/ui/toast"
import { Switch } from "@/components/ui/switch"
import { getClientExportSource, exportElevationClientSide } from "@/lib/client-export"
import { lrmMetricOf } from "@/lib/lrm-protocol"
import { downloadGeoJSON } from "@/lib/download-geojson"
import { mergeContourLines } from "@/lib/merge-contours"
import { track } from "@/lib/analytics"
import { ShareButton } from "./ShareSection"
import { TooltipButton, TooltipIconButton, GroupHeading } from "./controls-components"
import { Progress } from "@/components/ui/progress"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { TITILER_CACHE_KEY } from "@/lib/titiler-health"

/** Cooperative cancellation only — an already in-flight synchronous decode
 *  step (e.g. the pixel loop below, or geotiff.js resampling a read that's
 *  already started) can't be interrupted mid-step, so a cancel takes effect
 *  at the next checkpoint: the next tile fetch, the next network request, or
 *  (checked explicitly) right before the final GeoTIFF is written to disk —
 *  never after. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

export const DownloadSection: React.FC<{
  /** For the export dialog's "Switch to 2D, north up". */
  setState?: (updates: Record<string, unknown>) => void
  state: AppState
  getMapBounds: () => { west: number; south: number; east: number; north: number }
  getSourceConfig: (key: string) => SourceConfig | null
  mapRef: React.RefObject<MapRef | null>
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  withSeparator?: boolean
  // Historical mode has no terrain/DEM source and no contour layer to export
  // — just the three actions that apply to any 2D view (Snapshot/Copy/Share),
  // shown as one equal-width row instead of the full DEM/Contours layout.
  historicalMode?: boolean
}> = ({ state, setState, getMapBounds, getSourceConfig, mapRef, isOpen, onOpenChange, withSeparator, historicalMode = false }) => {
  const [titilerEndpoint] = useAtom(titilerEndpointAtom)
  const [maxResolution, setMaxResolution] = useAtom(maxResolutionAtom)
  // Saved, copied and shared snapshots alike (see captureMapScreenshot).
  const [includeTimeline, setIncludeTimeline] = useAtom(snapshotIncludeTimelineAtom)
  const [isExportSettingsOpen, setIsExportSettingsOpen] = useAtom(isExportSettingsOpenAtom)
  // CRS of the DEM GeoTIFF and the snapshot world file (the layer export
  // dialog reads the same atom). The pixels stay on the Web Mercator grid.
  const [exportCrs] = useAtom(exportCrsAtom)
  // Folded by default, under the last export button of either layout. The
  // DEM size cap only exists in terrain mode: the historical batch export
  // has its own target-resolution field in its dialog.
  const exportSettings = (
    <Collapsible open={isExportSettingsOpen} onOpenChange={setIsExportSettingsOpen} className="mt-3">
      <CollapsibleTrigger className="flex items-center justify-between w-full py-1 cursor-pointer">
        <GroupHeading>Export settings</GroupHeading>
        <ChevronDown className={`h-4 w-4 transition-transform ${isExportSettingsOpen ? "rotate-180" : ""}`} />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pt-1 pl-2.5">
        {!historicalMode && (
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="max-resolution" className="text-sm">Max Download Resolution (px)</Label>
            <Input
              id="max-resolution"
              type="number"
              placeholder="4096"
              value={maxResolution}
              onChange={(e) => setMaxResolution(Number.parseFloat(e.target.value))}
              className="cursor-text h-7 w-24 text-right"
            />
          </div>
        )}
        {!historicalMode && (
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm shrink-0">Output CRS</Label>
            <ExportCrsSelect className="w-52" center={(() => { const b = getMapBounds(); return { lng: (b.west + b.east) / 2, lat: (b.south + b.north) / 2 } })()} />
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="snapshot-include-timeline" className="text-sm cursor-pointer">Include the timeline in snapshots</Label>
          <Switch id="snapshot-include-timeline" checked={includeTimeline} onCheckedChange={setIncludeTimeline} className="cursor-pointer" />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
  const [useClientExport] = useAtom(useClientExportAtom)
  const [customTerrainSources] = useAtom(customTerrainSourcesAtom)
  const [activeProjectConfig] = useAtom(activeProjectConfigAtom)
  const hideContoursExport = activeProjectConfig?.hiddenSections?.includes("contour") ?? false
  const [mapboxKey] = useAtom(mapboxKeyAtom)
  const [maptilerKey] = useAtom(maptilerKeyAtom)
  // The template the viz modes read for this source (vrt://, lerc://,
  // demdiff://...): the client export falls back to it for every source type
  // the direct resolver cannot handle, see getClientExportSource.
  const clientUpstream = useClientDemUpstream(state.sourceA, customTerrainSources, mapboxKey, maptilerKey, titilerEndpoint)
  const [isExporting, setIsExporting] = useState(false)
  const [isCopying, setIsCopying] = useState(false)
  const [snapshotAction, setSnapshotAction] = useAtom(snapshotActionAtom)
  // Beta (Settings > Beta): the poster panel and its frame, components/PosterExport.tsx.
  const setPosterOpen = useSetAtom(posterOpenAtom)
  // The menu hangs from the whole split button, left edges aligned, not from its arrow.
  const snapshotSplitRef = useRef<HTMLDivElement>(null)
  const [isExportMultiOpen, setIsExportMultiOpen] = useState(false)
  const [isExportLayersOpen, setIsExportLayersOpen] = useState(false)
  const [exportResolutionMode] = useAtom(exportResolutionModeAtom)
  const [exportProgress, setExportProgress] = useState<number | null>(null)
  const [exportError, setExportError] = useState("")
  // Non-fatal — the download still saved, but at less than the configured Max
  // Resolution because the source's tile pyramid ran out of zoom over this
  // bbox (see ClientExportResult.resolutionLimited in lib/client-export.ts).
  const [exportWarning, setExportWarning] = useState("")
  // Owns the currently in-flight DTM export's cancellation — see exportDTM
  // (creates it) and cancelExportDTM (the Cancel button, aborts it).
  const exportAbortControllerRef = useRef<AbortController | null>(null)
  // Most exports finish in well under a second, so a Cancel affordance would
  // just be noise flashing in and out — it only appears once an export has
  // been running for a bit, meaning it's actually worth cancelling.
  const [canCancelExport, setCanCancelExport] = useState(false)
  useEffect(() => {
    if (!isExporting) {
      setCanCancelExport(false)
      return
    }
    const timer = setTimeout(() => setCanCancelExport(true), 1500)
    return () => clearTimeout(timer)
  }, [isExporting])

  // Auto-dismiss the resolution-limited warning — it's informational, not
  // something that needs an explicit ack, so it shouldn't linger indefinitely
  // after a since-completed export.
  useEffect(() => {
    if (!exportWarning) return
    const timer = setTimeout(() => setExportWarning(""), 10000)
    return () => clearTimeout(timer)
  }, [exportWarning])

  // Centre + zoom for ExportMultiDialog's live capture count (see there).
  const getMapView = useCallback(() => {
    const map = mapRef.current?.getMap()
    if (!map) return null
    const c = map.getCenter()
    return { lat: c.lat, lng: c.lng, zoom: map.getZoom() }
  }, [mapRef])

  const getTitilerDownloadUrl = useCallback(() => {
    const sourceConfig = getSourceConfig(state.sourceA)
    if (!sourceConfig) return ""
    const wmsXml = buildGdalWmsXml(sourceConfig.tileUrl, sourceConfig.tileSize)
    const bounds = getMapBounds()
    return `${titilerEndpoint}/cog/bbox/${bounds.west},${bounds.south},${bounds.east},${bounds.north}/${maxResolution}x${maxResolution}.tif?${TITILER_CACHE_KEY}&url=${encodeURIComponent(wmsXml)}`
  }, [state.sourceA, getSourceConfig, getMapBounds, maxResolution, titilerEndpoint])

  const copySnapshotToClipboard = useCallback(async () => {
    if (!mapRef.current || isCopying) return
    
    setIsCopying(true)
    try {
      const success = await captureAndCopyMapToClipboard(mapRef)
      if (success) {
        track("actions-export", { kind: "snapshot-clipboard" })
        pushToast({ key: "snapshot", title: "Snapshot copied", body: "The picture is on the clipboard, and the link of the view just before it in the clipboard history." })
      } else {
        pushToast({ key: "snapshot", tone: "alert", title: "Copy failed", body: "The browser refused the clipboard write, or the map canvas could not be read." })
      }
    } catch (error) {
      console.error("Failed to copy snapshot:", error)
    } finally {
      // Keep the loading state visible briefly for user feedback
      setTimeout(() => setIsCopying(false), 500)
    }
  }, [mapRef, isCopying])

  const downloadScreenshot = useCallback(async () => {
    if (!mapRef.current) return
    const filename = `${defaultExportName()}_snapshot`

    try {
      // Use JPEG for faster screenshot generation and smaller file size
      const blob = await captureMapScreenshot(mapRef, "jpeg")
      if (!blob) {
        console.error("Failed to capture screenshot")
        pushToast({
          key: "snapshot",
          tone: "alert", title: "Snapshot failed",
          body: "The map canvas could not be read. This usually means the WebGL context was lost — reload and try again.",
          action: { label: "Reload", onClick: () => window.location.reload() },
        })
        return
      }

      saveAs(blob, `${filename}.jpg`)
      track("actions-export", { kind: "screenshot", viewMode: state.viewMode })
      // A download that the browser files away without a visible prompt leaves
      // no sign it worked, and the name is generated rather than chosen — so
      // say what was written, including the world file below when there is one.
      const wroteWorldFile = state.viewMode === "2d" && snapshotMatchesViewA(mapRef)
      const snapshotCrs = parseCrsSetting(exportCrs)
      pushToast({
        key: "snapshot",
        title: "Snapshot saved",
        body: `${filename}.jpg${wroteWorldFile ? ` + ${filename}.jgw and .prj (world file${snapshotCrs.kind === "epsg" ? `, EPSG:${snapshotCrs.epsg}` : ", UTM"})` : ""}`,
      })

      // Generate world file if in 2D mode - only when the image is view A's
      // extent (single view or overlay split). A side-by-side / grid snapshot
      // holds several extents, which no single world file can describe.
      if (state.viewMode === "2d" && snapshotMatchesViewA(mapRef)) {
        // The canvas is Web Mercator (it used to be written in degrees,
        // which stretched in latitude), at the captured image's own pixel
        // size: the snapshot is taken at the device pixel ratio, not the
        // CSS size. The world file holds the affine in the chosen output
        // CRS (exact in 3857, fitted through the corners elsewhere), with
        // the centre of the top-left pixel as the format expects.
        const canvas = mapRef.current.getMap().getCanvas()
        const width = canvas.width, height = canvas.height
        const georef = await georefForMercatorGrid(toMercatorBbox(getMapBounds()), width, height, snapshotCrs)
        // Use .jgw for JPEG world file (instead of .pgw for PNG)
        saveAs(new Blob([worldFileFor(georef)], { type: "text/plain" }), `${filename}.jgw`)
        saveAs(new Blob([await crsWkt(georef.epsg)], { type: "text/plain" }), `${filename}.prj`)
        const residual = residualWarning(georef.epsg, georef.maxResidualPx, "view")
        if (residual) pushToast({ key: "snapshot-crs", tone: "warn", title: "World file is approximate", body: residual })
      }
    } catch (error) {
      console.error("Failed to download screenshot:", error)
      pushToast({
        key: "snapshot",
        tone: "alert", title: "Snapshot failed",
        body: error instanceof Error ? error.message : String(error),
      })
    }
  }, [mapRef, state.viewMode, getMapBounds, exportCrs])

  const saveElevationGeoTiff = useCallback(async (
    elevationData: Float32Array, width: number, height: number,
    bbox: { west: number; south: number; east: number; north: number },
    // The client path exports on the tiles' own Web Mercator grid; titiler's
    // bbox request comes back in lon/lat.
    epsg: 3857 | 4326 = 4326,
    filename = `${defaultExportName()}_dem`,
  ) => {
    // lib/float-geotiff.ts, not geotiff.js's writeArrayBuffer: that one writes
    // one byte per sample whatever BitsPerSample says, so every float DEM it
    // produced was unreadable (GDAL: "TIFFReadEncodedStrip ... failed").
    // The client path's Web Mercator grid takes the chosen output CRS
    // (lib/output-crs.ts); titiler's lon/lat raster is written as it comes.
    const georef = epsg === 3857 ? await georefForMercatorGrid(toMercatorBbox(bbox), width, height, parseCrsSetting(exportCrs)) : undefined
    const blob = new Blob([encodeFloat32GeoTiff(elevationData, width, height, epsg === 3857 ? toMercatorBbox(bbox) : bbox, epsg, georef, viewOrigin("Terrain Viewer export, elevation in metres", [terrainFileCredit(state.sourceA, customTerrainSources)], "Exported"))], { type: "image/tiff" })
    saveFile(blob, `${filename}.tif`)
    const residual = georef ? residualWarning(georef.epsg, georef.maxResidualPx, "view") : null
    if (residual) pushToast({ key: "dem-crs", tone: "warn", title: "Georeferencing is approximate", body: residual })
  }, [exportCrs, state.sourceA, customTerrainSources])

  const exportDTMClientSide = useCallback(async (signal: AbortSignal, filename?: string) => {
    const clientSource = getClientExportSource(state.sourceA, customTerrainSources, { mapboxKey, maptilerKey }, clientUpstream)
    if (!clientSource) {
      setExportError("This source has no client-side tile path to export from — switch off Client-side mode to export via Titiler instead.")
      return
    }
    const bounds = getMapBounds()
    // "screen" (default): the zoom the map draws, so the tiles come from the
    // browser and result caches - the Max Resolution default of 4096 px made
    // this export fetch a zoom level or two deeper than anything on screen,
    // which is why it was so much slower than the layer exports.
    const map = mapRef.current?.getMap()
    const screen = exportResolutionMode === "screen" && !!map
    const canvas = map?.getCanvas()
    const zoom = screen && clientSource.type !== "cog"
      ? Math.min(clientSource.maxzoom, displayedTileZoom(map!, ["terrainSource", "hillshadeSource"]) ?? Math.floor(map!.getZoom() + Math.log2(512 / clientSource.tileSize)))
      : undefined
    // Exactly the view, at exactly this many pixels: the screen's own size,
    // or the custom longest edge in the view's shape.
    const outputSize = map ? exportOutputSize(map, exportResolutionMode, maxResolution) : undefined
    const result = await exportElevationClientSide({
      source: clientSource,
      bbox: [bounds.west, bounds.south, bounds.east, bounds.north],
      targetResolution: outputSize ? Math.max(outputSize.width, outputSize.height) : screen && canvas ? Math.max(canvas.width, canvas.height) : maxResolution,
      zoom,
      outputSize,
      onProgress: setExportProgress,
      signal,
    })
    // Every network step above already honours `signal`, but the pixel
    // decode + mosaic assembly around it doesn't — check once more right
    // before committing to a save, so a cancel that lands after the last
    // fetch resolves still doesn't produce a download.
    if (signal.aborted) throw new DOMException("Export cancelled", "AbortError")
    if (!screen && result.resolutionLimited) {
      setExportWarning(
        `Exported at ${result.width}×${result.height}px, below the ${maxResolution}px Max Resolution setting — this source has no deeper zoom data over the selected area.`,
      )
    }
    await saveElevationGeoTiff(result.data, result.width, result.height, {
      west: result.bbox[0], south: result.bbox[1], east: result.bbox[2], north: result.bbox[3],
    }, outputSize ? 3857 : 4326, filename)
  }, [state.sourceA, customTerrainSources, mapboxKey, maptilerKey, clientUpstream, getMapBounds, maxResolution, saveElevationGeoTiff, mapRef, exportResolutionMode])

  const exportDTMViaTitiler = useCallback(async (signal: AbortSignal, filename?: string) => {
    const sourceConfig = getSourceConfig(state.sourceA)
    if (!sourceConfig) {
      setExportError("Source config not found")
      return
    }
    if (sourceConfig.unsupported) {
      setExportError("This source type can't be exported via Titiler (no tile pyramid to mosaic) — try Client-side mode for COG/TerrainRGB/Terrarium sources instead.")
      return
    }

    const url = getTitilerDownloadUrl()
    const response = await fetch(url, { signal })
    if (!response.ok) {
      window.open(url, "_blank")
      return
    }

    const arrayBuffer = await response.arrayBuffer()
    const tiff = await fromArrayBuffer(arrayBuffer)
    const image = await tiff.getImage()
    const rasters = await image.readRasters()

    const width = image.getWidth()
    const height = image.getHeight()
    const encoding = sourceConfig.encoding

    const elevationData = new Float32Array(width * height)
    const r = rasters[0]
    const g = rasters[1]
    const b = rasters[2]

    for (let i = 0; i < width * height; i++) {
      if (encoding === "terrainrgb") {
        elevationData[i] = terrainrgbToElevation(r[i], g[i], b[i])
      } else {
        elevationData[i] = terrariumToElevation(r[i], g[i], b[i])
      }
    }

    // The single `fetch` above is the only network step in this path — the
    // rest is a synchronous decode, so this is the last point a cancel can
    // still stop the file from being written.
    if (signal.aborted) throw new DOMException("Export cancelled", "AbortError")
    await saveElevationGeoTiff(elevationData, width, height, getMapBounds(), 4326, filename)
  }, [getTitilerDownloadUrl, getSourceConfig, state.sourceA, getMapBounds, saveElevationGeoTiff])

  const exportDTM = useCallback(async () => {
    if (isExporting) return

    const controller = new AbortController()
    exportAbortControllerRef.current = controller

    setIsExporting(true)
    setExportError("")
    setExportWarning("")
    setExportProgress(useClientExport ? 0 : null)
    track("actions-export", { kind: "dtm", mode: useClientExport ? "client" : "titiler" })
    try {
      if (useClientExport) {
        await exportDTMClientSide(controller.signal)
      } else {
        await exportDTMViaTitiler(controller.signal)
      }
    } catch (error) {
      if (isAbortError(error)) {
        track("actions-export", { kind: "dtm-cancelled" })
      } else {
        console.error("Failed to export DTM:", error)
        if (useClientExport) {
          setExportError(error instanceof Error ? error.message : "Client-side export failed")
        } else {
          const url = getTitilerDownloadUrl()
          window.open(url, "_blank")
        }
      }
    } finally {
      exportAbortControllerRef.current = null
      setIsExporting(false)
      setExportProgress(null)
    }
  }, [isExporting, useClientExport, exportDTMClientSide, exportDTMViaTitiler, getTitilerDownloadUrl])

  const cancelExportDTM = useCallback(() => {
    exportAbortControllerRef.current?.abort()
  }, [])

  // Moved here from ContourOptionsSection — contour export is a download action like
  // the others in this section, not a contour-rendering option.
  const exportContours = useCallback((filename?: string) => {
    const map = mapRef.current?.getMap()
    if (!map) return
    const features = map.queryRenderedFeatures({ layers: ['contour-lines'] })
    // Stitches contour segments that were only cut apart by tile boundaries back
    // into single continuous lines — see lib/merge-contours.ts.
    downloadGeoJSON(mergeContourLines(features as GeoJSON.Feature[]), filename ?? `${defaultExportName()}_contours`, { exact: true })
    track("actions-export", { kind: "contours" })
  }, [mapRef])

  // One Snapshot button for both layouts: the button runs the remembered
  // action, the arrow picks between saving to disk and copying to the
  // clipboard (and runs the pick). The section header's camera follows it.
  const toClipboard = snapshotAction === "clipboard"
  const runSnapshot = toClipboard ? copySnapshotToClipboard : downloadScreenshot
  const snapshotTooltip = toClipboard ? "Copy a snapshot of the current view to the clipboard" : "Download a snapshot of the current view"
  const snapshotHeaderButton = (
    <TooltipIconButton icon={toClipboard ? Copy : Camera} tooltip={toClipboard ? "Snapshot - copy the current view to the clipboard" : "Snapshot - download the current view"} onClick={runSnapshot} />
  )
  const snapshotButton = (
    <div ref={snapshotSplitRef} className="flex flex-1 min-w-0">
      <TooltipButton
        icon={isCopying ? Loader2 : toClipboard ? Copy : Camera}
        label="Snapshot"
        tooltip={`${snapshotTooltip}; the arrow switches between download and clipboard`}
        onClick={runSnapshot}
        disabled={isCopying}
        className={cn("block flex-1 min-w-0 bg-transparent [&>button]:rounded-r-none", isCopying && "[&_svg]:animate-spin")}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" size="sm" className="cursor-pointer rounded-l-none border-l-0 px-1 shrink-0 h-auto bg-transparent" aria-label="Snapshot action">
              <ChevronDown className="h-4 w-4" />
            </Button>
          }
        />
        <DropdownMenuContent align="start" anchor={snapshotSplitRef} className="w-auto [&_[role=menuitem]]:whitespace-nowrap">
          <DropdownMenuItem className="cursor-pointer" onClick={() => { setSnapshotAction("download"); void downloadScreenshot() }}>
            <Camera className="h-4 w-4" /> Download snapshot
            {!toClipboard && <Check className="ml-auto h-4 w-4 shrink-0" />}
          </DropdownMenuItem>
          <DropdownMenuItem className="cursor-pointer" onClick={() => { setSnapshotAction("clipboard"); void copySnapshotToClipboard() }}>
            <Copy className="h-4 w-4" /> Copy snapshot to clipboard
            {toClipboard && <Check className="ml-auto h-4 w-4 shrink-0" />}
          </DropdownMenuItem>
          {state.posterBeta && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="cursor-pointer" onClick={() => setPosterOpen(true)}>
                <Printer className="h-4 w-4" /> Poster (beta)…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  if (historicalMode) {
    return (
      <Section
        id="tour-download-section"
        title="Download and Snapshot"
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        withSeparator={withSeparator}
        // Snapshot is the one action people come back to often enough to want
        // without expanding the section. The full button below stays: the
        // header icon is a shortcut, not a replacement, because "Snapshot"
        // next to "Share" and "Elevation DEM" is where you learn what it does.
        headerExtra={snapshotHeaderButton}
      >
        <div className="flex gap-2">
          {snapshotButton}
          <ShareButton mapRef={mapRef} />
        </div>
        <TooltipButton
          icon={Images}
          label="Export Historical GeoTiffs"
          tooltip="Batch-export historical imagery GeoTIFFs per drawn feature × source × date"
          onClick={() => setIsExportMultiOpen(true)}
          className="w-full bg-transparent"
        />
        {exportSettings}
        <ExportMultiDialog open={isExportMultiOpen} onOpenChange={setIsExportMultiOpen} getMapBounds={getMapBounds} getMapView={getMapView} mapRef={mapRef} />
      </Section>
    )
  }

  return (
    <Section
        id="tour-download-section"
        title="Download and Snapshot"
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        withSeparator={withSeparator}
        // Snapshot is the one action people come back to often enough to want
        // without expanding the section. The full button below stays: the
        // header icon is a shortcut, not a replacement, because "Snapshot"
        // next to "Share" and "Elevation DEM" is where you learn what it does.
        headerExtra={snapshotHeaderButton}
      >
      <div className="space-y-2">
        <div className="flex gap-2">
          {snapshotButton}
          {/* While exporting, an absolutely-positioned "Cancel" button sits on
              top of the (disabled, inert) spinner button and fades in on
              hover via group-hover — pure-CSS, no local hover state needed.
              pointer-events-none until hovered so it can't be clicked by
              accident the instant the export starts. Only mounted once
              canCancelExport flips true (see the effect above) — a fast
              export never shows a cancel affordance at all. */}
          <div className="relative flex-1 min-w-0 group">
            <TooltipButton
              icon={isExporting ? Loader2 : Download}
              label={isExporting ? "Exporting…" : "Elevation DEM"}
              tooltip="Export the elevation of the current view as a float32 GeoTIFF (.tif)"
              onClick={exportDTM}
              disabled={isExporting}
              // The hover-fade-to-Cancel behavior only applies once
              // canCancelExport is true (the Cancel button is only mounted
              // then) — gating group-hover:opacity-0 on isExporting alone
              // meant hovering during the first 1.5s faded this button to
              // nothing with no Cancel button underneath to replace it.
              className={cn(
                "block w-full bg-transparent",
                isExporting && "[&_svg]:animate-spin",
                isExporting && canCancelExport && "transition-opacity group-hover:opacity-0",
              )}
            />
            {isExporting && canCancelExport && (
              <Button
                variant="outline"
                size="sm"
                onClick={cancelExportDTM}
                // Standard page background (bg-background — white in light
                // theme, dark in dark theme), pinned the same in rest/hover/
                // light/dark so it never shifts to the outline variant's own
                // accent hover fill — only the text and border use the
                // destructive token, in both rest and hover states.
                // dark:border-destructive is needed alongside plain
                // border-destructive — the outline variant's own
                // dark:border-input is a *different* tailwind-merge conflict
                // group than plain border-*, so it otherwise survives
                // untouched in dark mode (same reasoning as the dark:hover:bg
                // override below it).
                className="cursor-pointer absolute inset-0 min-w-0 bg-background hover:bg-background dark:bg-background dark:hover:bg-background border-destructive dark:border-destructive text-destructive hover:text-destructive opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto"
              >
                <X className="h-3 w-3 sm:h-4 sm:w-4 mr-1 shrink-0" />
                <span className="truncate text-xs sm:text-sm">Cancel</span>
              </Button>
            )}
          </div>
        </div>
        {exportProgress !== null && (
          <Progress value={exportProgress * 100} className="h-1" />
        )}
        {exportError && (
          <p className="text-xs text-red-500">{exportError}</p>
        )}
        {exportWarning && (
          <p className="text-xs text-amber-600 dark:text-amber-500">{exportWarning}</p>
        )}
        <div className="flex gap-2">
          <TooltipButton
            icon={Layers}
            label="Layers"
            tooltip="Export layers, one file each: the snapshot, the elevation, the visualization modes as raw values or colour-mapped, the lighting, the basemap, and vectors such as contour lines and detections"
            onClick={() => setIsExportLayersOpen(true)}
            disabled={isExporting}
            className="flex-1 bg-transparent"
          />
          <ShareButton mapRef={mapRef} />
        </div>
        <TooltipButton
          icon={Images}
          label="Export Historical GeoTiffs"
          tooltip="Batch-export historical imagery GeoTIFFs per drawn feature × source × date"
          onClick={() => setIsExportMultiOpen(true)}
          className="w-full bg-transparent"
        />
        {exportSettings}
      </div>
      <ExportMultiDialog open={isExportMultiOpen} onOpenChange={setIsExportMultiOpen} getMapBounds={getMapBounds} getMapView={getMapView} />
      <ExportLayersDialog
        open={isExportLayersOpen}
        onOpenChange={setIsExportLayersOpen}
        mapRef={mapRef}
        getMapBounds={getMapBounds}
        maxResolution={maxResolution}
        // Contour lines moved here from their own button: they are one more
        // visible layer to export, as GeoJSON.
        contoursVisible={!hideContoursExport && state.showContoursAndGraticules && state.showContours}
        tellsVisible={state.tellsBeta && state.showTellsDetector}
        upstream={clientUpstream}
        terrainCredit={terrainFileCredit(state.sourceA, customTerrainSources)}
        demSource={useClientExport ? getClientExportSource(state.sourceA, customTerrainSources, { mapboxKey, maptilerKey }, clientUpstream) : null}
        lighting={{
          params: {
            matcapUrl: (MATCAP_TEXTURES.find((t) => t.id === state.matcapTextureId) ?? MATCAP_TEXTURES.find((t) => t.id === DEFAULT_MATCAP_ID)!).url,
            matcapRotationDeg: state.matcapRotationDeg,
            phongDiffuse: state.phongDiffuseStrength, phongSpecular: state.phongSpecularStrength,
            phongFresnelStrength: state.phongFresnelStrength, phongFresnelPower: state.phongFresnelPower,
            lightDir: state.illuminationDir, lightAlt: state.illuminationAlt,
            exaggeration: state.exaggeration, shadowRadiusPx: state.shadowRadiusPx,
          },
          shown: {
            matcap: state.showLightingEffects && state.showMatcap,
            phong: state.showLightingEffects && state.showPhong,
            shadow: state.showLightingEffects && state.showShadows,
          },
        }}
        onMakeFlat={() => {
          setState?.({ viewMode: "2d", pitch: 0, bearing: 0 })
          mapRef.current?.getMap()?.easeTo({ pitch: 0, bearing: 0, duration: 400 })
        }}
        derivedParams={{
          curvatureMode: state.curvatureMode, lrmRadius: state.lrmRadius, lrmMetric: lrmMetricOf(state),
          svfRadius: state.svfRadius, svfPrecision: state.svfPrecision,
          opennessRadius: state.opennessRadius, opennessMode: state.opennessMode, opennessPrecision: state.opennessPrecision,
          localDominanceMinRadius: state.localDominanceMinRadius, localDominanceMaxRadius: state.localDominanceMaxRadius,
        }}
        onExportContours={exportContours}
        onExportDem={(signal, filename) => (useClientExport ? exportDTMClientSide(signal, filename) : exportDTMViaTitiler(signal, filename))}
      />
    </Section>
  )
}