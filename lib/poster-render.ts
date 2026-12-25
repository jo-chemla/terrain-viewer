// Poster export (beta), the browser part: the framed area drawn at print
// resolution by a second, offscreen MapLibre map that holds the live map's
// style, then the caption drawn on the sheet. The pure parts (sizes, layout,
// plan, PDF) are in lib/poster.ts.
//
// Why a second map and not the live canvas: the print needs four to
// seventy times the pixels of the screen, and resizing the live map would
// drop its tiles and its terrain. Why chunks: an A2 at 300 dpi is 4961 x
// 7016 px, past what a WebGL canvas safely allocates (and past MapLibre's own
// 4096 px cap), so the offscreen map stays at 2000 px and moves over the
// frame; each chunk is drawn with a margin that is thrown away, so the
// pieces meet without a seam.
import * as maplibregl from "maplibre-gl"
import { drawnCredits } from "./stated-credit"
import {
  CHUNK_CANVAS_PX, CHUNK_MARGIN_PX, buildPosterPdf, creditsText, formatCoordinates, formatScale, frameCenter, frameGroundWidthM, mapScale,
  niceScaleBar, paperMm, paperPixels, posterLayout, posterRenderPlan,
  type PaperId, type PosterDpi, type PosterFormat, type PosterFrame, type PosterLayout, type PosterOrientation, type PosterStyle, type Rect,
} from "./poster"

export interface PosterOptions {
  paper: PaperId
  orientation: PosterOrientation
  dpi: PosterDpi
  style: PosterStyle
  format: PosterFormat
  title: string
  subtitle: string
  showCoordinates: boolean
  showScaleBar: boolean
  /** The 1:N figure, written under the scale bar. */
  showScaleText: boolean
  showNorth: boolean
  /** The credits line of the caption. Off, the credits are still written,
   *  small, in a corner of the picture: most sources require them. */
  showCredits: boolean
}

export const DEFAULT_POSTER_OPTIONS: PosterOptions = {
  paper: "a3", orientation: "portrait", dpi: 150, style: "margin", format: "png",
  title: "", subtitle: "", showCoordinates: true, showScaleBar: true, showScaleText: true, showNorth: true, showCredits: true,
}

/** The picture's width on the sheet, in millimetres. */
export function picturePrintWidthMm(options: Pick<PosterOptions, "paper" | "orientation" | "dpi" | "style">): number {
  const sheet = paperPixels(options.paper, options.orientation, options.dpi)
  return (posterLayout(sheet, options.style).map.width / sheet.width) * paperMm(options.paper, options.orientation).width
}

/** Width over height of the picture, which is the frame's shape on the map. */
export function pictureAspect(options: Pick<PosterOptions, "paper" | "orientation" | "dpi" | "style">): number {
  const { map } = posterLayout(paperPixels(options.paper, options.orientation, options.dpi), options.style)
  return map.width / map.height
}

/** The credits of what the map draws, as the plain line the sheet carries.
 *  `extra` (HTML too) are credits MapLibre does not hold: a relief mode's
 *  tiles are computed from the terrain source, whose credit their own source
 *  does not carry. */
export function posterCredits(map: maplibregl.Map, extra: readonly (string | undefined)[] = []): string {
  return creditsText([...drawnCredits(map), ...extra.filter((c): c is string => !!c)])
}

const abortError = () => new DOMException("Poster export cancelled", "AbortError")

/** Resolves true when the map has drawn everything, false when it has not
 *  after `timeoutMs` (the frame it holds then may miss tiles). */
const waitForIdle = (map: maplibregl.Map, timeoutMs: number, signal?: AbortSignal) => new Promise<boolean>((resolve, reject) => {
  const finish = (complete: boolean) => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); map.off("idle", onIdle); resolve(complete) }
  const onIdle = () => finish(true)
  const onAbort = () => { clearTimeout(timer); map.off("idle", onIdle); reject(abortError()) }
  const timer = setTimeout(() => finish(false), timeoutMs)
  signal?.addEventListener("abort", onAbort)
  map.once("idle", onIdle)
  map.triggerRepaint()
})

/** A chunk whose tiles are computed in the browser (sky view, openness at a
 *  deep zoom) can take minutes; past this it is drawn as it is and reported. */
const CHUNK_TIMEOUT_MS = 6 * 60 * 1000

/** A source whose tiles are computed in the browser by one of the app's
 *  protocols (slope://, svf://, ...), not fetched as pictures. */
const isComputed = (source: { tiles?: string[]; url?: string }) => {
  const address = source.tiles?.[0] ?? source.url ?? ""
  return !/^(https?:|data:|blob:|\/)/i.test(address) && /^[a-z][a-z0-9+.-]*:/i.test(address)
}

/** The live map's style, flattened for a top-down print: no terrain mesh, no
 *  sky, Mercator, no custom (WebGL) layers, which belong to the live map's
 *  context, and raster tiles sized for the print's pixel density. */
function printStyle(live: maplibregl.Map, tileDivisor: number): maplibregl.StyleSpecification {
  const style = live.getStyle()
  const sources: maplibregl.StyleSpecification["sources"] = {}
  for (const [id, source] of Object.entries(style.sources)) {
    if (source.type !== "raster" && source.type !== "raster-dem") { sources[id] = source; continue }
    // Smaller tiles on the map are deeper tiles from the server: about one
    // texel per printed pixel. Not under 128 px, which already quadruples
    // the tile count of a 256 px source. Computed tiles go half as deep:
    // each costs a computation, and a radius counted in tile pixels (sky
    // view, openness, LRM) then stays closer to what the screen shows.
    const size = source.tileSize ?? 512
    const divisor = isComputed(source) ? Math.max(1, tileDivisor / 2) : tileDivisor
    sources[id] = { ...source, tileSize: Math.max(Math.min(size, 128), size / divisor) }
  }
  const layers = style.layers
    .filter((layer) => (layer.type as string) !== "custom")
    .map((layer) => (layer.type === "raster" ? { ...layer, paint: { ...layer.paint, "raster-fade-duration": 0 } } : layer))
  const { terrain: _terrain, sky: _sky, ...flat } = style
  void _terrain; void _sky
  return { ...flat, sources, layers, projection: { type: "mercator" } }
}

/** Draws the frame into `ctx` at `rect`, chunk by chunk. Returns how many
 *  tile or source errors the offscreen map reported, and how many chunks
 *  were drawn before all their tiles were in. */
async function renderMapInto(
  ctx: CanvasRenderingContext2D, rect: Rect, live: maplibregl.Map, frame: PosterFrame, dpi: number,
  onProgress: (done: number, total: number) => void, signal?: AbortSignal,
): Promise<{ errors: number; incomplete: number }> {
  const plan = posterRenderPlan({ width: rect.width, height: rect.height }, dpi, frame)
  const container = document.createElement("div")
  // On the page (a canvas outside it is not always painted), under everything, unseen.
  Object.assign(container.style, { position: "fixed", left: "0", top: "0", width: `${plan.canvasCss}px`, height: `${plan.canvasCss}px`, opacity: "0", pointerEvents: "none", zIndex: "-1" })
  document.body.appendChild(container)
  let errors = 0
  let incomplete = 0
  let map: maplibregl.Map | null = null
  try {
    map = new maplibregl.Map({
      container,
      style: printStyle(live, plan.tileDivisor),
      center: [plan.chunks[0].lng, plan.chunks[0].lat],
      zoom: plan.zoom, pitch: 0, bearing: 0,
      minZoom: -2, maxZoom: 24, maxPitch: 0,
      interactive: false, attributionControl: false,
      pixelRatio: plan.pixelRatio,
      // Tiles and labels at full strength on the first frame they are in.
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      // The live map already validated this style.
      validateStyle: false,
    })
    const offscreen = map
    offscreen.on("error", () => { errors++ })
    // Icons and patterns added to the live map at runtime are not in its style.
    offscreen.on("styleimagemissing", (e: { id: string }) => {
      const image = live.getImage(e.id)
      if (image && !offscreen.hasImage(e.id)) offscreen.addImage(e.id, image.data, { pixelRatio: image.pixelRatio, sdf: image.sdf })
    })
    // What the live canvas carries as a CSS filter (histogram matching) is part of what the view shows.
    const filter = getComputedStyle(live.getCanvas()).filter
    onProgress(0, plan.chunks.length)
    for (let i = 0; i < plan.chunks.length; i++) {
      const chunk = plan.chunks[i]
      if (signal?.aborted) throw abortError()
      offscreen.jumpTo({ center: [chunk.lng, chunk.lat], zoom: plan.zoom })
      if (!(await waitForIdle(offscreen, CHUNK_TIMEOUT_MS, signal))) incomplete++
      const canvas = offscreen.getCanvas()
      if (canvas.width !== CHUNK_CANVAS_PX || canvas.height !== CHUNK_CANVAS_PX) {
        throw new Error(`The browser gave a ${canvas.width} × ${canvas.height} px canvas where ${CHUNK_CANVAS_PX} px was asked: the poster cannot be drawn at this resolution here.`)
      }
      ctx.save()
      if (filter && filter !== "none") ctx.filter = filter
      ctx.drawImage(canvas, CHUNK_MARGIN_PX, CHUNK_MARGIN_PX, chunk.width, chunk.height, rect.x + chunk.x, rect.y + chunk.y, chunk.width, chunk.height)
      ctx.restore()
      onProgress(i + 1, plan.chunks.length)
    }
  } finally {
    map?.remove()
    container.remove()
  }
  return { errors, incomplete }
}

// ------------------------------------------------------------- the caption

const FONT = "\"Inter\", \"Helvetica Neue\", Helvetica, Arial, system-ui, sans-serif"
type Ctx = CanvasRenderingContext2D & { letterSpacing?: string }

function setFont(ctx: Ctx, px: number, weight = 400, spacingEm = 0) {
  ctx.font = `${weight} ${px}px ${FONT}`
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${px * spacingEm}px`
}

/** `text` cut with an ellipsis so it fits `maxWidth` in the current font. */
function ellipsize(ctx: Ctx, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let cut = text
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1)
  return `${cut.trimEnd()}…`
}

/** `text` on at most `maxLines` lines of `maxWidth`, broken at spaces; the
 *  last line takes an ellipsis when the text is longer still. */
function wrapLines(ctx: Ctx, text: string, maxWidth: number, maxLines: number): { lines: string[]; cut: boolean } {
  const words = text.split(" ")
  const lines: string[] = []
  let line = ""
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i]
    if (!line || ctx.measureText(next).width <= maxWidth) { line = next; continue }
    if (lines.length === maxLines - 1) return { lines: [...lines, ellipsize(ctx, `${line} ${words.slice(i).join(" ")}`, maxWidth)], cut: true }
    lines.push(line)
    line = words[i]
  }
  if (line) lines.push(ellipsize(ctx, line, maxWidth))
  return { lines, cut: false }
}

function drawNorthArrow(ctx: Ctx, cx: number, top: number, height: number, ink: string, paper: string) {
  const half = height * 0.26
  const tip = top + height * 0.3
  const base = top + height
  const notch = base - height * 0.2
  setFont(ctx, height * 0.26, 700)
  ctx.fillStyle = ink
  ctx.textAlign = "center"
  ctx.textBaseline = "alphabetic"
  ctx.fillText("N", cx, top + height * 0.22)
  // The west half solid, the east half outlined: the classic split needle.
  ctx.beginPath(); ctx.moveTo(cx, tip); ctx.lineTo(cx - half, base); ctx.lineTo(cx, notch); ctx.closePath(); ctx.fill()
  ctx.beginPath(); ctx.moveTo(cx, tip); ctx.lineTo(cx + half, base); ctx.lineTo(cx, notch); ctx.closePath()
  ctx.fillStyle = paper; ctx.fill()
  ctx.lineWidth = Math.max(1, height * 0.025); ctx.lineJoin = "round"; ctx.strokeStyle = ink; ctx.stroke()
}

/** The scale bar, right-aligned at `right`, its top at `top`; returns its
 *  bottom. Four alternating segments, 0 and the length written above. */
function drawScaleBar(ctx: Ctx, right: number, top: number, maxWidth: number, metersPerPx: number, unit: number, layout: PosterLayout): number {
  const bar = niceScaleBar(maxWidth * metersPerPx)
  if (!bar.meters) return top
  const length = Math.round(bar.meters / metersPerPx)
  const left = right - length
  const text = unit * 1.3
  const thick = Math.max(2, Math.round(unit * 0.42))
  setFont(ctx, text, 500)
  ctx.fillStyle = layout.ink
  ctx.textBaseline = "alphabetic"
  ctx.textAlign = "left"; ctx.fillText("0", left, top + text)
  ctx.textAlign = "right"; ctx.fillText(bar.label, right, top + text)
  const y = Math.round(top + text + unit * 0.55)
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? layout.ink : layout.background
    ctx.fillRect(left + (length * i) / 4, y, length / 4, thick)
  }
  ctx.lineWidth = Math.max(1, unit * 0.07); ctx.strokeStyle = layout.ink
  ctx.strokeRect(left, y, length, thick)
  return y + thick
}

export interface CaptionContent {
  title: string
  subtitle: string
  coordinates: string | null
  /** "1:25 000", or null. */
  scaleText: string | null
  /** Metres on the ground per pixel of the picture, or null for no bar. */
  metersPerPx: number | null
  north: boolean
  credits: string
  /** The credits as a line of the caption (true) or as small print in the picture's corner (false). */
  creditsInCaption: boolean
}

/** Writes the caption of a sheet whose picture is already drawn. */
export function drawCaption(ctx: Ctx, layout: PosterLayout, content: CaptionContent) {
  const u = layout.unit
  const c = layout.caption
  ctx.save()
  if (layout.mapBorder) {
    ctx.lineWidth = Math.max(1, Math.round(u * 0.08)); ctx.strokeStyle = layout.mapBorder
    ctx.strokeRect(layout.map.x, layout.map.y, layout.map.width, layout.map.height)
  }

  // Right block: the north arrow, then the scale bar and the scale under it.
  const hasScale = content.metersPerPx != null || !!content.scaleText
  let right = c.x + c.width
  let rightBlock = 0
  if (content.north) {
    const height = u * 6.4
    drawNorthArrow(ctx, right - height * 0.26 - u * 0.2, c.y - u * 0.4, height, layout.ink, layout.background)
    right -= height * 0.52 + u * 2.6
    rightBlock = c.x + c.width - right
  }
  if (hasScale) {
    const maxBar = Math.min(c.width * 0.26, u * 24)
    let y = c.y
    if (content.metersPerPx != null) y = drawScaleBar(ctx, right, c.y - u * 0.2, maxBar, content.metersPerPx, u, layout) + u * 0.5
    if (content.scaleText) {
      setFont(ctx, u * 1.3, 500)
      ctx.fillStyle = layout.muted; ctx.textAlign = "right"; ctx.textBaseline = "alphabetic"
      ctx.fillText(content.metersPerPx != null ? content.scaleText : `Scale ${content.scaleText}`, right, y + u * 1.3)
    }
    rightBlock = c.x + c.width - right + maxBar + u * 3
  }

  // Left block: title, subtitle, coordinates.
  const leftWidth = c.width - rightBlock
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"
  let y = c.y
  if (content.title.trim()) {
    const title = content.title.trim()
    let size = u * 4.6
    setFont(ctx, size, 700, 0.04)
    // A long title shrinks to fit before it is cut.
    while (size > u * 2.4 && ctx.measureText(title).width > leftWidth) { size *= 0.94; setFont(ctx, size, 700, 0.04) }
    ctx.fillStyle = layout.ink
    y += u * 4
    ctx.fillText(ellipsize(ctx, title, leftWidth), c.x, y)
    y += u * 0.5
  }
  if (content.subtitle.trim()) {
    setFont(ctx, u * 2.05, 400, 0.02)
    ctx.fillStyle = layout.ink
    y += u * 2.7
    ctx.fillText(ellipsize(ctx, content.subtitle.trim(), leftWidth), c.x, y)
  }
  if (content.coordinates) {
    setFont(ctx, u * 1.4, 400, 0.06)
    ctx.fillStyle = layout.muted
    y += u * 2.5
    ctx.fillText(ellipsize(ctx, content.coordinates, leftWidth), c.x, y)
  }

  // Credits: the caption's last lines, or small print inside the picture.
  if (content.credits) {
    if (content.creditsInCaption) {
      let size = u * 1.1
      setFont(ctx, size)
      let wrapped = wrapLines(ctx, content.credits, c.width, 2)
      // Many sources: smaller print rather than a cut credit.
      while (wrapped.cut && size > u * 0.8) { size *= 0.93; setFont(ctx, size); wrapped = wrapLines(ctx, content.credits, c.width, 2) }
      ctx.fillStyle = layout.muted; ctx.textAlign = "left"
      wrapped.lines.forEach((line, i) => ctx.fillText(line, c.x, c.y + c.height - (wrapped.lines.length - 1 - i) * size * 1.35))
    } else {
      const m = layout.map
      const size = Math.max(8, u * 0.85)
      setFont(ctx, size)
      const pad = size * 0.5
      const lines = wrapLines(ctx, content.credits, m.width - u * 2 - 2 * pad, 3).lines
      const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 2 * pad
      const height = lines.length * size * 1.3 + pad
      ctx.fillStyle = "rgba(255,255,255,0.72)"
      ctx.fillRect(m.x + m.width - width, m.y + m.height - height, width, height)
      ctx.fillStyle = "#16181b"; ctx.textAlign = "right"
      lines.forEach((line, i) => ctx.fillText(line, m.x + m.width - pad, m.y + m.height - pad - (lines.length - 1 - i) * size * 1.3))
    }
  }
  ctx.restore()
}

export interface PosterResult {
  canvas: HTMLCanvasElement
  /** Tiles or sources the print map could not load: those places are blank. */
  errors: number
  /** Pieces drawn before all their tiles were ready (the time limit passed). */
  incomplete: number
  scale: number
}

/** The whole sheet: the framed area of `live` drawn top-down, north up, at
 *  the options' paper size and resolution, then the caption. */
export async function renderPoster(
  live: maplibregl.Map, frame: PosterFrame, options: PosterOptions,
  onProgress: (done: number, total: number) => void = () => {}, signal?: AbortSignal, extraCredits: readonly (string | undefined)[] = [],
): Promise<PosterResult> {
  const sheet = paperPixels(options.paper, options.orientation, options.dpi)
  const layout = posterLayout(sheet, options.style)
  const canvas = document.createElement("canvas")
  canvas.width = sheet.width
  canvas.height = sheet.height
  const ctx = canvas.getContext("2d") as Ctx | null
  if (!ctx) throw new Error(`The browser could not allocate a ${sheet.width} × ${sheet.height} px picture: pick a smaller paper or 150 dpi.`)
  ctx.fillStyle = layout.background
  ctx.fillRect(0, 0, sheet.width, sheet.height)
  const { errors, incomplete } = await renderMapInto(ctx, layout.map, live, frame, options.dpi, onProgress, signal)
  const groundWidth = frameGroundWidthM(frame)
  const scale = mapScale(groundWidth, picturePrintWidthMm(options))
  const center = frameCenter(frame)
  drawCaption(ctx, layout, {
    title: options.title,
    subtitle: options.subtitle,
    coordinates: options.showCoordinates ? formatCoordinates(center.lat, center.lng) : null,
    scaleText: options.showScaleText ? formatScale(scale) : null,
    metersPerPx: options.showScaleBar ? groundWidth / layout.map.width : null,
    north: options.showNorth,
    credits: posterCredits(live, extraCredits),
    creditsInCaption: options.showCredits,
  })
  return { canvas, errors, incomplete, scale }
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The browser could not encode the poster: pick a smaller paper or 150 dpi."))), type, quality)
})

/** The sheet as a file: a PNG, or a one-page PDF of the paper's exact size. */
export async function posterFile(canvas: HTMLCanvasElement, options: PosterOptions): Promise<Blob> {
  if (options.format === "png") return toBlob(canvas, "image/png")
  const jpeg = new Uint8Array(await (await toBlob(canvas, "image/jpeg", 0.93)).arrayBuffer())
  const pdf = buildPosterPdf(jpeg, { width: canvas.width, height: canvas.height }, paperMm(options.paper, options.orientation), options.title.trim() || "Terrain Viewer poster")
  return new Blob([pdf as BlobPart], { type: "application/pdf" })
}
