import { quantizedMeshDem } from "@iconem/maplibre-dem-formats/quantized-mesh"
import { maplibregl, showFormat } from "./shared.ts"

// A tileset by its address; a Cesium ion asset as `ion: { assetId, token }`.
const mesh = quantizedMeshDem(maplibregl, {
  url: "https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/20250101",
  bounds: [5.9, 45.8, 10.5, 47.8],
  minzoom: 7,
  attribution: '<a href="https://www.swisstopo.admin.ch/">© swisstopo</a>',
})

await showFormat(mesh, { center: [7.6586, 45.9763], zoom: 12 })
