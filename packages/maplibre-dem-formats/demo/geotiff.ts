import proj4 from "proj4"
import { geotiffDem } from "@iconem/maplibre-dem-formats/geotiff"
import { maplibregl, showFormat } from "./shared.ts"

// The file is in the Swiss projection (EPSG:2056, LV95): the reader knows
// Web Mercator and degrees by itself, any other projection through `project`.
// For a file in one of those two, `url` alone is enough and `cog.info()`
// gives its bounds and zooms.
const LV95 = "+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs"
const toLv95 = proj4("EPSG:4326", LV95)

const cog = geotiffDem(maplibregl, {
  url: "https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif",
  project: (lng, lat) => toLv95.forward([lng, lat]) as [number, number],
  bounds: [5.9, 45.8, 10.5, 47.8],
  minzoom: 6,
  maxzoom: 13,
  attribution: '<a href="https://www.swisstopo.admin.ch/en/height-model-swissaltiregio">© swisstopo</a>',
})

await showFormat(cog, { center: [7.6586, 45.9763], zoom: 11.5 })
