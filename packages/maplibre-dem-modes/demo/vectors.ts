import { isolines } from "@iconem/maplibre-dem-modes/isolines"
import { mounds } from "@iconem/maplibre-dem-modes/mounds"
import { dem, makeMap, maplibregl, slider, checkbox } from "./shared.ts"

const map = await makeMap(true)

// The line at one altitude and the area above it: one geometry for both.
const snow = isolines(maplibregl, dem, { value: 2500 })
snow.addTo(map, "snow")
map.addLayer({ id: "above", type: "fill", source: "snow", "source-layer": "isoband", paint: { "fill-color": "#ffffff", "fill-opacity": 0.55 } })
map.addLayer({ id: "line", type: "line", source: "snow", "source-layer": "isoline", paint: { "line-color": "#0b4f8a", "line-width": 1.5 } })
slider("Altitude of the line (m)", 500, 4500, 50, 2500, (value) => snow.set({ value }))
slider("Smoothing (pixels)", 0, 16, 1, 0, (smooth) => snow.set({ smooth }))

// Mound and pit candidates: points, each with its relief `a` (m), its
// diameter `scaleM` (m) and `pit` (0 or 1).
const found = mounds(maplibregl, dem, { method: "dog", polarity: "both", dogMinDiameterM: 200, dogMaxDiameterM: 1500, dogThresholdM: 100 })
found.addTo(map, "mounds")
map.addLayer({
  id: "mounds", type: "circle", source: "mounds", "source-layer": "mounds", layout: { visibility: "none" },
  paint: { "circle-radius": 5, "circle-color": ["case", ["==", ["get", "pit"], 1], "#1769aa", "#c0392b"], "circle-stroke-color": "#fff", "circle-stroke-width": 1 },
})
checkbox("Summits (red) and hollows (blue), 200 to 1500 m across", false, (on) => map.setLayoutProperty("mounds", "visibility", on ? "visible" : "none"))
slider("Least relief (m)", 10, 400, 10, 100, (dogThresholdM) => found.set({ dogThresholdM }))

Object.assign(window, { __demo: { map, snow, found, dem } })
