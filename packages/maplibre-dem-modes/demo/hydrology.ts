import { riverRemMode, riverTrend, type LngLat } from "@iconem/maplibre-dem-modes/hydrology"
import { dem, makeMap, maplibregl, slider, showValueUnderPointer } from "./shared.ts"

const map = await makeMap(true)

// The Arve between Chamonix and Les Houches, drawn by hand (lng, lat). A
// real page would take the centerline from OpenStreetMap's waterways.
const arve: LngLat[][] = [[
  [6.9300, 45.9790], [6.9010, 45.9500], [6.8690, 45.9240], [6.8480, 45.9080], [6.8200, 45.8990], [6.7980, 45.8910], [6.7700, 45.8960],
]]
map.jumpTo({ center: [6.85, 45.93], zoom: 12 })

const status = document.getElementById("value")!
status.textContent = "Reading the river's heights…"
const trend = await riverTrend(dem, arve, { drawn: true })
status.textContent = trend ? "" : "No height along the line."

const rem = riverRemMode(maplibregl, dem, { trend })
rem.addTo(map, "rem")
let max = 300
const paint = () => rem.ramp("viridis", { min: 0, max })
map.addLayer({ id: "rem", type: "color-relief", source: "rem", paint: { "color-relief-color": paint(), "color-relief-opacity": 0.8 } })
map.addSource("river", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: arve[0] } } })
map.addLayer({ id: "river", type: "line", source: "river", paint: { "line-color": "#fff", "line-width": 2 } })

slider("Colours up to (m above the river)", 20, 1500, 20, max, (value) => { max = value; map.setPaintProperty("rem", "color-relief-color", paint()) })

showValueUnderPointer(map, async (lngLat, zoom) => {
  const value = await rem.valueAt(lngLat, zoom)
  return value === null ? "" : `${value.toFixed(1)} m above the river`
})

Object.assign(window, { __demo: { map, rem, trend, dem } })
