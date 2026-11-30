import type React from "react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { atom, useAtom, useAtomValue } from "jotai"
import { Copy, Loader2, Pentagon, RefreshCw, X } from "lucide-react"
import type { TerraDraw } from "terra-draw"
import type { MapRef } from "react-map-gl/maplibre"
import { Button } from "@/components/ui/button"
import { Tip } from "@/components/ui/tooltip"
import { pushToast } from "@/components/ui/toast"
import { activeDrawModeAtom, drawingFeaturesAtom } from "./TerraDrawSystem"
import { formatVolumeReport, measureChangeVolume, type LngLat, type VolumeOperand, type VolumeResult } from "@/lib/ndsm-volume"

type Measured = VolumeResult & { z: number; tiles: number; pixelM: number }

// Session state, so the result survives the section collapsing: the drawn
// polygon's id (a feature of the Drawings store, so it stays on the map and
// can be edited there) and the last result.
const volumePolygonIdAtom = atom<string | null>(null)
const volumeResultAtom = atom<Measured | null>(null)

/** The polygon is read one level coarser at a time until it fits in this
 *  many tiles (lib/ndsm-volume.ts tilesForPolygon). */
const MAX_TILES = 64

const num = (v: number, digits?: number) => {
  const abs = Math.abs(v)
  const d = digits ?? (abs >= 100 ? 0 : abs >= 10 ? 1 : 2)
  return v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 })
}

/**
 * Measure change volume: the user draws a polygon (the app's terra-draw), and
 * the cut, fill, net volume, area and mean change of the mode's difference
 * over it are summed from both sources' tiles (lib/ndsm-volume.ts), with the
 * offset and Min. Change as set. Re-measured when those, the operands or the
 * polygon (edited in the Drawings tool) change.
 */
export const NdsmVolumeTool: React.FC<{
  draw: TerraDraw | null
  mapRef?: React.RefObject<MapRef | null>
  /** Minuend and subtrahend, Invert already applied; null while unresolved. */
  minuend: VolumeOperand | null
  subtrahend: VolumeOperand | null
  offsetM: number
  deadbandM: number
  /** "DSM − DTM": the report's first line. */
  formula: string
}> = ({ draw, mapRef, minuend, subtrahend, offsetM, deadbandM, formula }) => {
  const [polygonId, setPolygonId] = useAtom(volumePolygonIdAtom)
  const [result, setResult] = useAtom(volumeResultAtom)
  const [activeDrawMode, setActiveDrawMode] = useAtom(activeDrawModeAtom)
  const features = useAtomValue(drawingFeaturesAtom)
  const [drawing, setDrawing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ctrlRef = useRef<AbortController | null>(null)

  const feature = useMemo(() => (polygonId ? features.find((f) => String(f.id) === polygonId) : undefined), [features, polygonId])
  const rings = feature?.geometry?.type === "Polygon" ? (feature.geometry.coordinates as LngLat[][]) : null
  const ringsKey = rings ? JSON.stringify(rings) : ""

  // The polygon deleted in the Drawings tool: the result goes with it.
  useEffect(() => {
    if (polygonId && !feature && !drawing) {
      // The store syncs a moment after a create: wait for a real absence.
      const t = setTimeout(() => { setPolygonId(null); setResult(null) }, 600)
      return () => clearTimeout(t)
    }
  }, [polygonId, feature, drawing, setPolygonId, setResult])

  // Leaving polygon mode (Escape, another tool) cancels the drawing.
  useEffect(() => { if (drawing && activeDrawMode !== "polygon") setDrawing(false) }, [drawing, activeDrawMode])

  const compute = useCallback(async (r: LngLat[][]) => {
    const map = mapRef?.current?.getMap()
    if (!minuend || !subtrahend || !map) { setError("Both sources have to be resolvable first: one is still loading, or no subtrahend is chosen."); return }
    ctrlRef.current?.abort()
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    setBusy(true); setError(null)
    try {
      // The screen's resolution: 256 px tiles one level deeper than the
      // map's zoom (MapLibre's zoom counts 512 px tiles), at most z18.
      const zStart = Math.min(18, Math.floor(map.getZoom()) + 1)
      const m = await measureChangeVolume(r, zStart, minuend, subtrahend, { offsetM, deadbandM, maxTiles: MAX_TILES, signal: ctrl.signal })
      if (ctrl.signal.aborted) return
      setResult(m)
      if (!m.validPixels) setError("Neither source has data under this polygon at this zoom.")
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "The sources could not be read")
    } finally {
      if (ctrlRef.current === ctrl) { setBusy(false); ctrlRef.current = null }
    }
  }, [mapRef, minuend, subtrahend, offsetM, deadbandM, setResult])

  // Re-measure when the polygon, the operands, the offset or Min. Change
  // change (debounced: a slider drag is one measurement).
  useEffect(() => {
    if (!rings) return
    const t = setTimeout(() => void compute(rings), 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringsKey, compute])
  useEffect(() => () => ctrlRef.current?.abort(), [])

  // The drawn polygon: terra-draw's finish event in polygon mode.
  useEffect(() => {
    if (!draw || !drawing) return
    const onFinish = (id: string | number, ctx: { mode: string; action: string }) => {
      if (ctx.mode !== "polygon" || ctx.action !== "draw") return
      setDrawing(false)
      setPolygonId(String(id))
      try {
        // Outline only (TerraDrawSystem's styles), so the difference shows
        // through; named for the Drawings list.
        draw.updateFeatureProperties(id, { outlineOnly: true, name: "Change volume" })
        draw.setMode("select"); setActiveDrawMode("select")
      } catch { /* stopped */ }
    }
    draw.on("finish", onFinish)
    return () => draw.off("finish", onFinish)
  }, [draw, drawing, setPolygonId, setActiveDrawMode])

  const removePolygon = () => {
    if (polygonId && draw) { try { draw.removeFeatures([polygonId]) } catch { /* already gone */ } }
    setPolygonId(null); setResult(null); setError(null)
    ctrlRef.current?.abort()
  }
  const startDrawing = () => {
    if (!draw) { pushToast({ key: "ndsm-volume", tone: "warn", title: "The drawing tools are not ready", body: "Wait for the map to finish loading, then try again." }); return }
    removePolygon()
    try { draw.setMode("polygon"); setActiveDrawMode("polygon"); setDrawing(true) } catch { /* not started yet */ }
  }
  const cancelDrawing = () => {
    try { draw?.setMode("select"); setActiveDrawMode("select") } catch { /* stopped */ }
    setDrawing(false)
  }

  const copy = async () => {
    if (!result) return
    const text = formatVolumeReport(result, { z: result.z, pixelM: result.pixelM, formula, offsetM, deadbandM })
    try {
      await navigator.clipboard.writeText(text)
      pushToast({ key: "ndsm-volume", title: "Change volume copied" })
    } catch {
      pushToast({ key: "ndsm-volume", tone: "alert", title: "Could not copy to the clipboard", body: text, duration: 20000 })
    }
  }

  const rows: [string, string, string?][] = result ? [
    ["Cut", `${num(result.cutM3)} m³`, "Volume of negative change: where the first source is lower than the subtracted one"],
    ["Fill", `${num(result.fillM3)} m³`, "Volume of positive change: where the first source is higher"],
    ["Net", `${result.netM3 > 0 ? "+" : ""}${num(result.netM3)} m³`, "Fill minus cut"],
    ["Area", `${num(result.areaM2)} m²`, "Ground area of the polygon (pixels whose centers are inside it)"],
    ["With data", `${num(result.coverage * 100, 1)} %`, "Share of the area where both sources have a value; pixels without one are left out of every figure"],
    ["Mean change", Number.isFinite(result.meanM) ? `${result.meanM > 0 ? "+" : ""}${num(result.meanM)} m` : "n/a", "Net volume over the area with data"],
  ] : []

  return (
    <div className="space-y-2 min-w-0" data-testid="ndsm-volume-tool">
      <div className="flex items-center gap-2 min-w-0">
        {drawing ? (
          <Button variant="default" size="sm" className="flex-1 min-w-0 cursor-pointer" onClick={cancelDrawing}>
            <X className="h-3.5 w-3.5" /> <span className="truncate">Cancel drawing</span>
          </Button>
        ) : (
          <Tip content="Draw a polygon on the map: the cut, fill and net volume of the difference inside it, with the offset and Min. Change as set">
            <Button variant="outline" size="sm" className="flex-1 min-w-0 cursor-pointer" onClick={startDrawing} disabled={!draw}>
              <Pentagon className="h-3.5 w-3.5" /> <span className="truncate">{polygonId ? "Redraw polygon" : "Measure change volume"}</span>
            </Button>
          </Tip>
        )}
        {polygonId && !drawing && (<>
          <Tip content="Measure again (at the current zoom)"><Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Measure again" disabled={busy || !rings} onClick={() => rings && void compute(rings)}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </Button></Tip>
          <Tip content="Copy the result as text"><Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Copy the result" disabled={!result} onClick={() => void copy()}>
            <Copy className="h-3.5 w-3.5" />
          </Button></Tip>
          <Tip content="Remove the polygon and the result"><Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Clear the volume measurement" onClick={removePolygon}>
            <X className="h-3.5 w-3.5" />
          </Button></Tip>
        </>)}
      </div>
      {drawing && <p className="text-xs text-muted-foreground break-words">Click the polygon's corners on the map, then click the first one (or double-click) to close it.</p>}
      {error && <p className="text-xs text-destructive break-words">{error}</p>}
      {result && (
        <div className={`rounded-md border p-2 space-y-1 min-w-0 ${busy ? "opacity-60" : ""}`}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
            {rows.map(([k, v, hint]) => (
              <div key={k} className="contents" title={hint}>
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="text-right tabular-nums truncate">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="text-[11px] text-muted-foreground break-words">
            {formula}{offsetM ? `, offset ${offsetM > 0 ? "+" : ""}${offsetM} m` : ""}{deadbandM ? `, changes under ${deadbandM} m counted as none` : ""}. Read at zoom {result.z} ({result.pixelM >= 10 ? Math.round(result.pixelM) : result.pixelM.toFixed(2)} m pixels, {result.tiles} tile{result.tiles === 1 ? "" : "s"}); zoom in and measure again for finer pixels.
          </p>
        </div>
      )}
    </div>
  )
}
