#!/usr/bin/env node
// Captures the Elevation Picker screenshots of /docs/features/elevation-picker:
// Pick elevation on click (the point readout, More readings open), Profile /
// route (two points, the profile chart), the same profile docked under the map
// and colored by slope, and the Plane Slicer. Same conventions as capture-export-shots.mjs (3840x2160 JPEG, a fresh browser per
// shot, dev-only widgets hidden). Read .claude/memory/screenshots-context.md
// before changing anything here.
//
// The picks are real clicks on the map: their pixels come from map.project()
// through window.__tv, so this needs a dev build (the dev server). Each pick
// waits for the terrain (settle), searches the pixel whose ground is nearest
// the target, and is checked afterwards against the coordinates the panel
// shows: a pick over PICK_TOLERANCE_M fails the shot.
//
// Waiting is not enough on a page that was just opened. MapLibre 6.13 casts a
// click's ray against an index of the drawn tiles' heights, and the one built
// before the DEM tiles arrived (-10 to 10 m) can stay until the camera moves
// to other tiles: until then a click lands where its ray meets sea level,
// kilometres behind the ground under the cursor. settle() drops that index
// (Terrain.resetElevationCache; the app no longer causes it since 2026-12-15)
// and checks that the centre comes back as itself.
//
//   PW="$(pwd -W)/slides/node_modules/playwright-core" CHANNEL=chrome \
//     node docs/scripts/capture-elevation-picker-shots.mjs --base http://localhost:<app port>
//   ... --only elevation-picker-point   # one of them (comma-separated)
//
// `node scripts/dev-ports.mjs` prints this checkout's app port.

import { mkdirSync } from "node:fs"
import { dirname, resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

const require_ = createRequire(import.meta.url)
const { chromium } = require_(process.env.PW ?? "playwright")

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = resolve(HERE, "../public/screenshots/tools")
const args = process.argv.slice(2)
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
const BASE = argOf("--base", "http://localhost:5173")
const ONLY = (argOf("--only", "") || "").split(",").filter(Boolean)

const OFF = {
  showHillshade: false, showColorRelief: false, showContoursAndGraticules: false, showContours: false,
  showRasterBasemap: false, showShadows: false, showTerrainAnalysis: false, showSlope: false,
  showAspect: false, showCurvature: false, showTpi: false, showReliefVisualization: false,
  showLrm: false, showSvf: false, showOpenness: false, showLightingEffects: false,
  showMatcap: false, showPhong: false, showPlaneSlicer: false,
}

const SECTIONS = {
  general: false, comparisonMix: false, visualizationModes: false, download: false, bookmarks: false,
  terrainSource: false, hillshade: false, lightingEffects: false, hypsometricTint: false,
  terrainAnalysis: false, reliefVisualization: false, tellsDetector: false, rasterBasemap: false,
  contour: false, background: false, drawing: false, elevationPicker: true, sunShadowCalculator: false,
  animation: false, sourceInfo: false, footer: false,
}

const PICK_TOLERANCE_M = 60

const SHOTS = [
  {
    file: "elevation-picker-point.jpg",
    camera: { lat: 45.9790, lng: 7.6640, zoom: 13.2, pitch: 45, bearing: -20 },
    toggle: "#elevation-picker-toggle",
    // The Matterhorn's east face, below the Hörnli ridge.
    picks: [{ lng: 7.6630, lat: 45.9772 }],
  },
  {
    file: "elevation-picker-profile.jpg",
    camera: { lat: 45.9930, lng: 7.6900, zoom: 12.4, pitch: 45, bearing: -20 },
    toggle: "#elevation-profile-tool-toggle",
    // From the Matterhorn's summit to the slopes above Zermatt.
    picks: [{ lng: 7.6586, lat: 45.9763 }, { lng: 7.7310, lat: 46.0150 }],
  },
  {
    file: "elevation-profile-docked-slope.jpg",
    camera: { lat: 45.9930, lng: 7.6900, zoom: 12.4, pitch: 45, bearing: -20 },
    toggle: "#elevation-profile-tool-toggle",
    // The avalanche classes (degrees): the 5 % bands are all red on this relief.
    storage: { profileDocked: true, profileColorBySlope: true, profileSlopeScheme: "avalanche" },
    picks: [{ lng: 7.6586, lat: 45.9763 }, { lng: 7.7310, lat: 46.0150 }],
  },
  {
    file: "plane-slicer.jpg",
    camera: { lat: 46.0150, lng: 7.7350, zoom: 12.2, pitch: 50, bearing: -20 },
    // Everything below 2200 m: the floor of the Zermatt valley.
    state: { showPlaneSlicer: true, planeSlicerValue: 2200, planeSlicerSide: "below", planeSlicerOpacity: 0.6 },
    picks: [],
  },
]

const urlFor = (shot) => {
  const q = new URLSearchParams()
  const state = { ...OFF, appMode: "terrain", viewMode: "3d", exaggeration: 1, showHillshade: true, showColorRelief: true, ...shot.state, ...shot.camera }
  for (const [k, v] of Object.entries(state)) q.set(k, String(v))
  q.set("matcapRenderer", "raster")
  return `${BASE.replace(/\/+$/, "")}/?${q}`
}

/** Resolves once the map has been quiet for two seconds: style and tiles in,
 *  no camera movement, the camera resting on the terrain's own height, and the
 *  same ground under a grid of pixels. Before the mesh is in, every height
 *  reads 0, which is just as steady: hence the height checks. */
async function settle(page, timeoutMs = 120000) {
  const read = () => page.evaluate(() => {
    const map = window.__tv?.mapRefs.A.current?.getMap()
    if (!map || !map.isStyleLoaded() || !map.areTilesLoaded() || map.isMoving() || !map.terrain || window.__tvBusy?.size) return null
    const ground = map.queryTerrainElevation(map.getCenter())
    map.terrain.resetElevationCache()
    const back = map.unproject(map.project(map.getCenter()))
    if (Math.abs(back.lng - map.getCenter().lng) > 1e-3 || Math.abs(back.lat - map.getCenter().lat) > 1e-3) return null
    if (!ground || Math.abs(ground - map.transform.elevation) > 5) return null
    const { clientWidth: w, clientHeight: h } = map.getCanvas()
    const at = []
    for (const fx of [0.2, 0.35, 0.5]) for (const fy of [0.35, 0.5, 0.7]) {
      const p = map.unproject([w * fx, h * fy])
      at.push(`${p.lng.toFixed(5)},${p.lat.toFixed(5)},${Math.round(map.queryTerrainElevation(p) || NaN)}`)
    }
    return at.some((a) => a.endsWith("NaN")) ? null : at.join("|")
  })
  const t0 = Date.now()
  let last = null, quiet = 0
  while (Date.now() - t0 < timeoutMs) {
    const now = await read()
    quiet = now !== null && now === last ? quiet + 1 : 0
    if (quiet >= 4) return
    last = now
    await page.waitForTimeout(500)
  }
  throw new Error("the terrain did not settle")
}

const metres = (a, b) => Math.hypot((a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111320)

/** The page pixel whose ground is nearest `target`, from map.project() and a
 *  search around it (a summit's own pixel can show the slope behind it). */
const pixelOf = (page, target) => page.evaluate(({ lng, lat }) => {
  const map = window.__tv.mapRefs.A.current.getMap()
  const r = map.getCanvas().getBoundingClientRect()
  const c = map.project([lng, lat])
  const k = Math.cos((lat * Math.PI) / 180)
  let best = null
  for (let dx = -12; dx <= 12; dx++) for (let dy = -12; dy <= 12; dy++) {
    const x = Math.round(r.left + c.x) + dx, y = Math.round(r.top + c.y) + dy
    const p = map.unproject([x - r.left, y - r.top])
    const d = Math.hypot((p.lng - lng) * k, p.lat - lat)
    if (!best || d < best.d) best = { x, y, d }
  }
  return best
}, target)

/** The coordinates the panel shows for its points, in order. */
const pickedPoints = (page) => page.locator("#tour-elevation-picker-section").evaluate((el) =>
  [...el.innerText.matchAll(/(-?\d+\.\d{6}),\s*(-?\d+\.\d{6})/g)].map((m) => ({ lat: Number(m[1]), lng: Number(m[2]) })))

mkdirSync(OUT_DIR, { recursive: true })
const todo = SHOTS.filter((s) => !ONLY.length || ONLY.some((o) => s.file.startsWith(o)))
console.log(`${todo.length} shots -> ${OUT_DIR}\n  base ${BASE}`)

let ok = 0
for (const shot of todo) {
  const browser = await chromium.launch(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {})
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 })
    page.on("pageerror", (e) => console.log("  [pageerror]", String(e.message).slice(0, 160)))
    await page.route(/planet\.com/, (route) => route.abort())
    await page.addInitScript(({ sections, storage }) => {
      localStorage.setItem("hasSeenTour", "true")
      localStorage.setItem("isSidebarOpen", "true")
      localStorage.setItem("sectionOpen", JSON.stringify(sections))
      localStorage.setItem("pointMetricsMoreOpen", "true")
      for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, JSON.stringify(v))
    }, { sections: SECTIONS, storage: shot.storage ?? {} })
    try { await page.goto(urlFor(shot), { waitUntil: "load", timeout: 90000 }) } catch { /* settle anyway */ }
    await page.waitForFunction(() => window.__tv?.mapRefs.A.current, null, { timeout: 90000 })
    await settle(page)
    await page.evaluate(() => {
      for (const el of [...document.documentElement.children, ...document.body.children]) {
        if (el.tagName === "HEAD" || el.tagName === "BODY" || el.id === "root" || el.tagName === "SCRIPT" || el.tagName === "STYLE") continue
        el.style.display = "none"
      }
    })
    if (shot.toggle) await page.locator(`label[for="${shot.toggle.slice(1)}"]`).click()
    await page.waitForTimeout(800)
    for (const [i, p] of shot.picks.entries()) {
      await settle(page)
      const xy = await pixelOf(page, p)
      await page.mouse.click(xy.x, xy.y)
      await page.waitForTimeout(1500)
      const got = (await pickedPoints(page))[i]
      const off = got ? metres(got, p) : Infinity
      console.log(`  pick ${p.lng},${p.lat} at ${xy.x},${xy.y} -> ${got?.lng},${got?.lat} (${off.toFixed(0)} m off)`)
      if (off > PICK_TOLERANCE_M) throw new Error(`pick ${i + 1} landed ${off.toFixed(0)} m from its target`)
    }
    // Readout / chart in view, then let the values and the tiles settle.
    await page.locator("#tour-elevation-picker-section").evaluate((el) => el.scrollIntoView({ block: "start" }))
    await settle(page)
    await page.waitForTimeout(4000)
    await page.mouse.move(960, 1075)
    await page.waitForTimeout(500)
    const panel = await page.locator("#tour-elevation-picker-section").innerText()
    console.log("  panel:", panel.replace(/\s+/g, " ").slice(0, 420))
    await page.screenshot({ path: join(OUT_DIR, shot.file), type: "jpeg", quality: 92 })
    console.log(`  ok  ${shot.file}`)
    ok++
  } catch (err) {
    console.error(`  FAIL ${shot.file}: ${String(err.message).slice(0, 300)}`)
  } finally {
    await browser.close()
  }
}
console.log(`${ok}/${todo.length} captured`)
process.exit(ok === todo.length ? 0 : 1)
