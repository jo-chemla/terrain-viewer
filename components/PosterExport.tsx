// Poster export (beta, Settings > Beta): a compact panel floating over the
// left of the map (beside its zoom controls) and a frame on view A with the picture's aspect ratio.
// The frame is anchored to the ground (lib/poster.ts: PosterFrame), so the
// map pans and zooms under it; its border and centre grip move it, its
// corners resize it. Export draws the framed area top-down at print
// resolution (lib/poster-render.ts) and saves a PNG or a PDF.
//
// A floating panel rather than the Dialog or Sheet primitives: both are
// modal, with a backdrop over the map, and the frame has to stay in reach.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { atom, useAtom, useAtomValue } from "jotai"
import type { MapRef } from "react-map-gl/maplibre"
import type { Map as MaplibreMap } from "maplibre-gl"
import { Frame, Loader2, Move, Printer, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SegmentedToggle } from "@/components/TerrainControlPanel/controls-components"
import { pushToast } from "@/components/ui/toast"
import { posterOpenAtom, customTerrainSourcesAtom } from "@/lib/settings-atoms"
import { terrainCreditById } from "@/lib/terrain-credit"
import { saveFile } from "@/lib/save-file"
import { sanitizeExportName, defaultExportName } from "@/lib/export-names"
import { track } from "@/lib/analytics"
import {
  PAPER_SIZES, POSTER_STYLES, clampFrame, formatScale, frameCorners, frameFromCorners, frameGroundWidthM, latFromMercatorY,
  lngFromMercatorX, mapScale, mercatorX, mercatorY, paperMm, paperPixels, posterLayout, posterRenderPlan, reshapeFrame,
  type PaperId, type PosterDpi, type PosterFormat, type PosterFrame, type PosterOrientation, type PosterStyle,
} from "@/lib/poster"
import { DEFAULT_POSTER_OPTIONS, pictureAspect, picturePrintWidthMm, posterCredits, posterFile, renderPoster, type PosterOptions } from "@/lib/poster-render"

/** The options stay as they were set while the tab is open. */
const posterOptionsAtom = atom<PosterOptions>(DEFAULT_POSTER_OPTIONS)
/** Width the panel takes on the left of the map, its margin included. */
const PANEL_FOOTPRINT_PX = 376

type Point = { x: number; y: number }

/** A frame that fills `share` of what the map shows beside the panel. */
function fitFrameToView(map: MaplibreMap, aspect: number, share = 0.74): PosterFrame {
  const box = map.getContainer().getBoundingClientRect()
  const padding = map.getPadding()
  const left = (padding.left ?? 0) + (box.width > 760 ? PANEL_FOOTPRINT_PX : 0)
  const right = box.width - (padding.right ?? 0)
  const top = padding.top ?? 0
  const bottom = box.height - (padding.bottom ?? 0)
  const cx = (left + right) / 2, cy = (top + bottom) / 2
  const width = Math.max(60, Math.min(right - left, (bottom - top) * aspect) * share)
  const merc = (x: number, y: number): Point => { const ll = map.unproject([x, y]); return { x: mercatorX(ll.lng), y: mercatorY(ll.lat) } }
  const a = merc(cx - width / 2, cy), b = merc(cx + width / 2, cy), c = merc(cx, cy)
  return clampFrame({ cx: c.x, cy: c.y, width: Math.hypot(b.x - a.x, b.y - a.y) }, aspect)
}

function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-2 min-w-0">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">{label}</Label>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function Toggle({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-2 min-w-0">
      <Label htmlFor={id} className="text-xs cursor-pointer min-w-0 break-words">{label}</Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="cursor-pointer shrink-0" />
    </div>
  )
}

/** The frame drawn over the map, in the map's own container. */
function FrameOverlay({ map, frame, aspect, label, onChange }: {
  map: MaplibreMap; frame: PosterFrame; aspect: number; label: string; onChange: (frame: PosterFrame) => void
}) {
  const container = map.getContainer()
  const [, setTick] = useState(0)
  useEffect(() => {
    const redraw = () => setTick((t) => t + 1)
    map.on("move", redraw)
    map.on("resize", redraw)
    return () => { map.off("move", redraw); map.off("resize", redraw) }
  }, [map])

  const size = { width: container.clientWidth, height: container.clientHeight }
  // The copy of the world the view is on: the frame is drawn there.
  const shift = Math.round(mercatorX(map.getCenter().lng) - frame.cx)
  const c = frameCorners(frame, aspect)
  const project = (x: number, y: number): Point => {
    const p = map.project([lngFromMercatorX(x + shift), latFromMercatorY(y)])
    return { x: p.x, y: p.y }
  }
  // North-west, north-east, south-east, south-west.
  const corners = [project(c.west, c.north), project(c.east, c.north), project(c.east, c.south), project(c.west, c.south)]
  const mercCorners: Point[] = [{ x: c.west, y: c.north }, { x: c.east, y: c.north }, { x: c.east, y: c.south }, { x: c.west, y: c.south }]
  const center = project(frame.cx, frame.cy)
  const quad = corners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
  const topMid = { x: (corners[0].x + corners[1].x) / 2, y: Math.min(corners[0].y, corners[1].y) }

  const drag = useRef<{ kind: "move"; start: Point; frame: PosterFrame } | { kind: "resize"; anchor: Point } | null>(null)
  const mercAt = (e: React.PointerEvent): Point => {
    const box = container.getBoundingClientRect()
    const ll = map.unproject([e.clientX - box.left, e.clientY - box.top])
    return { x: mercatorX(ll.lng) - shift, y: mercatorY(ll.lat) }
  }
  // The pointer is captured by the handle, so the map under it gets nothing
  // of the gesture and no camera command is issued while it is held.
  const begin = (start: (e: React.PointerEvent) => typeof drag.current) => (e: React.PointerEvent<SVGElement>) => {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = start(e)
  }
  const onPointerMove = (e: React.PointerEvent<SVGElement>) => {
    const d = drag.current
    if (!d) return
    const p = mercAt(e)
    if (d.kind === "move") onChange(clampFrame({ ...d.frame, cx: d.frame.cx + p.x - d.start.x, cy: d.frame.cy + p.y - d.start.y }, aspect))
    else onChange(clampFrame(frameFromCorners(d.anchor, p, aspect), aspect))
  }
  const end = (e: React.PointerEvent<SVGElement>) => {
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }
  const moveHandlers = { onPointerDown: begin((e) => ({ kind: "move", start: mercAt(e), frame })), onPointerMove, onPointerUp: end, onPointerCancel: end }

  return createPortal(
    <svg data-poster-frame width={size.width} height={size.height} className="absolute inset-0 z-[5] pointer-events-none select-none touch-none" style={{ overflow: "hidden" }}>
      <path d={`M0 0H${size.width}V${size.height}H0Z M${corners.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" L")}Z`} fillRule="evenodd" fill="rgba(0,0,0,0.38)" />
      <polygon points={quad} fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth={4} />
      <polygon points={quad} fill="none" stroke="#fff" strokeWidth={2} />
      {/* A wide, unseen stroke to grab: the border moves the frame, its inside stays the map's. */}
      <polygon points={quad} fill="none" stroke="transparent" strokeWidth={16} style={{ pointerEvents: "stroke", cursor: "move" }} {...moveHandlers}>
        <title>Drag to move the frame</title>
      </polygon>
      <g transform={`translate(${center.x.toFixed(1)} ${center.y.toFixed(1)})`} style={{ pointerEvents: "all", cursor: "move" }} {...moveHandlers}>
        <title>Drag to move the frame</title>
        <circle r={15} fill="#fff" stroke="rgba(0,0,0,0.55)" strokeWidth={1.5} />
        <Move x={-9} y={-9} width={18} height={18} color="#16181b" />
      </g>
      {corners.map((p, i) => (
        <rect
          key={i} x={p.x - 7} y={p.y - 7} width={14} height={14} rx={2} fill="#fff" stroke="rgba(0,0,0,0.65)" strokeWidth={1.5}
          style={{ pointerEvents: "all", cursor: i % 2 === 0 ? "nwse-resize" : "nesw-resize" }}
          onPointerDown={begin(() => ({ kind: "resize", anchor: mercCorners[(i + 2) % 4] }))} onPointerMove={onPointerMove} onPointerUp={end} onPointerCancel={end}
        >
          <title>Drag to resize the frame (the paper's shape is kept)</title>
        </rect>
      ))}
      <text x={topMid.x} y={topMid.y - 10} textAnchor="middle" fontSize={12} fontWeight={600} fill="#fff" stroke="rgba(0,0,0,0.7)" strokeWidth={3} paintOrder="stroke">{label}</text>
    </svg>,
    container,
  )
}

export function PosterExport({ mapRef, place, tilted, terrainSourceId }: {
  mapRef: React.RefObject<MapRef | null>
  /** The terrain source the modes are computed from, credited on the sheet; null when the view has none. */
  terrainSourceId: string | null
  /** The searched place's name, offered as the subtitle. */
  place: string
  /** The view is 3D, pitched or rotated: the poster is not what it shows. */
  tilted: boolean
}) {
  const [open, setOpen] = useAtom(posterOpenAtom)
  // The beta flag going off unmounts this: the next switch on starts closed.
  useEffect(() => () => setOpen(false), [setOpen])
  const [options, setOptions] = useAtom(posterOptionsAtom)
  const set = useCallback(<K extends keyof PosterOptions>(key: K, value: PosterOptions[K]) => setOptions((o) => ({ ...o, [key]: value })), [setOptions])
  const map = open ? mapRef.current?.getMap() ?? null : null

  const aspect = pictureAspect(options)
  const [frame, setFrame] = useState<PosterFrame | null>(null)
  const aspectRef = useRef(aspect)
  // Opened: the frame is placed in the view, and the place searched for is offered as the subtitle.
  useEffect(() => {
    if (!open || !map) { setFrame(null); return }
    setFrame(fitFrameToView(map, aspectRef.current))
    if (place) setOptions((o) => (o.subtitle ? o : { ...o, subtitle: place }))
    // `place` is read once, at opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, map, setOptions])
  // Another paper, orientation or style: the same place, in the new shape.
  useEffect(() => {
    if (aspectRef.current === aspect) return
    const from = aspectRef.current
    aspectRef.current = aspect
    // Kept on screen: a portrait frame turned landscape would run under the panels.
    setFrame((f) => (f ? { ...reshapeFrame(f, from, aspect), width: Math.min(reshapeFrame(f, from, aspect).width, map ? fitFrameToView(map, aspect, 0.94).width : Infinity) } : f))
  }, [aspect, map])

  const [progress, setProgress] = useState<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const sheet = paperPixels(options.paper, options.orientation, options.dpi)
  const sheetMm = paperMm(options.paper, options.orientation)
  const layout = useMemo(() => posterLayout(sheet, options.style), [sheet.width, sheet.height, options.style]) // eslint-disable-line react-hooks/exhaustive-deps
  const printWidthMm = picturePrintWidthMm(options)
  const scale = frame ? mapScale(frameGroundWidthM(frame), printWidthMm) : null
  const chunks = frame ? posterRenderPlan({ width: layout.map.width, height: layout.map.height }, options.dpi, frame).chunks.length : 0
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const extraCredits = useMemo(() => [terrainCreditById(terrainSourceId, customTerrainSources)], [terrainSourceId, customTerrainSources])
  const credits = map ? posterCredits(map, extraCredits) : ""
  const paperLabel = PAPER_SIZES.find((p) => p.id === options.paper)?.label.replace(/ \(.*/, "") ?? ""
  const square = sheetMm.width === sheetMm.height

  const exportPoster = useCallback(async () => {
    if (!map || !frame || abortRef.current) return
    const controller = new AbortController()
    abortRef.current = controller
    setProgress(0)
    try {
      const result = await renderPoster(map, frame, options, (done, total) => setProgress(total ? done / total : 0), controller.signal, extraCredits)
      const blob = await posterFile(result.canvas, options)
      const name = `${options.title.trim() ? sanitizeExportName(options.title) : defaultExportName()}_poster.${options.format}`
      saveFile(blob, name)
      track("actions-export", { kind: "poster", paper: options.paper, dpi: options.dpi, style: options.style, format: options.format })
      pushToast({
        key: "poster",
        tone: result.errors || result.incomplete ? "warn" : undefined,
        title: "Poster saved",
        body: `${name}, ${result.canvas.width} × ${result.canvas.height} px, ${formatScale(result.scale)}.${result.errors ? ` ${result.errors} tile${result.errors > 1 ? "s" : ""} could not be loaded: check the picture for blank areas.` : ""}${result.incomplete ? ` ${result.incomplete} piece${result.incomplete > 1 ? "s were" : " was"} drawn before all tiles were ready (time limit): check the picture for blank areas, or export at 150 dpi.` : ""}`,
        duration: 8000,
      })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        console.error("Poster export failed:", error)
        pushToast({ key: "poster", tone: "alert", title: "Poster export failed", body: error instanceof Error ? error.message : String(error) })
      }
    } finally {
      abortRef.current = null
      setProgress(null)
    }
  }, [map, frame, options, extraCredits])

  if (!open || !map || !frame) return null
  const busy = progress !== null

  return (
    <>
      <FrameOverlay map={map} frame={frame} aspect={aspect} label={`${paperLabel}${square ? "" : `, ${options.orientation}`} · ${scale ? formatScale(scale) : ""}`} onChange={setFrame} />
      {createPortal(
        <div
          data-poster-panel
          role="dialog" aria-label="Poster export"
          className="fixed left-14 top-3 z-40 flex w-[308px] min-w-0 max-w-[calc(100vw-4.25rem)] max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-lg border bg-background text-foreground shadow-lg break-words"
        >
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2 min-w-0">
            <h3 className="flex items-center gap-2 text-sm font-semibold min-w-0"><Printer className="h-4 w-4 shrink-0" /><span className="min-w-0 break-words">Poster <span className="font-normal text-muted-foreground">(beta)</span></span></h3>
            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Close the poster export" onClick={() => { abortRef.current?.abort(); setOpen(false) }}><X className="h-4 w-4" /></Button>
          </div>
          <div className="space-y-2.5 overflow-y-auto px-3 py-2.5 min-w-0">
            <Row label="Paper">
              <Select value={options.paper} items={Object.fromEntries(PAPER_SIZES.map((p) => [p.id, p.label]))} onValueChange={(v) => v && set("paper", v as PaperId)}>
                <SelectTrigger className="h-8 w-full text-xs" aria-label="Paper size"><SelectValue /></SelectTrigger>
                <SelectContent>{PAPER_SIZES.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
            <Row label="Orientation">
              <SegmentedToggle<PosterOrientation> value={options.orientation} onChange={(v) => set("orientation", v)} disabled={square} className="w-full" options={[{ value: "portrait", label: "Portrait" }, { value: "landscape", label: "Landscape" }]} />
            </Row>
            <Row label="Resolution">
              <SegmentedToggle<"150" | "300"> value={String(options.dpi) as "150" | "300"} onChange={(v) => set("dpi", Number(v) as PosterDpi)} className="w-full" options={[{ value: "150", label: "150 dpi" }, { value: "300", label: "300 dpi" }]} />
            </Row>
            <Row label="Layout">
              <Select value={options.style} items={Object.fromEntries(POSTER_STYLES.map((s) => [s.id, s.label]))} onValueChange={(v) => v && set("style", v as PosterStyle)}>
                <SelectTrigger className="h-8 w-full text-xs" aria-label="Layout style"><SelectValue /></SelectTrigger>
                <SelectContent>{POSTER_STYLES.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
            <Row label="Title" htmlFor="poster-title">
              <Input id="poster-title" value={options.title} onChange={(e) => set("title", e.target.value)} placeholder="Title" className="h-8 text-xs cursor-text" />
            </Row>
            <Row label="Subtitle" htmlFor="poster-subtitle">
              <Input id="poster-subtitle" value={options.subtitle} onChange={(e) => set("subtitle", e.target.value)} placeholder="Optional" className="h-8 text-xs cursor-text" />
            </Row>
            <div className="space-y-1.5 pt-0.5">
              <Toggle id="poster-coordinates" label="Coordinates of the centre" checked={options.showCoordinates} onChange={(v) => set("showCoordinates", v)} />
              <Toggle id="poster-scale-bar" label="Scale bar" checked={options.showScaleBar} onChange={(v) => set("showScaleBar", v)} />
              <Toggle id="poster-scale-text" label={`Scale ${scale ? formatScale(scale) : ""}`} checked={options.showScaleText} onChange={(v) => set("showScaleText", v)} />
              <Toggle id="poster-north" label="North arrow" checked={options.showNorth} onChange={(v) => set("showNorth", v)} />
              <Toggle id="poster-credits" label="Credits line" checked={options.showCredits} onChange={(v) => set("showCredits", v)} />
              {!options.showCredits && <p className="text-[11px] text-muted-foreground">The credits stay on the sheet, in small print in the picture's corner: most sources require them.</p>}
            </div>
            <Row label="Format">
              <SegmentedToggle<PosterFormat> value={options.format} onChange={(v) => set("format", v)} className="w-full" options={[{ value: "png", label: "PNG" }, { value: "pdf", label: "PDF" }]} />
            </Row>
            <div className="space-y-1 rounded-md bg-muted/60 px-2 py-1.5 text-[11px] text-muted-foreground" data-poster-summary>
              <p><span className="font-semibold text-foreground">{scale ? formatScale(scale) : ""}</span> on paper: the frame is {formatGround(frameGroundWidthM(frame))} wide, printed on {Math.round(printWidthMm)} mm.</p>
              <p>Sheet {sheet.width} × {sheet.height} px ({Math.round(sheetMm.width)} × {Math.round(sheetMm.height)} mm), drawn in {chunks} piece{chunks > 1 ? "s" : ""}.</p>
              <p className="break-words">Credits: {credits || "none stated by the sources shown"}</p>
              <p>{tilted ? "The view is tilted, rotated or 3D: the poster is drawn top-down, north up, without the terrain mesh." : "Drawn top-down, north up."} It shows view A's layers at the print's own zoom.</p>
            </div>
          </div>
          <div className="space-y-2 border-t px-3 py-2 min-w-0">
            {busy && <Progress value={(progress ?? 0) * 100} className="h-1" />}
            <div className="flex gap-2 min-w-0">
              <Button variant="outline" size="sm" className="flex-1 min-w-0 cursor-pointer" disabled={busy} onClick={() => setFrame(fitFrameToView(map, aspect))}>
                <Frame className="h-4 w-4 shrink-0" /><span className="truncate">Fit to view</span>
              </Button>
              {busy ? (
                <Button variant="outline" size="sm" className="flex-1 min-w-0 cursor-pointer border-destructive text-destructive hover:text-destructive" onClick={() => abortRef.current?.abort()}>
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" /><span className="truncate">Cancel</span>
                </Button>
              ) : (
                <Button size="sm" className="flex-1 min-w-0 cursor-pointer" onClick={() => void exportPoster()}>
                  <Printer className="h-4 w-4 shrink-0" /><span className="truncate">Export {options.format.toUpperCase()}</span>
                </Button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

function formatGround(meters: number): string {
  return meters >= 10000 ? `${Math.round(meters / 1000)} km` : meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`
}
