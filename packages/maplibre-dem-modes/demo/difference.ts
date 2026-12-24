import { demSource } from "@iconem/dem-core"
import { differenceMode } from "@iconem/maplibre-dem-modes/difference"
import { dem, makeMap, maplibregl, slider, showValueUnderPointer } from "./shared.ts"

const map = await makeMap(true)

// Two models of the same ground: what one has that the other lacks (a
// glacier's thinning between two surveys, a finer survey's detail).
const aws = demSource({
  tiles: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", encoding: "terrarium", tileSize: 256, maxzoom: 13,
  attribution: '<a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles on AWS</a>',
})
const diff = differenceMode(maplibregl, dem, { minus: aws, range: [-50, 50] })
diff.addTo(map, "diff")
let span = 50
const paint = () => diff.ramp("rdbu", { min: -span, max: span })
map.addLayer({ id: "diff", type: "color-relief", source: "diff", paint: { "color-relief-color": paint(), "color-relief-opacity": 0.85 } })

slider("Colours from minus to plus (m)", 5, 200, 5, span, (value) => { span = value; map.setPaintProperty("diff", "color-relief-color", paint()) })
slider("Hide differences under (m)", 0, 20, 1, 0, (deadband) => diff.set({ deadband }))

showValueUnderPointer(map, async (lngLat, zoom) => {
  const value = await diff.valueAt(lngLat, zoom)
  return value === null ? "" : `${value > 0 ? "+" : ""}${value.toFixed(1)} m`
})

Object.assign(window, { __demo: { map, diff, dem } })
