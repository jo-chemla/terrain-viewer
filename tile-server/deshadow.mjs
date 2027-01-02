// Shadow removal and sharpening of the imagery, and "Estimate from the
// image", without the browser: the app's own code (lib/deshadow.ts the
// model, lib/deshadow-protocol.ts the deshadow:// tiles, lib/deshadow-
// estimate.ts the sun search), bundled in generated/app-render.mjs. Nothing
// of the method is written here: this file gives the protocol an image
// template and the elevations, runs it, and encodes its pixels.
//
//   /basemap-tiles/{source}/{z}/{x}/{y}.jpg?deshadow=true&deshadowAz=..&deshadowAlt=..
//   /basemap-tiles/{source}/{z}/{x}/{y}.jpg?sharpen=true&sharpenAmount=..&sharpenRadius=..
//   /deshadow-estimate?bbox=w,s,e,n&zoom=..&basemapSource=..&terrainSource=..
//
// The parameters are the app's URL parameters (deshadow, deshadowShow,
// deshadowAz, deshadowAlt, deshadowMethod, deshadowStrength, deshadowSky,
// deshadowDetail, deshadowBuildings, sharpen, sharpenAmount, sharpenRadius),
// with the app's defaults (generated/url-params.json). The elevations are
// terrainSource's, as for the terrain modes.
//
// The image: a plain {z}/{x}/{y} (or {quadkey}) template is read by the
// protocol itself, tile by tile, so the sharpening reads the sides of the
// eight neighbours as in the app; any other source raster.mjs retiles (a WMS,
// a COG, a dated mosaic) goes through the scheme tvimage://, registered here
// with the app's registry.
import { readFileSync } from "node:fs"
import sharp from "sharp"
import { pixelsOf } from "./browser-shim.mjs"
import { appBundle } from "./direct.mjs"
import { resolveDemOrWhy } from "./dem.mjs"
import { readerOf, retileRgba, typeOf, whyNotRetile } from "./raster.mjs"

const status = (code, message) => Object.assign(new Error(message), { status: code })

/** The app's URL parameters read here. */
export const DESHADOW_PARAMS = ["deshadow", "deshadowShow", "deshadowAz", "deshadowAlt", "deshadowMethod", "deshadowStrength", "deshadowSky", "deshadowDetail", "deshadowBuildings", "sharpen", "sharpenAmount", "sharpenRadius"]
const METHODS = ["c", "ratio", "log", "full"], SHOWS = ["corrected", "light", "original"]

let defaultsCache
function defaults() {
  if (!defaultsCache) {
    const { params } = JSON.parse(readFileSync(new URL("./generated/url-params.json", import.meta.url), "utf8"))
    defaultsCache = Object.fromEntries(params.filter((p) => DESHADOW_PARAMS.includes(p.key)).map((p) => [p.key, p.default]))
  }
  return defaultsCache
}

const isTrue = (v) => v === "true" || v === "1"
/** Whether a query asks for the shadow removal or the sharpening. */
export const deshadowAsked = (q) => isTrue(q.get("deshadow")) || isTrue(q.get("sharpen"))

/** The settings a query asks for, as the app's DeshadowSettings (the link's
 *  values over the app's defaults, in the app's ranges), or null when it
 *  asks for neither the removal nor the sharpening. */
export function deshadowSettings(q) {
  if (!deshadowAsked(q)) return null
  const d = defaults()
  const num = (k, lo, hi) => {
    const raw = q.get(k)
    if (raw == null || raw === "") return d[k]
    const v = Number(raw)
    if (!Number.isFinite(v)) throw status(400, `${k} is a number`)
    return Math.min(hi, Math.max(lo, v))
  }
  const oneOf = (k, list) => {
    const v = q.get(k) ?? d[k]
    if (!list.includes(v)) throw status(400, `${k} is one of ${list.join(", ")}`)
    return v
  }
  const on = isTrue(q.get("deshadow")), sharp = isTrue(q.get("sharpen"))
  return {
    azimuthDeg: ((num("deshadowAz", -360, 720) % 360) + 360) % 360, altitudeDeg: num("deshadowAlt", 1, 89),
    sky: num("deshadowSky", 0.05, 2), strength: num("deshadowStrength", 0, 2),
    method: on ? oneOf("deshadowMethod", METHODS) : "off", show: oneOf("deshadowShow", SHOWS),
    sharpen: sharp ? num("sharpenAmount", 0, 3) : 0, sharpenRadius: num("sharpenRadius", 0.5, 4),
    detail: Math.round(num("deshadowDetail", 0, 4)), buildings: isTrue(q.get("deshadowBuildings") ?? String(d.deshadowBuildings)),
  }
}

// ── The app's code, set up once per thread ─────────────────────────────────

const SCHEME = "tvimage"
let setUp
function app() {
  return (setUp ??= appBundle().then((A) => {
    // No Worker in Node: the protocol's jobs run here, in this thread (each
    // render already has a thread of its own, direct-pool.mjs).
    A.setDeshadowJobRunner((job, signal) => A.runDeshadowJob(job, signal))
    if (lightStore) A.setDeshadowLightStore(lightStore)
    // tvimage://<encoded source>/<size>/{z}/{x}/{y}: one tile of a source
    // raster.mjs retiles, as pixels.
    A.registerProtocol(SCHEME, async ({ url }) => {
      const m = /^tvimage:\/\/([^/]+)\/(\d+)\/(\d+)\/(-?\d+)\/(-?\d+)$/.exec(url)
      if (!m) throw new Error(`Invalid ${SCHEME} address`)
      const source = JSON.parse(decodeURIComponent(m[1])), size = +m[2]
      const rgba = await retileRgba(await readerOf(source), +m[3], +m[4], +m[5], size)
      if (!rgba) throw status(404, "no imagery at this tile")
      return { data: new globalThis.ImageBitmap(size, size, rgba) }
    })
    return A
  }))
}

// The lights of the elevation tiles (about 3 s each for a 512 px tile), kept
// by the server's thread for every worker (direct-pool.mjs): set by
// direct-worker.mjs; in the server's own thread the protocol's cache is enough.
let lightStore = null
export const setLightStore = (store) => { lightStore = store; setUp?.then((A) => A.setDeshadowLightStore(store)) }

// The hosts of the image templates read lately: the tiles the protocol
// fetches there go through the server's shared cache (direct-worker.mjs), so
// a tile read as the neighbour of eight others is downloaded once.
const imageHosts = new Set()
/** Whether an address is an image tile of a template being corrected. */
export function isDeshadowImageUrl(url) {
  if (!imageHosts.size) return false
  try { return imageHosts.has(new URL(url).host) } catch { return false }
}

/** The image as the protocol reads it: `{ template, scheme, tileSize,
 *  maxzoom }`. `image` is a raster source of raster.mjs ({ url, type,
 *  scheme, tileSize, minzoom, maxzoom, bounds }); `size` the side asked. */
function imageTemplate(image, size, z) {
  const why = whyNotRetile(image)
  if (why) throw status(400, `This imagery cannot be read here: ${why}`)
  const url = String(image.url), native = image.tileSize ?? 256
  const plain = /^https?:\/\//i.test(url) && (/\{z\}/.test(url) ? /\{x\}/.test(url) && /\{-?y\}/.test(url) : /\{quadkey\}/.test(url)) && !/\{s\}|\{bbox-epsg-3857\}/.test(url)
  if (plain && (image.type === "xyz" || image.type === "tms" || typeOf(image) === "xyz") && native === size && z <= (image.maxzoom ?? 22) && z >= (image.minzoom ?? 0)) {
    imageHosts.add(new URL(url.replace(/\{[^}]*\}/g, "0")).host)
    return { template: url, scheme: image.scheme === "tms" ? "tms" : "xyz", tileSize: native, maxzoom: image.maxzoom }
  }
  // Retiled here (another transport, another tile size, past the source's
  // last zoom): its tiles at the size asked.
  const { id, name, attribution, ...read } = image
  return { template: `${SCHEME}://${encodeURIComponent(JSON.stringify(read))}/${size}/{z}/{x}/{y}`, scheme: "xyz", tileSize: size, maxzoom: 22 }
}

/** The elevations as the protocol reads them, or `{ why }`. */
async function demOf(terrainSource, keys) {
  let source = terrainSource
  if (source && source.trim().startsWith("{")) { try { source = JSON.parse(source) } catch { throw status(400, "terrainSource is not valid JSON") } }
  const { dem, why } = await resolveDemOrWhy(source, keys)
  if (!dem) return { why }
  if (dem.customEncoding) return { why: "this source's own elevation packing is not read by the shadow removal" }
  return { dem: { template: dem.tiles, encoding: dem.encoding === "mapbox" ? "mapbox" : "terrarium", tileSize: dem.tileSize, ...(dem.minzoom != null ? { minzoom: dem.minzoom } : {}), maxzoom: dem.maxzoom } }
}

/** One imagery tile with the shadow removal and the sharpening applied:
 *  encoded bytes, empty where the imagery has no tile. `input`: `{ image,
 *  settings, terrainSource, keys }`. */
export async function deshadowTile({ image, settings, terrainSource, keys = {} }, { z, x, y, size = 256, format = "jpg" }) {
  const A = await app()
  const img = imageTemplate(image, size, z)
  let dem = null
  if (settings.method !== "off" && settings.show !== "original") {
    const found = await demOf(terrainSource, keys)
    if (!found.dem) throw status(400, `The shadows cannot be removed with this terrain source: ${found.why}`)
    dem = found.dem
  }
  const url = A.buildDeshadowUrl(img.template, img.scheme, dem, settings).replace(/\{z\}\/\{x\}\/\{y\}$/, `${z}/${x}/${y}`)
  let px
  try {
    px = await pixelsOf(await A.deshadowProtocol({ url }, new AbortController()))
  } catch (e) {
    // Past the imagery's coverage: no tile, as the plain basemap answers.
    if (e?.status === 404 || /HTTP 404|no image tile|no imagery/.test(String(e?.message))) return Buffer.alloc(0)
    throw status(502, `the imagery could not be read: ${String(e?.message ?? e).replace(/^deshadow: /, "")}`)
  }
  let out = sharp(Buffer.from(px.data.buffer, px.data.byteOffset, px.data.byteLength), { raw: { width: px.width, height: px.height, channels: 4 } })
  if (px.width !== size || px.height !== size) out = out.resize(size, size, { kernel: "cubic" })
  return format === "png" ? out.png({ compressionLevel: 6 }).toBuffer() : out.flatten({ background: "#000000" }).jpeg({ quality: 88 }).toBuffer()
}

/** "Estimate from the image" over a box: the sun that explains the image's
 *  brightness on the elevations there (lib/deshadow-estimate.ts), as JSON
 *  bytes. `args`: `{ bounds: [w, s, e, n], zoom }`, zoom being the map's
 *  (512 px tiles), `dayOfYear` when the image's day is known. */
export async function deshadowEstimate({ image, terrainSource, keys = {} }, { bounds, zoom, dayOfYear }) {
  const A = await app()
  const zi = Math.max(0, Math.floor(zoom + Math.log2(512 / (image.tileSize ?? 256))))
  const img = imageTemplate(image, image.tileSize ?? 256, Math.min(zi, image.maxzoom ?? 22))
  const found = await demOf(terrainSource, keys)
  if (!found.dem) throw status(400, `The sun cannot be estimated with this terrain source: ${found.why}`)
  let out
  try {
    out = await A.estimateSunForView({ bounds, zoom, image: img, dem: found.dem, ...(dayOfYear ? { dayOfYear } : {}) })
  } catch (e) {
    throw status(e?.status ?? 422, String(e?.message ?? e))
  }
  const e = out.estimate
  const round = (v, d = 0) => Number(Number(v).toFixed(d))
  const where = `Sun at ${round(e.azimuthDeg)}°, ${round(e.altitudeDeg)}° high`
  const held = e.altitudeSpan && e.altitudeSpan[1] > e.altitudeSpan[0] ? `, altitude between ${round(e.altitudeSpan[0])}° and ${round(e.altitudeSpan[1])}°` : ""
  const others = (e.patches ?? []).slice(1)
  // The app's own words (components/TerrainControlPanel/deshadow-controls.tsx).
  const message = e.reason === "flat" ? "Too little relief in this view to find the sun. Move to slopes, or set it by hand."
    : (e.confident ? `${where} (fit ${e.r.toFixed(2)}${held}).` : `${where}, but no sun stands out (fit ${e.r.toFixed(2)}, next ${Math.max(0, e.runnerUpR).toFixed(2)}): a mosaic of several days, snow or forest. Check the result.`)
      + (others.length ? ` This view holds ${others.length + 1} images taken under different suns: the ${others.map((p) => `${A.patchPlace(p.box)} part (about ${Math.round(p.share * 100)} % of the slopes) has its sun at ${round(p.azimuthDeg)}°, ${round(p.altitudeDeg)}° high`).join(", the ")}. One sun is applied to the whole view.` : "")
  return Buffer.from(JSON.stringify({
    found: e.reason !== "flat",
    ...(e.reason !== "flat" ? { deshadowAz: round(e.azimuthDeg) % 360, deshadowAlt: round(e.altitudeDeg), deshadowSky: round(e.sky, 3) } : {}),
    confident: !!e.confident, ...(e.reason ? { reason: e.reason } : {}),
    fit: round(e.r, 3), runnerUpFit: round(e.runnerUpR, 3), shadowFit: round(e.shadowFit, 3),
    ...(e.altitudeSpan ? { altitudeSpan: e.altitudeSpan.map((v) => round(v, 1)) } : {}),
    ...(e.patches?.length ? { patches: e.patches.map((p) => ({ azimuthDeg: round(p.azimuthDeg), altitudeDeg: round(p.altitudeDeg), fit: round(p.r, 3), share: round(p.share, 3), box: p.box.map((v) => round(v, 3)) })) } : {}),
    message,
    grid: { width: out.width, height: out.height, cellM: round(out.cellM, 2), imageZoom: out.imageZoom, demZoom: out.demZoom, imageTiles: out.imageTiles }, ms: Math.round(out.ms),
  }))
}
