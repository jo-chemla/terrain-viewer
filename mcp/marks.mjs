// Marks as an address the app can load (its drawingUrl parameter takes one
// address per layer, GeoJSON at an http(s) address).
//
// The GeoJSON travels inside the address itself: deflated and written in
// base64url as the `d` parameter of /marks/<name>.geojson, which this
// server answers by unpacking its own query. Nothing is stored, so the link
// works for as long as the server answers, on any instance of it. Marks too
// large for that (the app's host refuses an address above about 8,000
// characters, measured on 2026-12-31: 8,000 passes, 12,000 is a 414) are
// kept in a file for thirty days and named by a hash: `id`.
//
// Without a public address (stdio) the marks address is a placeholder that
// only this server and the view understand; the link for the browser then
// carries the GeoJSON as a data: address, which the app reads from the
// build that follows 2026-12-31.
import { deflateRawSync, inflateRawSync } from "node:zlib"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/** Longest packed GeoJSON carried in an address, in characters. */
export const INLINE_CHARS = 6000
/** Longest link handed out, in characters (the app's host refuses longer ones). */
export const LINK_CHARS = 7900
/** The marks address of a server with no public address. */
export const PLACEHOLDER_ORIGIN = "https://marks.terrain-viewer.invalid"
const MAX_UNPACKED = 2 * 1024 * 1024
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const DIR = process.env.MARKS_DIR || path.join(os.tmpdir(), "terrain-viewer-mcp-marks")

const slug = (name) => (String(name || "marks").normalize("NFKD").replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-").slice(0, 40) || "marks")

/** GeoJSON text packed for an address. */
export const pack = (text) => deflateRawSync(Buffer.from(text), { level: 9 }).toString("base64url")
/** The reverse; throws on anything that is not a packed text of a sane size. */
export function unpack(d) {
  if (!/^[A-Za-z0-9_-]+$/.test(d)) throw new Error("not a packed text")
  return inflateRawSync(Buffer.from(d, "base64url"), { maxOutputLength: MAX_UNPACKED }).toString("utf8")
}

function store(text) {
  const id = createHash("sha256").update(text).digest("hex").slice(0, 24)
  fs.mkdirSync(DIR, { recursive: true })
  fs.writeFileSync(path.join(DIR, `${id}.geojson`), text)
  // Old files leave when a new one arrives.
  for (const name of fs.readdirSync(DIR)) {
    const file = path.join(DIR, name)
    try { if (Date.now() - fs.statSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file) } catch { /* another process removed it */ }
  }
  return id
}

/**
 * The address of a FeatureCollection, for drawingUrl.
 * @returns {{ url: string, stored: boolean }} `stored`: kept in a file for
 * thirty days instead of travelling in the address.
 */
export function marksUrl(collection, name, origin) {
  const text = JSON.stringify(collection)
  const base = `${origin}/marks/${slug(name)}.geojson`
  const d = pack(text)
  if (d.length <= INLINE_CHARS) return { url: `${base}?d=${d}`, stored: false }
  return { url: `${base}?id=${store(text)}`, stored: true }
}

/** The GeoJSON text a marks address names, or null (unknown, expired, not ours). */
export function marksText(url) {
  let u
  try { u = new URL(url) } catch { return null }
  if (!/^\/marks\/[\w-]+\.geojson$/.test(u.pathname)) return null
  try {
    const d = u.searchParams.get("d"), id = u.searchParams.get("id")
    if (d) return unpack(d)
    if (id && /^[0-9a-f]{24}$/.test(id)) return fs.readFileSync(path.join(DIR, `${id}.geojson`), "utf8")
  } catch { /* a wrong or expired address */ }
  return null
}

/** The same GeoJSON as a data: address (for a link opened in a browser when
 *  no server can answer for it), or null when the link would be too long. */
export function marksDataUrl(collection, name, room) {
  const url = `data:application/geo+json;name=${slug(name)};enc=deflate;base64,${deflateRawSync(Buffer.from(JSON.stringify(collection)), { level: 9 }).toString("base64")}`
  return encodeURIComponent(url).length <= room ? url : null
}

/** A value of the app's drawingUrl list: a comma would split it. */
export const asListItem = (url) => url.replace(/,/g, "%2C")
