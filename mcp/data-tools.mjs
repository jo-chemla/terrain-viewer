// Lookups that return numbers and files rather than a view: elevations and
// profiles read from the tiles themselves, a GeoTIFF of an area, the dates
// of the app's built-in dated imagery, a search of any STAC catalog.
import { appLib, catalogItems } from "./tools.mjs"
import { IMAGERY_SOURCES } from "../tile-server/url.mjs"
import { library, resolveDem, resolveDemOrWhy, loadTile, window as demWindow, probe } from "../tile-server/dem.mjs"
import { plan, statsOf, boxRect, valuesOf, encodeValues, valueUnit, VALUE_MODES } from "../tile-server/direct.mjs"

export { resolveDem }

/** Hosts of every tile source the in-chat map may read (for the view's CSP). */
export function demOrigins() {
  const urls = library().terrain.map((s) => s.tiles).filter(Boolean)
  return [...new Set(urls.map((u) => new URL(u.replace(/[{}]/g, "")).origin))]
}
const notTiles = (source, why) => new Error(`"${typeof source === "string" ? source : JSON.stringify(source)}" cannot be read here (${why}): use open_view. Values can be read from "mapterhorn" (default), "aws", "esri", a Terrarium tile URL, a COG or VRT address, or any library dataset (COG, VRT, WMS, LERC, mesh, difference, tile pyramid) except STAC and MosaicJSON.`)

// Decodes the tiles under the points and reads them bilinearly, or copies a
// rectangle of pixels (`grid`). Tiles are decoded in Node (dem.mjs): no
// browser. null where there is no tile or the pixel is a hole.
async function sample(dem, { zoom, points, grid }) {
  const project = (lng, lat, z) => {
    const n = 2 ** z
    return [((lng + 180) / 360) * n, ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n]
  }
  // The tile side comes from a first tile; the zoom steps down while that tile is missing.
  const [wx, wy] = project(points[0][0], points[0][1], 0)
  const found = await probe(dem, zoom, wx, wy)
  if (!found) return { zoom: null, values: points.map(() => null) }
  let { z, side } = found
  if (grid) {
    const rect = (zz) => {
      const [a, b] = project(grid.west, grid.north, zz), [c, d] = project(grid.east, grid.south, zz)
      const x0 = Math.floor(a * side), y0 = Math.floor(b * side)
      return { x0, y0, w: Math.max(1, Math.ceil(c * side) - x0), h: Math.max(1, Math.ceil(d * side) - y0) }
    }
    let { x0, y0, w, h } = rect(z)
    while (Math.max(w, h) > grid.maxSide && z > 0) { z -= 1; ({ x0, y0, w, h } = rect(z)) }
    const values = await demWindow(dem, z, side, x0, y0, w, h)
    for (let i = 0; i < values.length; i++) if (Number.isNaN(values[i])) values[i] = -9999
    return { zoom: z, side, x0, y0, w, h, values }
  }
  // Global pixel (a tile's pixels are cell centres) at zoom z.
  const at = async (gx, gy) => {
    const px = Math.floor(gx), py = Math.floor(gy)
    const t = await loadTile(dem, z, Math.floor(px / side), Math.floor(py / side))
    if (!t || t.side !== side) return null
    const v = t.data[(((py % side) + side) % side) * side + (((px % side) + side) % side)]
    return Number.isNaN(v) ? null : v
  }
  const values = []
  for (const [lng, lat] of points) {
    const [x, y] = project(lng, lat, z)
    const gx = x * side - 0.5, gy = y * side - 0.5, fx = gx - Math.floor(gx), fy = gy - Math.floor(gy)
    const [v00, v10, v01, v11] = await Promise.all([at(gx, gy), at(gx + 1, gy), at(gx, gy + 1), at(gx + 1, gy + 1)])
    values.push([v00, v10, v01, v11].some((v) => v === null) ? (v00 ?? v10 ?? v01 ?? v11) : (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy)
  }
  return { zoom: z, side, values }
}

const R = 6378137
const haversine = (a, b) => {
  const rad = Math.PI / 180, dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}
const metresPerPixel = (lat, zoom, side) => (2 * Math.PI * R * Math.cos((lat * Math.PI) / 180)) / (side * 2 ** zoom)

/** Elevations of points, or a profile along the line through them, on one
 *  or several terrain sources. */
export async function elevation({ points, profile = false, samples = 64, sources, zoom }) {
  let coords = points.map((p) => [p.lng, p.lat])
  let distances = null
  if (profile) {
    if (coords.length < 2) throw new Error("A profile needs at least two points.")
    const legs = coords.slice(1).map((c, i) => haversine(coords[i], c))
    const total = legs.reduce((a, b) => a + b, 0)
    const out = [], dist = []
    for (let k = 0; k < samples; k++) {
      let d = (total * k) / (samples - 1), i = 0
      while (i < legs.length - 1 && d > legs[i]) { d -= legs[i]; i++ }
      const t = legs[i] ? Math.min(1, d / legs[i]) : 0
      out.push([coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t])
      dist.push((total * k) / (samples - 1))
    }
    coords = out; distances = dist
  }
  const result = {}
  for (const source of sources?.length ? sources : ["mapterhorn"]) {
    const { dem, why } = await resolveDemOrWhy(source)
    if (!dem) { result[source] = { error: notTiles(source, why).message }; continue }
    const r = await sample(dem, { zoom: Math.min(zoom ?? (profile ? 13 : 14), dem.maxzoom), points: coords })
    const vals = r.values.map((v) => (v === null ? null : Math.round(v * 10) / 10))
    const got = vals.filter((v) => v !== null)
    const entry = { tileZoom: r.zoom, groundResolutionM: r.zoom === null ? null : Math.round(metresPerPixel(coords[0][1], r.zoom, r.side) * 10) / 10 }
    if (profile) {
      let gain = 0, loss = 0
      for (let i = 1; i < vals.length; i++) if (vals[i] !== null && vals[i - 1] !== null) { const d = vals[i] - vals[i - 1]; if (d > 0) gain += d; else loss -= d }
      Object.assign(entry, { lengthM: Math.round(distances[distances.length - 1]), minM: got.length ? Math.min(...got) : null, maxM: got.length ? Math.max(...got) : null, gainM: Math.round(gain), lossM: Math.round(loss), samples: vals.map((v, i) => ({ distanceM: Math.round(distances[i]), elevationM: v })) })
    } else {
      entry.points = points.map((p, i) => ({ lat: p.lat, lng: p.lng, elevationM: vals[i] }))
    }
    result[source] = entry
  }
  return result
}

/** The modes box_statistics takes: those with a value per pixel. */
export const STAT_MODES = Object.keys(VALUE_MODES).filter((m) => m !== "colorRelief" && m !== "rem")

/** One mode's values over a box, summed up (the tile service's
 *  /bbox/.../stats.json, computed here): count, mean, percentiles, a
 *  histogram, the shares above and below thresholds. `params`: the mode's
 *  own URL parameters of the app (ndsmSubtrahend, lrmMethod, svfRadius...). */
export async function boxStatistics({ bbox, mode = "elevation", source, resolutionM, width, params = {}, percentiles, above = [], below = [], bins = 16, histogramMin, histogramMax }) {
  const [west, south, east, north] = bbox
  if (!(east > west && north > south)) throw new Error("The box is west, south, east, north in degrees.")
  const view = { ...(source ? { terrainSource: source } : {}), modes: [mode === "elevation" ? "colorRelief" : mode] }
  const how = await plan(view, new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])))
  if (how.engine !== "direct") throw new Error(`The values cannot be computed here: ${how.why}`)
  const rect = boxRect(bbox, resolutionM ? { resolution: resolutionM } : { width: width ?? 512 })
  const r = await statsOf(how, mode, { ...rect, stats: { percentiles: percentiles ?? [5, 25, 50, 75, 95], above, below, bins, histogramMin, histogramMax } })
  const round = (v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v)
  return {
    ...r, bbox: r.bbox.map((v) => Math.round(v * 1e6) / 1e6), pixelSizeM: round(r.pixelSizeM), areaM2: Math.round(r.areaM2), validShare: round(r.validShare),
    min: round(r.min), max: round(r.max), mean: round(r.mean), stddev: round(r.stddev), sum: round(r.sum),
    percentiles: Object.fromEntries(Object.entries(r.percentiles).map(([k, v]) => [k, round(v)])),
    above: r.above.map((a) => ({ ...a, share: round(a.share) })), below: r.below.map((a) => ({ ...a, share: round(a.share) })),
    ...(r.validShare < 1 ? { note: "Some pixels hold no data: the box reaches beyond the dataset, or the source failed for a moment (ask again)." } : {}),
  }
}

/** The plan of one mode's values on a source (the tile service's direct engine), or a refusal. */
async function modePlan(mode, source, params = {}) {
  if (!STAT_MODES.includes(mode)) throw new Error(`No values for ${mode}: a mode is one of ${STAT_MODES.join(", ")}.`)
  const how = await plan({ ...(source ? { terrainSource: source } : {}), modes: [mode === "elevation" ? "colorRelief" : mode] }, new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])))
  if (how.engine !== "direct") throw new Error(`The values cannot be computed here: ${how.why}`)
  return how
}
const mercY = (lat) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2
const exportPath = async (name) => {
  const { mkdirSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = join(tmpdir(), EXPORT_DIR_NAME)
  mkdirSync(dir, { recursive: true })
  return join(dir, name)
}

/** One mode's values over a box as a Float32 GeoTIFF (EPSG:3857, NaN where
 *  there is no data), written to a file: what the tile service answers at
 *  /bbox/{w},{s},{e},{n}/{W}x{H}.tif?modes=<mode>. The source's own
 *  resolution, coarser when a side would pass `maxSide` pixels. */
async function exportModeGeotiff({ bbox, source, maxSide, mode, params }) {
  const [west, south, east, north] = bbox
  const how = await modePlan(mode, source, params)
  const nativeWorld = how.dem.tileSize * 2 ** how.dem.maxzoom
  const nativeW = ((east - west) / 360) * nativeWorld, nativeH = (mercY(south) - mercY(north)) * nativeWorld
  const rect = boxRect(bbox, { width: Math.max(16, Math.round(nativeW * Math.min(1, Math.min(2048, maxSide) / Math.max(nativeW, nativeH)))) })
  const values = await valuesOf(how, mode, rect)
  const tiff = await encodeValues(values, { ...rect, format: "tif" })
  const name = `dem-${String(how.dem.external ? "tiles" : how.dem.id).replace(/[^a-z0-9]+/gi, "-").slice(0, 30)}-${mode}-${Date.now().toString(36)}.tif`
  const path = await exportPath(name)
  const { writeFileSync } = await import("node:fs")
  writeFileSync(path, tiff)
  let min = Infinity, max = -Infinity, holes = 0, sum = 0
  for (const v of values) { if (!Number.isFinite(v)) { holes++; continue } sum += v; if (v < min) min = v; if (v > max) max = v }
  const px = (2 * Math.PI * R) / rect.world, round = (v) => (Number.isFinite(v) ? Number(v.toPrecision(6)) : null)
  return {
    path, name, mode, unit: valueUnit(mode, how.state), widthPx: rect.width, heightPx: rect.height, crs: "EPSG:3857", noData: "NaN",
    pixelSizeM: Math.round(px * 100) / 100, groundResolutionM: Math.round(px * Math.cos((((south + north) / 2) * Math.PI) / 180) * 100) / 100,
    min: round(min), max: round(max), mean: round(sum / (values.length - holes)),
    noDataShare: Math.round((holes / values.length) * 1000) / 1000, bytes: tiff.byteLength,
  }
}

/** Elevation, and one mode's value when asked, at points. The elevation is
 *  read bilinearly at the source's deepest level. The mode is computed on
 *  the source's grid at that level (or coarser with `resolutionM`) and read
 *  at the pixel that holds the point: one raster when the points fit in
 *  1536 pixels, else one block of 256 pixels around each group of points. */
export async function valuesAtPoints({ points, source, mode, params, resolutionM }) {
  const { dem, why } = await resolveDemOrWhy(source)
  if (!dem) throw notTiles(source, why)
  const r = await sample(dem, { zoom: dem.maxzoom, points: points.map((p) => [p.lng, p.lat]) })
  const out = points.map((p, i) => ({ lat: p.lat, lng: p.lng, elevationM: r.values[i] === null ? null : Math.round(r.values[i] * 100) / 100 }))
  const result = { source: dem.external ? source : dem.id, elevationTileZoom: r.zoom, elevationResolutionM: r.zoom === null ? null : Math.round(metresPerPixel(points[0].lat, r.zoom, r.side) * 100) / 100 }
  if (mode && mode !== "elevation") {
    const how = await modePlan(mode, source, params)
    let world = how.dem.tileSize * 2 ** how.dem.maxzoom
    if (resolutionM) world = Math.min(world, (2 * Math.PI * R * Math.cos((points[0].lat * Math.PI) / 180)) / resolutionM)
    const px = points.map((p) => [Math.floor(((p.lng + 180) / 360) * world), Math.floor(mercY(p.lat) * world)])
    const xs = px.map((p) => p[0]), ys = px.map((p) => p[1])
    const x0 = Math.min(...xs), y0 = Math.min(...ys), spanX = Math.max(...xs) - x0 + 1, spanY = Math.max(...ys) - y0 + 1
    const round = (v) => (Number.isFinite(v) ? Number(v.toPrecision(6)) : null)
    let rasters = 0
    if (Math.max(spanX, spanY) <= 1536) {
      const rect = { world, x0, y0, width: Math.max(16, spanX), height: Math.max(16, spanY) }
      const values = await valuesOf(how, mode, rect)
      rasters = 1
      px.forEach(([x, y], i) => { out[i].value = round(values[(y - y0) * rect.width + (x - x0)]) })
    } else {
      const B = 256, blocks = new Map()
      for (let i = 0; i < px.length; i++) {
        const bx = Math.floor(px[i][0] / B), by = Math.floor(px[i][1] / B), key = `${bx}/${by}`
        if (!blocks.has(key)) { blocks.set(key, await valuesOf(how, mode, { world, x0: bx * B, y0: by * B, width: B, height: B })); rasters++ }
        out[i].value = round(blocks.get(key)[(px[i][1] - by * B) * B + (px[i][0] - bx * B)])
      }
    }
    Object.assign(result, { mode, unit: valueUnit(mode, how.state), valueResolutionM: Math.round(((2 * Math.PI * R * Math.cos((points[0].lat * Math.PI) / 180)) / world) * 100) / 100, rasters })
  }
  return { ...result, points: out, ...(out.some((p) => p.elevationM === null || p.value === null) ? { note: "null: the point is outside the dataset, or the source failed for a moment (ask again)." } : {}) }
}

/** A Float32 GeoTIFF (EPSG:3857) of the elevation over a box, written to a
 *  file. Any source dem.mjs reads, at most `maxSide` pixels a side. With a
 *  `mode` other than elevation: that mode's values (exportModeGeotiff). */
export async function exportGeotiff({ bbox, source, maxSide = 1024, mode, params }) {
  if (!(bbox[2] > bbox[0] && bbox[3] > bbox[1])) throw new Error("bbox is [west, south, east, north] in degrees.")
  if (mode && mode !== "elevation") return exportModeGeotiff({ bbox, source, maxSide, mode, params })
  const { dem, why } = await resolveDemOrWhy(source)
  if (!dem) throw notTiles(source, why)
  const [west, south, east, north] = bbox
  if (!(east > west && north > south)) throw new Error("bbox is [west, south, east, north] in degrees.")
  const r = await sample(dem, { zoom: dem.maxzoom, points: [[(west + east) / 2, (south + north) / 2]], grid: { west, south, east, north, maxSide: Math.min(2048, maxSide) } })
  if (r.zoom === null || !r.values) throw new Error("No tile of this dataset covers the box.")
  const values = r.values
  const px = (2 * Math.PI * R) / (r.side * 2 ** r.zoom)
  const originX = -Math.PI * R + r.x0 * px, originY = Math.PI * R - r.y0 * px
  const { writeArrayBuffer } = await import("geotiff")
  const tiff = await writeArrayBuffer(values, {
    width: r.w, height: r.h, BitsPerSample: [32], SampleFormat: [3], SamplesPerPixel: 1,
    ModelPixelScale: [px, px, 0], ModelTiepoint: [0, 0, 0, originX, originY, 0],
    GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 3857, GDAL_NODATA: "-9999",
  })
  const { mkdirSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = join(tmpdir(), EXPORT_DIR_NAME)
  mkdirSync(dir, { recursive: true })
  const name = `dem-${String(dem.external ? "tiles" : dem.id).replace(/[^a-z0-9]+/gi, "-").slice(0, 30)}-z${r.zoom}-${Date.now().toString(36)}.tif`
  const path = join(dir, name)
  writeFileSync(path, Buffer.from(tiff))
  let min = Infinity, max = -Infinity, holes = 0
  for (const v of values) { if (v === -9999) { holes++; continue } if (v < min) min = v; if (v > max) max = v }
  return {
    path, name, widthPx: r.w, heightPx: r.h, crs: "EPSG:3857", tileZoom: r.zoom,
    pixelSizeM: Math.round(px * 100) / 100,
    groundResolutionM: Math.round(px * Math.cos((((south + north) / 2) * Math.PI) / 180) * 100) / 100,
    minM: Number.isFinite(min) ? Math.round(min * 10) / 10 : null, maxM: Number.isFinite(max) ? Math.round(max * 10) / 10 : null,
    noDataShare: Math.round((holes / values.length) * 1000) / 1000, bytes: tiff.byteLength,
  }
}
export const EXPORT_DIR_NAME = "terrain-viewer-mcp"

/** Dates of the dated imagery built into the app, at a place, newest first:
 *  every source of the app's dated imagery schema (lib/dated-imagery.ts)
 *  with real dates and no key (Wayback, Google Earth historical, EOX
 *  Sentinel-2, Bing's current mosaic), through each one's own catalog; then
 *  the national and regional series whose extent holds the place (an
 *  agency's flight years, Google Earth Timelapse), each date with the
 *  layer's basemap id, which open_view takes as imageryUrl; then the STAC
 *  catalogs of the schema (lib/stac-dated.ts: OpenAerialMap, Maxar, Vantor,
 *  NOAA, Planetary Computer's Sentinel-2 scenes), one date per day of
 *  acquisition with its items' count, GSD, footprint and a COG under the
 *  place as imageryUrl. HLS and Planetary Computer's mosaics are left out:
 *  their dates are a cadence, not captures found here. */
export async function imageryDates({ lat, lng, zoom = 16, from, to }) {
  const lib = await appLib()
  const start = from ? Date.parse(from) : 0, end = to ? Date.parse(to) : Date.now()
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`Timed out after ${ms / 1000} s`)), ms))])
  const run = async (fn) => {
    try { return { dates: (await withTimeout(fn(), 45000)).map((t) => new Date(t.dateMs).toISOString().slice(0, 10)).reverse() } } catch (e) { return { error: String(e?.message ?? e) } }
  }
  const sources = lib.DATED_IMAGERY_SOURCES.filter((s) => s.realDates && !s.apiKey && IMAGERY_SOURCES.includes(s.id))
  const answers = await Promise.all(sources.map((s) => run(() => s.listDates({ lat, lng, zoom }, start, end, {}))))
  // The series answer from their layer lists, no request but the first load
  // of the generated list.
  const national = {}
  for (const s of lib.NATIONAL_DATED_SOURCES.filter((s) => s.realDates)) {
    const ticks = await s.listDates({ lat, lng, zoom }, start, end, {}).catch(() => [])
    if (!ticks.length) continue
    national[s.id] = {
      name: s.name, licence: s.licence, note: s.description,
      dates: ticks.reverse().map((t) => ({ date: t.label, layer: t.title, imageryUrl: lib.nationalLayerBasemapId(s.id, t.ref.key) })),
    }
  }
  // The STAC catalogs: items over the place grouped by day. A day is often
  // several COGs (a satellite pass cut into tiles): imageryUrl is the one
  // under the place, the others are listed by count. Planetary Computer's
  // hrefs carry a SAS token valid about 45 minutes.
  const stacSources = lib.STAC_DATED_SOURCES.filter((s) => s.realDates && !s.apiKey)
  const stacAnswers = await Promise.all(stacSources.map(async (s) => {
    try {
      const ticks = await withTimeout(s.listDates({ lat, lng, zoom }, start, end, {}), 45000)
      return {
        name: s.name, licence: s.licence, note: s.description,
        dates: ticks.reverse().map((t) => {
          const day = t.ref
          const under = day.items.find((x) => lng >= x.bbox[0] && lng <= x.bbox[2] && lat >= x.bbox[1] && lat <= x.bbox[3]) ?? day.items[0]
          const cfg = lib.STAC_DATED_CATALOGS.find((c) => c.id === s.id)
          return { date: t.label, items: day.items.length, gsdM: day.gsd ?? null, maxzoom: s.tiles(t)?.maxzoom ?? s.maxzoom, footprint: day.bounds, title: under.title ?? null, imageryUrl: lib.stacItemHref(cfg, under) }
        }),
      }
    } catch (e) { return { name: s.name, error: String(e?.message ?? e) } }
  }))
  return {
    ...Object.fromEntries(sources.map((s, i) => [s.id, { name: s.name, note: s.description, ...answers[i] }])),
    national,
    catalogs: Object.fromEntries(stacSources.map((s, i) => [s.id, stacAnswers[i]])),
    howToShow: `open_view or compare_sources with imagerySource (${sources.map((s) => s.id).join(", ")}) and imageryDate (a date from this list); for a national or regional layer, or a catalog date, imageryUrl set to its imageryUrl (a basemap id the app rebuilds, or a COG).`,
  }
}

/** Items of any STAC API or static catalog over a box, through the app's own STAC reader. */
export async function searchStac({ endpoint, collection, kind, bbox, from, to, limit }) {
  const lib = await appLib()
  const k = kind ?? (/\.json($|\?)/.test(endpoint) ? "static" : "api")
  const id = lib.stacCatalogId({ endpoint, kind: k, collection })
  const out = await catalogItems({ bbox, catalogs: [id], from, to, limit })
  return { endpoint, collection: collection ?? null, kind: k, ...out[id] }
}
