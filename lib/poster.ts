// Poster export, the pure parts: paper sizes, the sheet's layout, the frame on
// the map, the map scale, the scale bar, the plan of the pieces the picture is
// rendered in (top-down, or as seen through sub-frusta), the tiles a poster
// needs, and the files (PNG and JPEG metadata, the PDF). Nothing here touches
// the DOM or MapLibre (lib/poster-render.ts does), so lib/poster.test.ts runs
// in Node.

export type PaperId = "a4" | "a3" | "a2" | "a1" | "30x40" | "50x70" | "sq30" | "letter" | "18x24"
export type PosterOrientation = "portrait" | "landscape"
export type PosterDpi = 150 | 300
export type PosterStyle = "band" | "margin" | "dark"
export type PosterFormat = "png" | "pdf"
/** What the picture shows: the frame from above with north up, or the live
 *  view's own camera (pitch, bearing, the 3D terrain). */
export type PosterView = "topdown" | "seen"

export interface PaperSize { id: PaperId; label: string; widthMm: number; heightMm: number }

/** Portrait dimensions (the short edge first). */
export const PAPER_SIZES: PaperSize[] = [
  { id: "a4", label: "A4 (210 × 297 mm)", widthMm: 210, heightMm: 297 },
  { id: "a3", label: "A3 (297 × 420 mm)", widthMm: 297, heightMm: 420 },
  { id: "a2", label: "A2 (420 × 594 mm)", widthMm: 420, heightMm: 594 },
  { id: "a1", label: "A1 (594 × 841 mm)", widthMm: 594, heightMm: 841 },
  { id: "30x40", label: "30 × 40 cm", widthMm: 300, heightMm: 400 },
  { id: "50x70", label: "50 × 70 cm", widthMm: 500, heightMm: 700 },
  { id: "sq30", label: "Square 30 × 30 cm", widthMm: 300, heightMm: 300 },
  { id: "letter", label: "US Letter (8.5 × 11 in)", widthMm: 215.9, heightMm: 279.4 },
  { id: "18x24", label: "18 × 24 in", widthMm: 457.2, heightMm: 609.6 },
]

export const POSTER_STYLES: { id: PosterStyle; label: string }[] = [
  { id: "band", label: "Full bleed, caption band" },
  { id: "margin", label: "White margin, caption under the picture" },
  { id: "dark", label: "Dark, caption under the picture" },
]

export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; width: number; height: number }

/** The sheet in millimetres, turned for the orientation. */
export function paperMm(id: PaperId, orientation: PosterOrientation): Size {
  const p = PAPER_SIZES.find((s) => s.id === id) ?? PAPER_SIZES[0]
  return orientation === "landscape" ? { width: p.heightMm, height: p.widthMm } : { width: p.widthMm, height: p.heightMm }
}

/** The sheet in pixels at a print resolution. */
export function paperPixels(id: PaperId, orientation: PosterOrientation, dpi: number): Size {
  const mm = paperMm(id, orientation)
  return { width: Math.round((mm.width / 25.4) * dpi), height: Math.round((mm.height / 25.4) * dpi) }
}

export interface PosterLayout {
  sheet: Size
  /** One hundredth of the sheet's short edge: every length of the caption is a multiple of it. */
  unit: number
  /** Where the map picture goes. */
  map: Rect
  /** Where the caption is written (its padding already taken off). */
  caption: Rect
  background: string
  ink: string
  /** Secondary text (coordinates, credits). */
  muted: string
  /** A hairline around the picture, or null. */
  mapBorder: string | null
}

/** The sheet's layout in pixels, for a style. Whole pixels, so the picture's
 *  chunks land on the pixel grid. */
export function posterLayout(sheet: Size, style: PosterStyle): PosterLayout {
  const unit = Math.min(sheet.width, sheet.height) / 100
  const r = Math.round
  if (style === "band") {
    const band = r(unit * 19)
    const pad = r(unit * 5)
    return {
      sheet, unit,
      map: { x: 0, y: 0, width: sheet.width, height: sheet.height - band },
      caption: { x: pad, y: sheet.height - band + r(unit * 2.6), width: sheet.width - 2 * pad, height: band - r(unit * 4.6) },
      background: "#ffffff", ink: "#16181b", muted: "#5b6168", mapBorder: null,
    }
  }
  const margin = r(unit * 6)
  const captionHeight = r(unit * 15)
  const gap = r(unit * 2.6)
  const map = { x: margin, y: margin, width: sheet.width - 2 * margin, height: sheet.height - 2 * margin - captionHeight - gap }
  const caption = { x: margin, y: map.y + map.height + gap, width: map.width, height: captionHeight }
  return style === "dark"
    ? { sheet, unit, map, caption, background: "#111417", ink: "#f1f1ee", muted: "#a2a8ae", mapBorder: "#3a4047" }
    : { sheet, unit, map, caption, background: "#ffffff", ink: "#16181b", muted: "#5b6168", mapBorder: "#c9cdd2" }
}

// ---------------------------------------------------------------- the frame

/** Web Mercator as fractions of the world: x 0 at 180° W to 1 at 180° E, y 0
 *  at the north edge (85.05° N) to 1 at the south edge. */
export const mercatorX = (lng: number) => (lng + 180) / 360
export const mercatorY = (lat: number) => {
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180)
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
}
export const lngFromMercatorX = (x: number) => x * 360 - 180
export const latFromMercatorY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

/** The area of the map the poster shows: its centre and its width, in
 *  Mercator fractions of the world. The height follows from the picture's
 *  aspect ratio (Mercator is conformal: the shape on the map is the shape on
 *  the sheet). */
export interface PosterFrame { cx: number; cy: number; width: number }

export const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137
/** Narrowest and widest frame: about 40 m at the equator, and the whole world. */
export const MIN_FRAME_WIDTH = 1e-6
export const MAX_FRAME_WIDTH = 1

/** A frame kept inside the world: its width in the limits, its height
 *  between the Mercator edges. */
export function clampFrame(frame: PosterFrame, aspect: number): PosterFrame {
  const width = Math.max(MIN_FRAME_WIDTH, Math.min(MAX_FRAME_WIDTH, frame.width, aspect))
  const half = width / aspect / 2
  return { cx: frame.cx, cy: Math.max(half, Math.min(1 - half, frame.cy)), width }
}

/** The same place and the same diagonal in another aspect ratio (a change of
 *  paper, orientation or style). */
export function reshapeFrame(frame: PosterFrame, fromAspect: number, toAspect: number): PosterFrame {
  const diagonal = frame.width * Math.hypot(1, 1 / fromAspect)
  return clampFrame({ ...frame, width: diagonal / Math.hypot(1, 1 / toAspect) }, toAspect)
}

/** A frame from a fixed corner and the corner being dragged (Mercator
 *  fractions), the aspect ratio kept: the larger of the two pulls wins. */
export function frameFromCorners(anchor: { x: number; y: number }, drag: { x: number; y: number }, aspect: number): PosterFrame {
  const width = Math.max(MIN_FRAME_WIDTH, Math.min(MAX_FRAME_WIDTH, aspect, Math.max(Math.abs(drag.x - anchor.x), Math.abs(drag.y - anchor.y) * aspect)))
  const height = width / aspect
  const sx = drag.x >= anchor.x ? 1 : -1
  const sy = drag.y >= anchor.y ? 1 : -1
  return { cx: anchor.x + (sx * width) / 2, cy: anchor.y + (sy * height) / 2, width }
}

export function frameCorners(frame: PosterFrame, aspect: number): { west: number; east: number; north: number; south: number } {
  const h = frame.width / aspect
  return { west: frame.cx - frame.width / 2, east: frame.cx + frame.width / 2, north: frame.cy - h / 2, south: frame.cy + h / 2 }
}

export function frameCenter(frame: PosterFrame): { lng: number; lat: number } {
  // The longitude of a frame dragged across the antimeridian, back in -180..180.
  const lng = lngFromMercatorX(frame.cx)
  return { lng: ((((lng + 180) % 360) + 360) % 360) - 180, lat: latFromMercatorY(frame.cy) }
}

/** The frame's width on the ground at its centre's latitude, in metres. */
// ------------------------------------------------- the slide under the frame
//
// The frame is fitted in the room beside the poster panel, so its middle is
// not the view's (188 px to its right on a 1440 px window). While the panel
// is open the map's padding is changed so that the camera's centre lies at
// the frame's middle: the place the user had centred slides under the frame.
// A padding change moves the centre of perspective with it: the whole picture
// moves as one, and the camera's centre, zoom and height stay as they are
// (so the shared link holds the same centre, panel open or not).

/** A map's padding, in CSS pixels. */
export interface Insets { top: number; bottom: number; left: number; right: number }

/** Where a map of `size` with `padding` draws its camera's centre. */
export function paddedCentre(size: Size, padding: Insets): { x: number; y: number } {
  return { x: (padding.left + size.width - padding.right) / 2, y: (padding.top + size.height - padding.bottom) / 2 }
}

/** How far the picture has to slide for the camera's centre to lie at
 *  `frameCentre`: from where `base` (the padding without the poster) puts it. */
export function posterSlide(size: Size, base: Insets, frameCentre: { x: number; y: number }): { x: number; y: number } {
  const from = paddedCentre(size, base)
  return { x: frameCentre.x - from.x, y: frameCentre.y - from.y }
}

/** `base` with the slide added: the centre moves by half of what a side
 *  grows, and only the side the picture moves away from grows, so no side is
 *  ever less than its base. */
export function slidePadding(base: Insets, slide: { x: number; y: number } | null): Insets {
  if (!slide) return base
  return {
    left: base.left + Math.max(0, 2 * slide.x), right: base.right + Math.max(0, -2 * slide.x),
    top: base.top + Math.max(0, 2 * slide.y), bottom: base.bottom + Math.max(0, -2 * slide.y),
  }
}

/** A camera, as far as "did the user move the map" goes. */
export interface CameraPose { lng: number; lat: number; zoom: number; bearing: number; pitch: number }

/** Whether two cameras differ by more than a screen pixel, a hundredth of a
 *  zoom level or a twentieth of a degree: the map was moved between them. */
export function cameraMoved(a: CameraPose, b: CameraPose): boolean {
  if (Math.abs(a.zoom - b.zoom) > 0.01 || Math.abs(a.pitch - b.pitch) > 0.05) return true
  if (Math.abs(((a.bearing - b.bearing + 540) % 360) - 180) > 0.05) return true
  const pxPerDegree = (512 * 2 ** a.zoom) / 360
  const dLng = Math.abs(((a.lng - b.lng + 540) % 360) - 180)
  const dLat = Math.abs(a.lat - b.lat) / Math.max(0.01, Math.cos((a.lat * Math.PI) / 180))
  return Math.hypot(dLng, dLat) * pxPerDegree > 1
}

export function frameGroundWidthM(frame: PosterFrame): number {
  return frame.width * EARTH_CIRCUMFERENCE_M * Math.cos((latFromMercatorY(frame.cy) * Math.PI) / 180)
}

// ----------------------------------------------------------------- the scale

/** The N of 1:N: metres on the ground per metre on the sheet. */
export function mapScale(groundWidthM: number, printWidthMm: number): number {
  return (groundWidthM * 1000) / printWidthMm
}

/** "1:25 000": three significant figures, thousands apart. */
export function formatScale(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "1:?"
  const digits = Math.max(0, Math.floor(Math.log10(n)) - 2)
  const rounded = Math.max(1, Math.round(n / 10 ** digits) * 10 ** digits)
  return `1:${String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f")}`
}

/** The longest round length (1, 2 or 5 times a power of ten) that fits. */
export function niceScaleBar(maxMeters: number): { meters: number; label: string } {
  if (!Number.isFinite(maxMeters) || maxMeters <= 0) return { meters: 0, label: "" }
  const pow = 10 ** Math.floor(Math.log10(maxMeters))
  const lead = maxMeters / pow
  const meters = (lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * pow
  const trim = (v: number) => String(Number(v.toPrecision(3)))
  return { meters, label: meters >= 1000 ? `${trim(meters / 1000)} km` : meters >= 1 ? `${trim(meters)} m` : `${trim(meters * 100)} cm` }
}

/** "45.8326° N, 6.8652° E". */
export function formatCoordinates(lat: number, lng: number, decimals = 4): string {
  const part = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(decimals)}° ${v < 0 ? neg : pos}`
  return `${part(lat, "N", "S")}, ${part(lng, "E", "W")}`
}

/** The credits of the sources (HTML, as MapLibre holds them) as one plain
 *  line: tags and entities out, each credit once. */
export function creditsText(credits: readonly string[]): string {
  const entities: Record<string, string> = { "&copy;": "©", "&amp;": "&", "&nbsp;": " ", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&reg;": "®" }
  const seen = new Set<string>()
  for (const html of credits) {
    const text = html
      .replace(/<[^>]*>/g, "")
      .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
      .replace(/&[a-z]+;|&#39;/gi, (e) => entities[e.toLowerCase()] ?? e)
      .replace(/\s+/g, " ")
      .trim()
    if (text) seen.add(text)
  }
  return [...seen].join(" · ")
}

// ----------------------------------------------------------- the render plan

/** CSS pixels per inch: a label of 12 px prints 3.2 mm tall, as on a screen. */
const CSS_DPI = 96
/** Longest edge of the WebGL canvas a piece is drawn on, in device pixels:
 *  MapLibre's own default cap, and within what every WebGL 2 GPU allocates
 *  (lib/poster-render.ts lowers it to the GPU's limit when that is smaller). */
export const MAX_PIECE_CANVAS_PX = 4096
/** Device pixels drawn around each piece and thrown away, so a label that
 *  crosses a seam is drawn whole on both sides. */
export const CHUNK_MARGIN_PX = 100

export interface PosterPieces {
  /** Device pixels per CSS pixel of the offscreen map. */
  pixelRatio: number
  /** The offscreen map's canvas, in device pixels: a piece and its margin,
   *  no more. */
  canvas: Size
  /** The same in CSS pixels (whole numbers). */
  canvasCss: Size
  /** Where each piece goes in the picture, in pixels. */
  pieces: Rect[]
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/** The picture cut in as few equal pieces as the canvas limit allows, and
 *  the canvas they are drawn on. The canvas is the size of a piece and its
 *  margin, not a fixed square: a map loads the tiles of its whole canvas, so
 *  every pixel of canvas outside the piece is tiles fetched (or computed) for
 *  nothing. Until 2026-12-26 the canvas was always 2000 x 2000 px: an A4 at
 *  150 dpi (a 1091 x 1404 px picture) loaded 2.6 times the tiles it drew,
 *  and the 264 px strip left over on an A3 loaded a full canvas more. */
export function posterPieces(picture: Size, dpi: number, maxCanvasPx = MAX_PIECE_CANVAS_PX): PosterPieces {
  const pixelRatio = dpi / CSS_DPI
  // The CSS size must be whole and give a whole number of device pixels:
  // 150 dpi is 25 device pixels for 16 CSS pixels, 300 dpi 25 for 8.
  const step = CSS_DPI / gcd(Math.round(dpi), CSS_DPI)
  const cssFor = (device: number) => Math.ceil(device / pixelRatio / step - 1e-9) * step
  const maxCss = Math.max(step, Math.floor(maxCanvasPx / pixelRatio / step) * step)
  const maxInner = Math.max(64, Math.round(maxCss * pixelRatio) - 2 * CHUNK_MARGIN_PX)
  const nx = Math.ceil(picture.width / maxInner), ny = Math.ceil(picture.height / maxInner)
  // A piece that has a neighbour is a whole number of CSS pixels wide (25
  // device pixels at 150 and at 300 dpi). MapLibre draws raster, hillshade
  // and colour relief tiles snapped to the CSS pixel grid of the map's centre
  // (its "aligned" matrix), by up to half a CSS pixel: 0.8 printed pixel at
  // 150 dpi, 1.6 at 300. Pieces a fraction of a CSS pixel apart were snapped
  // differently and overlapped by that much at their seam (measured on an A1
  // at 150 dpi: the two rows across the seam half as different as their
  // neighbours). A whole number apart, they are all snapped alike.
  const deviceStep = Math.round(step * pixelRatio)
  const even = (device: number, count: number) => (count > 1 ? Math.min(maxInner, Math.ceil(device / count / deviceStep) * deviceStep) : device)
  const pw = even(picture.width, nx), ph = even(picture.height, ny)
  const canvasCss = { width: cssFor(pw + 2 * CHUNK_MARGIN_PX), height: cssFor(ph + 2 * CHUNK_MARGIN_PX) }
  const canvas = { width: Math.round(canvasCss.width * pixelRatio), height: Math.round(canvasCss.height * pixelRatio) }
  const pieces: Rect[] = []
  for (let y = 0; y < picture.height; y += ph) {
    for (let x = 0; x < picture.width; x += pw) pieces.push({ x, y, width: Math.min(pw, picture.width - x), height: Math.min(ph, picture.height - y) })
  }
  return { pixelRatio, canvas, canvasCss, pieces }
}

/** What raster tile sizes are divided by, so the tiles drawn have about one
 *  texel per printed pixel instead of one per CSS pixel. */
const tileDivisorFor = (pixelRatio: number) => 2 ** Math.max(0, Math.ceil(Math.log2(pixelRatio) - 1e-9))

export interface PosterChunk extends Rect {
  /** The centre of the chunk's canvas. */
  lng: number; lat: number
}

export interface PosterRenderPlan extends Omit<PosterPieces, "pieces"> {
  /** MapLibre zoom (512 px world at zoom 0) that puts the frame on the picture. */
  zoom: number
  tileDivisor: number
  chunks: PosterChunk[]
}

/** How to draw the frame top-down on a picture of `picture` pixels at `dpi`:
 *  an offscreen map at the print's pixel ratio, moved over the frame piece
 *  by piece. */
export function posterRenderPlan(picture: Size, dpi: number, frame: PosterFrame, maxCanvasPx = MAX_PIECE_CANVAS_PX): PosterRenderPlan {
  const { pieces, ...sizes } = posterPieces(picture, dpi, maxCanvasPx)
  const zoom = Math.log2(picture.width / sizes.pixelRatio / (512 * frame.width))
  const west = frame.cx - frame.width / 2
  const north = frame.cy - (frame.width * picture.height) / picture.width / 2
  const perPixel = frame.width / picture.width
  const chunks = pieces.map((p) => ({
    ...p,
    lng: lngFromMercatorX(west + (p.x - CHUNK_MARGIN_PX + sizes.canvas.width / 2) * perPixel),
    lat: latFromMercatorY(north + (p.y - CHUNK_MARGIN_PX + sizes.canvas.height / 2) * perPixel),
  }))
  return { ...sizes, zoom, tileDivisor: tileDivisorFor(sizes.pixelRatio), chunks }
}

export interface PosterSeenPiece extends Rect {
  /** Where the view's centre of perspective lies from the centre of the
   *  piece's canvas, in CSS pixels (x to the right, y down): the off-axis
   *  shift of this piece's sub-frustum. */
  offset: { x: number; y: number }
}

export interface PosterSeenPlan extends Omit<PosterPieces, "pieces"> {
  /** Added to the live view's zoom: the frame's CSS width on screen becomes
   *  the picture's CSS width. */
  zoomDelta: number
  /** Vertical field of view of a piece's canvas, in degrees: the live
   *  camera's distance to its centre, seen through a canvas of another height. */
  fov: number
  /** The picture's CSS pixels per CSS pixel of the screen. */
  magnification: number
  /** The centre of perspective's height in the picture, in pixels from its top. */
  principalY: number
  tileDivisor: number
  pieces: PosterSeenPiece[]
}

/** How to draw a tilted view "as seen": the screen rectangle `frameCss`
 *  (CSS pixels) of a live view `view` (its CSS height and its vertical field
 *  of view in degrees), on a picture of `picture` pixels. `principal` is
 *  where the view's centre of perspective (the point its centre is drawn at)
 *  lies from the rectangle's top-left corner, in CSS pixels; the rectangle's
 *  own centre when left out.
 *
 *  A tilted view cannot be cut by moving the map: every piece must be a part
 *  of the same perspective. So the camera stays where it is and each piece is
 *  one sub-frustum of it: a canvas the size of the piece, a field of view
 *  that keeps the camera's distance, and the centre of perspective shifted
 *  off the canvas' centre (what MapLibre does for padding, here past the
 *  canvas' edge). */
export function posterSeenPlan(
  picture: Size, dpi: number, frameCss: Size, view: { height: number; fov: number }, maxCanvasPx = MAX_PIECE_CANVAS_PX,
  principal: { x: number; y: number } = { x: frameCss.width / 2, y: frameCss.height / 2 },
): PosterSeenPlan {
  const { pieces, ...sizes } = posterPieces(picture, dpi, maxCanvasPx)
  const magnification = picture.width / sizes.pixelRatio / frameCss.width
  // The camera sits (view.height / 2) / tan(fov / 2) CSS pixels from the
  // centre; magnified, it is that many times further in the picture's pixels.
  const distance = (magnification * view.height) / 2 / Math.tan((view.fov * Math.PI) / 360)
  const fov = (2 * Math.atan(sizes.canvasCss.height / 2 / distance) * 180) / Math.PI
  // The centre of perspective in the picture's CSS pixels.
  const centre = { x: principal.x * magnification, y: principal.y * magnification }
  return {
    ...sizes, zoomDelta: Math.log2(magnification), fov, magnification, tileDivisor: tileDivisorFor(sizes.pixelRatio), principalY: centre.y * sizes.pixelRatio,
    pieces: pieces.map((p) => ({
      ...p,
      offset: {
        x: centre.x - (p.x - CHUNK_MARGIN_PX + sizes.canvas.width / 2) / sizes.pixelRatio,
        y: centre.y - (p.y - CHUNK_MARGIN_PX + sizes.canvas.height / 2) / sizes.pixelRatio,
      },
    })),
  }
}

/** The camera of a top-down poster that shows things standing up (extruded
 *  buildings, 3D models): one camera, as high above the ground as the
 *  screen's own and over the point the screen's is over, each piece a
 *  sub-frustum of it. Seen from above, a tower leans away from the point
 *  under the camera by its height over the camera's height: with the
 *  screen's camera the poster leans as the screen does, and a model stands on
 *  the poster where it stands on the screen. The print map's own camera will
 *  not do: it sits half its canvas' CSS height over the tangent of half the
 *  field of view above the ground, lower than the screen's when the picture
 *  takes less than the screen's height (202 m for an A4 at zoom 18, where the
 *  screen was at 462 m: Notre-Dame's roofs came out a third too large and its
 *  spire, 96 m tall, fell 54 m off its foot), and over each piece's centre.
 *  `print` is the top-down plan's zoom, `live` the screen's zoom, CSS height
 *  and vertical field of view in degrees. `under` is the point the screen's
 *  camera is over (the view's centre), in widths and heights of the picture
 *  from its top-left corner; kept within one picture of the picture, so a
 *  frame left far from the view does not lean out of reason; the picture's
 *  centre when left out. The plan's `under` is the point used. */
export function posterUprightPlan(
  picture: Size, dpi: number, print: { zoom: number }, live: { zoom: number; height: number; fov: number }, maxCanvasPx = MAX_PIECE_CANVAS_PX,
  under: { x: number; y: number } = { x: 0.5, y: 0.5 },
): PosterSeenPlan & { under: { x: number; y: number } } {
  const { pixelRatio } = posterPieces(picture, dpi, maxCanvasPx)
  // The picture as it would lie on the screen: its CSS pixels at the screen's zoom.
  const onScreen = 2 ** (live.zoom - print.zoom) / pixelRatio
  const css = { width: picture.width * onScreen, height: picture.height * onScreen }
  const within = (v: number) => (Number.isFinite(v) ? Math.min(2, Math.max(-1, v)) : 0.5)
  const point = { x: within(under.x), y: within(under.y) }
  return { ...posterSeenPlan(picture, dpi, css, { height: live.height, fov: live.fov }, maxCanvasPx, { x: point.x * css.width, y: point.y * css.height }), under: point }
}

/** Where the horizon and the sky's blend fall on a picture drawn as seen, in
 *  the picture's pixels from its top: MapLibre's own sky (render/program/
 *  sky_program) places them from the canvas' centre, which is wrong for an
 *  off-axis piece, so the sheet's sky is painted from these. `horizonY` is
 *  negative or past the picture when the horizon is out of it. */
export function seenHorizon(pitchDeg: number, plan: Pick<PosterSeenPlan, "pixelRatio" | "magnification" | "principalY">, view: { height: number; fov: number }, skyHorizonBlend: number): { horizonY: number; blendPx: number } {
  const distance = (plan.magnification * view.height) / 2 / Math.tan((view.fov * Math.PI) / 360)
  // getMercatorHorizon of maplibre-gl (geo/projection/mercator_utils).
  const rad = (d: number) => (d * Math.PI) / 180
  const horizon = distance * Math.min(Math.tan(rad(90 - pitchDeg)) * 0.85, Math.tan(rad(89.25 - pitchDeg)))
  return {
    horizonY: plan.principalY - horizon * plan.pixelRatio,
    blendPx: ((skyHorizonBlend * plan.magnification * view.height) / 2) * plan.pixelRatio,
  }
}

// ------------------------------------------- layers drawn by the app's WebGL

/** A layer of the live map, in drawing order (bottom first). */
export interface LiveLayerInfo {
  id: string
  /** Drawn by the app's own WebGL code (a MapLibre custom layer): not part of the style the print copies. */
  custom: boolean
  /** A custom layer that can hand a copy of itself to the print map (posterClone). */
  printable?: boolean
}

export interface PosterCustomLayerPlan {
  /** The custom layers to copy into the print map, in the order to add them
   *  (top first, so that each `before` is already there), each with the id of
   *  the layer it sits under; undefined: on top of everything. */
  add: { id: string; before: string | undefined }[]
  /** The custom layers the print cannot draw (posterNotices tells of them). */
  skipped: string[]
}

/** Where the live map's custom layers go in the print map: each printable
 *  one under the same layer as on screen (the nearest layer above it that
 *  the print holds), the others listed as left out. */
export function posterCustomLayerPlan(order: readonly LiveLayerInfo[]): PosterCustomLayerPlan {
  const add: PosterCustomLayerPlan["add"] = []
  const skipped: string[] = []
  let above: string | undefined
  for (let i = order.length - 1; i >= 0; i--) {
    const layer = order[i]
    if (!layer.custom) { above = layer.id; continue }
    if (!layer.printable) { skipped.unshift(layer.id); continue }
    add.push({ id: layer.id, before: above })
    above = layer.id
  }
  return { add, skipped }
}

// ------------------------------------------------ layers a poster leaves out

/** What a poster cannot draw: the 3D landmark models, the roofs and the
 *  trees of the same library (three.js custom layers), a map warped in the
 *  browser by Allmaps (its own WebGL renderer), the tells detector's
 *  candidates (left out on purpose: run again at the print's zoom, the
 *  detector finds other candidates than the screen shows), and any other
 *  custom layer without a copy for the print map. */
export type PosterUnprintedKind = "landmarks" | "roofs" | "trees" | "warped" | "tells" | "other"

/** A rectangle in the coordinates the frame is given in: Mercator fractions
 *  of the world for a top-down poster, CSS pixels of the screen for a view
 *  drawn as seen. A point is a box of no size. */
export interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** The frame of a top-down poster as a box of Mercator fractions. */
export function frameBox(frame: PosterFrame, aspect: number): Box {
  const c = frameCorners(frame, aspect)
  return { minX: c.west, minY: c.north, maxX: c.east, maxY: c.south }
}

/** Bounds in degrees (west, south, east, north) as a box of Mercator
 *  fractions. Bounds across the antimeridian (east below west) run on past 1. */
export function lngLatBox([west, south, east, north]: readonly [number, number, number, number]): Box {
  const minX = mercatorX(west)
  let maxX = mercatorX(east)
  if (maxX < minX) maxX += 1
  return { minX, minY: mercatorY(north), maxX, maxY: mercatorY(south) }
}

/** Whether a box touches the frame. `worldWidth` is the width after which x
 *  comes round again (1 for Mercator fractions: a frame dragged past the
 *  antimeridian, or on another copy of the world, still meets what lies
 *  under it); 0 for coordinates that do not wrap (the screen). */
export function boxMeetsFrame(frame: Box, box: Box, worldWidth = 0): boolean {
  if (![box.minX, box.minY, box.maxX, box.maxY].every(Number.isFinite)) return false
  if (box.maxY < frame.minY || box.minY > frame.maxY) return false
  if (!worldWidth) return box.maxX >= frame.minX && box.minX <= frame.maxX
  if (box.maxX - box.minX >= worldWidth || frame.maxX - frame.minX >= worldWidth) return true
  // The copy of the box nearest to the frame, and its two neighbours.
  const turns = Math.round(((frame.minX + frame.maxX) / 2 - (box.minX + box.maxX) / 2) / worldWidth)
  return [turns - 1, turns, turns + 1].some((t) => box.maxX + t * worldWidth >= frame.minX && box.minX + t * worldWidth <= frame.maxX)
}

/** A layer the poster leaves out and where it is drawn now, in the frame's coordinates. */
export interface UnprintedLayer {
  kind: PosterUnprintedKind
  /** What of it the live map shows: a model's bounds, a warped map's footprint, a candidate (a point). */
  boxes: readonly Box[]
  /** For "other": the layer's id, named in the notice. Such a layer has no known place: it is always told. */
  id?: string
}

export interface PosterNotice { kind: PosterUnprintedKind; text: string }

const UNPRINTED_TEXT: Record<Exclude<PosterUnprintedKind, "other">, string> = {
  landmarks: "3D landmark models are not printed",
  roofs: "Roof shapes and facade colours of the 3D buildings are not printed (their walls are)",
  trees: "3D trees are not printed",
  warped: "Warped maps (Allmaps) are not printed",
  tells: "Tells candidates are not printed",
}
const UNPRINTED_ORDER: PosterUnprintedKind[] = ["landmarks", "roofs", "trees", "warped", "tells", "other"]

/** What to tell before a poster is made: one notice per kind of layer that
 *  is on and has something inside the frame. Nothing for a layer that is on
 *  with nothing of it in the frame, nothing for a layer that is off (it is
 *  not in `layers`). */
export function posterNotices(frame: Box, layers: readonly UnprintedLayer[], worldWidth = 0): PosterNotice[] {
  const notices: PosterNotice[] = []
  const told = new Set<string>()
  for (const kind of UNPRINTED_ORDER) {
    for (const layer of layers) {
      if (layer.kind !== kind) continue
      const text = kind === "other" ? `Layer “${layer.id ?? "?"}” is not printed` : UNPRINTED_TEXT[kind]
      if (told.has(text)) continue
      if (kind !== "other" && !layer.boxes.some((box) => boxMeetsFrame(frame, box, worldWidth))) continue
      told.add(text)
      notices.push({ kind, text })
    }
  }
  return notices
}

/** Whether a style layer draws at a map zoom: MapLibre draws it from its
 *  minzoom on and stops at its maxzoom (excluded). */
export function layerDrawnAt(layer: { minzoom?: number; maxzoom?: number }, zoom: number): boolean {
  return zoom >= (layer.minzoom ?? -Infinity) && zoom < (layer.maxzoom ?? Infinity)
}

/** The kind of a custom layer the print cannot copy, from its id. */
export function unprintedKindOf(id: string): PosterUnprintedKind {
  return id === "landmarks-models" ? "landmarks"
    : id === "landmarks-roofs" ? "roofs"
    : id === "landmarks-trees" ? "trees"
    : /^overlay-basemap-/.test(id) ? "warped"
    : "other"
}

/** The sources and layers of the tells detector (mound candidates): left out
 *  of a poster, so the detector does not run for the print map. */
export const isTellsSource = (id: string | undefined) => !!id && /^tellsSource/.test(id)

// ------------------------------------------- radii counted in tile pixels

/** The zoom of the tiles a raster source of `tileSize` is drawn with at a
 *  map zoom (512 px tiles, as MapLibre counts it): the nearest whole zoom,
 *  no deeper than the source goes. */
export function rasterTileZoom(mapZoom: number, tileSize: number, minzoom = 0, maxzoom = 24): number {
  return Math.max(minzoom, Math.min(maxzoom, Math.max(0, Math.round(mapZoom + Math.log2(512 / tileSize)))))
}

/** The longest ray, in tile pixels, a print asks of sky view and openness
 *  (the panel's own limit is 32): past it a tile costs too much. */
export const PRINT_MAX_RAY_PX = 256

/** The address of a relief mode's tiles, for tiles `zoomShift` zooms deeper
 *  than the screen's. Sky view, openness, local dominance and the local
 *  relief model's pyramid count their radius in pixels of their own tile: a zoom deeper, the same count covers half the ground, and
 *  the poster would show finer forms than the screen (a 16 px LRM that
 *  brings out a 100 m mound on screen would bring out 25 m bumps on an A2 at
 *  300 dpi). The radius is scaled so that it covers the same ground:
 *  doubled per zoom, or one pyramid level more for the LRM. Radii in metres
 *  (the Gaussian LRM) and every other address are returned as they are. The
 *  shadow tiles too: their protocol drops a request whose light or radius is
 *  not the live map's (lib/shadow-protocol.ts), a scaled one would never
 *  come back; their reach on a print is their own, in tile pixels. */
export function printModeAddress(address: string, zoomShift: number): string {
  const shift = Math.round(zoomShift)
  if (!shift) return address
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(address)?.[1]?.toLowerCase()
  const scaled = (px: string, max: number) => String(Math.max(1, Math.min(max, Math.round(Number(px) * 2 ** shift))))
  const param = (name: string, max: number) => (text: string) =>
    text.replace(new RegExp(`([?&]${name}=)(\\d+)(?=&|$)`), (_, key: string, px: string) => key + scaled(px, max))
  switch (scheme) {
    case "svf": case "openness": return param("r", PRINT_MAX_RAY_PX)(address)
    case "local-dominance": return param("rmax", 1024)(param("rmin", 512)(address))
    // Pyramid levels up: one more per zoom, at most the 256 px tile's own width.
    case "lrm": return address.replace(/([?&]k=)(\d+)(?=&|$)/, (_, key: string, k: string) => key + Math.max(1, Math.min(8, Number(k) + shift)))
    default: return address
  }
}

// ---------------------------------------------------------- the tiles needed

export interface TileSourceNeed {
  /** The zoom the source's tiles are drawn at. */
  zoom: number
  /** Tiles that cover the frame at that zoom (0 when the source has none
   *  this far out). */
  tiles: number
  /** The source's deepest zoom here, when it states one. */
  ceiling: number | null
  /** The print wanted a deeper zoom than the source has. */
  atCeiling: boolean
  /** Printed pixels per pixel of the source: above 1 the source is enlarged. */
  stretch: number
}

/** The tiles of one raster source a top-down poster draws. `mapZoom` is the
 *  render plan's zoom, `printTileSize` the tile size the print declares for
 *  the source (smaller than the source's own: deeper tiles), `texels` the
 *  pixels of one of its tiles. MapLibre rounds the zoom of a raster source. */
export function tileSourceNeed(
  picture: Size, frame: PosterFrame, mapZoom: number,
  source: { printTileSize: number; texels: number; minzoom?: number; maxzoom?: number },
): TileSourceNeed {
  const wanted = Math.round(mapZoom + Math.log2(512 / source.printTileSize))
  const ceiling = source.maxzoom ?? null
  const zoom = Math.max(0, Math.min(wanted, ceiling ?? wanted))
  const n = 2 ** zoom
  const c = frameCorners(frame, picture.width / picture.height)
  const span = (from: number, to: number, wrap: boolean) => {
    const a = Math.floor(from * n + 1e-9), b = Math.ceil(to * n - 1e-9) - 1
    return wrap ? Math.min(n, b - a + 1) : Math.max(0, Math.min(n - 1, b) - Math.max(0, a) + 1)
  }
  const tiles = zoom < (source.minzoom ?? 0) ? 0 : span(c.west, c.east, true) * span(c.north, c.south, false)
  return { zoom, tiles, ceiling, atCeiling: ceiling != null && wanted > ceiling, stretch: picture.width / (frame.width * n * source.texels) }
}

/** Above this many tiles for one poster, the panel warns. */
export const MANY_TILES = 1200

/** One line of the panel's summary for a kind of source ("terrain",
 *  "imagery"): how many tiles at what zoom, and whether the source has the
 *  resolution of the print. `about` for a tilted view, whose count is an
 *  estimate. */
export function tileNeedText(kind: string, need: TileSourceNeed, dpi: number, about = false): string {
  const count = `${about ? "about " : ""}${need.tiles} tile${need.tiles === 1 ? "" : "s"} at z${need.zoom}`
  if (!need.tiles) return `${kind}: no tiles at z${need.zoom}, the source starts deeper`
  const factor = need.stretch >= 9.5 ? String(Math.round(need.stretch)) : String(Number(need.stretch.toFixed(1)))
  if (need.stretch <= 1.25) return `${kind}: ${count}, matches ${dpi} dpi`
  if (need.atCeiling) return `${kind}: ${count}, the source ends at z${need.ceiling}, so it is enlarged ${factor}× (about ${Math.round(dpi / need.stretch)} dpi)`
  return `${kind}: ${count}, drawn at about ${Math.round(dpi / need.stretch)} dpi${need.ceiling != null ? ` (the source goes to z${need.ceiling})` : ""}`
}

// ------------------------------------------------------------- the metadata

export const POSTER_SOFTWARE = "Terrain Viewer"
export const POSTER_HOME = "https://terrain-viewer.iconem.com"
/** The small line on the sheet, beside the sources' credits. */
export const POSTER_MADE_WITH = "Made with Terrain Viewer · github.com/Iconem/terrain-viewer"

/** What a poster's file says about itself. */
export interface PosterMetadata {
  title: string
  subtitle: string
  /** The sources' credits, one plain line. */
  credits: string
  /** The address that opens the view the poster was made from. */
  shareUrl: string
  center: { lat: number; lng: number }
  /** The N of 1:N, or null for a tilted view, which has no single scale. */
  scale: number | null
  /** "2021-06-12", or null when the view shows no dated imagery. */
  imageryDate: string | null
  /** "A3 landscape, 300 dpi". */
  sheet: string
  dpi: number
  created: Date
}

/** One sentence per fact: the place, the scale, the imagery's date, the link. */
export function posterDescription(meta: PosterMetadata): string {
  const name = [meta.title.trim(), meta.subtitle.trim()].filter(Boolean).join(", ")
  return [
    name ? `${name}.` : "",
    `Centre ${formatCoordinates(meta.center.lat, meta.center.lng)}.`,
    meta.scale ? `Scale ${formatScale(meta.scale).replace(/\u202f/g, " ")}.` : "Tilted view, no single scale.",
    meta.imageryDate ? `Imagery of ${meta.imageryDate}.` : "",
    `${meta.sheet}.`,
    `View: ${meta.shareUrl}`,
  ].filter(Boolean).join(" ")
}

const posterTitle = (meta: PosterMetadata) => meta.title.trim() || meta.subtitle.trim() || "Terrain Viewer poster"
const posterKeywords = (meta: PosterMetadata) => [
  "Terrain Viewer", "map", "poster", formatCoordinates(meta.center.lat, meta.center.lng),
  ...(meta.scale ? [formatScale(meta.scale).replace(/\u202f/g, " ")] : []),
  ...(meta.imageryDate ? [`imagery ${meta.imageryDate}`] : []),
].join(", ")

/** The PNG's text chunks, by the keywords the PNG specification names. */
export function posterPngText(meta: PosterMetadata): Record<string, string> {
  return {
    Title: posterTitle(meta),
    Description: posterDescription(meta),
    Software: `${POSTER_SOFTWARE} (${POSTER_HOME})`,
    Source: meta.shareUrl,
    Copyright: meta.credits,
    "Creation Time": meta.created.toISOString(),
    Comment: POSTER_MADE_WITH,
  }
}

const utf8 = (s: string) => new TextEncoder().encode(s)
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

let crcTable: Uint32Array | null = null
/** The CRC-32 of PNG chunks (and of zip files). */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(latin1(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** The chunks of a PNG, in order; empty when the bytes are not a PNG. */
export function pngChunks(png: Uint8Array): { type: string; data: Uint8Array }[] {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (signature.some((b, i) => png[i] !== b)) return []
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const chunks: { type: string; data: Uint8Array }[] = []
  for (let at = 8; at + 12 <= png.length;) {
    const length = view.getUint32(at)
    chunks.push({ type: String.fromCharCode(...png.subarray(at + 4, at + 8)), data: png.subarray(at + 8, at + 8 + length) })
    at += 12 + length
  }
  return chunks
}

/** The text chunks of a PNG (tEXt and uncompressed iTXt), by keyword. */
export function pngText(png: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { type, data } of pngChunks(png)) {
    if (type !== "tEXt" && type !== "iTXt") continue
    const nul = data.indexOf(0)
    const key = String.fromCharCode(...data.subarray(0, nul))
    if (type === "tEXt") { out[key] = Array.from(data.subarray(nul + 1), (c) => String.fromCharCode(c)).join(""); continue }
    // iTXt: keyword, 0, compression flag, method, language, 0, translated keyword, 0, text.
    if (data[nul + 1] !== 0) continue
    const language = data.indexOf(0, nul + 3)
    const translated = data.indexOf(0, language + 1)
    out[key] = new TextDecoder().decode(data.subarray(translated + 1))
  }
  return out
}

/** A PNG with the print resolution (pHYs), text chunks and an EXIF block
 *  (eXIf) written after its header: what a browser's own encoder leaves out.
 *  A text that fits Latin-1 goes in a tEXt chunk, any other in iTXt (UTF-8). */
export function pngWithMetadata(png: Uint8Array, meta: { text?: Record<string, string>; dpi?: number; exif?: Uint8Array }): Uint8Array {
  const chunks = pngChunks(png)
  if (!chunks.length || chunks[0].type !== "IHDR") return png
  const added: Uint8Array[] = []
  if (meta.dpi) {
    const perMetre = Math.round(meta.dpi / 0.0254)
    const data = new Uint8Array(9)
    const view = new DataView(data.buffer)
    view.setUint32(0, perMetre); view.setUint32(4, perMetre); data[8] = 1
    added.push(pngChunk("pHYs", data))
  }
  if (meta.exif) added.push(pngChunk("eXIf", meta.exif))
  for (const [key, value] of Object.entries(meta.text ?? {})) {
    if (!value) continue
    const isLatin1 = [...value].every((c) => c.length === 1 && c.charCodeAt(0) < 256)
    added.push(isLatin1
      ? pngChunk("tEXt", concat([latin1(key), Uint8Array.of(0), latin1(value)]))
      : pngChunk("iTXt", concat([latin1(key), Uint8Array.of(0, 0, 0, 0, 0), utf8(value)])))
  }
  // After IHDR, before everything else (pHYs and eXIf must precede IDAT); a
  // pHYs or eXIf the encoder wrote itself is replaced.
  const replaced = (c: { type: string }) => (c.type === "pHYs" && !!meta.dpi) || (c.type === "eXIf" && !!meta.exif)
  // The header is 8 bytes of signature and a 25-byte IHDR chunk.
  if (!chunks.some(replaced)) return concat([png.subarray(0, 33), ...added, png.subarray(33)])
  return concat([png.subarray(0, 33), ...added, ...chunks.slice(1).filter((c) => !replaced(c)).map((c) => pngChunk(c.type, c.data))])
}

type IfdEntry = { tag: number; type: 1 | 2 | 3 | 4 | 5; values: number[] | Uint8Array }
const TYPE_BYTES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 }
const ascii = (s: string, max = 1800) => concat([utf8(s.length > max ? `${s.slice(0, max - 1)}…` : s), Uint8Array.of(0)])
/** Degrees as three rationals: degrees, minutes, seconds to 1/10000. */
const dms = (v: number) => {
  const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = Math.round(((a - d) * 60 - m) * 60 * 10000)
  return [d, 1, m, 1, s, 10000]
}

/** One TIFF directory (little-endian) that starts at `offset` in the file,
 *  followed by the values that do not fit in their entry. */
function tiffIfd(entries: IfdEntry[], offset: number): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag)
  const head = 2 + sorted.length * 12 + 4
  const sizes = sorted.map((e) => { const n = e.type === 5 ? e.values.length / 2 : e.values.length; return { count: n, bytes: n * TYPE_BYTES[e.type] } })
  const total = head + sizes.reduce((n, s) => n + (s.bytes > 4 ? s.bytes + (s.bytes % 2) : 0), 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint16(0, sorted.length, true)
  let data = head
  sorted.forEach((e, i) => {
    const at = 2 + i * 12
    view.setUint16(at, e.tag, true); view.setUint16(at + 2, e.type, true); view.setUint32(at + 4, sizes[i].count, true)
    const where = sizes[i].bytes > 4 ? data : at + 8
    if (sizes[i].bytes > 4) { view.setUint32(at + 8, offset + data, true); data += sizes[i].bytes + (sizes[i].bytes % 2) }
    const v = e.values
    for (let k = 0; k < v.length; k++) {
      if (e.type === 1 || e.type === 2) out[where + k] = v[k]
      else if (e.type === 3) view.setUint16(where + 2 * k, v[k], true)
      else view.setUint32(where + 4 * k, v[k], true)
    }
  })
  return out
}

/** An EXIF block (a little-endian TIFF: one directory and a GPS directory)
 *  for a poster: description, software, copyright, date, the print
 *  resolution and the position of the centre. Text is UTF-8. */
export function buildPosterExif(meta: PosterMetadata): Uint8Array {
  const d = meta.created
  const two = (n: number) => String(n).padStart(2, "0")
  const stamp = `${d.getUTCFullYear()}:${two(d.getUTCMonth() + 1)}:${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`
  const main = (gps: number): IfdEntry[] => [
    { tag: 0x010e, type: 2, values: ascii(posterDescription(meta)) },
    { tag: 0x011a, type: 5, values: [meta.dpi, 1] },
    { tag: 0x011b, type: 5, values: [meta.dpi, 1] },
    { tag: 0x0128, type: 3, values: [2] },
    { tag: 0x0131, type: 2, values: ascii(`${POSTER_SOFTWARE} (${POSTER_HOME})`) },
    { tag: 0x0132, type: 2, values: ascii(stamp) },
    { tag: 0x8298, type: 2, values: ascii(meta.credits || POSTER_SOFTWARE) },
    { tag: 0x8825, type: 4, values: [gps] },
  ]
  const first = tiffIfd(main(0), 8)
  const gpsAt = 8 + first.length
  const gps = tiffIfd([
    { tag: 0, type: 1, values: [2, 3, 0, 0] },
    { tag: 1, type: 2, values: ascii(meta.center.lat < 0 ? "S" : "N") },
    { tag: 2, type: 5, values: dms(meta.center.lat) },
    { tag: 3, type: 2, values: ascii(meta.center.lng < 0 ? "W" : "E") },
    { tag: 4, type: 5, values: dms(meta.center.lng) },
  ], gpsAt)
  return concat([Uint8Array.of(0x49, 0x49, 42, 0, 8, 0, 0, 0), tiffIfd(main(gpsAt), 8), gps])
}

/** A JPEG with the print resolution in its JFIF header and an EXIF segment
 *  after it. The bytes come back unchanged when they are not a JPEG. */
export function jpegWithMetadata(jpeg: Uint8Array, meta: { dpi?: number; exif?: Uint8Array }): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg
  let out = jpeg
  let insertAt = 2
  const isJfif = jpeg[2] === 0xff && jpeg[3] === 0xe0 && String.fromCharCode(...jpeg.subarray(6, 10)) === "JFIF"
  if (isJfif) {
    insertAt = 4 + ((jpeg[4] << 8) | jpeg[5])
    if (meta.dpi) {
      out = jpeg.slice()
      // Units (1: dots per inch), then the two densities, big-endian.
      out[13] = 1
      out[14] = out[16] = (meta.dpi >> 8) & 0xff
      out[15] = out[17] = meta.dpi & 0xff
    }
  }
  if (!meta.exif || meta.exif.length > 65000) return out
  const length = meta.exif.length + 8
  const segment = concat([Uint8Array.of(0xff, 0xe1, (length >> 8) & 0xff, length & 0xff), latin1("Exif\0\0"), meta.exif])
  return concat([out.subarray(0, insertAt), segment, out.subarray(insertAt)])
}

// -------------------------------------------------------------------- PDF

function latin1(s: string): Uint8Array { return Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff) }

/** A text string as PDF hex, UTF-16BE with its byte order mark. */
function pdfHexString(s: string): string {
  let hex = "FEFF"
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase()
  return `<${hex}>`
}

/** Width and height of a JPEG, read from its frame header; null when the
 *  bytes are not a JPEG. */
export function jpegSize(jpeg: Uint8Array): Size | null {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) return null
    const marker = jpeg[i + 1]
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (jpeg[i + 5] << 8) | jpeg[i + 6], width: (jpeg[i + 7] << 8) | jpeg[i + 8] }
    }
    i += 2 + ((jpeg[i + 2] << 8) | jpeg[i + 3])
  }
  return null
}

/** The address that opens a top-down poster's frame: the view's own address
 *  with its centre moved to the frame's, a zoom at which the frame takes
 *  six tenths of a screen `screenWidth` CSS pixels wide, no tilt and north up
 *  (what the poster shows), every other setting kept. The view's address
 *  alone opened the place the screen was at, which need not be the frame's. */
export function posterShareUrl(href: string, frame: PosterFrame, screenWidth: number): string {
  let url: URL
  try { url = new URL(href) } catch { return href }
  const centre = frameCenter(frame)
  const zoom = Math.log2((0.6 * Math.max(200, screenWidth)) / (512 * frame.width))
  if (![centre.lat, centre.lng, zoom].every(Number.isFinite)) return href
  url.searchParams.set("lat", centre.lat.toFixed(5))
  url.searchParams.set("lng", (((((centre.lng + 180) % 360) + 360) % 360) - 180).toFixed(5))
  url.searchParams.set("zoom", Math.min(22, Math.max(0, zoom)).toFixed(2))
  url.searchParams.delete("pitch")
  url.searchParams.delete("bearing")
  return url.toString()
}

/** The Info dictionary of a poster's PDF: Title, Subject (the description,
 *  with the share link, then the credits: a PDF has no copyright entry, and
 *  the data's owners are not the poster's author), Keywords, Creator,
 *  Producer and the creation date. */
export function posterPdfInfo(meta: PosterMetadata): Record<string, string> {
  const d = meta.created
  const two = (n: number) => String(n).padStart(2, "0")
  return {
    Title: posterTitle(meta),
    Subject: meta.credits ? `${posterDescription(meta)} Credits: ${meta.credits}` : posterDescription(meta),
    Keywords: posterKeywords(meta),
    Creator: `${POSTER_SOFTWARE} (${POSTER_HOME})`,
    Producer: `${POSTER_SOFTWARE} poster export`,
    CreationDate: `D:${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`,
  }
}

/** The text entries of a PDF's Info dictionary, read back from hex strings. */
export function pdfInfo(pdf: Uint8Array): Record<string, string> {
  const text = Array.from(pdf.subarray(Math.max(0, pdf.length - 200000)), (c) => String.fromCharCode(c)).join("")
  const out: Record<string, string> = {}
  for (const [, key, hex] of text.matchAll(/\/(\w+) <FEFF([0-9A-F]*)>/g)) {
    out[key] = (hex.match(/.{4}/g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join("")
  }
  return out
}

/** Words drawn on the sheet: one piece of a line (a word and the space after
 *  it), where it is drawn. In sheet pixels, y down. */
export interface PosterTextRun {
  text: string
  /** The left end of the piece. */
  x: number
  /** Its alphabetic baseline. */
  y: number
  /** The font's size. */
  size: number
  /** The width it is drawn with. */
  width: number
}

/** Characters of Windows-1252 (WinAnsiEncoding) that are not at their Unicode number. */
const WIN_ANSI_HIGH: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e,
  "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
}
/** Characters outside Windows-1252 written with ones inside it. */
const WIN_ANSI_ALIKE: Record<string, string> = {
  "′": "'", "″": "\"", "‐": "-", "‑": "-", "‒": "-", "―": "-", "−": "-", "⁄": "/", "∕": "/", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i", "ħ": "h", "Ħ": "H",
  "→": "->", "←": "<-", "≤": "<=", "≥": ">=", "≈": "~", "‚": ",", "‹": "<", "›": ">", "ﬁ": "fi", "ﬂ": "fl",
}

/** `text` as bytes of WinAnsiEncoding (Windows-1252), the encoding of the
 *  PDF's text layer. A character outside it is written without its accents
 *  (ń as n), or as a look-alike (a prime as an apostrophe, any space as a
 *  space), or left out: the layer is for search and copy, the picture keeps
 *  the true characters. */
export function winAnsiBytes(text: string): number[] {
  const out: number[] = []
  const put = (ch: string, deep: boolean) => {
    const code = ch.codePointAt(0)!
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff && code !== 0xad)) { out.push(code); return }
    if (WIN_ANSI_HIGH[ch] !== undefined) { out.push(WIN_ANSI_HIGH[ch]); return }
    // Every space (no-break, thin, narrow no-break, tab) is a space; a soft hyphen is nothing.
    if (/^\s$/u.test(ch) || code === 0xa0) { out.push(0x20); return }
    if (!deep) return
    const alike = WIN_ANSI_ALIKE[ch]
    if (alike !== undefined) { for (const c of alike) put(c, false); return }
    // The letter without its marks; nothing when it has no such form (Greek, Cyrillic, CJK, emoji).
    for (const c of ch.normalize("NFKD")) if (c !== ch && !/\p{M}/u.test(c)) put(c, false)
  }
  for (const ch of text) put(ch, true)
  return out
}

/** Helvetica's advance widths (Adobe's AFM, thousandths of the font size) for
 *  WinAnsi codes 32 to 126, then 128 to 255. The standard font the text layer
 *  names: every PDF reader has it or a metric twin, so no font file is embedded. */
const HELVETICA_LOW = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
const HELVETICA_HIGH = [
  556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 0, 500, 667,
  278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
  667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
]
/** The width of WinAnsi bytes set in Helvetica, in thousandths of the font size. */
export function helveticaWidth(bytes: readonly number[]): number {
  let width = 0
  for (const b of bytes) width += b >= 128 ? HELVETICA_HIGH[b - 128] ?? 0 : HELVETICA_LOW[b - 32] ?? 0
  return width
}

/** The text layer of a poster's PDF page: the words of the sheet as invisible
 *  text (render mode 3) over the picture, each piece at the place and size it
 *  is drawn, so a reader can select, search and copy them. Helvetica is not
 *  the font of the picture: each piece is stretched (Tz) to the width it is
 *  drawn with, so its selection box covers the drawn word. `image` is the
 *  sheet in pixels, `page` the page in points. Empty when nothing can be written. */
export function pdfTextLayer(runs: readonly PosterTextRun[], image: Size, page: Size): string {
  const sx = page.width / image.width, sy = page.height / image.height
  const n = (v: number) => String(Number(v.toFixed(3)))
  const lines: string[] = []
  for (const run of runs) {
    const bytes = winAnsiBytes(run.text)
    const natural = helveticaWidth(bytes)
    const size = run.size * sy
    if (!bytes.length || !(natural > 0) || !(size > 0) || !(run.width > 0) || ![run.x, run.y].every(Number.isFinite)) continue
    // The drawn width over Helvetica's own, in percent.
    const stretch = Math.min(1000, Math.max(10, ((run.width * sx) / ((natural / 1000) * size)) * 100))
    lines.push(`/F1 ${n(size)} Tf ${n(stretch)} Tz 1 0 0 1 ${n(run.x * sx)} ${n((image.height - run.y) * sy)} Tm <${bytes.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join("")}> Tj`)
  }
  return lines.length ? `BT 3 Tr\n${lines.join("\n")}\nET\n` : ""
}

/** The text a PDF's text layer holds, piece by piece, read back from its
 *  content stream (for tests: WinAnsi bytes as characters). */
export function pdfTextLayerText(pdf: Uint8Array): string[] {
  const text = Array.from(pdf.subarray(Math.max(0, pdf.length - 400000)), (c) => String.fromCharCode(c)).join("")
  const high = Object.fromEntries(Object.entries(WIN_ANSI_HIGH).map(([ch, code]) => [code, ch]))
  return Array.from(text.matchAll(/ Tm <([0-9A-F]*)> Tj/g), ([, hex]) => (hex.match(/../g) ?? []).map((h) => high[parseInt(h, 16)] ?? String.fromCharCode(parseInt(h, 16))).join(""))
}

/** A one-page PDF of exactly the paper's size, holding one JPEG that covers
 *  the page. Written by hand (PDF 1.4: catalog, page tree, page, image,
 *  content stream, info, cross-reference table): no library. `info` is the
 *  Info dictionary's text entries (posterPdfInfo), or just a title. `text` is
 *  what is written on the sheet (pdfTextLayer): invisible text over the
 *  picture, in the standard Helvetica (no font file in the PDF). */
export function buildPosterPdf(jpeg: Uint8Array, image: Size, pageMm: Size, info: string | Record<string, string> = "", georef: PosterGeoref | null = null, text: readonly PosterTextRun[] = []): Uint8Array {
  const pt = (mm: number) => Number(((mm / 25.4) * 72).toFixed(3))
  const w = pt(pageMm.width), h = pt(pageMm.height)
  const textLayer = pdfTextLayer(text, image, { width: w, height: h })
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q\n${textLayer}`
  // The font comes last: the Info dictionary stays object 6, the georeference 7 and 8.
  const fontObject = textLayer ? (georef ? 9 : 7) : 0
  const entries = typeof info === "string"
    ? { Title: info, Creator: POSTER_SOFTWARE, Producer: `${POSTER_SOFTWARE} poster export` }
    : info
  // A geospatial PDF (ISO 32000-2, 12.10): the page's viewport is the map
  // picture, measured in Web Mercator. Its two objects come after the Info
  // dictionary, which stays object 6.
  const geo = georef ? pdfGeoViewport(georef, { width: w, height: h }) : null
  const list = (values: number[]) => values.map((v) => Number(v.toFixed(9))).join(" ")
  const objects: (string | [string, Uint8Array, string])[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >>${fontObject ? ` /Font << /F1 ${fontObject} 0 R >>` : ""} >> /Contents 5 0 R${geo ? ` /VP [ << /Type /Viewport /Name (Map) /BBox [${list(geo.bbox)}] /Measure 7 0 R >> ]` : ""} >>`,
    [`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream"],
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    // A date is an ASCII literal (D:YYYYMMDDHHmmSSZ); every other entry a UTF-16 text string.
    `<< ${Object.entries(entries).filter(([, v]) => v).map(([k, v]) => `/${k} ${k.endsWith("Date") ? `(${v})` : pdfHexString(v)}`).join(" ")} >>`,
  ]
  if (geo) {
    objects.push(
      `<< /Type /Measure /Subtype /GEO /Bounds [${list(geo.bounds)}] /GPTS [${list(geo.gpts)}] /LPTS [${list(geo.lpts)}] /GCS 8 0 R /PDU [/M /SQM /DEG] >>`,
      `<< /Type /PROJCS /EPSG 3857 /WKT (${WEB_MERCATOR_WKT}) >>`,
    )
  }
  if (fontObject) objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
  const infoObject = 6
  const parts: Uint8Array[] = [latin1(`%PDF-${geo ? "1.7" : "1.4"}\n%\xE2\xE3\xCF\xD3\n`)]
  let length = parts[0].length
  const push = (bytes: Uint8Array) => { parts.push(bytes); length += bytes.length }
  const offsets: number[] = []
  objects.forEach((object, i) => {
    offsets.push(length)
    push(latin1(`${i + 1} 0 obj\n`))
    if (typeof object === "string") push(latin1(object))
    else { push(latin1(object[0])); push(object[1]); push(latin1(object[2])) }
    push(latin1("\nendobj\n"))
  })
  const xref = length
  // Each entry is exactly 20 bytes: ten digits, five digits, a letter, CR LF.
  push(latin1(`xref\n0 ${objects.length + 1}\n0000000000 65535 f\r\n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n\r\n`).join("")}`))
  push(latin1(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoObject} 0 R >>\nstartxref\n${xref}\n%%EOF\n`))
  return concat(parts)
}

// ----------------------------------------------------------- georeference

/** Web Mercator (EPSG:3857) as WKT 1, in the wording a .prj file and a PDF's
 *  /GCS carry: GDAL, QGIS and ArcGIS all read it back as EPSG:3857. No
 *  parenthesis in it: it goes as it is in a PDF literal string. */
export const WEB_MERCATOR_WKT = 'PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]],PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],EXTENSION["PROJ4","+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs"],AUTHORITY["EPSG","3857"]]'

/** Where a top-down poster lies on the ground: the edges of its map picture
 *  in Web Mercator metres (EPSG:3857), and where that picture sits on the
 *  sheet. A top-down poster is north up whatever the live view's bearing, so
 *  there is no rotation. A view as seen has none of this. */
export interface PosterGeoref {
  west: number; east: number; north: number; south: number
  /** The sheet and the map picture on it, in pixels. */
  sheet: Size
  map: Rect
}

export function posterGeoref(frame: PosterFrame, layout: Pick<PosterLayout, "sheet" | "map">): PosterGeoref {
  // The copy of the world between 180° W and 180° E, for a frame dragged onto another.
  const turns = Math.floor(frame.cx)
  const c = frameCorners({ ...frame, cx: frame.cx - turns }, layout.map.width / layout.map.height)
  const x = (v: number) => (v - 0.5) * EARTH_CIRCUMFERENCE_M, y = (v: number) => (0.5 - v) * EARTH_CIRCUMFERENCE_M
  return { west: x(c.west), east: x(c.east), north: y(c.north), south: y(c.south), sheet: layout.sheet, map: layout.map }
}

/** The six numbers of a world file (.pgw) for the whole sheet: pixel width,
 *  two rotation terms (0: north up), minus the pixel height, then x and y of
 *  the centre of the sheet's top-left pixel. The sheet's margins and caption
 *  get coordinates too (those of the ground that would lie under them). */
export function worldFileNumbers(geo: PosterGeoref): [number, number, number, number, number, number] {
  const px = (geo.east - geo.west) / geo.map.width, py = (geo.north - geo.south) / geo.map.height
  return [px, 0, 0, -py, geo.west - (geo.map.x - 0.5) * px, geo.north + (geo.map.y - 0.5) * py]
}

export function worldFile(geo: PosterGeoref): string {
  return worldFileNumbers(geo).map((v) => (v === 0 ? "0.0" : String(v))).join("\n") + "\n"
}

/** GDAL's side file for a PNG (name.png.aux.xml): the projection, which a
 *  world file cannot say and which GDAL does not read from a .prj beside a PNG. */
export function pngAuxXml(): string {
  const escaped = WEB_MERCATOR_WKT.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
  return `<PAMDataset>\n  <SRS dataAxisToSRSAxisMapping="1,2">${escaped}</SRS>\n</PAMDataset>\n`
}

/** The viewport of a geospatial PDF for a page of `page` points: the map
 *  picture's box on the page (lower-left and upper-right corners, y up), and
 *  the four corners of that box as latitude and longitude (GPTS) matched to
 *  the unit square of the box (LPTS), in the order south-west, north-west,
 *  north-east, south-east. In Web Mercator a north-up map is an exact affine
 *  image of the projected plane, so four corners say it all. */
export function pdfGeoViewport(geo: PosterGeoref, page: Size): { bbox: number[]; gpts: number[]; lpts: number[]; bounds: number[] } {
  const sx = page.width / geo.sheet.width, sy = page.height / geo.sheet.height
  const lng = (x: number) => (x / EARTH_CIRCUMFERENCE_M) * 360
  const lat = (y: number) => latFromMercatorY(0.5 - y / EARTH_CIRCUMFERENCE_M)
  const unit = [0, 0, 0, 1, 1, 1, 1, 0]
  return {
    bbox: [geo.map.x * sx, (geo.sheet.height - geo.map.y - geo.map.height) * sy, (geo.map.x + geo.map.width) * sx, (geo.sheet.height - geo.map.y) * sy],
    gpts: [lat(geo.south), lng(geo.west), lat(geo.north), lng(geo.west), lat(geo.north), lng(geo.east), lat(geo.south), lng(geo.east)],
    lpts: unit, bounds: unit,
  }
}

/** The files that go beside a poster's PNG so GIS software places it: the
 *  world file, the projection as a .prj (ArcGIS, QGIS) and as GDAL's own
 *  side file. `png` is the PNG's file name. */
export function posterSidecars(png: string, geo: PosterGeoref): Record<string, string> {
  const stem = png.replace(/\.png$/i, "")
  return { [`${stem}.pgw`]: worldFile(geo), [`${stem}.prj`]: WEB_MERCATOR_WKT, [`${png}.aux.xml`]: pngAuxXml() }
}
