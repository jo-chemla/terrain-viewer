// Terrain Viewer MCP server.
//
//   node server.mjs            Streamable HTTP on http://localhost:3300/mcp
//   node server.mjs --stdio    stdio, for a desktop client's config
//
// Tools that show a view (an MCP Apps view in the conversation):
//   open_view          a place and modes
//   compare_sources    two terrain datasets or two imagery dates, side by side
// Tools that look something up:
//   geocode            a place name to coordinates
//   datasets_covering  which terrain datasets and imagery catalogs cover a point
//   catalog_items      dated imagery and old maps for an area
//   imagery_dates      the dates of the app's built-in dated imagery at a place
//   search_stac        items of any STAC catalog over an area
//   elevation          heights of points, or a profile along a line
//   export_geotiff     the elevation, or one mode's values, of an area as a GeoTIFF file
//   values_at_points   the elevation, and one mode's value, at up to 300 points
//   screenshot         a picture of a view, for the model to look at
// Tools that return outlines as GeoJSON and draw them on the view:
//   mark_on_map        points, lines and polygons with labels
//   find_areas         where terrain modes pass thresholds, as polygons
//   terrain_features   the mound detector's candidates, the contour lines
//
// Environment: TV_BASE_URL (default https://terrain-viewer.iconem.com/),
// PORT (default 3300), CHROME_PATH (a Chromium for the tools that need a
// browser; an installed Chrome when unset), TV_SOFTWARE_GL=1 (no GPU),
// TV_RENDER_URL (the tile service: the pictures are asked from it),
// TV_ALLOWED_HOSTS (comma-separated host names accepted in the Host header
// when served on a public address), TV_PUBLIC_URL (the server's public
// address, for download links and the addresses of marks).
// Served to the public: TV_RATE_PER_MIN (requests a minute per client, 60),
// TV_TRUST_PROXY=1 (the client's address is the one the reverse proxy
// reports), TV_CORS_ORIGIN (default: any origin once TV_ALLOWED_HOSTS is
// set, localhost pages only before), TV_TOOL_TIMEOUT_S (120),
// TV_MAX_CONCURRENT (tool calls at once, 8), MARKS_DIR (marks too large for
// an address). No secret is read: the server holds no key and sends none.
import dns from "node:dns/promises"
import net from "node:net"
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { z } from "zod"
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server"
import { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server"
import { buildViewUrl, MODE_NAMES, IMAGERY_SOURCES, DEFAULT_BASE_URL } from "../tile-server/url.mjs"
import { geocode, datasetsCovering, catalogItems, screenshot, library } from "./tools.mjs"
import { normalizeMarks, bboxOf as marksBox, fitBox, countTypes, MARK_LIMITS } from "./geo.mjs"
import { marksUrl, marksText, marksDataUrl, asListItem, PLACEHOLDER_ORIGIN, LINK_CHARS } from "./marks.mjs"
import { findAreas, terrainFeatures, AREA_MODES, AREA_LIMITS, FEATURE_LIMITS } from "./area-tools.mjs"
import { elevation, exportGeotiff, valuesAtPoints, imageryDates, searchStac, boxStatistics, STAT_MODES, demOrigins, EXPORT_DIR_NAME } from "./data-tools.mjs"

const BASE_URL = process.env.TV_BASE_URL || DEFAULT_BASE_URL
const BASE_ORIGIN = new URL(BASE_URL).origin
const STDIO = process.argv.includes("--stdio")
const PORT = Number(process.env.PORT || 3300)
const PUBLIC_URL = (process.env.TV_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, "")
const VIEW_URI = "ui://terrain-viewer/view.html"
const VERSION = "0.4.0"
// Served under public names: the guards for strangers apply.
const PUBLIC = !STDIO && !!(process.env.TV_ALLOWED_HOSTS || "").trim()
// Where marks are addressed: this server when it has an address, a
// placeholder only this server and the view read otherwise (marks.mjs).
const MARKS_ORIGIN = STDIO ? PLACEHOLDER_ORIGIN : PUBLIC_URL

const INSTRUCTIONS = `Terrain Viewer shows the relief of any place on Earth in the browser: hillshade, slope, local relief model, sky-view factor, contours, 3D, and dated satellite imagery.

How to answer a request to see a place:
1. geocode the place (skip it when you already know the coordinates).
2. Optionally datasets_covering, when detail matters (a site, archaeology, a building-scale question) or the user asks which data exists: it lists finer national datasets than the default.
3. open_view with the modes that answer the question (compare_sources for two datasets or two dates side by side). It shows the view in the conversation and returns the link.
4. screenshot only when you need to look at the result yourself to describe or check it.

Places rather than pictures: find_areas returns the polygons of a box where terrain modes pass thresholds (slope under 5 degrees and local relief over 1 m; elevation between 200 and 400 m), each with its area and mean values, and shows them. terrain_features returns the mound detector's candidates or the contour lines of a box as GeoJSON. mark_on_map draws your own points, lines and polygons with labels (sites you found, a route, an answer from another tool). All three show the view with the marks and return the GeoJSON and a link.

Numbers rather than pictures: elevation gives the height of points or a profile along a line, on one or several datasets (a surface model against a ground model gives heights of buildings and trees). export_geotiff writes the elevation of an area to a file, or one mode's values (slope in degrees, local relief in metres, sky view factor...) with its mode argument. values_at_points reads the elevation and one mode's value at a list of points.

Change through time: imagery_dates lists the dates of the built-in dated imagery (Esri Wayback, Google Earth, EOX Sentinel-2, Bing's current mosaic) of the national historical series (agencies' old orthophotos, Google Earth Timelapse) and of the dated STAC catalogs (OpenAerialMap, Maxar, Sentinel-2 scenes) at a place; catalog_items and search_stac list dated images from open catalogs. Then open_view or compare_sources with imagerySource and imageryDate, or with an item's imageryUrl.

Modes by subject (every name the modes argument takes is in this list):
- general relief: hillshade (default); a shaded 3D look: phong, matcap
- subtle features (archaeology, earthworks, old field systems, landslides): lrm, svf, openness, localDominance, with viewMode 2d
- mounds, barrows, pits, craters: moundDetector with lrm
- steepness, avalanche or landslide terrain: slope; orientation of slopes: aspect; ridges and valleys: curvature, tpi, shapeIndex (dome, ridge, saddle, valley, bowl)
- ruggedness: tri, roughness; round against linear features: blobness, eigenRatio, orientation
- elevation as colours: colorRelief; contour lines: contours; the line at one elevation: isoline; flooding below an elevation: planeSlicer; a latitude and longitude grid: graticules
- sun and shade at a date and hour: shadows (the terrain's), buildingShadows
- heights above the ground (a surface model minus a ground model), or the change between two surveys: ndsm, with params.ndsmSubtrahend set to the id of the source to subtract; or a difference dataset from datasets_covering with colorRelief
- height above a river (floodplains, old channels): rem
- satellite imagery underneath: basemap
- a landscape, a mountain, a valley: viewMode 3d (zoom 13 at most)
- continental scale: viewMode globe

Settings of a mode go in params, with the app's URL names, for example svfRadius and svfPrecision (fast, precise), opennessRadius and opennessMode (positive, negative), lrmRadius, localDominanceMinRadius and localDominanceMaxRadius, curvatureMode (combined, profile, plan, casorati, det-hessian, shape-index), hillshadeMethod, illuminationDir and illuminationAlt (the light), shadowRadiusPx, tellsMethod (lrm, dog), and each mode's ColorRamp, Min, Max and Opacity (slopeColorRamp, lrmMin, svfMax, slopeOpacity). The full list: https://terrain-viewer.iconem.com/docs/dev/url-api

In the conversation the view is the app itself, interactive, with every mode asked for, where the host lets it run, and a picture of the exact view otherwise; the link always opens the full app.

The default terrain, mapterhorn, is global: about 0.25 to 2 m where a national LiDAR survey is open, 30 m elsewhere. At 30 m a building or a small earthwork is a few pixels: say so rather than promise detail. Never invent a dataset id: use the ids datasets_covering returns.`

// The view's own script is inlined into the page: the MCP Apps client
// library (an ES module: its export list is dropped and the App class bound
// to a plain name). The app itself is loaded by the page from the app's
// address, which the resource declares.
// Hosts the app itself reads when it runs inside the view. The list is every host of the app's built-in lists (the terrain and
// raster libraries, the dated imagery and its catalogs: `origins` in
// tile-server/generated/library.json, made by its build.mjs) plus the ones below, which the
// scan cannot see (built at run time, or a wildcard). Still not covered: the
// files a VRT or a STAC item points to, and an address pasted by the user;
// those stay blank there and still open in the browser.
const APP_EXTRA_ORIGINS = ["https://data.geopf.fr", "https://s3-us-west-2.amazonaws.com", "https://*.maptiles.arcgis.com", "https://*.ssl.ak.tiles.virtualearth.net", "https://khmdb.google.com", "https://nominatim.openstreetmap.org", "https://unpkg.com"]

function buildViewHtml() {
  const require = createRequire(import.meta.url)
  const safe = (js) => js.replace(/<\/script/gi, "<\\/script")
  let bundle = readFileSync(require.resolve("@modelcontextprotocol/ext-apps/app-with-deps"), "utf8")
  const local = bundle.match(/([A-Za-z0-9_$]+) as App\b/)?.[1]
  if (!local) throw new Error("ext-apps bundle: the App export was not found")
  const exportAt = bundle.lastIndexOf("export{")
  if (exportAt < 0) throw new Error("ext-apps bundle: the export list was not found")
  bundle = bundle.slice(0, exportAt) + `;const App = ${local};`
  const html = readFileSync(fileURLToPath(new URL("./view.html", import.meta.url)), "utf8")
  return html.replace("/*__APP_BUNDLE__*/", () => safe(bundle))
}
const VIEW_HTML = buildViewHtml()

const placeShape = {
  lat: z.number().min(-90).max(90).describe("Latitude of the view centre, decimal degrees"),
  lng: z.number().min(-180).max(180).describe("Longitude of the view centre, decimal degrees"),
  zoom: z.number().min(0).max(22).optional().describe("5 a country, 9 a region, 12 a mountain or valley, 15 a site. Default 12"),
  viewMode: z.enum(["2d", "3d", "globe"]).optional().describe("2d (top-down, for sites and analysis; default), 3d (landscapes; zoom is capped at 13), globe (continental scale)"),
  pitch: z.number().min(0).max(85).optional().describe("Camera tilt in degrees; 55 by default in 3d"),
  bearing: z.number().min(-180).max(360).optional().describe("Camera heading in degrees clockwise from north"),
  modes: z.array(z.enum(MODE_NAMES)).optional().describe("Visualization modes to switch on; hillshade alone when omitted. Relief visualization, for subtle relief (archaeology, landslides): lrm, svf, openness, localDominance, ndsm (needs params.ndsmSubtrahend), rem (height above a river). Terrain analysis: slope, aspect, curvature, tpi, tri, roughness, shapeIndex, blobness, eigenRatio, orientation. Lighting: phong, matcap, shadows, buildingShadows. Elevation: colorRelief (colours by elevation), contours, isoline, planeSlicer, graticules. basemap puts satellite imagery underneath; moundDetector marks mound candidates (beta). A mode's settings (radius, ramp, range) go in params"),
  place: z.string().optional().describe("Name of the place, shown as the view's label"),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("Any other Terrain Viewer URL parameter, as is: a mode's settings (svfRadius, opennessMode, lrmRadius, curvatureMode, slopeColorRamp, lrmMin, ndsmSubtrahend), the light (illuminationDir, illuminationAlt), exaggeration, drawingUrl, appMode"),
}
const terrainDesc = "'mapterhorn' (default, global, LiDAR where open), 'aws', an id returned by datasets_covering (never invent one), or the URL of Terrarium tiles ({z}/{x}/{y}) or of a Cloud-Optimized GeoTIFF"
const imagerySourceDesc = `Dated imagery built into the app: ${IMAGERY_SOURCES.join(", ")}. Dates come from imagery_dates`
const viewShape = {
  ...placeShape,
  terrainSource: z.string().optional().describe(`Terrain source: ${terrainDesc}`),
  terrainSourceB: z.string().optional().describe("A second terrain source to compare with the first"),
  split: z.enum(["off", "side-by-side", "overlay"]).optional().describe("How two sources are compared; side-by-side when terrainSourceB is given"),
  imageryUrl: z.string().optional().describe("Imagery to show under the terrain: an imageryUrl returned by catalog_items, search_stac or imagery_dates (a national layer), XYZ tiles ({z}/{x}/{y}) or a Cloud-Optimized GeoTIFF"),
  imagerySource: z.enum(IMAGERY_SOURCES).optional().describe(imagerySourceDesc),
  imageryDate: z.string().optional().describe("Date of the imagery, YYYY-MM-DD; the newest when omitted"),
}
const sideShape = z.object({
  terrainSource: z.string().optional().describe(terrainDesc),
  imagerySource: z.enum(IMAGERY_SOURCES).optional().describe(imagerySourceDesc),
  imageryDate: z.string().optional().describe("YYYY-MM-DD"),
})
const pointShape = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })
const bboxOf = (lat, lng, radiusKm) => {
  const dLat = radiusKm / 111.32, dLng = radiusKm / (111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)))
  return [lng - dLng, lat - dLat, lng + dLng, lat + dLat]
}

const text = (t) => ({ content: [{ type: "text", text: t }] })
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e?.message ?? e) }] })
const json = (o) => ({ content: [{ type: "text", text: JSON.stringify(o) }], structuredContent: o })
const READ_ONLY = { readOnlyHint: true }

// The app's own entry script and stylesheets, read from the deployed page
// (their names change with each deploy): what the view loads to run the app
// itself in the conversation, without a frame. Kept five minutes.
let appAssetsCache = null
async function appAssets() {
  if (appAssetsCache && Date.now() - appAssetsCache.at < 5 * 60 * 1000) return appAssetsCache.value
  let value = null
  try {
    const html = await (await fetch(BASE_URL, { signal: AbortSignal.timeout(8000) })).text()
    const abs = (p) => new URL(p, BASE_URL).href
    const js = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/)?.[1]
    // Every stylesheet of the page, in its order: the app's own, and the
    // ones it takes from elsewhere (MapLibre, the geocoder, the fonts).
    // Without those the map controls and the search box lose their layout.
    const css = [...html.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]).filter((t) => /rel="stylesheet"/.test(t)).map((t) => t.match(/href="([^"]+)"/)?.[1]).filter(Boolean).map(abs)
    // Hosts those stylesheets come from, and where Google's stylesheet takes the font files.
    const origins = [...new Set(css.map((u) => new URL(u).origin).filter((o) => o !== BASE_ORIGIN))]
    if (origins.includes("https://fonts.googleapis.com")) origins.push("https://fonts.gstatic.com")
    if (js) value = { js: abs(js), css, base: new URL("./", BASE_URL).href, origins }
  } catch { /* the app display is then not offered */ }
  appAssetsCache = { at: Date.now(), value }
  return value
}

/** A view with marks drawn on it: the result of the tools that return
 *  GeoJSON. The marks reach the app by address (its drawingUrl); the view
 *  in the conversation gets them from this result. */
async function marksResult(collection, { title = "Marks", view = {}, lead, extra = {} }) {
  const box = marksBox(collection)
  const camera = view.lat !== undefined && view.lng !== undefined ? {} : fitBox(box)
  const base = { ...camera, ...view, place: title }
  const { url: address, stored } = marksUrl(collection, title, MARKS_ORIGIN)
  const withMarks = (a) => ({ ...base, params: { ...view.params, drawingUrl: asListItem(a) } })
  const shown = withMarks(address)
  const embedUrl = buildViewUrl(shown, { baseUrl: BASE_URL, embed: true })
  let url = buildViewUrl(shown, { baseUrl: BASE_URL }), frameUrl, linkNote
  if (STDIO) {
    // No address a browser can reach: the link carries the GeoJSON itself.
    const bare = buildViewUrl(base, { baseUrl: BASE_URL })
    const data = marksDataUrl(collection, title, LINK_CHARS - bare.length - 40)
    if (data) { url = buildViewUrl(withMarks(data), { baseUrl: BASE_URL }); frameUrl = buildViewUrl(withMarks(data), { baseUrl: BASE_URL, embed: true }) }
    else { url = bare; linkNote = "The marks are too large to travel in a link from a local server (about 20 KB of GeoJSON): the link opens the place without them. The view here shows them and geojson holds them; a server on a public address links marks of any size." }
  } else if (stored) linkNote = "Marks of this size are kept thirty days by the server: the link shows them until then."
  const counts = countTypes(collection)
  const label = `${title} · ${Object.entries(counts).filter(([, n]) => n).map(([k, n]) => `${n} ${n === 1 ? k.slice(0, -1) : k}`).join(", ")}`
  const text = [lead ?? `Marked ${label} on the map.`, `Link: ${url}`, linkNote].filter(Boolean).join("\n")
  return {
    content: [{ type: "text", text }],
    structuredContent: { url, embedUrl, ...(frameUrl ? { frameUrl } : {}), label, origin: BASE_ORIGIN, view: shown, app: await appAssets(), marksUrl: address, bbox: box, counts, ...(linkNote ? { linkNote } : {}), ...extra, geojson: collection },
  }
}

// ── Guards for a server strangers reach ────────────────────────────────────

/** Addresses a public server must not fetch for a caller: this machine and private networks. */
const privateAddress = (ip) => {
  if (net.isIPv4(ip)) { const [a, b] = ip.split(".").map(Number); return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || a >= 224 }
  const v = ip.toLowerCase()
  return v === "::1" || v === "::" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || (v.startsWith("::ffff:") && privateAddress(v.slice(7)))
}
async function refusePrivateAddresses(args) {
  const hosts = new Set()
  const walk = (v, key) => {
    if (typeof v === "string") { if (key !== "label") for (const m of v.matchAll(/https?:\/\/([^\s"'{}\/?#]+)/gi)) hosts.add(m[1].replace(/^[^@]*@/, "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "")) }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key))
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "geojson") walk(x, k)
  }
  walk(args)
  for (const host of hosts) {
    if (/(^|\.)(localhost|internal|local|lan|home|corp)$/i.test(host)) throw new Error(`The address "${host}" is not public: this server only reads public addresses.`)
    const found = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => [])
    if (found.some((a) => privateAddress(a.address))) throw new Error(`The address "${host}" is not public: this server only reads public addresses.`)
  }
}

const TOOL_TIMEOUT_MS = Math.max(5, Number(process.env.TV_TOOL_TIMEOUT_S || 120)) * 1000
const MAX_CONCURRENT = Math.max(1, Number(process.env.TV_MAX_CONCURRENT || 8))
let running = 0
/** A tool handler with the guards: a ceiling on calls at once and on time,
 *  no private address read for a stranger, and one log line a call: the
 *  tool, how long, whether it failed. Never the arguments or the caller
 *  (a place asked about may be someone's home). */
const guarded = (name, fn) => async (args, extra) => {
  if (running >= MAX_CONCURRENT) return fail("The server is busy with other requests: try again in a few seconds.")
  running++
  const t0 = Date.now()
  let timer, outcome = "ok"
  try {
    if (PUBLIC) await refusePrivateAddresses(args)
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name} took more than ${TOOL_TIMEOUT_MS / 1000} s and was given up. Ask for less: a smaller box, a coarser resolution, fewer points.`)), TOOL_TIMEOUT_MS) })
    const result = await Promise.race([fn(args, extra), late])
    if (result?.isError) outcome = "error"
    return result
  } catch (e) { outcome = "error"; return fail(e) } finally {
    clearTimeout(timer); running--
    if (!STDIO) console.error(`${new Date().toISOString()} tool=${name} ms=${Date.now() - t0} ${outcome}`)
  }
}

async function viewResult(view, what) {
  const url = buildViewUrl(view, { baseUrl: BASE_URL })
  const embedUrl = buildViewUrl(view, { baseUrl: BASE_URL, embed: true })
  const label = `${view.place ?? `${view.lat.toFixed(4)}, ${view.lng.toFixed(4)}`} · ${what}`
  // The page shows the picture when the app cannot run there, or when asked:
  // start rendering now, at the size it asks for, so it is ready or nearly so.
  screenshot(view, { baseUrl: BASE_URL, width: 1100, height: 780 }).catch(() => { })
  return { content: [{ type: "text", text: `Terrain Viewer link (${label}): ${url}` }], structuredContent: { url, embedUrl, label, origin: BASE_ORIGIN, view, app: await appAssets() } }
}

const modeParams = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("The mode's own settings, by the app's URL parameter names: ndsmSubtrahend (a terrain source id), ndsmInvert, lrmRadius, lrmMethod ('gaussian' for radii in metres) with lrmScalesM ('8,18,35') and lrmScaleWeights, svfRadius, opennessMode, opennessRadius, curvatureMode")

const boxShape = { west: z.number().min(-180).max(180), south: z.number().min(-85).max(85), east: z.number().min(-180).max(180), north: z.number().min(-85).max(85) }
const colorShape = z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Colour of the marks, #rrggbb. Blue by default")
const marksViewShape = {
  modes: z.array(z.enum(MODE_NAMES)).optional().describe("Modes of the view under the marks; hillshade alone when omitted"),
  terrainSource: z.string().optional().describe(`Terrain source of the view: ${terrainDesc}`),
}

function makeServer() {
  const server = new McpServer({ name: "terrain-viewer", version: VERSION }, { instructions: INSTRUCTIONS })
  // Every tool, registerAppTool's included, goes through the guards.
  const register = server.registerTool.bind(server)
  server.registerTool = (name, config, handler) => register(name, config, guarded(name, handler))

  registerAppTool(server, "open_view", {
    title: "Open a terrain view",
    description: "Show the terrain of a place in Terrain Viewer (hillshade, slope, local relief model, sky-view factor, contours, 3D, dated imagery) and return the link that opens it. Use it whenever someone wants to see or explore the relief, elevation or imagery of a place. Needs coordinates: call geocode first for a place name.",
    inputSchema: z.object(viewShape),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: VIEW_URI } },
  }, async (args) => {
    try { return await viewResult(args, args.modes?.length ? args.modes.join(", ") : args.imagerySource ? `${args.imagerySource} ${args.imageryDate ?? ""}`.trim() : "hillshade") } catch (e) { return fail(e) }
  })

  registerAppTool(server, "compare_sources", {
    title: "Compare two datasets or two dates",
    description: "Open one place twice, side by side or as an overlay with a draggable divider: two terrain datasets (a surface model against a ground model, an old survey against a new one, a national LiDAR against the global default), or the imagery of two dates (before and after an event). Each side takes a terrain source, or dated imagery, or both.",
    inputSchema: z.object({ ...placeShape, a: sideShape.describe("The first view"), b: sideShape.describe("The second view"), split: z.enum(["side-by-side", "overlay"]).optional().describe("side-by-side by default") }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: VIEW_URI } },
  }, async ({ a, b, split, ...place }) => {
    try {
      if (!b.terrainSource && !b.imagerySource) return fail("Side b needs a terrainSource or an imagerySource.")
      const view = {
        ...place, split: split ?? "side-by-side",
        terrainSource: a.terrainSource, terrainSourceB: b.terrainSource ?? a.terrainSource ?? "mapterhorn",
        imagerySource: a.imagerySource, imageryDate: a.imageryDate, imagerySourceB: b.imagerySource, imageryDateB: b.imageryDate,
      }
      const side = (s) => [s.terrainSource, s.imagerySource && `${s.imagerySource} ${s.imageryDate ?? "newest"}`].filter(Boolean).join(" + ") || "mapterhorn"
      return await viewResult(view, `${side(a)} | ${side(b)}`)
    } catch (e) { return fail(e) }
  })

  registerAppTool(server, "mark_on_map", {
    title: "Mark points, lines and polygons on the map",
    description: `Draw GeoJSON or labelled points on the terrain view: sites, a route, zones, another tool's answer. Returns the link that opens the same marks in the app, and the GeoJSON as valid RFC 7946 (rings closed and wound right, six decimals). At most ${MARK_LIMITS.features} features, ${MARK_LIMITS.vertices} positions, ${MARK_LIMITS.bytes / 1024} KB. One colour a call.`,
    inputSchema: z.object({
      geojson: z.record(z.string(), z.unknown()).optional().describe("A FeatureCollection, a Feature or a geometry. Positions are [longitude, latitude] in degrees. A feature's `label` property (else `name` or `title`) is written beside it"),
      points: z.array(z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), label: z.string().max(80).optional() })).max(500).optional().describe("Labelled points, instead of or besides geojson"),
      title: z.string().max(60).optional().describe("Name of the layer, e.g. 'Candidate sites'"),
      color: colorShape,
      labelProperty: z.string().max(60).optional().describe("The property to write beside each feature, when it is not label, name or title"),
      lat: z.number().min(-90).max(90).optional().describe("Centre of the view. The marks are framed when lat and lng are omitted"),
      lng: z.number().min(-180).max(180).optional(),
      zoom: z.number().min(0).max(22).optional(),
      ...marksViewShape,
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: VIEW_URI } },
  }, async ({ geojson, points, title, color, labelProperty, ...view }) => {
    if ((view.lat === undefined) !== (view.lng === undefined)) return fail("Give lat and lng together, or neither (the marks are then framed).")
    const { collection } = normalizeMarks({ geojson, points, color, labelProperty })
    return marksResult(collection, { title: title ?? "Marks", view })
  })

  registerAppTool(server, "find_areas", {
    title: "Find the areas where terrain modes pass thresholds",
    description: `Polygons of a box where every criterion holds, e.g. slope at most 5 degrees and local relief at least 1 m: flat ground, steep faces, terraces, an elevation band. Each polygon has its area and the mean of each mode; they are drawn on the view and returned as GeoJSON, largest first. Limits: the grid is at most ${AREA_LIMITS.side} pixels a side, so a box is at most ${AREA_LIMITS.side} x resolutionM metres a side (10 km at 10 m, 100 km at 100 m); ${AREA_LIMITS.criteria} criteria; ${AREA_LIMITS.polygons} polygons. A box too large is refused with the resolution that fits.`,
    inputSchema: z.object({
      ...boxShape,
      criteria: z.array(z.object({
        mode: z.enum(AREA_MODES).describe("The measure: elevation (m), slope (degrees), aspect, tri, tpi, roughness, curvature, lrm (m), ndsm (m), svf (0 to 1), openness, localDominance..."),
        min: z.number().optional().describe("Lowest value that passes"),
        max: z.number().optional().describe("Highest value that passes"),
        params: modeParams,
      })).min(1).max(AREA_LIMITS.criteria).describe("All must hold. Each needs min, max or both"),
      source: z.string().optional().describe("Terrain source; 'mapterhorn' by default"),
      resolutionM: z.number().positive().optional().describe("Metres a pixel of the grid. Default: 512 pixels across the box, never finer than the source"),
      minAreaM2: z.number().min(0).optional().describe("Smallest area kept, square metres. Default: four pixels"),
      maxPolygons: z.number().int().min(1).max(AREA_LIMITS.polygons).optional().describe("The largest areas returned; 50 by default"),
      simplify: z.number().min(0).max(5).optional().describe("Outline tolerance in pixels; 1 by default, 0 keeps every pixel corner"),
      title: z.string().max(60).optional().describe("Name of the layer; 'Areas found' by default"),
      color: colorShape,
      ...marksViewShape,
    }),
    annotations: { readOnlyHint: true, openWorldHint: true },
    _meta: { ui: { resourceUri: VIEW_URI } },
  }, async ({ west, south, east, north, criteria, source, resolutionM, minAreaM2, maxPolygons, simplify, title, color, ...view }) => {
    const { features, summary } = await findAreas({ bbox: [west, south, east, north], criteria, source, resolutionM, minAreaM2, maxPolygons, simplifyPx: simplify })
    const unit = (u) => (u === "1" ? "" : u === "degree" ? " °" : ` ${u}`)
    const rule = summary.criteria.map((c) => `${c.mode} ${c.min !== undefined && c.max !== undefined ? `${c.min} to ${c.max}` : c.min !== undefined ? `at least ${c.min}` : `at most ${c.max}`}${unit(c.unit)}`).join(" and ")
    const head = `${summary.areasReturned} area${summary.areasReturned === 1 ? "" : "s"}${summary.areasFound > summary.areasReturned ? ` (the largest of ${summary.areasFound})` : ""} where ${rule}: ${Math.round((summary.passingShare ?? 0) * 1000) / 10} % of the box, on a ${summary.resolutionM} m grid of ${summary.source}.`
    if (!features.length) return { content: [{ type: "text", text: `No area of at least ${summary.minAreaM2} m² where ${rule} (${Math.round((summary.passingShare ?? 0) * 1000) / 10} % of the pixels pass). Loosen a threshold, lower minAreaM2 or ask for a finer resolutionM.` }], structuredContent: { summary, geojson: { type: "FeatureCollection", features: [] } } }
    const rows = features.slice(0, 10).map((f) => `${f.properties.label}, ${Object.entries(f.properties).filter(([k]) => k.startsWith("mean_")).map(([k, v]) => `${k.slice(5)} ${v}`).join(", ")}, centre ${f.properties.centroid.split(",").reverse().join(", ")}`)
    const collection = { type: "FeatureCollection", features: color ? features.map((f) => ({ ...f, properties: { ...f.properties, color } })) : features }
    return marksResult(collection, { title: title ?? "Areas found", view: { ...(source ? { terrainSource: source } : {}), ...view }, lead: [head, ...rows, features.length > 10 ? `… ${features.length - 10} more in geojson.` : "", summary.truncated ?? ""].filter(Boolean).join("\n"), extra: { summary } })
  })

  registerAppTool(server, "terrain_features", {
    title: "Mound candidates or contour lines as GeoJSON",
    description: `What the app's vector overlays hold over a box, as GeoJSON, drawn on the view. kind 'mounds': the mound detector's candidates (barrows, tells, mounds; pits with params.tellsPolarity), points with a (local relief, m), scaleM (diameter, m), blobness, plan and detHessian (roundness), pit. kind 'contours': the contour lines with ele (m). Limits: ${FEATURE_LIMITS.tiles} tiles (a larger box is read at a coarser zoom, said in the result), ${FEATURE_LIMITS.features} features, ${FEATURE_LIMITS.vertices} positions. Mounds need a fine dataset (LiDAR, 1 m or so): see datasets_covering.`,
    inputSchema: z.object({
      ...boxShape,
      kind: z.enum(["mounds", "contours"]),
      source: z.string().optional().describe("Terrain source; 'mapterhorn' by default"),
      intervalM: z.number().positive().optional().describe("contours: metres between lines. Default: the app's, by zoom"),
      zoom: z.number().int().min(0).max(20).optional().describe("Tile zoom to read at. Default: the deepest that fits the tile limit"),
      maxFeatures: z.number().int().min(1).max(FEATURE_LIMITS.features).optional().describe("300 by default"),
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("The overlay's settings by the app's URL names: tellsMethod (lrm, dog), tellSize, tellMinRelief, tellsPolarity, tellDogMinDiameter, tellDogMaxDiameter, contourMinor, contourMajor"),
      title: z.string().max(60).optional(),
      color: colorShape,
      ...marksViewShape,
    }),
    annotations: { readOnlyHint: true, openWorldHint: true },
    _meta: { ui: { resourceUri: VIEW_URI } },
  }, async ({ west, south, east, north, kind, source, intervalM, zoom, maxFeatures, params, title, color, ...view }) => {
    const { features, summary } = await terrainFeatures({ bbox: [west, south, east, north], kind, source, params, intervalM, zoom, maxFeatures })
    const what = kind === "mounds" ? "mound candidate" : "contour line"
    const head = `${summary.returned} ${what}${summary.returned === 1 ? "" : "s"}${summary.found > summary.returned ? ` of ${summary.found}` : ""} from ${summary.source}, read at zoom ${summary.tileZoom} (${summary.tiles} tiles).`
    if (!features.length) return { content: [{ type: "text", text: `No ${what} in this box (${summary.source}, zoom ${summary.tileZoom}).${kind === "mounds" ? " The detector needs a fine dataset: ask datasets_covering for a LiDAR one, or loosen params.tellMinRelief." : ""}` }], structuredContent: { summary, geojson: { type: "FeatureCollection", features: [] } } }
    const rows = kind === "mounds" ? features.slice(0, 10).map((f, i) => `${i + 1}. ${f.geometry.coordinates[1]}, ${f.geometry.coordinates[0]}: relief ${f.properties.a} m, diameter ${f.properties.scaleM ?? "?"} m${f.properties.pit ? ", pit" : ""}`) : [`Elevations ${Math.min(...features.map((f) => f.properties.ele))} to ${Math.max(...features.map((f) => f.properties.ele))} m, every ${summary.intervalM} m.`]
    const collection = { type: "FeatureCollection", features: color ? features.map((f) => ({ ...f, properties: { ...f.properties, color } })) : features }
    return marksResult(collection, { title: title ?? (kind === "mounds" ? "Mound candidates" : "Contours"), view: { ...(source ? { terrainSource: source } : {}), ...view }, lead: [head, ...rows, summary.truncated ?? "", summary.coarser ?? "", summary.note ?? ""].filter(Boolean).join("\n"), extra: { summary } })
  })

  registerAppResource(server, "Terrain Viewer", VIEW_URI, { description: "Terrain Viewer, in the conversation" }, async () => {
    // What the page may reach: the tile hosts, and the app
    // itself: framed where the host frames websites, or its code loaded into
    // the page (scripts, styles and data from the app's address).
    const tileOrigins = [...demOrigins(), "https://server.arcgisonline.com"]
    const declared = [...new Set([BASE_ORIGIN, ...(STDIO ? [] : [new URL(PUBLIC_URL).origin]), ...tileOrigins, ...APP_EXTRA_ORIGINS, ...((await appAssets())?.origins ?? []), ...(library().origins ?? [])])]
    return {
      contents: [{
        uri: VIEW_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: VIEW_HTML,
        _meta: { ui: { csp: { connectDomains: declared, resourceDomains: declared, frameDomains: [BASE_ORIGIN] }, prefersBorder: false } },
      }],
    }
  })

  server.registerTool("geocode", {
    title: "Find a place",
    description: "Coordinates of a place name (a mountain, a town, a site, an address), from OpenStreetMap. Returns up to three candidates, each with lat, lng and a zoom that frames it.",
    inputSchema: z.object({ query: z.string().min(2).describe("The place, e.g. 'Matterhorn', 'Aguada Fénix, Tabasco', 'Antakya old town'") }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async ({ query }) => {
    try {
      const places = await geocode(query)
      return places.length ? json({ places }) : text(`Nothing found for "${query}". Try a larger place nearby, or give coordinates.`)
    } catch (e) { return fail(e) }
  })

  server.registerTool("datasets_covering", {
    title: "Datasets covering a place",
    description: "Which terrain datasets of the Terrain Viewer library cover a point (national LiDAR, regional surveys, differences between two surveys), finest first, and which catalogs of dated imagery and old maps have something there. Use it before open_view when detail matters, or to answer 'what data exists for this place'.",
    inputSchema: pointShape,
    annotations: READ_ONLY,
  }, async ({ lat, lng }) => { try { return json(await datasetsCovering(lat, lng)) } catch (e) { return fail(e) } })

  server.registerTool("catalog_items", {
    title: "Dated imagery for an area",
    description: "Dated satellite and aerial images, and old maps, that cover an area, from the catalogs Terrain Viewer's timeline reads (OpenAerialMap, Maxar and Vantor open data, national archives, old-map collections). Each item has a date, a ground resolution and an imageryUrl that open_view shows. Catalog ids come from datasets_covering; cat-oam and cat-maxar are global.",
    inputSchema: z.object({
      ...pointShape.shape,
      radiusKm: z.number().min(0.1).max(200).optional().describe("Half-width of the search box, 5 km by default"),
      catalogs: z.array(z.string()).min(1).max(8).describe("Catalog ids, e.g. ['cat-oam', 'cat-maxar']"),
      from: z.string().optional().describe("Earliest date, YYYY-MM-DD"),
      to: z.string().optional().describe("Latest date, YYYY-MM-DD"),
      limit: z.number().int().min(1).max(50).optional().describe("Items per catalog, newest first; 20 by default"),
    }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async ({ lat, lng, radiusKm = 5, catalogs, from, to, limit }) => {
    try { const bbox = bboxOf(lat, lng, radiusKm); return json({ bbox, catalogs: await catalogItems({ bbox, catalogs, from, to, limit }) }) } catch (e) { return fail(e) }
  })

  server.registerTool("imagery_dates", {
    title: "Dates of the built-in imagery",
    description: "The dates on which the app's built-in dated imagery was captured at a place, newest first: Esri World Imagery Wayback, Google Earth historical imagery, EOX Sentinel-2, Bing, and the national and regional series covering the place (mapping agencies' historical orthophotos, such as Spain's PNOA or the Netherlands' PDOK, and Google Earth Timelapse), and the dated STAC catalogs (OpenAerialMap, Maxar, Vantor and NOAA open data, Sentinel-2 scenes from Planetary Computer: one date per day of acquisition, with the items' footprint, ground resolution and an imageryUrl). Use it to pick a 'before' and an 'after', then show them with open_view or compare_sources (imagerySource, imageryDate). Takes 5 to 40 seconds.",
    inputSchema: z.object({ ...pointShape.shape, from: z.string().optional().describe("Earliest date, YYYY-MM-DD"), to: z.string().optional().describe("Latest date, YYYY-MM-DD") }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async (args) => { try { return json(await imageryDates(args)) } catch (e) { return fail(e) } })

  server.registerTool("search_stac", {
    title: "Search a STAC catalog",
    description: "Items of any STAC API or static STAC catalog that cover an area, with their date, ground resolution and an imageryUrl that open_view shows. For a catalog the user names or one you know (for example Earth Search, https://earth-search.aws.element84.com/v1, collection sentinel-2-l2a). The built-in catalogs are in catalog_items.",
    inputSchema: z.object({
      endpoint: z.string().url().describe("The STAC API root, or the URL of a static catalog.json"),
      collection: z.string().optional().describe("One collection id; all of them when omitted (an API may refuse that)"),
      ...pointShape.shape,
      radiusKm: z.number().min(0.1).max(200).optional().describe("Half-width of the search box, 5 km by default"),
      from: z.string().optional().describe("Earliest date, YYYY-MM-DD"),
      to: z.string().optional().describe("Latest date, YYYY-MM-DD"),
      limit: z.number().int().min(1).max(50).optional().describe("Newest first; 20 by default"),
    }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async ({ lat, lng, radiusKm = 5, ...rest }) => { try { return json(await searchStac({ ...rest, bbox: bboxOf(lat, lng, radiusKm) })) } catch (e) { return fail(e) } })

  server.registerTool("elevation", {
    title: "Elevation of points, or a profile",
    description: "Heights in metres read from the terrain data itself. With profile false: the elevation of each point. With profile true: the elevation along the line through the points (two or more), as evenly spaced samples with the length, lowest and highest point, total climb and descent. Give several sources to compare datasets on the same points (a surface model minus a ground model is the height of what stands on the ground). Reads 'mapterhorn' (default), 'aws', 'esri', a Terrarium tile URL, a COG or VRT address, or any library dataset (COG, VRT, WMS, LERC, mesh, difference, tile pyramid) except STAC and MosaicJSON, with the app's own readers.",
    inputSchema: z.object({
      points: z.array(pointShape).min(1).max(50).describe("The points, or the vertices of the profile line"),
      profile: z.boolean().optional().describe("true for a profile along the line; false (default) for the points themselves"),
      samples: z.number().int().min(2).max(256).optional().describe("Number of samples of a profile, 64 by default"),
      sources: z.array(z.string()).max(4).optional().describe("Terrain sources to read; ['mapterhorn'] by default"),
    }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async (args) => { try { return json(await elevation(args)) } catch (e) { return fail(e) } })

  server.registerTool("box_statistics", {
    title: "Statistics of a terrain measure over a box",
    description: "One measure summed up over a box: how many pixels hold data, minimum, maximum, mean, standard deviation, percentiles (50 is the median), a histogram, and the share of the box above or below thresholds. The measure is the elevation or any mode with a value per pixel: slope (degrees), aspect, tri, tpi, roughness, curvature, lrm (metres), ndsm (the source minus params.ndsmSubtrahend, metres: canopy and building heights for a surface model minus a terrain model), svf (0 to 1), openness, localDominance. Examples: the share of a forest's canopy above 3 m is mode ndsm on the surface model with params {ndsmSubtrahend: <terrain model id>} and above [3]; the mean and median slope are mode slope. Reads the datasets the elevation tool reads.",
    inputSchema: z.object({
      west: z.number().min(-180).max(180), south: z.number().min(-85).max(85), east: z.number().min(-180).max(180), north: z.number().min(-85).max(85),
      mode: z.enum(STAT_MODES).optional().describe("The measure; 'elevation' by default"),
      source: z.string().optional().describe("Terrain source; 'mapterhorn' by default"),
      resolutionM: z.number().positive().optional().describe("Metres on the ground a pixel sampled. Default: 512 pixels across the box. At most 4096 pixels a side"),
      params: modeParams,
      percentiles: z.array(z.number().min(0).max(100)).max(16).optional().describe("Percentiles to return; [5, 25, 50, 75, 95] by default"),
      above: z.array(z.number()).max(8).optional().describe("Thresholds: for each, the share of the valid pixels strictly above it"),
      below: z.array(z.number()).max(8).optional().describe("Thresholds: for each, the share of the valid pixels strictly below it"),
      bins: z.number().int().min(0).max(256).optional().describe("Bins of the histogram, 16 by default; 0 for none"),
      histogramMin: z.number().optional(), histogramMax: z.number().optional(),
    }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async ({ west, south, east, north, ...rest }) => { try { return json(await boxStatistics({ bbox: [west, south, east, north], ...rest })) } catch (e) { return fail(e) } })

  server.registerTool("export_geotiff", {
    title: "Elevation or a mode's values of an area as a GeoTIFF",
    description: "Write the elevation of a box to a GeoTIFF file (32-bit float, metres, EPSG:3857, nodata -9999) that opens in QGIS or any GIS. With mode: that mode's raw values instead (slope in degrees, lrm in metres, svf 0 to 1, ndsm in metres...; no data is NaN), the numbers box_statistics sums up, as a raster. Returns where the file is, its size in pixels, its resolution and its range of values. At most 2048 pixels a side: a larger box gets a coarser resolution. Reads the datasets the elevation tool reads.",
    inputSchema: z.object({
      west: z.number().min(-180).max(180), south: z.number().min(-85).max(85), east: z.number().min(-180).max(180), north: z.number().min(-85).max(85),
      source: z.string().optional().describe("Terrain source; 'mapterhorn' by default"),
      maxSide: z.number().int().min(64).max(2048).optional().describe("Longest side in pixels, 1024 by default"),
      mode: z.enum(STAT_MODES).optional().describe("The values to write; 'elevation' by default. Any mode with a value per pixel: slope, aspect, tri, tpi, roughness, curvature, lrm, ndsm, svf, openness, localDominance..."),
      params: modeParams,
    }),
    annotations: { readOnlyHint: false, openWorldHint: true },
  }, async ({ west, south, east, north, source, maxSide, mode, params }) => {
    try {
      const r = await exportGeotiff({ bbox: [west, south, east, north], source, maxSide, mode, params })
      // A file on the computer for a local server; a download link when served over HTTP.
      const where = STDIO ? { file: r.path } : { downloadUrl: `${PUBLIC_URL}/files/${r.name}` }
      const { path, name, ...facts } = r
      return json({ ...where, ...facts })
    } catch (e) { return fail(e) }
  })

  server.registerTool("values_at_points", {
    title: "Elevation and a mode's value at points",
    description: "The elevation of up to 300 points at the dataset's full detail, and, with mode, one mode's value at each (slope in degrees, lrm in metres, svf, ndsm: the height above ground for a surface model with params {ndsmSubtrahend: <terrain model id>}...). For a list of sites, sample plots or candidates: one call instead of one box per point. The mode is read at the pixel that holds the point. Reads the datasets the elevation tool reads.",
    inputSchema: z.object({
      points: z.array(pointShape).min(1).max(300).describe("The points"),
      source: z.string().optional().describe("Terrain source; 'mapterhorn' by default"),
      mode: z.enum(STAT_MODES).optional().describe("A mode to read besides the elevation"),
      params: modeParams,
      resolutionM: z.number().positive().optional().describe("Metres on the ground of the pixels the mode is computed on. Default: the dataset's own resolution"),
    }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async (args) => { try { return json(await valuesAtPoints(args)) } catch (e) { return fail(e) } })

  server.registerTool("screenshot", {
    title: "Picture of a terrain view",
    description: "Render a view in a headless browser and return the picture, so you can look at the terrain yourself: to describe what is there, check that a mode shows the feature, or compare two renderings. Same arguments as open_view. Takes a few seconds. To show the view to the user, use open_view instead.",
    inputSchema: z.object({ ...viewShape, imagerySourceB: z.enum(IMAGERY_SOURCES).optional(), imageryDateB: z.string().optional(), width: z.number().int().min(320).max(1600).optional(), height: z.number().int().min(240).max(1200).optional() }),
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, async ({ width, height, ...view }) => {
    try {
      const { url, jpeg } = await screenshot(view, { baseUrl: BASE_URL, width, height })
      return { content: [{ type: "image", data: jpeg.toString("base64"), mimeType: "image/jpeg" }, { type: "text", text: `Rendered from ${url}` }] }
    } catch (e) { return fail(`Screenshot unavailable: ${e?.message ?? e}. A Chrome or Chromium is needed on the server (CHROME_PATH).`) }
  })

  return server
}

if (STDIO) {
  const { StdioServerTransport } = await import("@modelcontextprotocol/server/stdio")
  await makeServer().connect(new StdioServerTransport())
} else {
  const { toNodeHandler, hostHeaderValidation } = await import("@modelcontextprotocol/node")
  // Stateless: a server is made for each request and nothing is kept between
  // two (createMcpHandler's default), so any number of instances can answer.
  const handle = toNodeHandler(createMcpHandler(() => makeServer(), { maxRequestBodySize: 1024 * 1024 }))
  // DNS-rebinding guard: localhost always, plus the public names it is served under.
  const allowed = ["localhost", "127.0.0.1", "[::1]", ...(process.env.TV_ALLOWED_HOSTS || "").split(",").map((s) => s.trim()).filter(Boolean)]
  const validHost = hostHeaderValidation(allowed)

  // Which pages may call /mcp from a browser. A public server holds no
  // secret and answers anyone: any origin. A local one answers local pages
  // only (the MCP inspector), so a website cannot use a visitor's server.
  const corsSetting = (process.env.TV_CORS_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean)
  const corsOrigin = (origin) => {
    if (!origin) return null
    if (corsSetting.length) return corsSetting.includes("*") ? "*" : corsSetting.includes(origin) ? origin : null
    if (PUBLIC) return "*"
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin) ? origin : null
  }
  const cors = (req, res) => {
    const o = corsOrigin(req.headers.origin)
    if (!o) return
    res.setHeader("access-control-allow-origin", o)
    if (o !== "*") res.setHeader("vary", "origin")
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS")
    res.setHeader("access-control-allow-headers", "content-type, accept, authorization, mcp-session-id, mcp-protocol-version, last-event-id")
    res.setHeader("access-control-expose-headers", "mcp-session-id")
    res.setHeader("access-control-max-age", "86400")
  }
  const open = { "access-control-allow-origin": "*" }

  // Requests a minute per client: a bucket that refills steadily, kept in
  // memory by address and forgotten after ten idle minutes. The address is
  // never logged. Behind a reverse proxy (TV_TRUST_PROXY=1) it is the one
  // the proxy reports, else every client would share the proxy's.
  const RATE = Math.max(1, Number(process.env.TV_RATE_PER_MIN || 60))
  const TRUST_PROXY = !!process.env.TV_TRUST_PROXY
  const buckets = new Map()
  const clientOf = (req) => (TRUST_PROXY && (req.headers["fly-client-ip"] || req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] || "").split(",").pop().trim())) || req.socket.remoteAddress || "?"
  const allow = (req) => {
    const key = clientOf(req), now = Date.now()
    const b = buckets.get(key) ?? { tokens: RATE, at: now }
    b.tokens = Math.min(RATE, b.tokens + ((now - b.at) / 60000) * RATE); b.at = now
    buckets.set(key, b)
    if (b.tokens < 1) return Math.ceil(((1 - b.tokens) / RATE) * 60)
    b.tokens -= 1
    return 0
  }
  setInterval(() => { const old = Date.now() - 10 * 60 * 1000; for (const [k, b] of buckets) if (b.at < old) buckets.delete(k) }, 60 * 1000).unref()

  const started = Date.now()
  const srv = http.createServer((req, res) => {
    const path = (req.url || "").split("?")[0]
    if (path === "/mcp") {
      if (!validHost(req, res)) return
      cors(req, res)
      if (req.method === "OPTIONS") return void res.writeHead(204).end()
      const wait = allow(req)
      if (wait) { res.writeHead(429, { "content-type": "application/json", "retry-after": String(wait) }); return void res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: `Too many requests: ${RATE} a minute at most. Try again in ${wait} s.` }, id: null })) }
      // A body of unknown length is refused before it is read; the handler
      // refuses a declared length above its limit (1 MB).
      if (req.method === "POST" && req.headers["content-length"] === undefined) return void res.writeHead(411, { "content-type": "text/plain" }).end("Content-Length required\n")
      return void handle(req, res)
    }
    if (req.method === "OPTIONS") return void res.writeHead(204, { ...open, "access-control-allow-methods": "GET, OPTIONS" }).end()
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405, { allow: "GET, HEAD, OPTIONS" }).end()
    // The GeoTIFFs export_geotiff wrote: a plain name of that folder, nothing else.
    const file = path.match(/^\/files\/(dem-[A-Za-z0-9-]+\.tif)$/)?.[1]
    if (file) {
      const p = join(tmpdir(), EXPORT_DIR_NAME, file)
      if (!existsSync(p)) return void res.writeHead(404).end()
      res.writeHead(200, { ...open, "content-type": "image/tiff", "content-length": statSync(p).size, "content-disposition": `attachment; filename="${file}"` })
      return void createReadStream(p).pipe(res)
    }
    // Marks, for the app's drawingUrl: the GeoJSON packed in the address
    // itself, or a file kept thirty days (marks.mjs). Any page may read them.
    if (path.startsWith("/marks/")) {
      const text = marksText(new URL(req.url, "http://x").href)
      if (text === null) return void res.writeHead(404, { ...open, "content-type": "text/plain" }).end("No such marks (a wrong address, or kept past thirty days)\n")
      res.writeHead(200, { ...open, "content-type": "application/geo+json", "content-length": Buffer.byteLength(text), "cache-control": "public, max-age=86400" })
      return void res.end(req.method === "HEAD" ? undefined : text)
    }
    if (path === "/healthz") { res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); return void res.end(JSON.stringify({ status: "ok", name: "terrain-viewer-mcp", version: VERSION, uptimeS: Math.round((Date.now() - started) / 1000), toolsRunning: running })) }
    if (path === "/") { res.writeHead(200, { "content-type": "text/plain" }); return void res.end("Terrain Viewer MCP server. Endpoint: /mcp (Streamable HTTP). Health: /healthz\n") }
    res.writeHead(404).end()
  })
  // A slow or silent client does not hold a connection: 15 s for the
  // headers, 30 s for the whole request. A tool has TV_TOOL_TIMEOUT_S.
  srv.headersTimeout = 15000
  srv.requestTimeout = 30000
  srv.keepAliveTimeout = 65000
  srv.listen(PORT, () => console.error(`terrain-viewer MCP ${VERSION} on http://localhost:${PORT}/mcp (app: ${BASE_URL}${PUBLIC ? ", public" : ""})`))
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { srv.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref() })
}
