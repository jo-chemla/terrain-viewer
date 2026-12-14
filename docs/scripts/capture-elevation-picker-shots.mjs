#!/usr/bin/env node
// Captures the two Elevation Picker screenshots of /docs/features/tools:
// Pick elevation on click (the point readout, More readings open) and
// Profile / route (two points across a valley, the profile chart). Same
// conventions as capture-export-shots.mjs (3840x2160 JPEG, a fresh browser per
// shot, dev-only widgets hidden). Read .claude/memory/screenshots-context.md
// before changing anything here.
//
// The picks are real clicks on the map: their pixels come from map.project()
// through window.__tv, so this needs a dev build (the dev server):
//
//   PW="$(pwd -W)/slides/node_modules/playwright-core" CHANNEL=chrome \
//     node docs/scripts/capture-elevation-picker-shots.mjs --base http://localhost:<app port>
//   ... --only elevation-picker-point   # one of the two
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
    // Two points across ridges and a valley west of Zermatt. The picks land
    // where the cursor hits the terrain once it has settled, not exactly on
    // these coordinates: read the caption's values off the capture.
    picks: [{ lng: 7.6586, lat: 45.9763 }, { lng: 7.7310, lat: 46.0150 }],
  },
]

const urlFor = (shot) => {
  const q = new URLSearchParams()
  const state = { ...OFF, appMode: "terrain", viewMode: "3d", exaggeration: 1, showHillshade: true, showColorRelief: true, ...shot.camera }
  for (const [k, v] of Object.entries(state)) q.set(k, String(v))
  q.set("matcapRenderer", "raster")
  return `${BASE.replace(/\/+$/, "")}/?${q}`
}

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
    await page.addInitScript((sections) => {
      localStorage.setItem("hasSeenTour", "true")
      localStorage.setItem("isSidebarOpen", "true")
      localStorage.setItem("sectionOpen", JSON.stringify(sections))
      localStorage.setItem("pointMetricsMoreOpen", "true")
    }, SECTIONS)
    try { await page.goto(urlFor(shot), { waitUntil: "load", timeout: 90000 }) } catch { /* settle anyway */ }
    await page.waitForTimeout(15000)
    await page.evaluate(() => {
      for (const el of [...document.documentElement.children, ...document.body.children]) {
        if (el.tagName === "HEAD" || el.tagName === "BODY" || el.id === "root" || el.tagName === "SCRIPT" || el.tagName === "STYLE") continue
        el.style.display = "none"
      }
    })
    await page.locator(`label[for="${shot.toggle.slice(1)}"]`).click()
    await page.waitForTimeout(800)
    for (const p of shot.picks) {
      const xy = await page.evaluate(({ lng, lat }) => {
        const map = window.__tv.mapRefs.A.current.getMap()
        const pt = map.project([lng, lat])
        const r = map.getCanvas().getBoundingClientRect()
        return { x: r.left + pt.x, y: r.top + pt.y }
      }, p)
      console.log(`  pick ${p.lng},${p.lat} -> ${Math.round(xy.x)},${Math.round(xy.y)}`)
      await page.mouse.click(xy.x, xy.y)
      await page.waitForTimeout(2500)
    }
    // Readout / chart in view, then let the values and the tiles settle.
    await page.locator("#tour-elevation-picker-section").evaluate((el) => el.scrollIntoView({ block: "start" }))
    await page.waitForTimeout(8000)
    await page.mouse.move(960, 1075)
    await page.waitForTimeout(500)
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
