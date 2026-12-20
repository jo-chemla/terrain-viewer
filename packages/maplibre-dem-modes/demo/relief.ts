import { reliefMode, type ReliefOptions } from "@iconem/maplibre-dem-modes/relief"
import { dem, makeMap, maplibregl, select, slider, checkbox, showValueUnderPointer } from "./shared.ts"

const TYPES = ["sky-view-factor", "openness", "local-dominance", "local-relief-model"] as const
const map = await makeMap()

const mode = reliefMode(maplibregl, dem, { type: "sky-view-factor", radius: 32 })
mode.addTo(map, "mode")
map.addLayer({ id: "mode", type: "color-relief", source: "mode", paint: { "color-relief-color": mode.ramp() } })

function set(options: Partial<ReliefOptions>) {
  mode.set(options)
  // The range and the ramp belong to the measure: a new type, a new ramp.
  map.setPaintProperty("mode", "color-relief-color", mode.ramp())
}

select("Measure", TYPES, "sky-view-factor", (type) => set({ type }))
slider("Radius (pixels)", 2, 64, 1, 32, (radius) => set({ radius }))
select("Precision (sky-view factor, openness)", ["fast", "precise"] as const, "fast", (precision) => set({ precision }))
checkbox("Negative openness", false, (negative) => set({ negative }))

showValueUnderPointer(map, async (lngLat, zoom) => {
  const value = await mode.valueAt(lngLat, zoom)
  return value === null ? "" : `${value.toFixed(3)} ${mode.measure?.unit ?? ""}`
})

Object.assign(window, { __demo: { map, mode, dem } })
