#!/usr/bin/env node
// Captures the pictures of /docs/features/shipwrecks, one per card, from the
// very link the card opens: the views live in shipwreck-views.mjs, which also
// prints the cards (--links), so a picture and its link cannot drift apart.
// 1280x800 JPEG (the card's 8:5), a real Chrome, a fresh browser per shot, as for the other galleries. Read .claude/memory/screenshots-context.md before changing this.
//
//   PW="$(pwd -W)/slides/node_modules/playwright-core" CHANNEL=chrome \
//     node docs/scripts/capture-shipwreck-shots.mjs --base http://localhost:<app port>
//   ... --only lusitania,cairo      # some of them
//   ... --links                     # print slug and href, capture nothing
//
// The dev server is needed (window.__tv tells when the map is done); the
// depths read back at the hull are printed for a check against the caption.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { VIEWS, fineView, hrefOf } from "./shipwreck-views.mjs"

// Only the wrecks whose card shows a picture of ours: the INFOMAR ones show INFOMAR's.
const fine = JSON.parse(readFileSync(new URL("./fine-wrecks.json", import.meta.url), "utf8")).filter((w) => w.tier === 1)
const SHOTS = [...VIEWS.filter((v) => !v.ref), ...fine.map(fineView)]

const args = process.argv.slice(2)
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
if (args.includes("--links")) {
  for (const v of SHOTS) console.log(`${v.slug}\t${hrefOf(v)}`)
  process.exit(0)
}

const require_ = createRequire(import.meta.url)
const { chromium } = require_(process.env.PW ?? "playwright")
const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), argOf("--out", "../public/screenshots/shipwrecks"))
const BASE = argOf("--base", "http://localhost:5173").replace(/\/+$/, "")
const ONLY = (argOf("--only", "") || "").split(",").filter(Boolean)

/** Style and tiles in, camera still, for three seconds. */
async function settle(page, timeoutMs = 150000) {
  const t0 = Date.now()
  let quiet = 0
  while (Date.now() - t0 < timeoutMs) {
    const ok = await page.evaluate(() => {
      const map = window.__tv?.mapRefs.A.current?.getMap()
      return !!map && map.isStyleLoaded() && map.areTilesLoaded() && !map.isMoving() && !window.__tvBusy?.size
    })
    quiet = ok ? quiet + 1 : 0
    if (quiet >= 6) return
    await page.waitForTimeout(500)
  }
  throw new Error("the map did not settle")
}

mkdirSync(OUT_DIR, { recursive: true })
const todo = SHOTS.filter((v) => !ONLY.length || ONLY.includes(v.slug))
console.log(`${todo.length} shots -> ${OUT_DIR}\n  base ${BASE}`)
let ok = 0
// Written at the end: the dev server watches this folder, and a new file there
// reloads the page of the shot under way.
const shots = []
for (const v of todo) {
  const browser = await chromium.launch(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {})
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 }, deviceScaleFactor: 1.6 })
    const failed = []
    page.on("response", (r) => { if (r.url().includes("exportImage") && !r.ok()) failed.push(r.status()) })
    await page.addInitScript(() => {
      localStorage.setItem("hasSeenTour", "true")
      localStorage.setItem("isSidebarOpen", "false")
    })
    try { await page.goto(BASE + hrefOf(v), { waitUntil: "load", timeout: 90000 }) } catch { /* settle anyway */ }
    await page.waitForFunction(() => window.__tv?.mapRefs.A.current, null, { timeout: 90000 })
    await settle(page)
    await page.waitForTimeout(5000)
    await settle(page)
    const at = await page.evaluate(() => {
      const map = window.__tv.mapRefs.A.current.getMap()
      const c = map.getCenter()
      return { lat: c.lat.toFixed(5), lng: c.lng.toFixed(5), zoom: map.getZoom().toFixed(2) }
    })
    if (Math.abs(at.zoom - v.zoom) > 0.02 || Math.abs(at.lat - v.lat) > 1e-4 || Math.abs(at.lng - v.lng) > 1e-4) {
      throw new Error(`the camera moved: ${JSON.stringify(at)}`)
    }
    // Map only: the app's controls and the dev-only widgets go.
    await page.addStyleTag({ content: "body * { visibility: hidden !important; transition: none !important } [data-shot] { visibility: visible !important }" })
    await page.evaluate(() => {
      // The view's own canvas: the minimap has one too.
      window.__tv.mapRefs.A.current.getMap().getCanvas().setAttribute("data-shot", "")
      for (const el of [...document.documentElement.children, ...document.body.children]) {
        if (["HEAD", "BODY", "SCRIPT", "STYLE"].includes(el.tagName) || el.id === "root") continue
        el.style.display = "none"
      }
    })
    await page.waitForTimeout(800)
    shots.push([join(OUT_DIR, `${v.slug}.jpg`), await page.screenshot({ type: "jpeg", quality: 90 })])
    console.log(`  ok  ${v.slug}.jpg  ${JSON.stringify(at)}${failed.length ? `  ${failed.length} failed tile requests (${[...new Set(failed)]})` : ""}`)
    ok++
  } catch (err) {
    console.error(`  FAIL ${v.slug}: ${String(err.message).slice(0, 300)}`)
  } finally {
    await browser.close()
  }
}
for (const [path, jpeg] of shots) writeFileSync(path, jpeg)
console.log(`${ok}/${todo.length} captured`)
process.exit(ok === todo.length ? 0 : 1)
