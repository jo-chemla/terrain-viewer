// Poster export, the browser part: the picture drawn at print resolution by
// a second, offscreen MapLibre map that holds the live map's style, then the
// caption drawn on the sheet, then the file with its metadata. The pure parts
// (sizes, layout, plans, tile counts, PNG / JPEG / PDF bytes) are in
// lib/poster.ts.
//
// Why a second map and not the live canvas: the print needs four to seventy
// times the pixels of the screen, and resizing the live map would drop its
// tiles and its terrain. Why pieces: an A2 at 300 dpi is 4961 x 7016 px, past
// what a WebGL canvas safely allocates, so the picture is cut in as few
// pieces as a 4096 px canvas allows, each drawn with a margin that is thrown
// away so the pieces meet without a seam.
//
// Two ways to draw (PosterView):
// - "topdown": the frame from above, north up, no terrain mesh. The offscreen
//   map moves over the frame, one piece at a time.
// - "seen": the live view's own camera (pitch, bearing, roll, the 3D terrain
//   and its exaggeration). The camera does not move: each piece is a
//   sub-frustum of the one perspective (posterSeenPlan), set through the
//   transform's centre of perspective.
import * as maplibregl from "maplibre-gl"
import { drawnCredits } from "./stated-credit"
import {
  CHUNK_MARGIN_PX, MAX_PIECE_CANVAS_PX, POSTER_MADE_WITH, buildPosterExif, buildPosterPdf, creditsText, formatCoordinates, formatScale,
  frameCenter, frameGroundWidthM, jpegWithMetadata, mapScale, niceScaleBar, paperMm, paperPixels, pngWithMetadata, posterLayout, posterPdfInfo,
  posterPngText, posterRenderPlan, posterSeenPlan, seenHorizon, tileSourceNeed, PAPER_SIZES, EARTH_CIRCUMFERENCE_M,
  type PaperId, type PosterDpi, type PosterFormat, type PosterFrame, type PosterLayout, type PosterMetadata, type PosterOrientation,
  type PosterStyle, type PosterView, type Rect, type Size, type TileSourceNeed,
} from "./poster"

export interface PosterOptions {
  paper: PaperId
  orientation: PosterOrientation
  dpi: PosterDpi
  style: PosterStyle
  format: PosterFormat
  /** Top-down and north up, or the view as seen (tilt, rotation, 3D terrain). */
  view: PosterView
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
  /** The date of the imagery drawn, when the view shows dated imagery. */
  showImageryDate: boolean
  /** "Made with Terrain Viewer", small, beside the credits. */
  showMadeWith: boolean
}

export const DEFAULT_POSTER_OPTIONS: PosterOptions = {
  paper: "a3", orientation: "portrait", dpi: 150, style: "margin", format: "png", view: "topdown",
  title: "", subtitle: "", showCoordinates: true, showScaleBar: true, showScaleText: true, showNorth: true, showCredits: true,
  showImageryDate: true, showMadeWith: true,
}

/** What the picture shows: a frame anchored to the ground, drawn top-down,
 *  or a rectangle of the screen (CSS pixels of the map's container), drawn
 *  as seen. */
export type PosterTarget = { view: "topdown"; frame: PosterFrame } | { view: "seen"; frameCss: Rect }

/** Where a live view's centre of perspective lies from the top-left corner
 *  of a rectangle of its screen. */
const principalIn = (live: maplibregl.Map, rect: Rect) => {
  const centre = transformOf(live)?.centerPoint ?? live.project(live.getCenter())
  return { x: centre.x - rect.x, y: centre.y - rect.y }
}

/** What the sheet says beside the picture and the file about itself, that
 *  the map does not hold. */
export interface PosterContext {
  /** Credits (HTML too) MapLibre does not hold: a relief mode's tiles are
   *  computed from the terrain source, whose credit their own source does not carry. */
  extraCredits?: readonly (string | undefined)[]
  /** The dated imagery the view draws: its day ("2021-06-12") and its source's name. */
  imagery?: { date: string; name: string } | null
  /** The address that opens this view. */
  shareUrl?: string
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

/** The credits of what the map draws, as the plain line the sheet carries. */
export function posterCredits(map: maplibregl.Map, extra: readonly (string | undefined)[] = []): string {
  return creditsText([...drawnCredits(map), ...extra.filter((c): c is string => !!c)])
}

const abortError = () => new DOMException("Poster export cancelled", "AbortError")

/** How far a piece is: the tiles of the map's view that are in, of those it asked for. */
export interface TileProgress { loaded: number; total: number }
export type PosterProgress = (done: number, total: number, tiles?: TileProgress) => void

type TileManagers = { style?: { tileManagers?: Record<string, { used?: boolean; usedForTerrain?: boolean; _inViewTiles?: { getAllTiles?: () => { state: string }[] } }> } }

/** The tiles the map's view holds and how many are in. Read from the tile
 *  managers (private to maplibre-gl 6): zeros when they are not there, and
 *  the bar then moves piece by piece only. */
function tileProgress(map: maplibregl.Map): TileProgress {
  let loaded = 0, total = 0
  try {
    for (const manager of Object.values((map as unknown as TileManagers).style?.tileManagers ?? {})) {
      if (!manager.used && !manager.usedForTerrain) continue
      for (const tile of manager._inViewTiles?.getAllTiles?.() ?? []) {
        total++
        if (tile.state === "loaded" || tile.state === "errored") loaded++
      }
    }
  } catch { /* no count */ }
  return { loaded, total }
}

/** Resolves true when the map has drawn everything, false when it has not
 *  after `timeoutMs` (the frame it holds then may miss tiles). `onTiles` is
 *  told a few times a second how many of the view's tiles are in. */
const waitForIdle = (map: maplibregl.Map, timeoutMs: number, signal?: AbortSignal, onTiles?: (tiles: TileProgress) => void) => new Promise<boolean>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); clearInterval(poll); signal?.removeEventListener("abort", onAbort); map.off("idle", onIdle) }
  const finish = (complete: boolean) => { stop(); resolve(complete) }
  const onIdle = () => finish(true)
  const onAbort = () => { stop(); reject(abortError()) }
  const timer = setTimeout(() => finish(false), timeoutMs)
  const poll = setInterval(() => onTiles?.(tileProgress(map)), 250)
  signal?.addEventListener("abort", onAbort)
  map.once("idle", onIdle)
  map.triggerRepaint()
})

/** A piece whose tiles are computed in the browser (sky view, openness at a
 *  deep zoom) can take minutes; past this it is drawn as it is and reported. */
const CHUNK_TIMEOUT_MS = 6 * 60 * 1000

type RasterLike = { type: string; tiles?: string[]; url?: string; tileSize?: number; minzoom?: number; maxzoom?: number }

/** A source whose tiles are computed in the browser by one of the app's
 *  protocols (slope://, svf://, ...), not fetched as pictures. The basemap
 *  and the raster overlays are pictures whatever their address: dated
 *  imagery, a COG or a WMS also come through a protocol (gehist://, cog://). */
const isComputed = (id: string, source: { tiles?: string[]; url?: string }) => {
  if (/basemap|overlay|imagery/i.test(id)) return false
  const address = source.tiles?.[0] ?? source.url ?? ""
  return !/^(https?:|data:|blob:|\/)/i.test(address) && /^[a-z][a-z0-9+.-]*:/i.test(address)
}

/** The tile size the print declares for a raster source. Smaller tiles on
 *  the map are deeper tiles from the server: about one texel per printed
 *  pixel, so a quarter of the source's size at 300 dpi (128 px for a DEM,
 *  64 px for 256 px imagery: sixteen times the screen's tiles for the same
 *  ground, which is what 300 dpi is). Computed tiles go half as deep: each costs a computation,
 *  and a radius counted in tile pixels (sky view, openness, LRM) then stays
 *  closer to what the screen shows. */
function printTileSize(id: string, source: RasterLike, tileDivisor: number): number {
  const size = source.tileSize ?? 512
  const divisor = isComputed(id, source) ? Math.max(1, tileDivisor / 2) : tileDivisor
  return Math.max(Math.min(size, 64), size / divisor)
}

/** The longest canvas edge a piece may have here: the plan's own cap, or the
 *  GPU's when that is smaller. */
export function maxPieceCanvasPx(live: maplibregl.Map): number {
  try {
    const canvas = live.getCanvas()
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null
    if (!gl) return MAX_PIECE_CANVAS_PX
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null
    return Math.min(MAX_PIECE_CANVAS_PX, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, viewport?.[0] ?? Infinity, viewport?.[1] ?? Infinity)
  } catch {
    return MAX_PIECE_CANVAS_PX
  }
}

/** The live map's style, made for the print: raster tiles sized for the
 *  print's pixel density, no custom (WebGL) layers, which belong to the live
 *  map's context, Mercator. Top-down, the terrain mesh and the sky go; as
 *  seen, they stay, the sky's own colours made transparent: MapLibre places
 *  its sky from the canvas' centre, which is wrong for an off-axis piece, so
 *  the sheet's sky is painted under the pieces (paintSky) and only the fog
 *  the sky puts on far terrain is left to MapLibre. */
function printStyle(live: maplibregl.Map, tileDivisor: number, seen: boolean): maplibregl.StyleSpecification {
  const style = live.getStyle()
  const layerSources = new Set(style.layers.map((layer) => (layer as { source?: string }).source))
  const sources: maplibregl.StyleSpecification["sources"] = {}
  for (const [id, source] of Object.entries(style.sources)) {
    if (source.type !== "raster" && source.type !== "raster-dem") { sources[id] = source; continue }
    // The DEM that only carries the terrain mesh keeps the tiles the live map already has.
    if (seen && id === style.terrain?.source && !layerSources.has(id)) { sources[id] = source; continue }
    sources[id] = { ...source, tileSize: printTileSize(id, source, tileDivisor) }
  }
  const layers = style.layers
    .filter((layer) => (layer.type as string) !== "custom")
    .map((layer) => (layer.type === "raster" ? { ...layer, paint: { ...layer.paint, "raster-fade-duration": 0 } } : layer))
  const { terrain, sky, ...flat } = style
  const print: maplibregl.StyleSpecification = { ...flat, sources, layers, projection: { type: "mercator" } }
  if (seen) {
    if (terrain) print.terrain = terrain
    print.sky = { ...sky, "sky-color": "rgba(0,0,0,0)", "horizon-color": "rgba(0,0,0,0)", "atmosphere-blend": 0 }
  }
  return print
}

// --------------------------------------------------------- the tiles needed

export interface PosterTileNeed extends TileSourceNeed {
  /** "terrain" for a DEM or a mode computed from it, "imagery" for pictures. */
  kind: "terrain" | "imagery"
  /** The count is an estimate (a tilted view). */
  about: boolean
}


/** The raster tiles a poster needs, per kind of source: for each kind, the
 *  source that asks for the most tiles (a hillshade and a slope mode read the
 *  same DEM), with the zoom it is drawn at, the source's own deepest zoom
 *  here (the live map's sources already carry the ceiling probed at this
 *  place, lib/tile-max-zoom.ts) and whether that resolution matches the
 *  print. Top-down, the count is exact; as seen, it is the live view's own
 *  tile cover scaled to the frame. */
export function posterTileNeeds(live: maplibregl.Map, target: PosterTarget, picture: Size, dpi: number): PosterTileNeed[] {
  let style: maplibregl.StyleSpecification
  try { style = live.getStyle() } catch { return [] }
  const used = new Set<string>()
  for (const layer of style.layers) {
    const source = (layer as { source?: string }).source
    if (source && layer.layout?.visibility !== "none") used.add(source)
  }
  const maxCanvas = maxPieceCanvasPx(live)
  const best: Partial<Record<PosterTileNeed["kind"], PosterTileNeed>> = {}
  for (const [id, source] of Object.entries(style.sources)) {
    if (!used.has(id) || (source.type !== "raster" && source.type !== "raster-dem")) continue
    const kind: PosterTileNeed["kind"] = source.type === "raster-dem" || isComputed(id, source) ? "terrain" : "imagery"
    const texels = source.tileSize ?? 512
    let need: PosterTileNeed
    if (target.view === "topdown") {
      const plan = posterRenderPlan(picture, dpi, target.frame, maxCanvas)
      need = { kind, about: false, ...tileSourceNeed(picture, target.frame, plan.zoom, { printTileSize: printTileSize(id, source, plan.tileDivisor), texels, minzoom: source.minzoom, maxzoom: source.maxzoom }) }
    } else {
      const screen = live.getContainer()
      const plan = posterSeenPlan(picture, dpi, target.frameCss, { height: screen.clientHeight, fov: live.getVerticalFieldOfView() }, maxCanvas, principalIn(live, target.frameCss))
      const size = printTileSize(id, source, plan.tileDivisor)
      let tiles: { canonical: { z: number } }[] = []
      try {
        // The live view's tiles for a tile size as much smaller as the picture is larger than the screen.
        tiles = live.coveringTiles({ tileSize: size / plan.magnification, minzoom: source.minzoom, maxzoom: source.maxzoom, roundZoom: true, terrain: live.terrain ?? undefined } as Parameters<maplibregl.Map["coveringTiles"]>[0])
      } catch { /* no count rather than no panel */ }
      const zoom = tiles.reduce((z, t) => Math.max(z, t.canonical.z), 0)
      const share = Math.min(1, (target.frameCss.width * target.frameCss.height) / Math.max(1, screen.clientWidth * screen.clientHeight))
      const wanted = Math.round(live.getZoom() + plan.zoomDelta + Math.log2(512 / size))
      need = {
        kind, about: true, zoom, tiles: Math.ceil(tiles.length * share), ceiling: source.maxzoom ?? null,
        atCeiling: source.maxzoom != null && wanted > source.maxzoom,
        // At the view's centre: the picture's pixels per texel of a tile of that zoom.
        stretch: (512 * 2 ** (live.getZoom() + plan.zoomDelta) * plan.pixelRatio) / (2 ** zoom * texels),
      }
    }
    const held = best[kind]
    if (!held || need.tiles > held.tiles) best[kind] = need
  }
  return [best.terrain, best.imagery].filter((n): n is PosterTileNeed => !!n)
}

// ------------------------------------------------------------- the picture

/** The camera's transform: on the map's camera in maplibre-gl 6, on the map itself before. */
export const transformOf = (map: maplibregl.Map) => {
  const m = map as unknown as { _camera?: { transform?: Transform }; transform?: Transform }
  return m._camera?.transform ?? m.transform
}

type Transform = {
  centerPoint: { x: number; y: number }
  _helper?: { _width: number; _height: number; __posterShift?: { x: number; y: number } }
  clone: () => Transform
  _calcMatrices?: () => void
  centerOffset: { x: number; y: number }
}

/** Puts the centre of perspective of `map` at `offset` CSS pixels from its
 *  canvas' centre, past the canvas' edge if need be. MapLibre has this shift
 *  for padding only, clamped to the canvas (EdgeInsets.getCenter); a piece of
 *  a larger perspective needs it outside. Done on this map's own transform,
 *  and on the copies it hands out (symbol placement works on a clone).
 *  Private API of maplibre-gl 6: returns false when it is not there, and the
 *  caller then refuses to draw in pieces rather than draw them wrong. */
function setCentreOfPerspective(map: maplibregl.Map, offset: { x: number; y: number }): boolean {
  const patch = (transform: Transform, shift: { x: number; y: number }): boolean => {
    const helper = transform._helper
    if (!helper || typeof transform.clone !== "function") return false
    if (helper.__posterShift !== shift) {
      helper.__posterShift = shift
      Object.defineProperty(helper, "centerPoint", {
        configurable: true,
        get(this: { _width: number; _height: number }) { return new maplibregl.Point(this._width / 2 + shift.x, this._height / 2 + shift.y) },
      })
      const clone = transform.clone
      transform.clone = function (this: Transform) { const copy = clone.call(this); patch(copy, shift); return copy }
    }
    return true
  }
  const transform = transformOf(map)
  if (!transform) return false
  const shift = transform._helper?.__posterShift ?? { x: 0, y: 0 }
  shift.x = offset.x; shift.y = offset.y
  if (!patch(transform, shift) || typeof transform._calcMatrices !== "function") return false
  transform._calcMatrices()
  // The view changed without a camera call: the map must be told, or it keeps
  // the tiles of the view before (it recomputes its tile cover on a move).
  map.fire("move")
  return hasCentreOfPerspective(map, offset)
}

/** Whether the map's transform still carries the shift: MapLibre swaps the
 *  transform for a new one when a style sets its projection. */
function hasCentreOfPerspective(map: maplibregl.Map, offset: { x: number; y: number }): boolean {
  const got = transformOf(map)?.centerOffset
  return !!got && Math.abs(got.x - offset.x) < 1e-6 && Math.abs(got.y - offset.y) < 1e-6
}

/** Resolves once the map's style is in (its projection set, its transform final). */
const styleLoaded = (map: maplibregl.Map, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (map.isStyleLoaded()) { resolve(); return }
  const onAbort = () => { map.off("style.load", onLoad); reject(abortError()) }
  const onLoad = () => { signal?.removeEventListener("abort", onAbort); resolve() }
  signal?.addEventListener("abort", onAbort)
  map.once("style.load", onLoad)
})

/** The sky of a view drawn as seen, painted on the sheet under the pieces:
 *  the horizon colour at the horizon and below, blending up into the sky
 *  colour as MapLibre's sky shader does (a squared falloff over the blend). */
function paintSky(ctx: CanvasRenderingContext2D, rect: Rect, sky: maplibregl.SkySpecification | undefined, horizonY: number, blendPx: number) {
  const colour = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback)
  const skyColour = colour(sky?.["sky-color"], "#88c6fc")
  const horizonColour = colour(sky?.["horizon-color"], "#ffffff")
  ctx.save()
  ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.width, rect.height); ctx.clip()
  ctx.fillStyle = skyColour
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  const y = rect.y + horizonY
  if (blendPx > 0.5) {
    // mix(sky, horizon, (1 - d / blend)^2), d the height above the horizon: 16 stops of it.
    const gradient = ctx.createLinearGradient(0, y, 0, y - blendPx)
    for (let i = 0; i <= 16; i++) {
      const t = i / 16
      gradient.addColorStop(t, `color-mix(in srgb, ${horizonColour} ${((1 - t) ** 2 * 100).toFixed(2)}%, ${skyColour})`)
    }
    ctx.fillStyle = gradient
    ctx.fillRect(rect.x, y - blendPx, rect.width, blendPx)
  }
  ctx.fillStyle = horizonColour
  ctx.fillRect(rect.x, y, rect.width, Math.max(0, rect.y + rect.height - y))
  ctx.restore()
}

export interface PictureResult {
  /** Tile or source errors the offscreen map reported. */
  errors: number
  /** Pieces drawn before all their tiles were in (the time limit passed). */
  incomplete: number
  pieces: number
  /** The piece canvas, in device pixels. */
  canvas: Size
}

/** Draws the picture into `ctx` at `rect`, piece by piece. */
async function renderMapInto(
  ctx: CanvasRenderingContext2D, rect: Rect, live: maplibregl.Map, target: PosterTarget, dpi: number,
  onProgress: PosterProgress, signal?: AbortSignal,
): Promise<PictureResult> {
  const picture = { width: rect.width, height: rect.height }
  const maxCanvas = maxPieceCanvasPx(live)
  const view = { height: live.getContainer().clientHeight, fov: live.getVerticalFieldOfView() }
  const topdown = target.view === "topdown" ? posterRenderPlan(picture, dpi, target.frame, maxCanvas) : null
  const seen = target.view === "seen" ? posterSeenPlan(picture, dpi, target.frameCss, view, maxCanvas, principalIn(live, target.frameCss)) : null
  const plan = (topdown ?? seen)!
  const pieces: Rect[] = topdown ? topdown.chunks : seen!.pieces
  const container = document.createElement("div")
  // On the page (a canvas outside it is not always painted), under everything, unseen.
  Object.assign(container.style, { position: "fixed", left: "0", top: "0", width: `${plan.canvasCss.width}px`, height: `${plan.canvasCss.height}px`, opacity: "0", pointerEvents: "none", zIndex: "-1" })
  document.body.appendChild(container)
  let errors = 0
  let incomplete = 0
  let map: maplibregl.Map | null = null
  try {
    const camera = topdown
      ? { center: [topdown.chunks[0].lng, topdown.chunks[0].lat] as [number, number], zoom: topdown.zoom, pitch: 0, bearing: 0, maxPitch: 0 }
      : {
        center: live.getCenter(), zoom: live.getZoom() + seen!.zoomDelta, pitch: live.getPitch(), bearing: live.getBearing(), roll: live.getRoll(),
        // The live camera, not the ground under it once this map's own terrain tiles are in.
        elevation: live.getCenterElevation(), centerClampedToGround: false, maxPitch: Math.max(60, live.getMaxPitch()),
      }
    map = new maplibregl.Map({
      container,
      style: printStyle(live, plan.tileDivisor, !!seen),
      ...camera,
      minZoom: -2, maxZoom: 24,
      interactive: false, attributionControl: false,
      pixelRatio: plan.pixelRatio,
      maxCanvasSize: [plan.canvas.width, plan.canvas.height],
      // Tiles and labels at full strength on the first frame they are in.
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      // The live map already validated this style.
      validateStyle: false,
    })
    const offscreen = map
    // Dev-only: the print map, for a console or an automated browser.
    if (import.meta.env.DEV) (window as { __tvPosterMap?: unknown }).__tvPosterMap = offscreen
    offscreen.on("error", () => { errors++ })
    // Icons and patterns added to the live map at runtime are not in its style.
    offscreen.on("styleimagemissing", (e: { id: string }) => {
      const image = live.getImage(e.id)
      if (image && !offscreen.hasImage(e.id)) offscreen.addImage(e.id, image.data, { pixelRatio: image.pixelRatio, sdf: image.sdf })
    })
    if (seen) {
      await styleLoaded(offscreen, signal)
      offscreen.setVerticalFieldOfView(seen.fov)
      const sky = live.getSky() as maplibregl.SkySpecification | undefined
      const blend = typeof sky?.["sky-horizon-blend"] === "number" ? sky["sky-horizon-blend"] : 0.8
      const { horizonY, blendPx } = seenHorizon(live.getPitch(), seen, view, blend)
      paintSky(ctx, rect, sky, horizonY, blendPx)
    }
    // What the live canvas carries as a CSS filter (histogram matching) is part of what the view shows.
    const filter = getComputedStyle(live.getCanvas()).filter
    onProgress(0, pieces.length)
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]
      if (signal?.aborted) throw abortError()
      if (topdown) offscreen.jumpTo({ center: [topdown.chunks[i].lng, topdown.chunks[i].lat], zoom: topdown.zoom })
      else {
        if (!setCentreOfPerspective(offscreen, seen!.pieces[i].offset)) {
          throw new Error("The view cannot be drawn as seen with this version of the map library (its centre of perspective cannot be moved): draw top-down.")
        }
      }
      const onTiles = (tiles: TileProgress) => onProgress(i, pieces.length, tiles)
      let complete = await waitForIdle(offscreen, CHUNK_TIMEOUT_MS, signal, onTiles)
      // The shift must still be there when the piece is read; put back and drawn again if not.
      if (seen && !hasCentreOfPerspective(offscreen, seen.pieces[i].offset)) {
        if (!setCentreOfPerspective(offscreen, seen.pieces[i].offset)) throw new Error("The view cannot be drawn as seen with this version of the map library (its centre of perspective cannot be moved): draw top-down.")
        complete = await waitForIdle(offscreen, CHUNK_TIMEOUT_MS, signal, onTiles)
      }
      if (!complete) incomplete++
      const canvas = offscreen.getCanvas()
      if (canvas.width !== plan.canvas.width || canvas.height !== plan.canvas.height) {
        throw new Error(`The browser gave a ${canvas.width} × ${canvas.height} px canvas where ${plan.canvas.width} × ${plan.canvas.height} px was asked: the poster cannot be drawn at this resolution here.`)
      }
      ctx.save()
      if (filter && filter !== "none") ctx.filter = filter
      ctx.drawImage(canvas, CHUNK_MARGIN_PX, CHUNK_MARGIN_PX, piece.width, piece.height, rect.x + piece.x, rect.y + piece.y, piece.width, piece.height)
      ctx.restore()
      onProgress(i + 1, pieces.length)
    }
  } finally {
    map?.remove()
    container.remove()
    if (import.meta.env.DEV) delete (window as { __tvPosterMap?: unknown }).__tvPosterMap
  }
  return { errors, incomplete, pieces: pieces.length, canvas: plan.canvas }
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

/** `text` on at most `maxLines` lines, broken at spaces; `maxWidth(i)` is the
 *  room of line `i`. The last line takes an ellipsis when the text is longer
 *  still. */
function wrapLines(ctx: Ctx, text: string, maxWidth: number | ((line: number) => number), maxLines: number): { lines: string[]; cut: boolean } {
  const room = typeof maxWidth === "number" ? () => maxWidth : maxWidth
  const words = text.split(" ")
  const lines: string[] = []
  let line = ""
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i]
    if (!line || ctx.measureText(next).width <= room(lines.length)) { line = next; continue }
    if (lines.length === maxLines - 1) return { lines: [...lines, ellipsize(ctx, `${line} ${words.slice(i).join(" ")}`, room(lines.length))], cut: true }
    lines.push(line)
    line = words[i]
  }
  if (line) lines.push(ellipsize(ctx, line, room(lines.length)))
  return { lines, cut: false }
}

/** The north arrow in a square of side `size` centred at (`cx`, `cy`): a
 *  split needle that points to north on the picture, `bearing` degrees off
 *  the vertical (the view's bearing: north turns the other way), and an
 *  upright N past its tip. */
function drawNorthArrow(ctx: Ctx, cx: number, cy: number, size: number, bearing: number, ink: string, paper: string) {
  const angle = (-bearing * Math.PI) / 180
  const long = size * 0.35, half = size * 0.26
  ctx.save()
  ctx.translate(cx, cy + size * 0.15)
  setFont(ctx, size * 0.26, 700)
  ctx.fillStyle = ink
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText("N", Math.sin(angle) * (long + size * 0.15), -Math.cos(angle) * (long + size * 0.15))
  ctx.rotate(angle)
  // The west half solid, the east half outlined: the classic split needle.
  const tip = -long, base = long, notch = base - size * 0.2
  ctx.beginPath(); ctx.moveTo(0, tip); ctx.lineTo(-half, base); ctx.lineTo(0, notch); ctx.closePath(); ctx.fill()
  ctx.beginPath(); ctx.moveTo(0, tip); ctx.lineTo(half, base); ctx.lineTo(0, notch); ctx.closePath()
  ctx.fillStyle = paper; ctx.fill()
  ctx.lineWidth = Math.max(1, size * 0.025); ctx.lineJoin = "round"; ctx.strokeStyle = ink; ctx.stroke()
  ctx.restore()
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
  /** "Imagery of 2021-06-12 · Esri Wayback", or null. */
  imagery: string | null
  /** "1:25 000", or null. */
  scaleText: string | null
  /** Metres on the ground per pixel of the picture, or null for no bar. */
  metersPerPx: number | null
  north: boolean
  /** The view's bearing in degrees: the north arrow turns against it. */
  bearing: number
  credits: string
  /** The credits as a line of the caption (true) or as small print in the picture's corner (false). */
  creditsInCaption: boolean
  /** The "Made with" line, at the caption's bottom right. */
  madeWith: string | null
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
    const size = u * 6.4
    // Upright, the needle is narrow; turned, it needs the whole square.
    const width = Math.abs(content.bearing) < 0.5 ? size * 0.52 : size
    drawNorthArrow(ctx, right - width / 2 - u * 0.2, c.y - u * 0.4 + size / 2, size, content.bearing, layout.ink, layout.background)
    right -= width + u * 2.6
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

  // Left block: title, subtitle, coordinates, the imagery's date.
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
  // One line when both fit, two otherwise.
  setFont(ctx, u * 1.4, 400, 0.06)
  ctx.fillStyle = layout.muted
  const both = content.coordinates && content.imagery ? `${content.coordinates}  ·  ${content.imagery}` : null
  const facts = both && ctx.measureText(both).width <= leftWidth ? [both] : [content.coordinates, content.imagery].filter((t): t is string => !!t)
  facts.forEach((fact, i) => {
    y += i === 0 ? u * 2.5 : u * 2.1
    ctx.fillText(ellipsize(ctx, fact, leftWidth), c.x, y)
  })

  // The "Made with" line: the caption's bottom right, on the credits' last line.
  let madeWithWidth = 0
  if (content.madeWith) {
    setFont(ctx, u * 0.95)
    ctx.fillStyle = layout.muted; ctx.textAlign = "right"; ctx.textBaseline = "alphabetic"
    ctx.globalAlpha = 0.85
    ctx.fillText(content.madeWith, c.x + c.width, c.y + c.height)
    ctx.globalAlpha = 1
    madeWithWidth = ctx.measureText(content.madeWith).width + u * 3
  }

  // Credits: the caption's last lines, or small print inside the picture.
  if (content.credits) {
    if (content.creditsInCaption) {
      let size = u * 1.1
      setFont(ctx, size)
      // The last line shares its row with the "Made with" line: one line
      // that fits beside it, else two, the first one the caption's width.
      // Credits that fit the full width but not the shared row break early.
      const fit = () => {
        const beside = c.width - madeWithWidth
        const one = wrapLines(ctx, content.credits, beside, 1)
        if (!one.cut) return one
        const two = wrapLines(ctx, content.credits, (line) => (line === 1 ? beside : c.width), 2)
        return two.lines.length === 1 ? wrapLines(ctx, content.credits, beside, 2) : two
      }
      let wrapped = fit()
      // Many sources: smaller print rather than a cut credit.
      while (wrapped.cut && size > u * 0.8) { size *= 0.93; setFont(ctx, size); wrapped = fit() }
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

export interface PosterResult extends PictureResult {
  sheet: HTMLCanvasElement
  /** The N of 1:N; null for a tilted view. */
  scale: number | null
  /** What the file says about itself. */
  metadata: PosterMetadata
  /** Milliseconds spent drawing the picture (tiles included). */
  pictureMs: number
}

/** Whether a view drawn as seen is tilted or turned: it has no single scale. */
export const seenHasNoScale = (live: maplibregl.Map) => live.getPitch() > 0.5 || Math.abs(live.getBearing()) > 0.01 || Math.abs(live.getRoll()) > 0.01

/** The whole sheet: the picture of `target` drawn from `live` at the options'
 *  paper size and resolution, then the caption. */
export async function renderPoster(
  live: maplibregl.Map, target: PosterTarget, options: PosterOptions, context: PosterContext = {},
  onProgress: PosterProgress = () => {}, signal?: AbortSignal,
): Promise<PosterResult> {
  const sheetSize = paperPixels(options.paper, options.orientation, options.dpi)
  const layout = posterLayout(sheetSize, options.style)
  const sheet = document.createElement("canvas")
  sheet.width = sheetSize.width
  sheet.height = sheetSize.height
  const ctx = sheet.getContext("2d") as Ctx | null
  if (!ctx) throw new Error(`The browser could not allocate a ${sheetSize.width} × ${sheetSize.height} px picture: pick a smaller paper or 150 dpi.`)
  ctx.fillStyle = layout.background
  ctx.fillRect(0, 0, sheetSize.width, sheetSize.height)
  // The camera as it is when the export starts: the caption describes that.
  const seen = target.view === "seen"
  const bearing = seen ? live.getBearing() : 0
  const noScale = seen && seenHasNoScale(live)
  const centre = seen ? { lng: live.getCenter().lng, lat: live.getCenter().lat } : frameCenter(target.frame)
  // The ground width of the picture: the frame's own, or (as seen, and flat) the screen rectangle's.
  const groundWidth = seen
    ? (target.frameCss.width * EARTH_CIRCUMFERENCE_M * Math.cos((centre.lat * Math.PI) / 180)) / (512 * 2 ** live.getZoom())
    : frameGroundWidthM(target.frame)
  const started = performance.now()
  const picture = await renderMapInto(ctx, layout.map, live, target, options.dpi, onProgress, signal)
  const pictureMs = performance.now() - started
  const scale = noScale ? null : mapScale(groundWidth, picturePrintWidthMm(options))
  const credits = posterCredits(live, context.extraCredits)
  const imagery = context.imagery ?? null
  drawCaption(ctx, layout, {
    title: options.title,
    subtitle: options.subtitle,
    coordinates: options.showCoordinates ? formatCoordinates(centre.lat, centre.lng) : null,
    imagery: options.showImageryDate && imagery ? `Imagery of ${imagery.date}${imagery.name ? `  ·  ${imagery.name}` : ""}` : null,
    scaleText: options.showScaleText && scale ? formatScale(scale) : null,
    metersPerPx: options.showScaleBar && scale ? groundWidth / layout.map.width : null,
    north: options.showNorth,
    bearing,
    credits,
    creditsInCaption: options.showCredits,
    madeWith: options.showMadeWith ? POSTER_MADE_WITH : null,
  })
  const paper = PAPER_SIZES.find((p) => p.id === options.paper)?.label.replace(/ \(.*/, "") ?? options.paper
  const metadata: PosterMetadata = {
    title: options.title, subtitle: options.subtitle, credits, shareUrl: context.shareUrl ?? "", center: centre, scale,
    imageryDate: imagery?.date ?? null, sheet: `${paper} ${options.orientation}, ${options.dpi} dpi`, dpi: options.dpi, created: new Date(),
  }
  return { ...picture, sheet, scale, metadata, pictureMs }
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The browser could not encode the poster: pick a smaller paper or 150 dpi."))), type, quality)
})

/** The sheet as a file: a PNG, or a one-page PDF of the paper's exact size,
 *  each carrying the poster's metadata (the PNG in text chunks, pHYs and
 *  eXIf; the PDF in its Info dictionary, and its JPEG in EXIF). */
export async function posterFile(canvas: HTMLCanvasElement, options: PosterOptions, metadata: PosterMetadata): Promise<Blob> {
  const exif = buildPosterExif(metadata)
  if (options.format === "png") {
    const png = new Uint8Array(await (await toBlob(canvas, "image/png")).arrayBuffer())
    return new Blob([pngWithMetadata(png, { text: posterPngText(metadata), dpi: options.dpi, exif }) as BlobPart], { type: "image/png" })
  }
  const jpeg = jpegWithMetadata(new Uint8Array(await (await toBlob(canvas, "image/jpeg", 0.93)).arrayBuffer()), { dpi: options.dpi, exif })
  const pdf = buildPosterPdf(jpeg, { width: canvas.width, height: canvas.height }, paperMm(options.paper, options.orientation), posterPdfInfo(metadata))
  return new Blob([pdf as BlobPart], { type: "application/pdf" })
}
