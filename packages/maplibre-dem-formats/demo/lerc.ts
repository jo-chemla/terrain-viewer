import { lercDem } from "@iconem/maplibre-dem-formats/lerc"
// The decoder is WebAssembly: the page says where the file is served.
import wasmUrl from "lerc/lerc-wasm.wasm?url"
import { maplibregl, showFormat } from "./shared.ts"

const lerc = lercDem(maplibregl, {
  url: "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer/tile/{z}/{y}/{x}",
  wasmUrl,
  maxzoom: 13,
  attribution: '<a href="https://www.arcgis.com/home/item.html?id=7029fb60158543ad845c7e1527af11e4">Esri, and its data providers</a>',
})

await showFormat(lerc, { center: [6.87, 45.85], zoom: 11 })
