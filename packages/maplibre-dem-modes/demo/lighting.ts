import { lightingMode, type LightingOptions } from "@iconem/maplibre-dem-modes/lighting"
import { dem, makeMap, maplibregl, select, slider, showValueUnderPointer } from "./shared.ts"

const TYPES = ["shadow", "phong", "normals"] as const
// Cast shadows read best over a hillshade of the same ground.
const map = await makeMap(true)

const mode = lightingMode(maplibregl, dem, { type: "shadow", azimuth: 135, altitude: 20, radius: 256 })
mode.addTo(map, "mode")
const opacity = (type: LightingOptions["type"]) => (type === "shadow" ? 0.45 : 1)
map.addLayer({ id: "mode", type: "raster", source: "mode", paint: { "raster-opacity": opacity("shadow"), "raster-fade-duration": 0 } })

select("Mode", TYPES, "shadow", (type) => {
  mode.set({ type })
  map.setPaintProperty("mode", "raster-opacity", opacity(type))
  map.setLayoutProperty("hillshade", "visibility", type === "shadow" ? "visible" : "none")
})
slider("Light azimuth (degrees from north)", 0, 359, 1, 135, (azimuth) => mode.set({ azimuth }))
slider("Light altitude (degrees)", 1, 89, 1, 20, (altitude) => mode.set({ altitude }))
slider("Shadow search radius (pixels)", 16, 512, 16, 256, (radius) => mode.set({ radius }))
// Beta: the shadows on the GPU (see gpu.html for the times).
select("Shadows computed on", ["cpu", "webgl2", "webgpu", "auto"] as const, "cpu", (compute) => mode.set({ compute }))

showValueUnderPointer(map, async (lngLat, zoom) => {
  if (mode.options.type !== "shadow") return ""
  return (await mode.valueAt(lngLat, zoom)) ? "in shadow" : "in the sun"
})

Object.assign(window, { __demo: { map, mode, dem } })
