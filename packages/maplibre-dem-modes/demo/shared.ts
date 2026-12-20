// What the three demo pages share: the map, the elevation source and a small
// panel of controls. Mapterhorn's tiles (Terrarium, 512 px, to zoom 12).
// MapLibre 6 has named exports only (before 6: `import maplibregl from "maplibre-gl"`).
import * as maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
// MapLibre 6 with a bundler: its own worker is a file of the package, whose
// address the page must give (nothing to do with these modes).
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import "./demo.css"
import { demSource } from "@iconem/dem-core"

maplibregl.setWorkerUrl(maplibreWorkerUrl)

export { maplibregl }

export const DEM_TILES = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
export const DEM_ATTRIBUTION = '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>'

export const dem = demSource({ tiles: DEM_TILES, encoding: "terrarium", tileSize: 512, maxzoom: 12, attribution: DEM_ATTRIBUTION })

/** A map of the Mont Blanc massif on a plain ground, with the hillshade of
 *  the same tiles under the mode when `hillshade` is true. */
export function makeMap(hillshade = false): Promise<maplibregl.Map> {
  const map = new maplibregl.Map({
    container: "map",
    center: [6.87, 45.85],
    zoom: 10.5,
    maxZoom: 14,
    style: {
      version: 8,
      sources: { dem: { type: "raster-dem", tiles: [DEM_TILES], encoding: "terrarium", tileSize: 512, maxzoom: 12, attribution: DEM_ATTRIBUTION } },
      layers: [
        { id: "ground", type: "background", paint: { "background-color": "#e9e6df" } },
        ...(hillshade ? [{ id: "hillshade", type: "hillshade" as const, source: "dem", paint: { "hillshade-exaggeration": 0.25 } }] : []),
      ],
    },
  })
  map.addControl(new maplibregl.NavigationControl(), "top-right")
  return new Promise((resolve) => map.once("load", () => resolve(map)))
}

const panel = () => document.getElementById("controls")!

export function select<T extends string>(label: string, values: readonly T[], initial: T, onChange: (value: T) => void): HTMLSelectElement {
  const wrap = document.createElement("label")
  wrap.textContent = label
  const input = document.createElement("select")
  for (const value of values) input.add(new Option(value, value, false, value === initial))
  input.addEventListener("change", () => onChange(input.value as T))
  wrap.append(input)
  panel().append(wrap)
  return input
}

export function slider(label: string, min: number, max: number, step: number, initial: number, onChange: (value: number) => void): HTMLLabelElement {
  const wrap = document.createElement("label")
  const text = document.createElement("span")
  const input = document.createElement("input")
  Object.assign(input, { type: "range", min: String(min), max: String(max), step: String(step), value: String(initial) })
  const show = () => { text.textContent = `${label}: ${input.value}` }
  show()
  input.addEventListener("input", show)
  // On release: each change asks every tile on screen again.
  input.addEventListener("change", () => onChange(Number(input.value)))
  wrap.append(text, input)
  panel().append(wrap)
  return wrap
}

export function checkbox(label: string, initial: boolean, onChange: (value: boolean) => void): HTMLLabelElement {
  const wrap = document.createElement("label")
  wrap.className = "check"
  const input = document.createElement("input")
  input.type = "checkbox"
  input.checked = initial
  input.addEventListener("change", () => onChange(input.checked))
  wrap.append(input, label)
  panel().append(wrap)
  return wrap
}

/** Writes the number under the pointer in the panel. */
export function showValueUnderPointer(map: maplibregl.Map, read: (lngLat: maplibregl.LngLat, zoom: number) => Promise<string>): void {
  const out = document.getElementById("value")!
  let asked = 0
  map.on("mousemove", async (event) => {
    const mine = ++asked
    // The tile the map draws at this zoom (512 px tiles: one zoom below 256's).
    const text = await read(event.lngLat, Math.floor(map.getZoom())).catch(() => "")
    if (mine === asked) out.textContent = text
  })
}
