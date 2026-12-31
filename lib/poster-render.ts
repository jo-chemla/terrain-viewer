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
  layerDrawnAt, CHUNK_MARGIN_PX, MAX_PIECE_CANVAS_PX, POSTER_MADE_WITH, buildPosterExif, buildPosterPdf, creditsText, formatCoordinates, formatScale,
  frameCenter, frameGroundWidthM, jpegWithMetadata, mapScale, niceScaleBar, paperMm, paperPixels, pngWithMetadata, posterLayout, posterPdfInfo,
  frameBox, frameCorners, mercatorX, mercatorY, lngFromMercatorX, latFromMercatorY, isTellsSource, lngLatBox, posterCustomLayerPlan, posterNotices, posterPngText, unprintedKindOf, posterRenderPlan, posterSeenPlan, posterUprightPlan, printModeAddress, rasterTileZoom, seenHorizon, tileSourceNeed, PAPER_SIZES, EARTH_CIRCUMFERENCE_M,
  type PaperId, type PosterDpi, type PosterFormat, type PosterFrame, type PosterLayout, type PosterMetadata, type PosterOrientation,
  posterGeoref, type PosterGeoref, type PosterTextRun, type Box, type PosterNotice, type PosterStyle, type PosterView, type Rect, type Size, type TileSourceNeed, type UnprintedLayer,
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
  /** A PNG comes in a zip with its world file (.pgw) and its projection
   *  (.prj, .png.aux.xml). Top-down only; a top-down PDF is always geospatial. */
  worldFile: boolean
}

export const DEFAULT_POSTER_OPTIONS: PosterOptions = {
  paper: "a3", orientation: "portrait", dpi: 150, style: "margin", format: "png", view: "topdown",
  title: "", subtitle: "", showCoordinates: true, showScaleBar: true, showScaleText: true, showNorth: true, showCredits: true,
  showImageryDate: true, showMadeWith: true, worldFile: false,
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
  const canvas = map.getCanvas()
  const stop = () => { clearTimeout(timer); clearInterval(poll); signal?.removeEventListener("abort", onAbort); canvas.removeEventListener("webglcontextlost", onLost); map.off("idle", onIdle) }
  const finish = (complete: boolean) => { stop(); resolve(complete) }
  const onIdle = () => finish(true)
  const onAbort = () => { stop(); reject(abortError()) }
  // A map whose context is lost draws no frame and never comes to rest.
  const onLost = () => { stop(); reject(new ContextLostError()) }
  if (contextLost(map)) { reject(new ContextLostError()); return }
  const timer = setTimeout(() => finish(false), timeoutMs)
  const poll = setInterval(() => onTiles?.(tileProgress(map)), 250)
  signal?.addEventListener("abort", onAbort)
  canvas.addEventListener("webglcontextlost", onLost)
  map.once("idle", onIdle)
  map.triggerRepaint()
})

/** The print map's WebGL context was lost (the graphics driver restarted,
 *  the GPU ran out of memory, the browser took the context back): what its
 *  canvas holds is blank. The piece is drawn again on a new map. */
class ContextLostError extends Error {
  constructor() { super("The print map's WebGL context was lost"); this.name = "ContextLostError" }
}
const contextLost = (map: maplibregl.Map): boolean => {
  try { return !!(map.painter?.context?.gl as WebGLRenderingContext | undefined)?.isContextLost() } catch { return false }
}
/** How many times a poster starts a piece again on a new map after its context was lost. */
const CONTEXT_RETRIES = 2
const contextLostMessage = (times: number) => `The browser lost the print map's graphics context ${times} times (the graphics driver restarted, or the graphics memory ran out): no poster was saved rather than a blank one. Close other tabs that draw maps or 3D, then export again, at 150 dpi or on a smaller paper if it happens again.`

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
 *  ground, which is what 300 dpi is). Computed tiles go half as deep: each
 *  costs a computation, and a radius counted in tile pixels (sky view,
 *  openness, LRM), which the print scales to cover the same ground
 *  (printModeAddress), then costs half as much. */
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
 *  print's pixel density, the relief modes' pixel radii scaled to the print's
 *  tile zoom (printModeAddress), no tells detector (its candidates at the
 *  print's zoom are not the screen's), no custom (WebGL) layers, which belong to the live
 *  map's context (addCustomLayers puts copies of the printable ones back),
 *  Mercator. Top-down, the terrain mesh and the sky go; as
 *  seen, they stay, the sky's own colours made transparent: MapLibre places
 *  its sky from the canvas' centre, which is wrong for an off-axis piece, so
 *  the sheet's sky is painted under the pieces (paintSky) and only the fog
 *  the sky puts on far terrain is left to MapLibre. */
function printStyle(live: maplibregl.Map, tileDivisor: number, seen: boolean, printZoom: number): maplibregl.StyleSpecification {
  const style = live.getStyle()
  const layerSources = new Set(style.layers.map((layer) => (layer as { source?: string }).source))
  const sources: maplibregl.StyleSpecification["sources"] = {}
  for (const [id, source] of Object.entries(style.sources)) {
    // The tells detector: not on a poster (posterNoticesFor says so), and not run for it.
    if (isTellsSource(id)) continue
    if (source.type !== "raster" && source.type !== "raster-dem") { sources[id] = source; continue }
    // The DEM that only carries the terrain mesh keeps the tiles the live map already has.
    if (seen && id === style.terrain?.source && !layerSources.has(id)) { sources[id] = source; continue }
    const tileSize = printTileSize(id, source, tileDivisor)
    // A radius counted in pixels of the mode's own tiles (sky view, openness,
    // local dominance, the LRM's pyramid) is scaled by how
    // much deeper the print's tiles are, to cover the ground it covers on screen.
    const deeper = rasterTileZoom(printZoom, tileSize, source.minzoom, source.maxzoom) - rasterTileZoom(live.getZoom(), source.tileSize ?? 512, source.minzoom, source.maxzoom)
    sources[id] = { ...source, tileSize, ...(source.tiles ? { tiles: source.tiles.map((address) => printModeAddress(address, deeper)) } : {}) }
  }
  const layers = style.layers
    .filter((layer) => (layer.type as string) !== "custom" && !isTellsSource((layer as { source?: string }).source))
    .map((layer) => (layer.type === "raster" ? { ...layer, paint: { ...layer.paint, "raster-fade-duration": 0 } } : layer))
  const { terrain, sky, ...flat } = style
  const print: maplibregl.StyleSpecification = { ...flat, sources, layers, projection: { type: "mercator" } }
  if (seen) {
    if (terrain) print.terrain = terrain
    print.sky = { ...sky, "sky-color": "rgba(0,0,0,0)", "horizon-color": "rgba(0,0,0,0)", "atmosphere-blend": 0 }
  }
  return print
}

// ------------------------------------------- layers drawn by the app's WebGL

/** A custom layer that can be drawn on a poster: it hands a copy of itself
 *  for the print map (its programs and textures belong to one WebGL context)
 *  and says while the tiles it fetches by itself are still on their way,
 *  which MapLibre's idle event does not know. The live Phong, Matcap and
 *  terrain shadow layers are (lib/live-dem-gl-layer.ts, lib/shadow-live-gl-layer.ts). */
export interface PosterPrintableLayer {
  posterClone(): maplibregl.CustomLayerInterface & PrintCopy
}
/** What a copy may say: whether it still fetches, and how many of its own
 *  tiles could not be had since it was last asked (MapLibre's error event
 *  knows nothing of them). */
type PrintCopy = { posterBusy?: () => boolean; posterErrors?: () => number }

const customImplementation = (map: maplibregl.Map, id: string): (Partial<PosterPrintableLayer> & object) | null => {
  try {
    const layer = map.getLayer(id) as unknown as { type?: string; implementation?: object } | undefined
    if (!layer || layer.type !== "custom") return null
    return (layer.implementation ?? layer) as Partial<PosterPrintableLayer> & object
  } catch {
    return null
  }
}

/** The live map's custom layers: which the print copies and under which
 *  layer, which it leaves out. */
export function posterCustomLayers(live: maplibregl.Map) {
  let order: string[] = []
  try { order = live.getLayersOrder() } catch { /* no style yet */ }
  const hidden = (id: string) => { try { return live.getLayoutProperty(id, "visibility") === "none" } catch { return false } }
  return posterCustomLayerPlan(order.filter((id) => !hidden(id)).map((id) => {
    const implementation = customImplementation(live, id)
    return { id, custom: !!implementation, printable: typeof implementation?.posterClone === "function" }
  }))
}

type Bounds = [west: number, south: number, east: number, north: number]
const isBounds = (b: unknown): b is Bounds => Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === "number" && Number.isFinite(v))

/** Where the landmark models now drawn stand: the bounds of the library's
 *  resident models (a private field of maplibre-landmarks, checked); null
 *  when it cannot be read. */
function landmarkModelBounds(implementation: object): Bounds[] | null {
  const residency = (implementation as { landmarks?: { residency?: { models?: () => { entry?: { bounds?: unknown } }[] } } }).landmarks?.residency
  if (typeof residency?.models !== "function") return null
  try { return residency.models().map((m) => m.entry?.bounds).filter(isBounds) } catch { return null }
}

/** The footprints of the maps an Allmaps layer warps: each map's mask, in
 *  degrees; the layer's whole extent when the maps cannot be listed; none
 *  while the annotation is still loading. */
function warpedMapBounds(implementation: object): Bounds[] {
  const layer = implementation as { getWarpedMaps?: () => { geoMaskBbox?: unknown }[]; getBounds?: () => unknown }
  try {
    const maps = layer.getWarpedMaps?.().map((m) => m.geoMaskBbox).filter(isBounds)
    if (maps?.length) return maps
    const all = layer.getBounds?.() as [[number, number], [number, number]] | undefined
    const flat = all && [all[0]?.[0], all[0]?.[1], all[1]?.[0], all[1]?.[1]]
    return isBounds(flat) ? [flat] : []
  } catch { return [] }
}

/** Zooms below which maplibre-landmarks draws no roof and no tree. */
const ROOFS_MIN_ZOOM = 14, TREES_MIN_ZOOM = 16

/** What the poster of `target` will miss: the layers of the live map that
 *  cannot be printed (3D landmark models, roofs and trees, maps warped by
 *  Allmaps, the tells detector's candidates) and have something inside the
 *  frame now. A layer that is on with nothing of it in the frame is not
 *  told, nor one that is off. `aspect` is the picture's width over height. */
export function posterNoticesFor(live: maplibregl.Map, target: PosterTarget, aspect: number): PosterNotice[] {
  const seen = target.view === "seen"
  // Top-down the frame is on the ground (Mercator fractions, which wrap); as seen it is on the screen.
  const frame: Box = seen
    ? { minX: target.frameCss.x, minY: target.frameCss.y, maxX: target.frameCss.x + target.frameCss.width, maxY: target.frameCss.y + target.frameCss.height }
    : frameBox(target.frame, aspect)
  const place = (b: Bounds): Box => {
    if (!seen) return lngLatBox(b)
    const points = ([[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]] as [number, number][]).map((p) => live.project(p))
    return { minX: Math.min(...points.map((p) => p.x)), minY: Math.min(...points.map((p) => p.y)), maxX: Math.max(...points.map((p) => p.x)), maxY: Math.max(...points.map((p) => p.y)) }
  }
  // What is drawn across the whole view (roofs, trees): the screen as seen, the view's bounds top-down.
  const view = (): Box[] => {
    if (seen) return [frame]
    try { const b = live.getBounds(); return [lngLatBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()])] } catch { return [] }
  }
  const layers: UnprintedLayer[] = []
  try {
    const zoom = live.getZoom()
    for (const id of posterCustomLayers(live).skipped) {
      const kind = unprintedKindOf(id)
      const implementation = customImplementation(live, id)
      if (!implementation) continue
      if (kind === "landmarks") layers.push({ kind, boxes: landmarkModelBounds(implementation)?.map(place) ?? view() })
      else if (kind === "roofs") layers.push({ kind, boxes: zoom >= ROOFS_MIN_ZOOM ? view() : [] })
      else if (kind === "trees") layers.push({ kind, boxes: zoom >= TREES_MIN_ZOOM ? view() : [] })
      else if (kind === "warped") layers.push({ kind, boxes: warpedMapBounds(implementation).map(place) })
      else layers.push({ kind, id, boxes: [] })
    }
    const tells = tellsCandidates(live)
    if (tells) layers.push({ kind: "tells", boxes: tells.map(([lng, lat]) => place([lng, lat, lng, lat])) })
  } catch { /* no style yet: nothing to tell */ }
  return posterNotices(frame, layers, seen ? 0 : 1)
}

/** The tells detector's candidates the live map shows (longitude, latitude),
 *  or null when the detector is off or its markers hidden (the layer stays
 *  mounted, painted with no stroke: components/LayersAndSources/MapLayers.tsx). */
function tellsCandidates(live: maplibregl.Map): [number, number][] | null {
  const layer = live.getLayer("tells-markers") as unknown as { source?: string; sourceLayer?: string } | undefined
  if (!layer?.source || !isTellsSource(layer.source)) return null
  const stroke = live.getPaintProperty("tells-markers", "circle-stroke-width")
  if (typeof stroke === "number" && stroke <= 0) return null
  const out: [number, number][] = []
  for (const feature of live.querySourceFeatures(layer.source, layer.sourceLayer ? { sourceLayer: layer.sourceLayer } : undefined)) {
    const g = feature.geometry
    if (g.type === "Point") out.push([g.coordinates[0], g.coordinates[1]])
  }
  return out
}

/** Whether the live map draws things that stand up from the ground and print:
 *  extruded buildings, or a custom layer drawn in 3D that has a copy for the
 *  print map (the landmark models). Seen from above they lean away from the
 *  centre of perspective, so pieces of a poster must share one. */
function standsUp(live: maplibregl.Map): boolean {
  try {
    for (const id of live.getLayersOrder()) {
      const layer = live.getLayer(id) as unknown as { type?: string; implementation?: { renderingMode?: string }; renderingMode?: string } | undefined
      if (!layer || live.getLayoutProperty(id, "visibility") === "none") continue
      if (layer.type === "fill-extrusion") return true
      const implementation = customImplementation(live, id) as { renderingMode?: string; posterClone?: unknown } | null
      if (implementation?.renderingMode === "3d" && typeof implementation.posterClone === "function") return true
    }
  } catch { /* no style yet */ }
  return false
}

/** Copies the live map's printable custom layers into the print map, each
 *  under the layer it sits under on screen. Returns the copies. */
function addCustomLayers(live: maplibregl.Map, print: maplibregl.Map): PrintCopy[] {
  const copies: PrintCopy[] = []
  for (const { id, before } of posterCustomLayers(live).add) {
    const implementation = customImplementation(live, id)
    if (!implementation?.posterClone || print.getLayer(id)) continue
    const copy = implementation.posterClone()
    print.addLayer(copy, before && print.getLayer(before) ? before : undefined)
    copies.push(copy)
  }
  return copies
}

/** Resolves once none of the copied layers is fetching (true), or after
 *  `timeoutMs` (false). */
const customLayersSettled = (layers: { posterBusy?: () => boolean }[], timeoutMs: number, signal?: AbortSignal, isLost?: () => boolean) => new Promise<boolean>((resolve, reject) => {
  const busy = () => layers.some((layer) => layer.posterBusy?.())
  if (!busy()) { resolve(true); return }
  const started = performance.now()
  const poll = setInterval(() => {
    if (signal?.aborted) { clearInterval(poll); reject(abortError()); return }
    // A layer whose context is lost may wait for its tiles for ever.
    if (isLost?.()) { clearInterval(poll); reject(new ContextLostError()); return }
    if (!busy()) { clearInterval(poll); resolve(true) } else if (performance.now() - started > timeoutMs) { clearInterval(poll); resolve(false) }
  }, 100)
})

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
  const maxCanvas = maxPieceCanvasPx(live)
  // The zoom the print map is at: a layer whose zoom range leaves it out draws
  // nothing there (the OSM basemap's shaded relief ends at zoom 7, and the
  // panel said "1 tile at z6, enlarged 420 times" of a street map).
  let printZoom = live.getZoom()
  try {
    if (target.view === "topdown") printZoom = posterRenderPlan(picture, dpi, target.frame, maxCanvas).zoom
    else {
      const screen = live.getContainer()
      printZoom += posterSeenPlan(picture, dpi, target.frameCss, { height: screen.clientHeight, fov: live.getVerticalFieldOfView() }, maxCanvas, principalIn(live, target.frameCss)).zoomDelta
    }
  } catch { /* the live zoom */ }
  const used = new Set<string>()
  for (const layer of style.layers) {
    const source = (layer as { source?: string }).source
    if (source && layer.layout?.visibility !== "none" && layerDrawnAt(layer, printZoom)) used.add(source)
  }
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

/** The camera's Transform object: on the map's camera in maplibre-gl 6.0 to
 *  6.18, on the map itself before; undefined from 6.19, which has none. */
export const transformOf = (map: maplibregl.Map) => {
  const m = map as unknown as { _camera?: { transform?: Transform }; transform?: Transform }
  return m._camera?.transform ?? (Object.getOwnPropertyDescriptor(m, "transform")?.get ? undefined : m.transform)
}

// MapLibre 6.19+: the centre of perspective is where the padding puts it, and
// EdgeInsets#getCenter clamps that to the canvas. A piece of a larger
// perspective needs it outside, so the clamp is lifted, for a padding that
// asks for it only: the live maps' paddings stay inside their canvas, where
// clamped and not are the same point. Wrapped once, on the exported class.
type Insets = { top: number; bottom: number; left: number; right: number }
let edgeInsetsUnclamped = false
function unclampEdgeInsets(): boolean {
  if (edgeInsetsUnclamped) return true
  const proto = (maplibregl as unknown as { EdgeInsets?: { prototype: Insets & { getCenter?: (width: number, height: number) => maplibregl.Point } } }).EdgeInsets?.prototype
  const own = proto?.getCenter
  if (!proto || typeof own !== "function") return false
  proto.getCenter = function (this: Insets, width: number, height: number) {
    const x = (this.left + width - this.right) / 2, y = (this.top + height - this.bottom) / 2
    return x < 0 || x > width || y < 0 || y > height ? new maplibregl.Point(x, y) : own.call(this, width, height)
  }
  return (edgeInsetsUnclamped = true)
}
/** The padding whose centre lies `offset` pixels from the canvas' centre. */
const paddingForOffset = (offset: { x: number; y: number }): Insets =>
  ({ left: Math.max(0, 2 * offset.x), right: Math.max(0, -2 * offset.x), top: Math.max(0, 2 * offset.y), bottom: Math.max(0, -2 * offset.y) })
type StoreCamera = { applyStateChange?: (change: (view: { padding: Insets }) => unknown) => void }
const storeCameraOf = (map: maplibregl.Map) => (transformOf(map) ? undefined : (map as unknown as { _camera?: StoreCamera })._camera)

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
  if (!transform) {
    // 6.19+: the shift is a padding, written as MapLibre writes its own
    // non-movement changes (no ease, no constrain to another centre).
    const camera = storeCameraOf(map)
    if (typeof camera?.applyStateChange !== "function" || !unclampEdgeInsets()) return false
    const padding = paddingForOffset(offset)
    camera.applyStateChange((view) => ({ ...view, unmodified: false, padding }))
    map.fire("move")
    return hasCentreOfPerspective(map, offset)
  }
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
  const transform = transformOf(map)
  const padding = map.getPadding() as Partial<Insets>
  const got = transform ? transform.centerOffset : { x: ((padding.left ?? 0) - (padding.right ?? 0)) / 2, y: ((padding.top ?? 0) - (padding.bottom ?? 0)) / 2 }
  return !!got && Math.abs(got.x - offset.x) < 1e-6 && Math.abs(got.y - offset.y) < 1e-6
}

/** Resolves once the map's style is in (its projection set, its transform final). */
const styleLoaded = (map: maplibregl.Map, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (map.isStyleLoaded()) { resolve(); return }
  const canvas = map.getCanvas()
  const stop = () => { map.off("style.load", onLoad); signal?.removeEventListener("abort", onAbort); canvas.removeEventListener("webglcontextlost", onLost) }
  const onAbort = () => { stop(); reject(abortError()) }
  const onLost = () => { stop(); reject(new ContextLostError()) }
  const onLoad = () => { stop(); resolve() }
  signal?.addEventListener("abort", onAbort)
  canvas.addEventListener("webglcontextlost", onLost)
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
  /** Times the print map's WebGL context was lost and a piece drawn again on a new map. */
  contextLosses: number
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
  // Top-down with things that stand up (extruded buildings, 3D models): the
  // print map's own camera is lower than the screen's (the smaller its canvas
  // in CSS pixels, the lower), so a tower leaned further than on screen, and
  // further still at 300 dpi; and moving the map over each piece gave each
  // its own centre of perspective, a building leaning one way on one side of
  // a seam and the other way past it. Such a poster is drawn from one camera,
  // as high as the screen's and over the point the screen's is over
  // (posterUprightPlan), each piece a sub-frustum of it: what "as seen" does.
  const corners = target.view === "topdown" ? frameCorners(target.frame, picture.width / picture.height) : null
  const upright = topdown && corners && standsUp(live)
    ? posterUprightPlan(picture, dpi, topdown, { zoom: live.getZoom(), ...view }, maxCanvas, (() => {
      const c = live.getCenter()
      // The nearest copy of the world to the frame.
      const dx = mercatorX(c.lng) - corners.west, x = dx - Math.round(dx - 0.5 * (corners.east - corners.west))
      return { x: x / (corners.east - corners.west), y: (mercatorY(c.lat) - corners.north) / (corners.south - corners.north) }
    })()) : null
  /** The ground point the upright camera is over. */
  const uprightCentre = upright && corners
    ? [lngFromMercatorX(corners.west + upright.under.x * (corners.east - corners.west)), latFromMercatorY(corners.north + upright.under.y * (corners.south - corners.north))] as [number, number] : null
  /** The plan whose pieces are sub-frusta of one camera. */
  const frustum = seen ?? upright
  const plan = (topdown ?? seen)!
  const pieces: Rect[] = topdown ? topdown.chunks : seen!.pieces
  const unshiftable = () => new Error("The view cannot be drawn as seen with this version of the map library (its centre of perspective cannot be moved): draw top-down.")
  let errors = 0
  let incomplete = 0
  let contextLosses = 0

  /** A print map on the page, its style in and the printable custom layers copied. */
  const open = async () => {
    const container = document.createElement("div")
    // On the page (a canvas outside it is not always painted), under everything, unseen.
    Object.assign(container.style, { position: "fixed", left: "0", top: "0", width: `${plan.canvasCss.width}px`, height: `${plan.canvasCss.height}px`, opacity: "0", pointerEvents: "none", zIndex: "-1" })
    document.body.appendChild(container)
    let map: maplibregl.Map | null = null
    const close = () => {
      try { map?.remove() } catch { /* a map whose context is lost may not tear down cleanly */ }
      container.remove()
      if (import.meta.env.DEV) delete (window as { __tvPosterMap?: unknown }).__tvPosterMap
    }
    try {
      const camera = topdown
        ? { center: uprightCentre ?? [topdown.chunks[0].lng, topdown.chunks[0].lat] as [number, number], zoom: topdown.zoom, pitch: 0, bearing: 0, maxPitch: 0 }
        : {
          center: live.getCenter(), zoom: live.getZoom() + seen!.zoomDelta, pitch: live.getPitch(), bearing: live.getBearing(), roll: live.getRoll(),
          // The live camera, not the ground under it once this map's own terrain tiles are in.
          elevation: live.getCenterElevation(), centerClampedToGround: false, maxPitch: Math.max(60, live.getMaxPitch()),
        }
      map = new maplibregl.Map({
        container,
        style: printStyle(live, plan.tileDivisor, !!seen, topdown ? topdown.zoom : live.getZoom() + seen!.zoomDelta),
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
      let lost = false
      offscreen.getCanvas().addEventListener("webglcontextlost", () => { lost = true })
      offscreen.on("error", () => { errors++ })
      // Icons and patterns added to the live map at runtime are not in its style.
      offscreen.on("styleimagemissing", (e: { id: string }) => {
        const image = live.getImage(e.id)
        if (image && !offscreen.hasImage(e.id)) offscreen.addImage(e.id, image.data, { pixelRatio: image.pixelRatio, sdf: image.sdf })
      })
      // The layers the app draws with its own WebGL code (live Phong, Matcap,
      // shadows) are not in the style: copies of them, at the same place.
      await styleLoaded(offscreen, signal)
      const customLayers = addCustomLayers(live, offscreen)
      if (frustum) offscreen.setVerticalFieldOfView(frustum.fov)
      return { map: offscreen, customLayers, close, isLost: () => lost || contextLost(offscreen) }
    } catch (error) {
      close()
      throw error
    }
  }
  type Print = Awaited<ReturnType<typeof open>>

  /** Draws piece `i` on the print map and copies it to the sheet. Throws a
   *  ContextLostError when the map's context was lost before the copy was
   *  safely made: nothing of a lost canvas goes on the sheet. */
  const drawPiece = async (print: Print, i: number, filter: string) => {
    const piece = pieces[i]
    const offscreen = print.map
    if (print.isLost()) throw new ContextLostError()
    if (frustum) { if (!setCentreOfPerspective(offscreen, frustum.pieces[i].offset)) throw unshiftable() }
    else offscreen.jumpTo({ center: [topdown!.chunks[i].lng, topdown!.chunks[i].lat], zoom: topdown!.zoom })
    const onTiles = (tiles: TileProgress) => onProgress(i, pieces.length, tiles)
    // The map at rest, then the tiles the copied layers fetch by themselves,
    // then the map again (their arrival asks for a repaint, and a frame may
    // ask for more: a shadow's far field), until both are at rest.
    const settle = async () => {
      const started = performance.now()
      let done = await waitForIdle(offscreen, CHUNK_TIMEOUT_MS, signal, onTiles)
      for (let round = 0; done && round < 40 && print.customLayers.some((layer) => layer.posterBusy?.()); round++) {
        const left = CHUNK_TIMEOUT_MS - (performance.now() - started)
        if (left <= 0 || !(await customLayersSettled(print.customLayers, left, signal, print.isLost))) return false
        done = await waitForIdle(offscreen, CHUNK_TIMEOUT_MS, signal, onTiles)
      }
      return done && !print.customLayers.some((layer) => layer.posterBusy?.())
    }
    let complete = await settle()
    // The shift must still be there when the piece is read; put back and drawn again if not.
    if (frustum && !hasCentreOfPerspective(offscreen, frustum.pieces[i].offset)) {
      if (!setCentreOfPerspective(offscreen, frustum.pieces[i].offset)) throw unshiftable()
      complete = await settle()
    }
    const canvas = offscreen.getCanvas()
    if (canvas.width !== plan.canvas.width || canvas.height !== plan.canvas.height) {
      throw new Error(`The browser gave a ${canvas.width} × ${canvas.height} px canvas where ${plan.canvas.width} × ${plan.canvas.height} px was asked: the poster cannot be drawn at this resolution here.`)
    }
    if (print.isLost()) throw new ContextLostError()
    // The tiles the copied layers fetch by themselves and could not have.
    for (const layer of print.customLayers) errors += layer.posterErrors?.() ?? 0
    ctx.save()
    if (filter && filter !== "none") ctx.filter = filter
    ctx.drawImage(canvas, CHUNK_MARGIN_PX, CHUNK_MARGIN_PX, piece.width, piece.height, rect.x + piece.x, rect.y + piece.y, piece.width, piece.height)
    ctx.restore()
    // Lost while it was being copied: what went on the sheet cannot be trusted.
    if (print.isLost()) throw new ContextLostError()
    if (!complete) incomplete++
  }

  /** A print map; a context lost while it opens counts as a loss (tried again), as does a
   *  map the browser cannot make just after one (it hands out no context for a moment). */
  const reopen = async (afterLoss: boolean): Promise<Print> => {
    for (;;) {
      try {
        return await open()
      } catch (error) {
        const lost = error instanceof ContextLostError || (afterLoss && !(error instanceof DOMException && error.name === "AbortError"))
        if (!lost) throw error
        contextLosses++
        if (contextLosses > CONTEXT_RETRIES) throw new Error(contextLostMessage(contextLosses))
        await new Promise((resolve) => setTimeout(resolve, 1500))
        if (signal?.aborted) throw abortError()
      }
    }
  }
  let print: Print | null = null
  try {
    print = await reopen(false)
    if (seen) {
      const sky = live.getSky() as maplibregl.SkySpecification | undefined
      const blend = typeof sky?.["sky-horizon-blend"] === "number" ? sky["sky-horizon-blend"] : 0.8
      const { horizonY, blendPx } = seenHorizon(live.getPitch(), seen, view, blend)
      paintSky(ctx, rect, sky, horizonY, blendPx)
    }
    // What the live canvas carries as a CSS filter (histogram matching) is part of what the view shows.
    const filter = getComputedStyle(live.getCanvas()).filter
    onProgress(0, pieces.length)
    for (let i = 0; i < pieces.length; i++) {
      if (signal?.aborted) throw abortError()
      const piece = pieces[i]
      // What lies under the piece (the sheet's paper, the painted sky), to put back if it is drawn again.
      const under = ctx.getImageData(rect.x + piece.x, rect.y + piece.y, 1, piece.height)
      for (;;) {
        try {
          await drawPiece(print, i, filter)
          break
        } catch (error) {
          if (!(error instanceof ContextLostError)) throw error
          contextLosses++
          print.close()
          print = null
          if (contextLosses > CONTEXT_RETRIES) throw new Error(contextLostMessage(contextLosses))
          console.warn(`[poster] WebGL context lost on piece ${i + 1} of ${pieces.length}: drawn again on a new map`)
          // The piece's place as it was before (a column of it, repeated: paper or sky, the same across).
          const row = ctx.createImageData(1, piece.height)
          row.data.set(under.data)
          const strip = document.createElement("canvas")
          strip.width = 1; strip.height = piece.height
          strip.getContext("2d")?.putImageData(row, 0, 0)
          ctx.drawImage(strip, 0, 0, 1, piece.height, rect.x + piece.x, rect.y + piece.y, piece.width, piece.height)
          // The browser needs a moment before it hands out a new context.
          await new Promise((resolve) => setTimeout(resolve, 800))
          if (signal?.aborted) throw abortError()
          print = await reopen(true)
        }
      }
      onProgress(i + 1, pieces.length)
    }
  } finally {
    print?.close()
  }
  return { errors, incomplete, pieces: pieces.length, canvas: plan.canvas, contextLosses }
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

/** Where `text` drawn by `fillText(text, x, y)` lies on the canvas, one piece
 *  per word (the word and the space after it), from the context's font,
 *  alignment, baseline and translation as they are now. The PDF's text layer
 *  is made of these (pdfTextLayer in lib/poster.ts). */
function textRuns(ctx: Ctx, text: string, x: number, y: number): PosterTextRun[] {
  const size = Number(/([\d.]+)px/.exec(ctx.font)?.[1])
  if (!(size > 0)) return []
  const full = ctx.measureText(text).width
  const left = ctx.textAlign === "right" || ctx.textAlign === "end" ? x - full : ctx.textAlign === "center" ? x - full / 2 : x
  // The alphabetic baseline: under the middle of the em box by about a third of the size.
  const base = ctx.textBaseline === "middle" ? y + size * 0.35 : y
  const t = ctx.getTransform()
  const runs: PosterTextRun[] = []
  for (const word of text.matchAll(/\S+\s*/g)) {
    const from = ctx.measureText(text.slice(0, word.index)).width
    const to = word.index + word[0].length === text.length ? full : ctx.measureText(text.slice(0, word.index + word[0].length)).width
    runs.push({ text: word[0], x: t.a * (left + from) + t.c * base + t.e, y: t.b * (left + from) + t.d * base + t.f, size: size * Math.hypot(t.c, t.d), width: (to - from) * Math.hypot(t.a, t.b) })
  }
  return runs
}

/** Writes the caption of a sheet whose picture is already drawn. Returns the
 *  words it wrote, each where it is drawn, for the PDF's text layer. */
export function drawCaption(ctx: Ctx, layout: PosterLayout, content: CaptionContent): PosterTextRun[] {
  // Every fillText of the caption (the north arrow's N and the scale bar's
  // figures too) is noted as it is drawn: the list cannot drift from the picture.
  const written: PosterTextRun[] = []
  const fillText = ctx.fillText
  ctx.fillText = function (this: Ctx, text: string, x: number, y: number, maxWidth?: number) {
    try { written.push(...textRuns(this, text, x, y)) } catch { /* the picture matters more than its text layer */ }
    if (maxWidth === undefined) fillText.call(this, text, x, y)
    else fillText.call(this, text, x, y, maxWidth)
  }
  try {
    drawCaptionInk(ctx, layout, content)
  } finally {
    // The prototype's own again.
    delete (ctx as { fillText?: unknown }).fillText
  }
  return written
}

function drawCaptionInk(ctx: Ctx, layout: PosterLayout, content: CaptionContent) {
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
  /** Where the map picture lies on the ground (Web Mercator); null for a view as seen. */
  georef: PosterGeoref | null
  /** The words written on the sheet, each where it is drawn (sheet pixels). */
  text: PosterTextRun[]
}

/** The ground point at the middle of a rectangle of the screen; the view's
 *  centre when the map cannot say (the middle is in the sky), and when the
 *  camera's centre is drawn at that middle (it is, while the poster panel is
 *  open: the map is slid under the frame): the ray MapLibre casts through a
 *  screen point can pass a sharp summit and land kilometres behind it (seen
 *  at the Matterhorn, pitch 68: 4.9 km), the camera's centre cannot. */
export function seenCentre(live: maplibregl.Map, rect: Rect): { lng: number; lat: number } {
  const view = live.getCenter()
  const at = transformOf(live)?.centerPoint
  if (at && Math.hypot(at.x - (rect.x + rect.width / 2), at.y - (rect.y + rect.height / 2)) < 0.75) return { lng: view.lng, lat: view.lat }
  try {
    const at = live.unproject([rect.x + rect.width / 2, rect.y + rect.height / 2])
    if (Number.isFinite(at.lng) && Number.isFinite(at.lat)) return { lng: at.lng, lat: at.lat }
  } catch { /* the view's centre */ }
  return { lng: view.lng, lat: view.lat }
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
  // Kept in main memory (willReadFrequently), not on the graphics card: a
  // sheet on the card is emptied when the browser's graphics process
  // restarts, and was then saved fully transparent.
  const ctx = sheet.getContext("2d", { willReadFrequently: true }) as Ctx | null
  if (!ctx) throw new Error(`The browser could not allocate a ${sheetSize.width} × ${sheetSize.height} px picture: pick a smaller paper or 150 dpi.`)
  // The camera as it is when the export starts: the caption describes that.
  const seen = target.view === "seen"
  const bearing = seen ? live.getBearing() : 0
  const noScale = seen && seenHasNoScale(live)
  // The picture's centre: the frame's, or as seen the ground under the middle
  // of the framed part of the screen, which is not the view's centre when the
  // frame is beside it (the panel takes the screen's left).
  const centre = seen ? seenCentre(live, target.frameCss) : frameCenter(target.frame)
  // The ground width of the picture: the frame's own, or (as seen, and flat) the screen rectangle's.
  const groundWidth = seen
    ? (target.frameCss.width * EARTH_CIRCUMFERENCE_M * Math.cos((centre.lat * Math.PI) / 180)) / (512 * 2 ** live.getZoom())
    : frameGroundWidthM(target.frame)
  const scale = noScale ? null : mapScale(groundWidth, picturePrintWidthMm(options))
  const credits = posterCredits(live, context.extraCredits)
  const imagery = context.imagery ?? null
  const started = performance.now()
  let picture: PictureResult
  let text: PosterTextRun[]
  // The sheet is drawn again, once, when the browser emptied it meanwhile
  // (its graphics process restarted): never a transparent sheet saved.
  for (let attempt = 0; ; attempt++) {
    ctx.fillStyle = layout.background
    ctx.fillRect(0, 0, sheetSize.width, sheetSize.height)
    picture = await renderMapInto(ctx, layout.map, live, target, options.dpi, onProgress, signal)
    text = drawCaption(ctx, layout, {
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
    if (!sheetEmptied(sheet)) break
    if (attempt >= 1) throw new PosterSheetLostError()
    console.warn("[poster] the sheet was emptied by the browser while it was drawn: drawn again")
  }
  const pictureMs = performance.now() - started
  const paper = PAPER_SIZES.find((p) => p.id === options.paper)?.label.replace(/ \(.*/, "") ?? options.paper
  const metadata: PosterMetadata = {
    title: options.title, subtitle: options.subtitle, credits, shareUrl: context.shareUrl ?? "", center: centre, scale,
    imageryDate: imagery?.date ?? null, sheet: `${paper} ${options.orientation}, ${options.dpi} dpi`, dpi: options.dpi, created: new Date(),
  }
  return { ...picture, sheet, scale, metadata, pictureMs, text, georef: target.view === "topdown" ? posterGeoref(target.frame, layout) : null }
}

/** The browser emptied the sheet (its graphics process restarted) before it
 *  was safely encoded: the caller may draw it again. */
export class PosterSheetLostError extends Error {
  constructor() {
    super("The browser emptied the poster's picture while it was drawn (its graphics process restarted): no poster was saved rather than a blank one. Export again.")
    this.name = "PosterSheetLostError"
  }
}
/** Whether the browser emptied the sheet: every pixel of a sheet is opaque
 *  (the paper is painted first), an emptied canvas is transparent. Read from
 *  the pixels: after such a loss the context reports itself as not lost. */
function sheetEmptied(canvas: HTMLCanvasElement): boolean {
  try {
    const ctx = canvas.getContext("2d")
    if (!ctx) return true
    return [[0, 0], [canvas.width >> 1, canvas.height >> 1], [canvas.width - 1, canvas.height - 1]].some(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3] !== 255)
  } catch { return true }
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The browser could not encode the poster: pick a smaller paper or 150 dpi."))), type, quality)
})

/** The sheet as a file: a PNG, or a one-page PDF of the paper's exact size,
 *  each carrying the poster's metadata (the PNG in text chunks, pHYs and
 *  eXIf; the PDF in its Info dictionary, and its JPEG in EXIF). With
 *  `georef` (a top-down poster) the PDF is a geospatial one. `text` (the
 *  words on the sheet) becomes the PDF's invisible text layer: selectable,
 *  searchable. */
export async function posterFile(canvas: HTMLCanvasElement, options: PosterOptions, metadata: PosterMetadata, georef: PosterGeoref | null = null, text: readonly PosterTextRun[] = []): Promise<Blob> {
  const exif = buildPosterExif(metadata)
  if (sheetEmptied(canvas)) throw new PosterSheetLostError()
  if (options.format === "png") {
    const blob = await toBlob(canvas, "image/png")
    // Emptied while it was encoded: the file may be of the empty sheet.
    if (sheetEmptied(canvas)) throw new PosterSheetLostError()
    const png = new Uint8Array(await blob.arrayBuffer())
    return new Blob([pngWithMetadata(png, { text: posterPngText(metadata), dpi: options.dpi, exif }) as BlobPart], { type: "image/png" })
  }
  const encoded = await toBlob(canvas, "image/jpeg", 0.93)
  if (sheetEmptied(canvas)) throw new PosterSheetLostError()
  const jpeg = jpegWithMetadata(new Uint8Array(await encoded.arrayBuffer()), { dpi: options.dpi, exif })
  const pdf = buildPosterPdf(jpeg, { width: canvas.width, height: canvas.height }, paperMm(options.paper, options.orientation), posterPdfInfo(metadata), georef, text)
  return new Blob([pdf as BlobPart], { type: "application/pdf" })
}
