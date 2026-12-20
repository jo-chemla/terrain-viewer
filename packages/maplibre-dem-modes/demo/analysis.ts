import { analysisMode, type AnalysisOptions } from "@iconem/maplibre-dem-modes/analysis"
import { dem, makeMap, maplibregl, select, checkbox, showValueUnderPointer } from "./shared.ts"

const TYPES = ["slope", "aspect", "curvature", "tpi", "tri", "roughness", "blobness"] as const
const CURVATURES = ["combined", "profile", "plan", "casorati", "det-hessian", "shape-index"] as const
const map = await makeMap()

const mode = analysisMode(maplibregl, dem, { type: "slope" })
mode.addTo(map, "mode")
map.addLayer({ id: "mode", type: "color-relief", source: "mode", paint: { "color-relief-color": mode.ramp() } })

let colored = false
function set(options: Partial<AnalysisOptions>) {
  mode.set(options)
  if (!colored) map.setPaintProperty("mode", "color-relief-color", mode.ramp())
}

select("Measure", TYPES, "slope", (type) => set({ type }))
select("Curvature", CURVATURES, "combined", (curvature) => set({ curvature }))

// The same measure as a painted picture (a `raster` source): the source's
// type changes, so the source and its layer are added again.
checkbox("As a coloured raster (no color-relief layer)", false, (on) => {
  colored = on
  map.removeLayer("mode")
  map.removeSource("mode")
  mode.set({ colored: on })
  map.addSource("mode", mode.source as never)
  map.addLayer(on
    ? { id: "mode", type: "raster", source: "mode", paint: { "raster-resampling": "nearest" } }
    : { id: "mode", type: "color-relief", source: "mode", paint: { "color-relief-color": mode.ramp() } })
})

showValueUnderPointer(map, async (lngLat, zoom) => {
  const value = await mode.valueAt(lngLat, zoom)
  if (value === null) return ""
  return `${Math.abs(value) < 0.01 && value !== 0 ? value.toExponential(2) : value.toFixed(2)} ${mode.measure?.unit ?? ""}`
})

Object.assign(window, { __demo: { map, mode, dem } })
