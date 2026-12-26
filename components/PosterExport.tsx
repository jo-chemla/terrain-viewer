// Poster export: a compact panel floating over the left of the map (beside
// its zoom controls) and a frame on view A with the picture's aspect ratio.
// Two ways to draw (the panel's View choice):
// - top-down, north up: the frame is anchored to the ground (lib/poster.ts:
//   PosterFrame), so the map pans and zooms under it; its border and centre
//   grip move it, its corners resize it.
// - as seen (tilt, rotation, 3D terrain): the frame is a rectangle of the
//   screen, centred on the view's centre of perspective; the map is moved
//   under it.
// Export draws the picture at print resolution (lib/poster-render.ts) and
// saves a PNG or a PDF.
//
// A floating panel rather than the Dialog or Sheet primitives: both are
// modal, with a backdrop over the map, and the frame has to stay in reach.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { atom, useAtom, useAtomValue } from "jotai"
import type { MapRef } from "react-map-gl/maplibre"
import type { Map as MaplibreMap } from "maplibre-gl"
import { Frame, Loader2, Move, Printer, TriangleAlert, X } from "lucide-react"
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
  EARTH_CIRCUMFERENCE_M, MANY_TILES, PAPER_SIZES, POSTER_STYLES, clampFrame, formatScale, frameCorners, frameFromCorners, frameGroundWidthM, latFromMercatorY,
  lngFromMercatorX, mapScale, mercatorX, mercatorY, paperMm, paperPixels, posterLayout, posterPieces, reshapeFrame, tileNeedText,
  type PaperId, type PosterDpi, type PosterFormat, type PosterFrame, type PosterOrientation, type PosterStyle, type PosterView, type Rect,
} from "@/lib/poster"
import {
  DEFAULT_POSTER_OPTIONS, maxPieceCanvasPx, pictureAspect, picturePrintWidthMm, posterCredits, posterFile, posterNoticesFor, posterTileNeeds, renderPoster, seenHasNoScale, PosterSheetLostError,
  type PosterOptions, type PosterTarget,
} from "@/lib/poster-render"
import { riverRemTrendExtent } from "@/lib/river-rem-protocol"

/** The options stay as they were set while the tab is open. */
const posterOptionsAtom = atom<PosterOptions>(DEFAULT_POSTER_OPTIONS)
/** Width the panel takes on the left of the map, its margin included. */
const PANEL_FOOTPRINT_PX = 376
/** The least width left beside the panel for the frame to be placed there. */
const MIN_ROOM_BESIDE_PANEL_PX = 150

type Point = { x: number; y: number }

/** The part of the map's container left free by the panel and the map's own
 *  padding (the sidebar), in CSS pixels. */
function freeArea(map: MaplibreMap): { left: number; right: number; top: number; bottom: number } {
  const box = map.getContainer().getBoundingClientRect()
  const padding = map.getPadding()
  const right = box.width - (padding.right ?? 0)
  // The panel is fixed to the page's left: what of it lies over this map (all
  // of it on a single view, less on view A of a split or a grid, whose map is
  // narrower). Left out when the room beside it would be a sliver: the frame
  // then goes under the panel, as on a phone.
  const panel = Math.max(0, PANEL_FOOTPRINT_PX - box.left)
  const beside = right - Math.max(padding.left ?? 0, panel)
  return {
    left: beside >= MIN_ROOM_BESIDE_PANEL_PX ? Math.max(padding.left ?? 0, panel) : padding.left ?? 0, right,
    top: padding.top ?? 0, bottom: box.height - (padding.bottom ?? 0),
  }
}

/** The screen rectangle a view is drawn "as seen" from: the picture's shape,
 *  as large as fits beside the panel, in the middle of that room. It need
 *  not be centred on the view's centre of perspective: the print draws the
 *  rectangle as the part of the screen's perspective it is. */
function seenFrameRect(map: MaplibreMap, aspect: number, share = 0.92): Rect {
  const free = freeArea(map)
  const width = Math.max(60, Math.min(free.right - free.left, (free.bottom - free.top) * aspect) * share)
  return { x: (free.left + free.right - width) / 2, y: (free.top + free.bottom - width / aspect) / 2, width, height: width / aspect }
}

/** A frame that fills `share` of what the map shows beside the panel. */
function fitFrameToView(map: MaplibreMap, aspect: number, share = 0.74): PosterFrame {
  const { left, right, top, bottom } = freeArea(map)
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

/** The frame of a view drawn as seen: a rectangle of the screen, not of the
 *  ground. Nothing to drag: the map is moved under it. */
function SeenFrameOverlay({ map, rect, label }: { map: MaplibreMap; rect: Rect; label: string }) {
  const container = map.getContainer()
  const size = { width: container.clientWidth, height: container.clientHeight }
  const { x, y, width, height } = rect
  return createPortal(
    <svg data-poster-frame width={size.width} height={size.height} className="absolute inset-0 z-[5] pointer-events-none select-none" style={{ overflow: "hidden" }}>
      <path d={`M0 0H${size.width}V${size.height}H0Z M${x.toFixed(1)} ${y.toFixed(1)}h${width.toFixed(1)}v${height.toFixed(1)}h${(-width).toFixed(1)}Z`} fillRule="evenodd" fill="rgba(0,0,0,0.38)" />
      <rect x={x} y={y} width={width} height={height} fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth={4} />
      <rect x={x} y={y} width={width} height={height} fill="none" stroke="#fff" strokeWidth={2} />
      <text x={x + width / 2} y={y - 10} textAnchor="middle" fontSize={12} fontWeight={600} fill="#fff" stroke="rgba(0,0,0,0.7)" strokeWidth={3} paintOrder="stroke">{label}</text>
    </svg>,
    container,
  )
}

export function PosterExport({ mapRef, place, tilted, terrainSourceId, imagery, split, rem }: {
  mapRef: React.RefObject<MapRef | null>
  /** The terrain source the modes are computed from, credited on the sheet; null when the view has none. */
  terrainSourceId: string | null
  /** The searched place's name, offered as the subtitle. */
  place: string
  /** The view is 3D, pitched or rotated: the panel opens on "As seen". */
  tilted: boolean
  /** The dated imagery view A draws (the day the timeline pill shows, and the source's name), or null. */
  imagery: { date: string; name: string } | null
  /** Several views are shown: the poster is view A's. */
  split: boolean
  /** The River REM mode: the frame is checked against the area the REM was computed for. */
  rem: boolean
}) {
  const [open, setOpen] = useAtom(posterOpenAtom)
  useEffect(() => () => setOpen(false), [setOpen])
  const [options, setOptions] = useAtom(posterOptionsAtom)
  const set = useCallback(<K extends keyof PosterOptions>(key: K, value: PosterOptions[K]) => setOptions((o) => ({ ...o, [key]: value })), [setOptions])
  const map = open ? mapRef.current?.getMap() ?? null : null

  const aspect = pictureAspect(options)
  const [frame, setFrame] = useState<PosterFrame | null>(null)
  const aspectRef = useRef(aspect)
  const tiltedRef = useRef(tilted)
  tiltedRef.current = tilted
  // Opened: the frame is placed in the view, the place searched for is
  // offered as the subtitle, and a tilted, turned or 3D view is drawn as seen.
  useEffect(() => {
    if (!open || !map) { setFrame(null); return }
    setFrame(fitFrameToView(map, aspectRef.current))
    setOptions((o) => ({ ...o, view: tiltedRef.current ? "seen" : "topdown", subtitle: o.subtitle || place }))
    // `place` and the tilt are read once, at opening.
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
  // The summary (tiles, zoom, the scale of a view as seen) and the notices follow the map.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!map) return
    const redraw = () => setTick((t) => t + 1)
    // "idle" too: a landmark model, a warped map or the detector's candidates
    // arrive without the map moving, and the notices tell of what is shown now.
    map.on("move", redraw); map.on("resize", redraw); map.on("styledata", redraw); map.on("idle", redraw)
    return () => { map.off("move", redraw); map.off("resize", redraw); map.off("styledata", redraw); map.off("idle", redraw) }
  }, [map])

  // While exporting: the share done (0 to 1) and what the bar's caption says.
  const [progress, setProgress] = useState<{ share: number; text: string } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // The panel going away (the view rebuilt) stops an export under way: said, not silent.
  useEffect(() => () => {
    if (!abortRef.current) return
    abortRef.current.abort()
    pushToast({ key: "poster", tone: "warn", title: "Poster export stopped", body: "The view was rebuilt while the poster was drawn: no file was saved. Open the poster panel and export again." })
  }, [])

  const sheet = paperPixels(options.paper, options.orientation, options.dpi)
  const sheetMm = paperMm(options.paper, options.orientation)
  const layout = useMemo(() => posterLayout(sheet, options.style), [sheet.width, sheet.height, options.style]) // eslint-disable-line react-hooks/exhaustive-deps
  const picture = useMemo(() => ({ width: layout.map.width, height: layout.map.height }), [layout])
  const printWidthMm = picturePrintWidthMm(options)
  const seen = options.view === "seen"
  const seenRect = map && seen ? seenFrameRect(map, aspect) : null
  // A view as seen has one scale only while it is neither tilted nor turned.
  const noScale = !!map && seen && seenHasNoScale(map)
  const target: PosterTarget | null = !map ? null
    : seen ? (seenRect ? { view: "seen", frameCss: seenRect } : null)
    : frame ? { view: "topdown", frame } : null
  const groundWidth = !map || !target ? 0
    : target.view === "topdown" ? frameGroundWidthM(target.frame)
    : (target.frameCss.width * EARTH_CIRCUMFERENCE_M * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom())
  const scale = groundWidth && !noScale ? mapScale(groundWidth, printWidthMm) : null
  const pieces = map ? posterPieces(picture, options.dpi, maxPieceCanvasPx(map)) : null
  const pieceCount = pieces?.pieces.length ?? 0
  // The zoom the poster is drawn at (512 px tiles, as the map counts it), and the tiles that takes.
  const printZoom = !map || !target || !pieces ? null
    : target.view === "topdown" ? Math.log2(picture.width / pieces.pixelRatio / (512 * target.frame.width))
    : map.getZoom() + Math.log2(picture.width / pieces.pixelRatio / target.frameCss.width)
  const needs = map && target ? posterTileNeeds(map, target, picture, options.dpi) : []
  const tileTotal = needs.reduce((n, need) => n + need.tiles, 0)
  // What the poster will miss: a layer that cannot be printed (3D landmark
  // models, maps warped by Allmaps, the tells detector's candidates) and has
  // something inside the frame now. Told here while the frame is placed, and
  // again when the export starts.
  const notices = map && target ? posterNoticesFor(map, target, aspect) : []
  // The REM's reference surface is one grid for the area the river was found
  // in: a frame past it reads the grid's edge, a wrong REM.
  const remOutside = useMemo(() => {
    if (!rem || !target || target.view !== "topdown") return false
    const extent = riverRemTrendExtent()
    if (!extent) return false
    const c = frameCorners(target.frame, aspect)
    const x = (v: number) => (v - 0.5) * EARTH_CIRCUMFERENCE_M, y = (v: number) => (0.5 - v) * EARTH_CIRCUMFERENCE_M
    return x(c.west) < extent.x0 || x(c.east) > extent.x1 || y(c.south) < extent.y0 || y(c.north) > extent.y1
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rem, frame, aspect, options.view])
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const extraCredits = useMemo(() => [terrainCreditById(terrainSourceId, customTerrainSources)], [terrainSourceId, customTerrainSources])
  const credits = map ? posterCredits(map, extraCredits) : ""
  const paperLabel = PAPER_SIZES.find((p) => p.id === options.paper)?.label.replace(/ \(.*/, "") ?? ""
  const square = sheetMm.width === sheetMm.height

  const exportPoster = useCallback(async () => {
    if (!map || !target || abortRef.current) return
    const controller = new AbortController()
    abortRef.current = controller
    setProgress({ share: 0, text: "Loading the style…" })
    const started = performance.now()
    // Read when the export starts: the frame and the layers as they are now.
    const missing = posterNoticesFor(map, target, aspect).map((n) => n.text)
    if (missing.length) pushToast({ key: "poster-unprinted", tone: "warn", title: "Not on this poster", body: `${missing.join(". ")}. The rest of the view is.`, duration: 12000 })
    const onProgress = (done: number, total: number, tiles?: { loaded: number; total: number }) => {
      // Within a piece, the tiles that are in; the last tenth of a piece is its drawing.
      const within = tiles?.total ? 0.9 * (tiles.loaded / tiles.total) : 0
      const piece = total > 1 ? `Piece ${Math.min(done + 1, total)} of ${total}` : ""
      const tileText = tiles?.total ? `${tiles.loaded} of ${tiles.total} tiles` : ""
      setProgress({ share: total ? Math.min(1, (done + within) / total) : 0, text: done >= total ? "Writing the file…" : [piece, tileText].filter(Boolean).join(" · ") || "Loading tiles…" })
    }
    try {
      // Drawn and encoded again, once, when the browser emptied the sheet before the file was made.
      const draw = async (attempt: number): Promise<{ result: Awaited<ReturnType<typeof renderPoster>>; drawn: number; blob: Blob }> => {
        try {
          const result = await renderPoster(map, target, options, { extraCredits, imagery, shareUrl: window.location.href }, onProgress, controller.signal)
          const drawn = performance.now()
          return { result, drawn, blob: await posterFile(result.sheet, options, result.metadata) }
        } catch (error) {
          if (!(error instanceof PosterSheetLostError) || attempt >= 1 || controller.signal.aborted) throw error
          console.warn("[poster] the sheet was emptied by the browser before it was encoded: drawn again")
          return draw(attempt + 1)
        }
      }
      const { result, drawn, blob } = await draw(0)
      const name = `${options.title.trim() ? sanitizeExportName(options.title) : defaultExportName()}_poster.${options.format}`
      saveFile(blob, name)
      const seconds = (performance.now() - started) / 1000
      // Dev-only: the last run's figures, for a console or an automated browser.
      if (import.meta.env.DEV) Object.assign((window as { __tvPoster?: object }).__tvPoster ?? {}, { last: { pictureMs: Math.round(result.pictureMs), encodeMs: Math.round(performance.now() - drawn), pieces: result.pieces, canvas: result.canvas, errors: result.errors, incomplete: result.incomplete, contextLosses: result.contextLosses, notices: missing, bytes: blob.size } })
      track("actions-export", { kind: "poster", paper: options.paper, dpi: options.dpi, style: options.style, format: options.format, view: options.view })
      pushToast({
        key: "poster",
        tone: result.errors || result.incomplete || missing.length ? "warn" : undefined,
        title: "Poster saved",
        body: `${name}, ${result.sheet.width} × ${result.sheet.height} px, ${result.scale ? formatScale(result.scale) : "as seen"}, in ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s.${result.errors ? ` ${result.errors} tile${result.errors > 1 ? "s" : ""} could not be loaded: check the picture for blank areas.` : ""}${result.incomplete ? ` ${result.incomplete} piece${result.incomplete > 1 ? "s were" : " was"} drawn before all tiles were ready (time limit): check the picture for blank areas, or export at 150 dpi.` : ""}${missing.length ? ` ${missing.join(". ")}.` : ""}`,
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
    // `target` is rebuilt each render from the frame, the view and the map's camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, frame, seenRect?.x, seenRect?.y, seenRect?.width, options, extraCredits, imagery])

  // Dev-only handle for an automated browser: open the panel, set options, place the frame.
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const w = window as { __tvPoster?: object }
    w.__tvPoster = { ...w.__tvPoster, open: () => setOpen(true), close: () => setOpen(false), setOptions, setFrame }
  }, [setOpen, setOptions])

  if (!open || !map || !target || (!seen && !frame)) return null
  const busy = progress !== null
  const shape = `${paperLabel}${square ? "" : `, ${options.orientation}`}`

  return (
    <>
      {seen && seenRect
        ? <SeenFrameOverlay map={map} rect={seenRect} label={`${shape} · ${scale ? formatScale(scale) : "as seen"}`} />
        : frame && <FrameOverlay map={map} frame={frame} aspect={aspect} label={`${shape} · ${scale ? formatScale(scale) : ""}`} onChange={setFrame} />}
      {createPortal(
        <div
          data-poster-panel
          role="dialog" aria-label="Poster export"
          className="fixed left-14 top-3 z-40 flex w-[308px] min-w-0 max-w-[calc(100vw-4.25rem)] max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-lg border bg-background text-foreground shadow-lg break-words"
        >
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2 min-w-0">
            <h3 className="flex items-center gap-2 text-sm font-semibold min-w-0"><Printer className="h-4 w-4 shrink-0" /><span className="min-w-0 break-words">Poster</span></h3>
            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 cursor-pointer" aria-label="Close the poster export" onClick={() => { abortRef.current?.abort(); setOpen(false) }}><X className="h-4 w-4" /></Button>
          </div>
          <div className="space-y-2.5 overflow-y-auto px-3 py-2.5 min-w-0">
            <Row label="View">
              <SegmentedToggle<PosterView> value={options.view} onChange={(v) => set("view", v)} disabled={busy} className="w-full" options={[{ value: "seen", label: "As seen" }, { value: "topdown", label: "Top-down" }]} />
            </Row>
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
              {noScale ? (
                <p className="text-[11px] text-muted-foreground" data-poster-no-scale>No scale bar and no 1:N on a tilted or turned view: its scale changes across the picture.</p>
              ) : (
                <>
                  <Toggle id="poster-scale-bar" label="Scale bar" checked={options.showScaleBar} onChange={(v) => set("showScaleBar", v)} />
                  <Toggle id="poster-scale-text" label={`Scale ${scale ? formatScale(scale) : ""}`} checked={options.showScaleText} onChange={(v) => set("showScaleText", v)} />
                </>
              )}
              <Toggle id="poster-north" label={seen && noScale ? "North arrow (follows the bearing)" : "North arrow"} checked={options.showNorth} onChange={(v) => set("showNorth", v)} />
              {imagery && <Toggle id="poster-imagery-date" label={`Imagery date (${imagery.date})`} checked={options.showImageryDate} onChange={(v) => set("showImageryDate", v)} />}
              <Toggle id="poster-credits" label="Credits line" checked={options.showCredits} onChange={(v) => set("showCredits", v)} />
              {!options.showCredits && <p className="text-[11px] text-muted-foreground">The credits stay on the sheet, in small print in the picture's corner: most sources require them.</p>}
              <Toggle id="poster-made-with" label="“Made with Terrain Viewer” line" checked={options.showMadeWith} onChange={(v) => set("showMadeWith", v)} />
            </div>
            <Row label="Format">
              <SegmentedToggle<PosterFormat> value={options.format} onChange={(v) => set("format", v)} className="w-full" options={[{ value: "png", label: "PNG" }, { value: "pdf", label: "PDF" }]} />
            </Row>
            <div className="space-y-1 rounded-md bg-muted/60 px-2 py-1.5 text-[11px] text-muted-foreground" data-poster-summary>
              {scale
                ? <p><span className="font-semibold text-foreground">{formatScale(scale)}</span> on paper: the frame is {formatGround(groundWidth)} wide, printed on {Math.round(printWidthMm)} mm.</p>
                : <p><span className="font-semibold text-foreground">As seen</span>: the framed part of the screen, with its tilt, its rotation and the 3D terrain, printed on {Math.round(printWidthMm)} mm.</p>}
              <p>Sheet {sheet.width} × {sheet.height} px ({Math.round(sheetMm.width)} × {Math.round(sheetMm.height)} mm), drawn in {pieceCount} piece{pieceCount > 1 ? "s" : ""}{printZoom != null ? <> at zoom {printZoom.toFixed(1)} (the screen is at {map.getZoom().toFixed(1)})</> : null}.</p>
              {needs.map((need) => <p key={need.kind} data-poster-tiles={need.kind}>{tileNeedText(need.kind === "terrain" ? "Terrain" : "Imagery", need, options.dpi, need.about)}.</p>)}
              {tileTotal > MANY_TILES && (
                <p className="flex gap-1 font-medium text-amber-700 dark:text-amber-400" data-poster-many-tiles><TriangleAlert className="mt-px h-3 w-3 shrink-0" /><span className="min-w-0">{tileTotal} tiles in all: this takes minutes, and a tile server may slow down or refuse part of them. 150 dpi or a smaller paper needs four times fewer.</span></p>
              )}
              {remOutside && (
                <p className="flex gap-1 font-medium text-amber-700 dark:text-amber-400" data-poster-rem-outside><TriangleAlert className="mt-px h-3 w-3 shrink-0" /><span className="min-w-0">The frame goes past the area the REM was computed for: beyond it the heights above the river are wrong. Bring the frame back into the view the river was found in.</span></p>
              )}
              {notices.map((notice) => (
                <p key={notice.text} className="flex gap-1 font-medium text-amber-700 dark:text-amber-400" data-poster-note data-poster-unprinted={notice.kind}><TriangleAlert className="mt-px h-3 w-3 shrink-0" /><span className="min-w-0 break-words">{notice.text}{notice.kind === "tells" ? ": at the print's zoom the detector finds other candidates than the screen shows" : ""}.</span></p>
              ))}
              {notices.length > 0 && <p data-poster-unprinted-rest>The rest of the view is printed.</p>}
              <p className="break-words">Credits: {credits || "none stated by the sources shown"}</p>
              <p>{seen ? "Move, tilt and turn the map: the frame stays on the screen." : tilted ? "Top-down, north up, without the terrain mesh, whatever the view's tilt: pick As seen for the view as it is." : "Drawn top-down, north up."} {split ? "Of the views shown, it is view A that is drawn, at the print's own zoom." : "It shows the view's layers at the print's own zoom."}</p>
            </div>
          </div>
          <div className="space-y-2 border-t px-3 py-2 min-w-0">
            {progress && (
              <div className="space-y-1 min-w-0" data-poster-progress>
                <Progress value={progress.share * 100} className="h-1" />
                <p className="truncate text-[11px] text-muted-foreground" title={progress.text}>{progress.text}</p>
              </div>
            )}
            <div className="flex gap-2 min-w-0">
              <Button variant="outline" size="sm" className="flex-1 min-w-0 cursor-pointer" disabled={busy || seen} onClick={() => setFrame(fitFrameToView(map, aspect))}>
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
