// Poster export (beta), the pure parts: paper sizes, the sheet's layout, the
// frame on the map, the map scale, the scale bar, the plan of the chunks the
// picture is rendered in, and the PDF file. Nothing here touches the DOM or
// MapLibre (lib/poster-render.ts does), so lib/poster.test.ts runs in Node.

export type PaperId = "a4" | "a3" | "a2" | "30x40" | "50x70" | "sq30" | "letter" | "18x24"
export type PosterOrientation = "portrait" | "landscape"
export type PosterDpi = 150 | 300
export type PosterStyle = "band" | "margin" | "dark"
export type PosterFormat = "png" | "pdf"

export interface PaperSize { id: PaperId; label: string; widthMm: number; heightMm: number }

/** Portrait dimensions (the short edge first). */
export const PAPER_SIZES: PaperSize[] = [
  { id: "a4", label: "A4 (210 × 297 mm)", widthMm: 210, heightMm: 297 },
  { id: "a3", label: "A3 (297 × 420 mm)", widthMm: 297, heightMm: 420 },
  { id: "a2", label: "A2 (420 × 594 mm)", widthMm: 420, heightMm: 594 },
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
/** Edge of the WebGL canvas each chunk is drawn on, in device pixels: within
 *  every GPU's limits, and 31 MB of pixels at a time. */
export const CHUNK_CANVAS_PX = 2000
/** Device pixels drawn around each chunk and thrown away, so a label that
 *  crosses a seam is drawn whole on both sides. */
export const CHUNK_MARGIN_PX = 100

export interface PosterChunk {
  /** Where the chunk goes in the picture, in pixels. */
  x: number; y: number; width: number; height: number
  /** The centre of the chunk's canvas. */
  lng: number; lat: number
}

export interface PosterRenderPlan {
  /** Device pixels per CSS pixel of the offscreen map. */
  pixelRatio: number
  /** The offscreen map's canvas, in CSS pixels (square). */
  canvasCss: number
  /** MapLibre zoom (512 px world at zoom 0) that puts the frame on the picture. */
  zoom: number
  /** What raster tile sizes are divided by, so the tiles drawn have about one
   *  texel per printed pixel instead of one per CSS pixel. */
  tileDivisor: number
  chunks: PosterChunk[]
}

/** How to draw the frame on a picture of `picture` pixels at `dpi`: an
 *  offscreen map at the print's pixel ratio, moved over the frame in chunks. */
export function posterRenderPlan(picture: Size, dpi: number, frame: PosterFrame): PosterRenderPlan {
  const pixelRatio = dpi / CSS_DPI
  const canvasCss = CHUNK_CANVAS_PX / pixelRatio
  const zoom = Math.log2(picture.width / pixelRatio / (512 * frame.width))
  const tileDivisor = 2 ** Math.max(0, Math.ceil(Math.log2(pixelRatio) - 1e-9))
  const inner = CHUNK_CANVAS_PX - 2 * CHUNK_MARGIN_PX
  const west = frame.cx - frame.width / 2
  const north = frame.cy - (frame.width * picture.height) / picture.width / 2
  const perPixel = frame.width / picture.width
  const chunks: PosterChunk[] = []
  for (let y = 0; y < picture.height; y += inner) {
    for (let x = 0; x < picture.width; x += inner) {
      chunks.push({
        x, y, width: Math.min(inner, picture.width - x), height: Math.min(inner, picture.height - y),
        lng: lngFromMercatorX(west + (x + inner / 2) * perPixel),
        lat: latFromMercatorY(north + (y + inner / 2) * perPixel),
      })
    }
  }
  return { pixelRatio, canvasCss, zoom, tileDivisor, chunks }
}

// -------------------------------------------------------------------- PDF

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)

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

/** A one-page PDF of exactly the paper's size, holding one JPEG that covers
 *  the page. Written by hand (PDF 1.4: catalog, page tree, page, image,
 *  content stream, info, cross-reference table): no library. */
export function buildPosterPdf(jpeg: Uint8Array, image: Size, pageMm: Size, title = ""): Uint8Array {
  const pt = (mm: number) => Number(((mm / 25.4) * 72).toFixed(3))
  const w = pt(pageMm.width), h = pt(pageMm.height)
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q\n`
  const objects: (string | [string, Uint8Array, string])[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
    [`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream"],
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    `<< /Title ${pdfHexString(title)} /Creator ${pdfHexString("Terrain Viewer")} /Producer ${pdfHexString("Terrain Viewer poster export")} >>`,
  ]
  const parts: Uint8Array[] = [latin1("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")]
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
  push(latin1(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`))
  const out = new Uint8Array(length)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
