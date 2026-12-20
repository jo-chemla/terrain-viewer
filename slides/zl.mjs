import { chromium } from "playwright-core"
const b = await chromium.launch({ channel: "chrome", headless: false })
const p = await b.newPage({ viewport: { width: 1600, height: 900 } })
await p.addInitScript(() => {
  const S = (window.__s = { n: 0, ms: 0, sizes: {} })
  const d = WebGL2RenderingContext.prototype.drawArrays
  WebGL2RenderingContext.prototype.drawArrays = function (...a) {
    if (!(this.canvas instanceof OffscreenCanvas)) return d.apply(this, a)
    const t = performance.now(); d.apply(this, a); this.finish(); S.ms += performance.now() - t; S.n++; S.sizes[this.canvas.width] = (S.sizes[this.canvas.width] || 0) + 1
  }
})
await p.goto("https://freemapslovakia.github.io/maplibre-gl-shading/", { waitUntil: "load", timeout: 60000 })
await p.waitForTimeout(12000)
const read = async (label) => { const s = await p.evaluate(() => { const s = window.__s; const o = { n: s.n, perTile: +(s.ms / Math.max(1, s.n)).toFixed(2), total: +s.ms.toFixed(0), sizes: s.sizes }; window.__s.n = 0; window.__s.ms = 0; window.__s.sizes = {}; return o }); console.log(label, JSON.stringify(s)) }
await read("default")
const labels = await p.evaluate(() => [...document.querySelectorAll("button, option, label")].map((e) => e.textContent.trim()).filter(Boolean).slice(0, 60))
console.log(JSON.stringify(labels))
for (const name of ["Sky view", "Slope angle", "Swiss"]) {
  const el = p.getByText(name, { exact: false }).first()
  if (await el.count()) { try { await el.click({ timeout: 3000 }) } catch { const sel = p.locator("select").first(); if (await sel.count()) await sel.selectOption({ label: name }).catch(() => {}) } await p.waitForTimeout(8000); await read(name) }
}
await b.close()
