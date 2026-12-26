// The GPU paths beside the CPU: one switch, the time of each tile, and a
// benchmark of every heavy mode on the computer that opens the page.
import { gpuLevelCache, gpuStats, gpuSupport, setGpuLevelCacheBytes, setWebgl2Readback, webgl2Context, webgpuDevice, type ComputePath, type HorizonDirections } from "@iconem/dem-core"
import { reliefMode, reliefTile, type ReliefOptions } from "@iconem/maplibre-dem-modes/relief"
import { lightingMode } from "@iconem/maplibre-dem-modes/lighting"
import { dem, makeMap, maplibregl, select, slider, showValueUnderPointer } from "./shared.ts"
import { runBenchmark, screenTest, renderRows, type ScreenResult } from "./gpu-bench.ts"

const MEASURES = ["sky-view-factor", "openness", "local-dominance", "local-relief-model", "cast shadows"] as const
type MeasureName = (typeof MEASURES)[number]
const PATHS = ["cpu", "webgl2", "webgpu", "auto"] as const

const map = await makeMap(true)
const timing = document.getElementById("timing")!

// The time of each tile since the last change, and which path answered.
let times: number[] = []
let since = performance.now(), lastTile = since
let asked: ComputePath = "cpu"
function onTile({ ms }: { ms: number }) {
  times.push(ms)
  lastTile = performance.now()
  show()
}
function show() {
  if (!times.length) { timing.textContent = "…"; return }
  const sorted = [...times].sort((a, b) => a - b)
  const median = sorted[sorted.length >> 1]
  const levels = gpuLevelCache(), mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`
  timing.textContent = `${times.length} tiles, median ${median.toFixed(1)} ms a tile\nall drawn after ${(lastTile - since).toFixed(0)} ms\nanswered by: ${asked === "cpu" ? "cpu" : gpuStats.lastPath} (GPU tiles handed back to the CPU: ${gpuStats.fallback})\nancestor grids kept: ${dem.core.ancestors.size} (${mb(dem.core.ancestors.bytes)}), on the GPU: ${mb(levels.webgl2.bytes + levels.webgpu.bytes)}`
}
function restart() { times = []; since = performance.now(); show() }

const relief = reliefMode(maplibregl, dem, { type: "sky-view-factor", radius: 32, onTile })
relief.addTo(map, "relief")
map.addLayer({ id: "relief", type: "color-relief", source: "relief", paint: { "color-relief-color": relief.ramp() } })
const shadow = lightingMode(maplibregl, dem, { type: "shadow", azimuth: 135, altitude: 20, radius: 256, onTile })
shadow.addTo(map, "shadow")
map.addLayer({ id: "shadow", type: "raster", source: "shadow", layout: { visibility: "none" }, paint: { "raster-opacity": 0.45, "raster-fade-duration": 0 } })
map.setLayoutProperty("hillshade", "visibility", "none")

let measure: MeasureName = "sky-view-factor"
function setMeasure(next: MeasureName) {
  measure = next
  const shadows = next === "cast shadows"
  map.setLayoutProperty("relief", "visibility", shadows ? "none" : "visible")
  map.setLayoutProperty("shadow", "visibility", shadows ? "visible" : "none")
  map.setLayoutProperty("hillshade", "visibility", shadows ? "visible" : "none")
  if (!shadows) setRelief({ type: next })
  else restart()
}
function setRelief(options: Partial<ReliefOptions>) {
  restart()
  relief.set(options)
  map.setPaintProperty("relief", "color-relief-color", relief.ramp())
}
function setBoth(options: { compute?: ComputePath; radius?: number }) {
  if (options.compute) asked = options.compute
  restart()
  relief.set(options)
  // The shadows reach further than a relief radius: eight times it, 512 at most.
  shadow.set({ ...(options.compute ? { compute: options.compute } : {}), ...(options.radius ? { radius: Math.min(512, options.radius * 8) } : {}) })
}

const support = await gpuSupport()
select("Measure", MEASURES, "sky-view-factor", setMeasure)
select(`Compute (WebGL 2: ${support.webgl2 ? "yes" : "no"}, WebGPU: ${support.webgpu ? "yes" : "no"})`, PATHS, "cpu", (compute) => setBoth({ compute }))
slider("Radius (pixels; shadows: eight times)", 2, 64, 1, 32, (radius) => setBoth({ radius }))
select("Directions (sky-view factor, openness)", ["8", "16"] as const, "8", (d) => setRelief({ directions: Number(d) as HorizonDirections }))
select("Precision (sky-view factor, openness)", ["fast", "precise"] as const, "fast", (precision) => setRelief({ precision }))

showValueUnderPointer(map, async (lngLat, zoom) => {
  if (measure === "cast shadows") return (await shadow.valueAt(lngLat, zoom)) ? "in shadow" : "in the sun"
  const value = await relief.valueAt(lngLat, zoom)
  return value === null ? "" : `${value.toFixed(3)} ${relief.measure?.unit ?? ""}`
})

/** Every tile on screen asked again under `options`, from another measure:
 *  the time until the map has drawn them all. */
function screen(type: ReliefOptions["type"] | "shadow", options: { radius: number; compute: ComputePath; precision?: "fast" | "precise"; directions?: HorizonDirections }): Promise<ScreenResult> {
  const shadows = type === "shadow"
  return screenTest(map, async () => {
    asked = options.compute
    // A cold switch: the tiles of the mode are not in MapLibre's cache.
    map.setLayoutProperty("relief", "visibility", shadows ? "none" : "visible")
    map.setLayoutProperty("shadow", "visibility", shadows ? "visible" : "none")
    restart()
    if (shadows) shadow.set({ radius: options.radius, compute: options.compute, azimuth: 160 })
    else relief.set({ type, ...options })
  }, () => times.length, () => lastTile)
}

/** A pan: the mode drawn where the map is, then the map moved by a screen's
 *  width (or `by` pixels) onto tiles whose elevation is decoded but which the
 *  mode has not drawn: the time until they are all computed. The map then
 *  goes back to where it was. */
async function pan(type: ReliefOptions["type"] | "shadow", options: { radius: number; compute: ComputePath; precision?: "fast" | "precise"; directions?: HorizonDirections }, by?: [number, number]): Promise<ScreenResult> {
  const shadows = type === "shadow"
  const shift = by ?? [map.getContainer().clientWidth, 0]
  const home = map.getCenter()
  const atRest = () => new Promise<void>((resolve) => { map.triggerRepaint(); map.once("idle", () => resolve()) })
  const apply = (compute: ComputePath) => {
    asked = compute
    if (shadows) shadow.set({ radius: options.radius, compute, azimuth: 160 })
    else relief.set({ type, ...options, compute })
  }
  map.setLayoutProperty("relief", "visibility", shadows ? "none" : "visible")
  map.setLayoutProperty("shadow", "visibility", shadows ? "visible" : "none")
  // Over there once on another path (WebGL 2, or WebGPU when WebGL 2 is the
  // one measured): the elevation is decoded, the tiles of the path are not made.
  // One step at a time, the map at rest between two: a change of mode and a
  // move in the same instant left a tile that never finished loading.
  map.panBy(shift, { animate: false })
  await atRest()
  apply(options.compute === "webgl2" ? "webgpu" : "webgl2")
  await atRest()
  map.jumpTo({ center: home })
  await atRest()
  apply(options.compute)
  await atRest()
  const result = await screenTest(map, () => { restart(); map.panBy(shift, { animate: false }) }, () => times.length, () => lastTile)
  map.jumpTo({ center: home })
  await atRest()
  return result
}

const results = document.getElementById("results")!
document.getElementById("bench")!.addEventListener("click", async () => {
  results.hidden = false
  results.textContent = "Measuring…"
  const rows = await runBenchmark(dem, {}, (done) => { results.textContent = `Measuring… ${done}` })
  results.replaceChildren(renderRows(rows))
})

Object.assign(window, { __demo: { map, relief, shadow, dem, runBenchmark, renderRows, screen, pan, gpuStats, gpuLevelCache, setGpuLevelCacheBytes, support, setWebgl2Readback, webgl2Context, webgpuDevice, reliefTile } })
