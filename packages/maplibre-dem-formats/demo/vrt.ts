import { getVrtInfo, vrtDem } from "@iconem/maplibre-dem-formats/vrt"
import { maplibregl, showFormat } from "./shared.ts"

const url = "https://terrain-viewer.iconem.com/vrt/crater-elegante-dsm.vrt"
// The index says where the mosaic is and how fine: bounds, minzoom, maxzoom.
const info = await getVrtInfo(url)

const mosaic = vrtDem(maplibregl, { url, bounds: info.bounds, minzoom: info.minzoom, maxzoom: Math.min(info.maxzoom, 17), attribution: "Crater Elegante drone survey, 2022" })

const [west, south, east, north] = info.bounds
await showFormat(mosaic, { center: [(west + east) / 2, (south + north) / 2], zoom: 13.5, maxZoom: 18 })
