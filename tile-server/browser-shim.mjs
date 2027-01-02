// The few browser functions the app's tile protocols call, for Node:
// createImageBitmap, ImageData, ImageBitmap and a 2D OffscreenCanvas that
// copies pixels (a scaled drawImage by area mean; no other drawing), decoding
// and encoding by sharp;
// and an XML DOMParser for the VRT reader.
// Installed on globalThis before generated/app-render.mjs is imported.
import sharp from "sharp"

class NodeImageData {
  constructor(data, width, height) {
    if (typeof data === "number") { height = width; width = data; data = new Uint8ClampedArray(width * height * 4) }
    this.data = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength)
    this.width = width; this.height = height ?? this.data.length / 4 / width
  }
}
class NodeImageBitmap {
  constructor(width, height, data) { this.width = width; this.height = height; this.data = data }
  close() { }
}

async function createImageBitmap(src) {
  if (src instanceof NodeImageBitmap || src instanceof NodeImageData) return new NodeImageBitmap(src.width, src.height, new Uint8ClampedArray(src.data))
  if (src instanceof NodeOffscreenCanvas) return new NodeImageBitmap(src.width, src.height, new Uint8ClampedArray(src._data))
  const bytes = src instanceof Blob ? Buffer.from(await src.arrayBuffer()) : Buffer.from(src)
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return new NodeImageBitmap(info.width, info.height, new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength))
}

class NodeContext2D {
  constructor(canvas) { this.canvas = canvas }
  drawImage(img, dx = 0, dy = 0, dw, dh) {
    const c = this.canvas, W = c.width
    if (dw !== undefined && (dw !== img.width || dh !== img.height || !Number.isInteger(dx) || !Number.isInteger(dy))) return this._drawScaled(img, dx, dy, dw, dh)
    for (let j = 0; j < img.height; j++) {
      const y = j + dy
      if (y < 0 || y >= c.height) continue
      const x0 = Math.max(0, dx), x1 = Math.min(W, dx + img.width)
      if (x1 <= x0) continue
      c._data.set(img.data.subarray((j * img.width + (x0 - dx)) * 4, (j * img.width + (x1 - dx)) * 4), (y * W + x0) * 4)
    }
  }
  /** drawImage with a size: each canvas pixel takes the mean of the image's
   *  pixels under it (a smooth downscale, as a browser's "high" quality),
   *  the nearest one when it covers less than a pixel. Opaque copy, no blend:
   *  what "Estimate from the image" draws its tiles with (lib/deshadow-estimate.ts). */
  _drawScaled(img, dx, dy, dw, dh) {
    const c = this.canvas, W = c.width, H = c.height, sw = img.width, sh = img.height, src = img.data, out = c._data
    if (!(dw > 0) || !(dh > 0)) return
    const i0 = Math.max(0, Math.floor(dx)), i1 = Math.min(W, Math.ceil(dx + dw)), j0 = Math.max(0, Math.floor(dy)), j1 = Math.min(H, Math.ceil(dy + dh))
    const kx = sw / dw, ky = sh / dh
    for (let j = j0; j < j1; j++) {
      const ya = Math.max(0, Math.min(sh - 1, Math.floor((Math.max(j, dy) - dy) * ky))), yb = Math.max(ya + 1, Math.min(sh, Math.ceil((Math.min(j + 1, dy + dh) - dy) * ky)))
      for (let i = i0; i < i1; i++) {
        const xa = Math.max(0, Math.min(sw - 1, Math.floor((Math.max(i, dx) - dx) * kx))), xb = Math.max(xa + 1, Math.min(sw, Math.ceil((Math.min(i + 1, dx + dw) - dx) * kx)))
        let r = 0, g = 0, b = 0, a = 0
        for (let y = ya; y < yb; y++) for (let x = xa, p = (y * sw + xa) * 4; x < xb; x++, p += 4) { r += src[p]; g += src[p + 1]; b += src[p + 2]; a += src[p + 3] }
        const n = (xb - xa) * (yb - ya), o = (j * W + i) * 4
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n
      }
    }
  }
  getImageData(x, y, w, h) {
    const out = new NodeImageData(w, h), W = this.canvas.width
    for (let j = 0; j < h; j++) out.data.set(this.canvas._data.subarray(((y + j) * W + x) * 4, ((y + j) * W + x + w) * 4), j * w * 4)
    return out
  }
  putImageData(img, x = 0, y = 0) { this.drawImage(img, x, y) }
  clearRect() { this.canvas._data.fill(0) }
}
class NodeOffscreenCanvas {
  constructor(width, height) { this.width = width; this.height = height; this._data = new Uint8ClampedArray(width * height * 4) }
  getContext(kind) { return kind === "2d" ? (this._ctx ??= new NodeContext2D(this)) : null }
  transferToImageBitmap() {
    const bitmap = new NodeImageBitmap(this.width, this.height, this._data)
    this._data = new Uint8ClampedArray(this.width * this.height * 4)
    return bitmap
  }
  async convertToBlob() {
    const png = await sharp(Buffer.from(this._data.buffer), { raw: { width: this.width, height: this.height, channels: 4 } }).png().toBuffer()
    return new Blob([png], { type: "image/png" })
  }
}

// An XML DOMParser for the VRT reader (lib/vrt-protocol.ts parses the VRT's
// index with it): elements, attributes and text, querySelector and
// querySelectorAll by tag names (a comma list), getAttribute, textContent;
// localName, children, documentElement and getElementsByTagName for a WMTS
// capabilities document (lib/wmts-client.ts, raster.mjs). Not a general DOM.
const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }
const unescapeXml = (t) => t.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m)
class XmlElement {
  constructor(tagName, attributes) { this.tagName = tagName; this.attributes = attributes; this.nodes = [] }
  /** The name without its namespace prefix (`ows:Identifier` -> `Identifier`). */
  get localName() { return this.tagName.replace(/^[^:]*:/, "") }
  /** The child elements (text left out), as the DOM's `children`. */
  get children() { return this.nodes.filter((c) => typeof c !== "string") }
  get documentElement() { return this.children[0] ?? null }
  getAttribute(name) { return this.attributes[name] ?? null }
  get textContent() { return this.nodes.map((c) => (typeof c === "string" ? c : c.textContent)).join("") }
  *#descendants() { for (const c of this.nodes) if (typeof c !== "string") { yield c; yield* c.#descendants() } }
  getElementsByTagName(name) { return [...this.#descendants()].filter((e) => name === "*" || e.tagName === name) }
  querySelectorAll(selector) {
    const tags = new Set(selector.split(",").map((t) => t.trim()))
    return [...this.#descendants()].filter((e) => tags.has(e.tagName))
  }
  querySelector(selector) {
    const tags = new Set(selector.split(",").map((t) => t.trim()))
    for (const e of this.#descendants()) if (tags.has(e.tagName)) return e
    return null
  }
}
class NodeDOMParser {
  parseFromString(xml) {
    const doc = new XmlElement("#document", {}), stack = [doc]
    const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
    for (const m of xml.matchAll(re)) {
      const top = stack[stack.length - 1]
      if (m[1] != null) top.nodes.push(m[1])
      else if (m[6] != null) top.nodes.push(unescapeXml(m[6]))
      else if (m[3] != null) {
        if (m[2]) { if (stack.length > 1) stack.pop(); continue }
        const attrs = {}
        for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unescapeXml(a[2] ?? a[3])
        const el = new XmlElement(m[3], attrs)
        top.nodes.push(el)
        if (!m[5]) stack.push(el)
      }
    }
    return doc
  }
}

export function installBrowserShim() {
  Object.assign(globalThis, { ImageData: NodeImageData, ImageBitmap: NodeImageBitmap, OffscreenCanvas: NodeOffscreenCanvas, createImageBitmap })
  if (typeof globalThis.DOMParser === "undefined") globalThis.DOMParser = NodeDOMParser
}
/** RGBA pixels of whatever a protocol handler returned. */
export async function pixelsOf(result) {
  const d = result?.data ?? result
  if (d instanceof NodeImageBitmap) return d
  return createImageBitmap(d instanceof ArrayBuffer ? new Uint8Array(d) : d)
}
