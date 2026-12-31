// Tools that answer with outlines: where the terrain passes thresholds
// (find_areas), and what the app's vector overlays hold over a box
// (terrain_features: the mound detector's candidates, the contour lines).
// The values and the vector tiles come from the tile service's engine
// (../tile-server/direct.mjs), which runs the app's own protocols on the
// kernels of packages/dem-core; this file only thresholds, groups pixels
// and writes GeoJSON.
import { plan, valuesOf, valueUnit, vectorTile, appBundle, VALUE_MODES } from "../tile-server/direct.mjs"
import { readLayers } from "../tile-server/mvt.mjs"
import { clipLines } from "../tile-server/symbols.mjs"
import { contourMaxzoom } from "../tile-server/contours.mjs"
import { maskGroups, traceGroup, simplifyRing, simplifyLine, rewind } from "./geo.mjs"

const EARTH = 2 * Math.PI * 6378137
const mercY = (lat) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2
const latOfY = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI
const R6 = (v) => Math.round(v * 1e6) / 1e6
const sig = (v, n = 4) => (Number.isFinite(v) ? Number(v.toPrecision(n)) : null)
const km = (m) => (m >= 1000 ? `${sig(m / 1000, 3)} km` : `${Math.round(m)} m`)
const refuse = (message) => Object.assign(new Error(message), { limit: true })

/** The modes with a value per pixel (as box_statistics). */
export const AREA_MODES = Object.keys(VALUE_MODES).filter((m) => m !== "colorRelief" && m !== "rem")

export const AREA_LIMITS = {
  /** Longest side of the grid the criteria are computed on, in pixels: at
   *  resolution r metres the box is at most 1024 × r metres a side. */
  side: 1024,
  /** Source tiles under the box, for one criterion. */
  tiles: 64,
  criteria: 4,
  polygons: 200,
  /** Seconds before the work is given up. */
  seconds: 60,
}

const paramsOf = (params = {}) => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
async function modePlan(mode, source, params) {
  const how = await plan({ ...(source ? { terrainSource: source } : {}), modes: [mode === "elevation" ? "colorRelief" : mode] }, paramsOf(params))
  if (how.engine !== "direct") throw new Error(`The values of ${mode} cannot be computed here: ${how.why}`)
  return how
}
const checkBox = ([west, south, east, north]) => {
  if (!(east > west && north > south)) throw new Error("The box is west, south, east, north in degrees, with east > west and north > south.")
}
const deadline = (seconds, what) => {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(refuse(`${what} took more than ${seconds} s and was stopped. Ask for a smaller box or a coarser resolutionM.`)), seconds * 1000) })
  return { race: (p) => Promise.race([p, late]), done: () => clearTimeout(timer) }
}

/**
 * The areas of a box where every criterion passes, as polygons.
 * criteria: [{ mode, min?, max?, params? }]: a pixel passes when the mode's
 * value is at least `min` and at most `max`. Pixels without data never pass.
 */
export async function findAreas({ bbox, criteria, source, resolutionM, minAreaM2, maxPolygons = 50, simplifyPx = 1 }, limits = AREA_LIMITS) {
  checkBox(bbox)
  const [west, south, east, north] = bbox
  if (!criteria?.length) throw new Error("Give at least one criterion: { mode, min and/or max }.")
  if (criteria.length > limits.criteria) throw refuse(`${criteria.length} criteria: ${limits.criteria} at most.`)
  for (const c of criteria) {
    if (!AREA_MODES.includes(c.mode)) throw new Error(`No values for mode "${c.mode}": a criterion's mode is one of ${AREA_MODES.join(", ")}.`)
    if (c.min === undefined && c.max === undefined) throw new Error(`The criterion on ${c.mode} needs min, max or both.`)
    if (c.min !== undefined && c.max !== undefined && c.min > c.max) throw new Error(`The criterion on ${c.mode} has min ${c.min} above max ${c.max}.`)
  }
  const hows = []
  for (const c of criteria) hows.push(await modePlan(c.mode, source, c.params))
  const dem = hows[0].dem

  // The grid: square pixels of resolutionM on the ground at the box's
  // middle latitude, never finer than the source.
  const midLat = (south + north) / 2, cos = Math.cos((midLat * Math.PI) / 180)
  const widthM = ((east - west) / 360) * EARTH * cos, heightM = (mercY(south) - mercY(north)) * EARTH * cos
  const nativeM = (EARTH * cos) / (dem.tileSize * 2 ** dem.maxzoom)
  const longest = Math.max(widthM, heightM)
  let resolution = resolutionM ?? Math.max(nativeM, longest / 512)
  const finerThanSource = resolution < nativeM * 0.999
  if (finerThanSource) resolution = nativeM
  const side = longest / resolution
  if (side > limits.side + 0.5) {
    throw refuse(`The box is too large for this resolution: ${km(widthM)} by ${km(heightM)} at ${sig(resolution, 3)} m a pixel is ${Math.ceil(side)} pixels on its longest side, ${limits.side} at most. Ask for resolutionM of ${sig((longest / limits.side) * 1.01, 3)} or more, or a box of at most ${km(limits.side * resolution)} a side.`)
  }
  const width = Math.max(16, Math.round(widthM / resolution))
  const world = width / ((east - west) / 360)
  const rect = { world, x0: ((west + 180) / 360) * world, y0: mercY(north) * world, width, height: Math.max(16, Math.round((mercY(south) - mercY(north)) * world)) }
  const { height } = rect

  // The source tiles the engine reads for this grid (as valuesOf picks its level).
  const zd = Math.max(0, Math.min(dem.maxzoom, Math.round(Math.log2(world / dem.tileSize))))
  const k = (dem.tileSize * 2 ** zd) / world
  const span = (a, n) => Math.floor(((a + n) * k + 2) / dem.tileSize) - Math.floor((a * k - 2) / dem.tileSize) + 1
  const sourceTiles = span(rect.x0, width) * span(rect.y0, height)
  if (sourceTiles > limits.tiles) throw refuse(`This box needs ${sourceTiles} tiles of the source for each criterion, ${limits.tiles} at most. Ask for a coarser resolutionM or a smaller box.`)

  const clock = deadline(limits.seconds, "find_areas")
  let layers
  try {
    layers = []
    for (const [i, c] of criteria.entries()) layers.push(await clock.race(valuesOf(hows[i], c.mode, rect)))
  } finally { clock.done() }

  const mask = new Uint8Array(width * height)
  let valid = 0, passing = 0
  for (let p = 0; p < mask.length; p++) {
    let ok = true, data = true
    for (let i = 0; i < criteria.length; i++) {
      const v = layers[i][p], c = criteria[i]
      if (!Number.isFinite(v)) { data = false; ok = false; break }
      if ((c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max)) ok = false
    }
    if (data) valid++
    if (ok) { mask[p] = 1; passing++ }
  }

  // A pixel's ground area, by row (Web Mercator stretches with latitude).
  const rowArea = new Float64Array(height)
  for (let j = 0; j < height; j++) { const c = Math.cos((latOfY((rect.y0 + j + 0.5) / world) * Math.PI) / 180); rowArea[j] = ((EARTH / world) * c) ** 2 }
  const pixelM = (EARTH / world) * cos
  const minArea = minAreaM2 ?? 4 * pixelM * pixelM
  const keep = Math.max(1, Math.min(limits.polygons, maxPolygons))
  const { groups, total } = maskGroups(mask, width, height, { weight: (y) => rowArea[y], minArea, keep })

  const lngOf = (x) => R6(((rect.x0 + x) / world) * 360 - 180), latOf = (y) => R6(latOfY((rect.y0 + y) / world))
  const features = groups.map((g, rank) => {
    const sums = new Float64Array(criteria.length)
    let sx = 0, sy = 0
    for (const p of g.pixels) {
      for (let i = 0; i < criteria.length; i++) sums[i] += layers[i][p]
      const x = p % width; sx += x + 0.5; sy += (p - x) / width + 0.5
    }
    const n = g.pixels.length
    const traced = traceGroup(g.pixels, width)
    // The outer ring always stays; a hole that simplifies to nothing goes.
    const rings = traced.map((ring, i) => simplifyRing(ring, simplifyPx) ?? (i === 0 ? ring : null)).filter(Boolean)
    const means = Object.fromEntries(criteria.map((c, i) => [`mean_${c.mode}${criteria.findIndex((o) => o.mode === c.mode) === i ? "" : `_${i + 1}`}`, sig(sums[i] / n)]))
    const areaM2 = Math.round(g.area)
    return {
      type: "Feature",
      properties: {
        rank: rank + 1, areaM2, areaHa: sig(g.area / 1e4, 3), pixels: n, ...means,
        centroid: [lngOf(sx / n), latOf(sy / n)].join(","),
        label: `${rank + 1} · ${g.area >= 1e6 ? `${sig(g.area / 1e6, 3)} km²` : g.area >= 1e4 ? `${sig(g.area / 1e4, 3)} ha` : `${areaM2} m²`}`,
      },
      geometry: { type: "Polygon", coordinates: rewind(rings.map((ring) => ring.map(([x, y]) => [lngOf(x), latOf(y)]))) },
    }
  })

  const passM2 = (() => { let a = 0; for (let p = 0; p < mask.length; p++) if (mask[p]) a += rowArea[(p - (p % width)) / width]; return a })()
  return {
    type: "FeatureCollection", features,
    summary: {
      source: dem.external ? "tiles" : dem.id,
      criteria: criteria.map((c, i) => ({ mode: c.mode, unit: valueUnit(c.mode, hows[i].state), ...(c.min !== undefined ? { min: c.min } : {}), ...(c.max !== undefined ? { max: c.max } : {}) })),
      bbox: [west, south, east, north].map(R6), resolutionM: sig(pixelM, 4), widthPx: width, heightPx: height, sourceTiles,
      passingShare: valid ? sig(passing / valid, 3) : null, passingAreaM2: Math.round(passM2), validShare: sig(valid / mask.length, 3),
      areasFound: total, areasReturned: features.length, minAreaM2: Math.round(minArea),
      ...(total > features.length ? { truncated: `${total} areas of at least ${Math.round(minArea)} m² were found, the ${features.length} largest are returned. Raise minAreaM2 or maxPolygons (${limits.polygons} at most).` } : {}),
      ...(finerThanSource ? { note: `resolutionM was below the source's own ${sig(nativeM, 3)} m: computed at the source's resolution.` } : {}),
      ...(valid < mask.length ? { noData: "Some pixels hold no data (the box reaches beyond the dataset, or the source failed for a moment): they never pass." } : {}),
    },
  }
}

export const FEATURE_LIMITS = { tiles: 16, features: 1000, vertices: 40000, seconds: 60 }

/**
 * What a vector overlay of the app holds over a box, as GeoJSON.
 * kind "mounds": the mound detector's candidates, points with their measures.
 * kind "contours": the contour lines, with `ele` in metres.
 */
export async function terrainFeatures({ bbox, kind, source, params = {}, intervalM, zoom, maxFeatures = 300 }, limits = FEATURE_LIMITS) {
  checkBox(bbox)
  const [west, south, east, north] = bbox
  const mounds = kind === "mounds"
  const given = { ...params }
  if (!mounds && intervalM) { given.contourMinor = intervalM; given.contourMajor = intervalM * 5 }
  const how = await plan({ ...(source ? { terrainSource: source } : {}), modes: [mounds ? "moundDetector" : "contours"] }, paramsOf(given))
  if (how.engine !== "direct") throw new Error(`These features cannot be computed here: ${how.why}`)
  const A = await appBundle()
  const deepest = mounds ? A.tellsSourceMaxzoom(how.dem.maxzoom) : contourMaxzoom(how.dem)
  const range = (z) => {
    const n = 2 ** z
    return { x0: Math.floor(((west + 180) / 360) * n), x1: Math.floor(((east + 180) / 360) * n - 1e-9), y0: Math.floor(mercY(north) * n), y1: Math.floor(mercY(south) * n - 1e-9) }
  }
  const count = (r) => (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1)
  let z
  if (zoom !== undefined) {
    z = Math.min(deepest, Math.round(zoom))
    if (count(range(z)) > limits.tiles) {
      let fits = z; while (fits > 0 && count(range(fits)) > limits.tiles) fits--
      throw refuse(`The box is too large for zoom ${z}: ${count(range(z))} tiles, ${limits.tiles} at most. Ask for zoom ${fits} or less, or a box about ${Math.round(Math.sqrt(count(range(z)) / limits.tiles) * 10) / 10} times smaller a side.`)
    }
  } else {
    z = deepest
    while (z > 0 && count(range(z)) > limits.tiles) z--
  }
  const r = range(z)
  const lngOf = (wx) => R6(wx * 360 - 180)
  const clock = deadline(limits.seconds, "terrain_features")
  const features = []
  let vertices = 0, found = 0
  try {
    for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) {
      const bytes = await clock.race(vectorTile(how, [mounds ? "moundDetector" : "contours"], z, x, y))
      for (const layer of readLayers(bytes)) {
        const E = layer.extent, n = 2 ** z
        const toLngLat = ([px, py]) => [lngOf((x + px / E) / n), R6(latOfY((y + py / E) / n))]
        // The box in this tile's units, cut to the tile itself (features in
        // the margin around a tile belong to its neighbour).
        const bx0 = Math.max(0, (((west + 180) / 360) * n - x) * E), bx1 = Math.min(E, (((east + 180) / 360) * n - x) * E)
        const by0 = Math.max(0, (mercY(north) * n - y) * E), by1 = Math.min(E, (mercY(south) * n - y) * E)
        for (const f of layer.features) {
          const props = Object.fromEntries(Object.entries(f.properties).map(([key, v]) => [key, typeof v === "number" ? sig(v, 5) : v]))
          if (f.type === 1) {
            for (const [[px, py]] of f.geometry) {
              if (px < bx0 || px >= bx1 || py < by0 || py >= by1) continue
              found++
              if (features.length < Math.min(limits.features, maxFeatures)) features.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: toLngLat([px, py]) } })
            }
          } else if (f.type === 2) {
            // Half a screen pixel of tolerance (a tile is 512 px wide).
            for (const part of clipLines(f.geometry, bx0, by0, bx1, by1)) {
              const line = simplifyLine(part.map((p) => (Array.isArray(p) ? p : [p.x, p.y])), E / 1024)
              if (line.length < 2) continue
              found++
              if (features.length >= Math.min(limits.features, maxFeatures) || vertices + line.length > limits.vertices) continue
              vertices += line.length
              features.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: line.map(toLngLat) } })
            }
          }
        }
      }
    }
  } finally { clock.done() }
  return {
    type: "FeatureCollection", features,
    summary: {
      kind, source: how.dem.external ? "tiles" : how.dem.id, bbox: [west, south, east, north].map(R6), tileZoom: z, tiles: count(r),
      found, returned: features.length,
      ...(mounds ? { method: how.state.tellsMethod ?? "lrm" } : { intervalM: how.state.contourMinor, majorEveryM: how.state.contourMajor, note: "A line is cut where it crosses a tile edge: one contour may come as several lines." }),
      ...(found > features.length ? { truncated: `${found} found, ${features.length} returned. Ask for a smaller box, a larger maxFeatures (${limits.features} at most)${mounds ? "" : " or a larger intervalM"}.` } : {}),
      ...(zoom === undefined && z < deepest ? { coarser: `Read at zoom ${z}, not the deepest (${deepest}), to stay within ${limits.tiles} tiles: a smaller box gives ${mounds ? "smaller candidates" : "finer lines"}.` } : {}),
    },
  }
}
