// What the four demo pages share: a map with the format's elevation as its
// 3D terrain and hillshade, and a slope computed from the same heights
// (@iconem/maplibre-dem-modes/analysis over `format.dem`).
// MapLibre 6 has named exports only (before 6: `import maplibregl from "maplibre-gl"`).
import * as maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
// MapLibre 6 with a bundler: its own worker is a file of the package, whose
// address the page must give (nothing to do with these formats).
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import "./demo.css"
import { analysisMode } from "@iconem/maplibre-dem-modes/analysis"
import type { DemFormat } from "@iconem/maplibre-dem-formats"

maplibregl.setWorkerUrl(maplibreWorkerUrl)

export { maplibregl }

/** A map on a plain ground with `format` as terrain, hillshade and slope. */
export async function showFormat(format: DemFormat, view: { center: [number, number]; zoom: number; maxZoom?: number }): Promise<maplibregl.Map> {
  const map = new maplibregl.Map({
    container: "map", center: view.center, zoom: view.zoom, maxZoom: view.maxZoom ?? 16, pitch: 55, maxPitch: 80,
    style: { version: 8, sources: {}, layers: [{ id: "ground", type: "background", paint: { "background-color": "#e9e6df" } }] },
  })
  map.addControl(new maplibregl.NavigationControl(), "top-right")
  await new Promise((resolve) => map.once("load", resolve))

  // The format's elevation: one source for the terrain, the same for the hillshade.
  format.addTo(map, "dem")
  map.addLayer({ id: "hillshade", type: "hillshade", source: "dem", paint: { "hillshade-exaggeration": 0.35 } })
  map.setTerrain({ source: "dem", exaggeration: 1 })

  // A slope from the same decoded heights (no second download, no Terrarium round trip).
  const slope = analysisMode(maplibregl, format.dem, { type: "slope" })
  // Asked where the format has elevation only: its bounds and zooms.
  const { bounds, minzoom, maxzoom } = format.source
  map.addSource("slope", { ...slope.source, minzoom, maxzoom, ...(bounds ? { bounds } : {}) } as never)
  map.addLayer({ id: "slope", type: "color-relief", source: "slope", paint: { "color-relief-color": slope.ramp(), "color-relief-opacity": 0.6 } })

  const controls = document.getElementById("controls")!
  const check = (label: string, initial: boolean, onChange: (on: boolean) => void) => {
    const wrap = document.createElement("label")
    wrap.className = "check"
    const input = document.createElement("input")
    input.type = "checkbox"
    input.checked = initial
    input.addEventListener("change", () => onChange(input.checked))
    wrap.append(input, label)
    controls.append(wrap)
  }
  check("Slope (computed from the same elevation)", true, (on) => map.setLayoutProperty("slope", "visibility", on ? "visible" : "none"))
  check("Hillshade", true, (on) => map.setLayoutProperty("hillshade", "visibility", on ? "visible" : "none"))
  check("3D terrain", true, (on) => map.setTerrain(on ? { source: "dem", exaggeration: 1 } : null))

  // The height and the slope under the pointer.
  const out = document.getElementById("value")!
  let asked = 0
  map.on("mousemove", async (event) => {
    const mine = ++asked
    const z = Math.max(format.source.minzoom, Math.min(format.source.maxzoom, Math.floor(map.getZoom())))
    const n = format.source.tileSize, world = 2 ** z
    const fx = ((event.lngLat.lng + 180) / 360) * world
    const lat = (event.lngLat.lat * Math.PI) / 180
    const fy = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * world
    const tile = await format.tile(z, Math.floor(fx), Math.floor(fy)).catch(() => null)
    const degrees = await slope.valueAt(event.lngLat, z).catch(() => null)
    if (mine !== asked) return
    const i = Math.min(n - 1, Math.floor((fy % 1) * n)) * n + Math.min(n - 1, Math.floor((fx % 1) * n))
    out.textContent = !tile || tile.hole?.[i] ? "" : `${tile.data[i].toFixed(1)} m${degrees == null ? "" : `, slope ${degrees.toFixed(1)}°`}`
  })

  Object.assign(window, { __demo: { map, format, slope } })
  return map
}
