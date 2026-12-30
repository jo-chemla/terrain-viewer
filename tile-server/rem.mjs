// River REM (the app's appMode=rem) in the direct engine: the terrain minus a
// trend surface that follows the river's water level, as metres above the
// river. The steps are the app's own (bundled from lib/: the waterways from
// OpenStreetMap, lib/overpass-rivers.ts; the heights along them and the
// trend grid, lib/river-rem-pipeline.ts; the tile kernel, the riverrem://
// protocol of lib/river-rem-protocol.ts). The elevation is read through
// dem.mjs's decoded-tile cache, as every mode.
//
// What the service decides, where the map decides from its view: the area
// the rivers are chosen in, and the area a trend is built for.
//
// - The rivers: once per river cell, a tile's ancestor at zoom 8 (about
//   150 km at the equator, the largest view the app searches), grown by a
//   quarter on each side. Its waterways are asked of OpenStreetMap once, and
//   the river picked there (remRiver: main, longest, every one, or named) is
//   the river of every tile of the cell, so the 16 regions of a cell never
//   pick different rivers. With worker threads the cell's rivers are picked
//   in the server's thread and handed to every worker (direct-pool.mjs).
// - The trend: per region, a tile's ancestor at zoom 10 (about 40 km at the
//   equator), or the tile itself at zoom 8 and 9. The trend grid covers the
//   region grown by a quarter on each side, from the cell's river clipped to
//   that box; a region the river does not cross has its box grown until it
//   reaches the river's nearest point. A region's trend is kept
//   (TV_REM_CACHE_MB). The trend at a place is the level of the nearest
//   river, which the grown box of either neighbor region holds as well: two
//   regions agree along their edge (all but exactly where the river is far).
//
// Below zoom 8 no REM is drawn (the app asks the user to zoom in there too).

/** The zoom of a region's tile, and the lowest zoom with a REM. */
export const REM_REGION_ZOOM = 10
export const REM_MIN_ZOOM = 8
/** The zoom of a river cell's tile: the rivers are picked once per cell. */
export const REM_RIVER_ZOOM = 8
/** The share of the region added on each side for the rivers and the grid. */
const REM_PAD = 0.25
/** Cells on the longer side of the distance-transform grid when remGrid is 0. */
const REM_GRID_DEFAULT = 1024
const REM_GRID_MAX = 2048
const EARTH_R = 6378137

const lngOf = (x, z) => (x / 2 ** z) * 360 - 180
const latOf = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI

/** The region of a tile, `{ z, x, y }`, or null below REM_MIN_ZOOM. */
export function remRegion(z, x, y) {
  if (z < REM_MIN_ZOOM) return null
  if (z <= REM_REGION_ZOOM) return { z, x, y }
  const up = z - REM_REGION_ZOOM
  return { z: REM_REGION_ZOOM, x: x >> up, y: y >> up }
}

/** A tile's box, [west, south, east, north] in degrees, grown by `pad` of
 *  its size on each side. */
function tileBox({ z, x, y }, pad) {
  const w = lngOf(x, z), e = lngOf(x + 1, z), n = latOf(y, z), s = latOf(y + 1, z)
  const dx = (e - w) * pad, dy = (n - s) * pad
  return [w - dx, Math.max(-85, s - dy), e + dx, Math.min(85, n + dy)]
}

/** The region's tile grown by REM_PAD on each side, [west, south, east,
 *  north] in degrees: the box its trend grid covers when the river crosses it. */
export const remSearchBox = (region) => tileBox(region, REM_PAD)

/** The river cell of a region: its ancestor at REM_RIVER_ZOOM. */
export function remRiverCell(region) {
  const up = region.z - REM_RIVER_ZOOM
  return { z: REM_RIVER_ZOOM, x: region.x >> up, y: region.y >> up }
}

/** The box a cell's waterways are asked for: the cell grown by REM_PAD, less
 *  where that passes the OpenStreetMap servers' largest box (streams and
 *  canals near the equator). `fits`: the app's boxFitsQuery. */
export function remCellBox(cell, kinds, fits) {
  for (const pad of [REM_PAD, 0.1, 0]) {
    const box = tileBox(cell, pad)
    if (!fits || fits(box, kinds)) return box
  }
  return tileBox(cell, 0)
}

const mercX = (lng) => (lng * Math.PI / 180) * EARTH_R
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 360)) * EARTH_R
const lngOfMerc = (x) => (x / EARTH_R) * 180 / Math.PI
const latOfMerc = (y) => (2 * Math.atan(Math.exp(y / EARTH_R)) - Math.PI / 2) * 180 / Math.PI

/** The part of the cell's river lines a region's trend is built from, and
 *  the box of its grid: the region grown by REM_PAD, the lines clipped to
 *  it; when the river does not cross that box, the box grown on each side by
 *  the distance to the river's nearest point plus the pad, so the region
 *  reads the level of the same river as its neighbors rather than nothing.
 *  `clip`: the app's clipLineToBbox. */
export function remRegionLines(lines, region, clip) {
  let box = remSearchBox(region)
  let clipped = lines.flatMap((l) => clip(l, box))
  if (clipped.length || !lines.length) return { lines: clipped, box }
  const x0 = mercX(box[0]), x1 = mercX(box[2]), y0 = mercY(box[1]), y1 = mercY(box[3])
  let nearest = Infinity
  for (const line of lines) for (const [lng, lat] of line) {
    const x = mercX(lng), y = mercY(lat)
    const d = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1))
    if (d < nearest) nearest = d
  }
  const grow = nearest + REM_PAD * Math.max(x1 - x0, y1 - y0)
  box = [lngOfMerc(x0 - grow), Math.max(-85, latOfMerc(y0 - grow)), lngOfMerc(x1 + grow), Math.min(85, latOfMerc(y1 + grow))]
  clipped = lines.flatMap((l) => clip(l, box))
  return { lines: clipped, box }
}

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)

/** The app's REM settings as this service reads them, normalized (the cache
 *  key of a region's trend is made of these). */
export function remSettings(s) {
  const river = ["longest", "all", "named", "drawn"].includes(s.remRiver) ? s.remRiver : "main"
  const interp = ["idw", "nearest"].includes(s.remInterp) ? s.remInterp : "edt" // jfa: the GPU's, the same labels as edt
  return {
    river,
    name: river === "named" ? String(s.remRiverName ?? "") : "",
    line: river === "drawn" ? String(s.remLine ?? "") : "",
    kinds: s.remWaterways === "all" ? "all" : "river",
    spacing: Math.max(0, num(s.remSpacing, 0)),
    power: num(s.remPower, 1) > 0 ? num(s.remPower, 1) : 1,
    neighbors: Math.max(0, Math.floor(num(s.remNeighbors, 0))),
    monotone: ["fit", "none"].includes(s.remMonotone) ? s.remMonotone : "min",
    interp,
    blend: interp === "idw" ? 0 : Math.min(2, Math.max(0, num(s.remBlend, 0.5))),
    grid: Math.max(0, Math.floor(num(s.remGrid, 0))),
    smooth: s.remSmooth !== false && s.remSmooth !== "false",
  }
}

/** Elevation display (remShow=elevation): the terrain's own heights through
 *  the same kernel, no river needed. */
export const remAbsolute = (s) => s.remShow === "elevation"

// The trends, by source, settings and region: { promise, rev, bytes }, most
// recent last, TV_REM_CACHE_MB (64) per thread. An entry that failed (a busy
// OpenStreetMap server) is dropped, so the next tile asks again.
const trends = new Map()
const TREND_BYTES = Math.max(4, Number(process.env.TV_REM_CACHE_MB ?? 64)) * 1024 * 1024
let trendBytes = 0
const remStats = { builds: 0, hits: 0, empty: 0, ms: 0 }
/** Trends built, reused, found with no river; time spent building (ms). */
export const remCacheStats = () => ({ ...remStats, entries: trends.size, bytes: trendBytes })

/** The revision of the region's trend in the riverrem:// protocol (built
 *  once, then kept), or 0 when the region has no river. Throws, with an
 *  HTTP status, when OpenStreetMap could not be asked. `A`: the app's bundle
 *  (generated/app-render.mjs). */
export function remTrend(A, dem, s, region) {
  const o = remSettings(s)
  const key = `${dem.tiles}|${dem.encoding}|${dem.tileSize}|${dem.maxzoom}|${JSON.stringify(o)}|${region.z}/${region.x}/${region.y}`
  const have = trends.get(key)
  if (have) { remStats.hits++; trends.delete(key); trends.set(key, have); return have.promise }
  const entry = { promise: null, rev: 0, bytes: 0 }
  entry.promise = buildTrend(A, dem, o, region).then((made) => {
    if (!made) { remStats.empty++; return 0 }
    entry.rev = made.rev
    entry.bytes = made.bytes
    if (trends.get(key) === entry) {
      trendBytes += made.bytes
      while (trendBytes > TREND_BYTES && trends.size > 1) {
        const [k, e] = trends.entries().next().value
        if (e === entry) break
        trends.delete(k)
        trendBytes -= e.bytes
        if (e.rev) A.releaseRiverRemTrend(e.rev)
      }
    }
    return made.rev
  }, (error) => {
    if (trends.get(key) === entry) trends.delete(key)
    throw error
  })
  trends.set(key, entry)
  return entry.promise
}

// The rivers of each cell, picked once: { promise }, most recent last, 64
// at most. A failure (a busy OpenStreetMap server) is not kept.
const cells = new Map()
const CELLS_MAX = 64

/** The river lines picked in a cell, `{ lines }` ([lng, lat] lines clipped
 *  to the cell's box): every waterway (remRiver=all), the main or the
 *  longest river of the cell, or the one named. The same for every region
 *  and every worker. Throws, with an HTTP status, when OpenStreetMap could
 *  not be asked. `pick`: { river, name, kinds } of remSettings. */
export function remCellLines(A, cell, pick) {
  const key = `${pick.kinds}|${pick.river}|${pick.name}|${cell.z}/${cell.x}/${cell.y}`
  const have = cells.get(key)
  if (have) { cells.delete(key); cells.set(key, have); return have }
  const promise = (async () => {
    const box = remCellBox(cell, pick.kinds, A.boxFitsQuery)
    let ways
    try {
      ways = await A.fetchWaterways(box, pick.kinds, { hedgeMs: 8000, timeoutMs: 40000 })
    } catch (e) {
      const busy = e instanceof A.OverpassError && (e.kind === "busy" || e.kind === "timeout")
      throw Object.assign(new Error(busy
        ? "River REM: the OpenStreetMap query servers (QLever, Overpass) are busy or too slow right now; try again in a moment"
        : `River REM: the river search failed (${e?.message ?? e})`), { status: busy ? 503 : 502 })
    }
    // Ways grouped by name (an unnamed way carrying a named river on takes
    // its name, lib/river-rem.ts fillNameGaps), then the app's own choice.
    const rivers = A.mergeWaterways(ways, box)
    if (pick.river === "named") return { lines: rivers.find((r) => r.name === pick.name)?.lines ?? [] }
    return { lines: A.chooseRiverLines(rivers, pick.river).lines }
  })()
  promise.catch(() => { if (cells.get(key) === promise) cells.delete(key) })
  cells.set(key, promise)
  while (cells.size > CELLS_MAX) cells.delete(cells.keys().next().value)
  return promise
}

// In a worker thread, the cells' rivers come from the server's thread
// (direct-worker.mjs sets this): one pick for every worker.
let cellAsk = null
/** `ask(cell, pick)` resolves to remCellLines' answer, from elsewhere. */
export const setRemCellAsk = (ask) => { cellAsk = ask }

async function buildTrend(A, dem, o, region) {
  const started = performance.now()
  let lines, box
  if (o.river === "drawn") {
    lines = A.decodeLines(o.line)
    box = remSearchBox(region)
  } else {
    const pick = { river: o.river, name: o.name, kinds: o.kinds }
    const cell = remRiverCell(region)
    const picked = cellAsk ? await cellAsk(cell, pick) : await remCellLines(A, cell, pick)
    ;({ lines, box } = remRegionLines(picked.lines, region, A.clipLineToBbox))
  }
  if (!lines.length) return null
  const source = { template: dem.tiles, encoding: dem.encoding, tileSize: dem.tileSize, minzoom: dem.minzoom, maxzoom: dem.maxzoom }
  const samples = await A.sampleRiverLines(lines, source, o.spacing, new AbortController().signal)
  const profile = A.riverTrendPoints(samples, { monotone: o.monotone, smooth: o.smooth, drawn: o.river === "drawn" })
  if (!profile) return null
  const extent = { x0: A.lngToMercX(box[0]), y0: A.latToMercY(box[1]), x1: A.lngToMercX(box[2]), y1: A.latToMercY(box[3]) }
  // IDW and the scanned nearest cost cells x samples: 256 cells, as the map.
  const size = o.interp === "edt" ? (o.grid > 0 ? Math.min(REM_GRID_MAX, Math.max(A.REM_GRID_SIZE, o.grid)) : REM_GRID_DEFAULT) : A.REM_GRID_SIZE
  const grid = A.createTrendGrid(extent, size)
  await A.fillRiverTrend(grid, profile.points, { method: o.interp, power: o.power, neighborsSetting: o.neighbors, blend: o.blend, lines: samples.lines })
  remStats.builds++
  remStats.ms += performance.now() - started
  if (process.env.TV_DEBUG) console.log(`[rem] ${region.z}/${region.x}/${region.y}: ${lines.length} lines, ${profile.points.x.length} points, sampled z${samples.zoom} (${samples.tiles} tiles, ${samples.sampleMs} ms), grid ${grid.w}x${grid.h}, ${Math.round(performance.now() - started)} ms`)
  return { rev: A.registerRiverRemTrend(grid), bytes: grid.data.byteLength }
}

/** The riverrem:// tiles of a source as the direct engine's protocols are
 *  read (direct.mjs protocolOf): a template whose run finds the tile's
 *  region, its trend, and hands the tile to the app's kernel. */
export function remProtocol(A, dem, s) {
  const absolute = remAbsolute(s)
  const settings = absolute ? "abs" : JSON.stringify(remSettings(s))
  // The settings are in the address so the protocol tile cache keeps one
  // tile per setting; the revision is the region's, put in by run.
  const url = `${A.buildRiverRemProtocolUrl(dem.tiles, dem.encoding, dem.tileSize, 0, absolute)}&svc=${encodeURIComponent(settings)}`
  const run = async ({ url: tileUrl }, controller) => {
    const bare = tileUrl.replace(/&svc=.*$/, "")
    const m = bare.match(/\/(\d+)\/(-?\d+)\/(-?\d+)\?rev=0/)
    if (!m) throw new Error(`bad River REM tile address ${bare}`)
    if (absolute) return A.riverRemProtocol({ url: bare }, controller)
    const region = remRegion(Number(m[1]), Number(m[2]), Number(m[3]))
    if (!region) return null
    const rev = await remTrend(A, dem, s, region)
    if (!rev) return null
    return A.riverRemProtocol({ url: bare.replace("?rev=0", `?rev=${rev}`) }, controller)
  }
  return { url, run, holes: true }
}

/** Before a picture or values of the REM: the trend of the region the
 *  output's centre falls in, at the source zoom read, so that a busy
 *  OpenStreetMap server is reported (503) rather than drawn as an empty
 *  tile. Returns false when there is nothing to draw (below zoom 8, or no
 *  river in the region). */
export async function remReady(A, dem, s, zd, wx, wy) {
  if (remAbsolute(s)) return true
  const n = 2 ** zd
  const region = remRegion(zd, Math.min(n - 1, Math.max(0, Math.floor(wx * n))), Math.min(n - 1, Math.max(0, Math.floor(wy * n))))
  if (!region) return false
  return (await remTrend(A, dem, s, region)) > 0
}

/** The REM's colour relief paint, as the map's (RiverRemLayers.tsx): the
 *  ramp spread over [remMin, remMax] with the stretch, or over
 *  [remElevMin, remElevMax] for the Elevation display. */
export function remPaint(A, s) {
  const ramps = A.colorRampsFlat
  const ramp = ramps[s.remColorRamp] ?? ramps["rem-mako"]
  const absolute = remAbsolute(s)
  const min = absolute ? num(s.remElevMin, 0) : num(s.remMin, 0)
  const max = absolute ? num(s.remElevMax, 100) : num(s.remMax, 10)
  return {
    "color-relief-color": A.buildRemColorExpression(ramp.colors, min, max, s.remStretch ?? "log", num(s.remGamma, 0.5), s.remInvertColorRamp === true || s.remInvertColorRamp === "true", 32, !absolute),
    "color-relief-opacity": Math.min(1, Math.max(0, num(s.remOpacity, 1))),
  }
}
