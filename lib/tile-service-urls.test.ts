// Run with: node scripts/test-lib.mjs lib/tile-service-urls.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { tileServiceRows, tileAt, fillTemplate, allmapsTileUrl, qgisNative, type MapSourceRef } from "./tile-service-urls"

const base = "http://localhost:3400"

test("one row per mode, the stack, vector tiles, quantized mesh by id, the basemap", () => {
  const rows = tileServiceRows(base, {
    active: ["slope", "hillshade", "contours", "basemap"],
    params: { terrainSource: "mapterhorn" },
    tiles: {
      terrain: `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=slope,hillshade,contours&slopeColorRamp=viridis`,
      basemap: `${base}/basemap-tiles/{z}/{x}/{y}.jpg?basemapSource=esri`,
    },
  })
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  assert.equal(by["mode-slope"].template, `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=slope&slopeColorRamp=viridis`)
  assert.equal(by["mvt-contours"].template, `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.pbf?modes=contours&slopeColorRamp=viridis`)
  assert.equal(by["mvt-slope"], undefined)
  assert.match(by.stack.template!, /modes=slope,hillshade,contours/)
  assert.equal(by.qm.template, `${base}/quantized-mesh/mapterhorn/layer.json`)
  assert.equal(by.basemap.template, `${base}/basemap-tiles/{z}/{x}/{y}.jpg?basemapSource=esri`)
  assert.equal(by["mode-basemap"], undefined)
})

test("a source in the query: quantized mesh under custom; one mode: no stack row", () => {
  const src = JSON.stringify({ url: "https://x/{z}/{x}/{y}.png", type: "terrarium" })
  const rows = tileServiceRows(base + "/", {
    active: ["hillshade"], params: { terrainSource: src },
    tiles: { terrain: `${base}/terrain-tiles/{z}/{x}/{y}.png?modes=hillshade&terrainSource=${encodeURIComponent(src)}` },
  })
  assert.equal(rows.find((r) => r.id === "stack"), undefined)
  assert.equal(rows.find((r) => r.id === "qm")!.template, `${base}/quantized-mesh/custom/layer.json?terrainSource=${encodeURIComponent(src)}`)
})

test("order: terrain, quantized mesh, blend, separator, modes, then basemap", () => {
  const rows = tileServiceRows(base, {
    active: ["slope", "hillshade"], params: { terrainSource: "mapterhorn" },
    tiles: { terrain: `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=slope,hillshade`, basemap: `${base}/basemap-tiles/{z}/{x}/{y}.jpg?basemapSource=esri` },
  })
  assert.deepEqual(rows.map((r) => r.id), ["terrain", "qm", "stack", "mode-slope", "mode-hillshade", "basemap"])
  assert.equal(rows[0].template, `${base}/terrain-tiles/mapterhorn/{z}/{x}/{y}.png?modes=elevation&encoding=terrarium`)
  assert.equal(rows.find((r) => r.separatorBefore)!.id, "mode-slope")
})

test("old maps: Allmaps tile server, a map's own XYZ, a COG for QGIS; per-view prefix", () => {
  const maps: MapSourceRef[] = [
    { kind: "raster", prefix: "View B overlay", source: { id: "a", name: "Allmaps map", type: "iiif", url: "https://annotations.allmaps.org/maps/0123456789abcdef" } },
    { kind: "raster", source: { id: "w", name: "Warper", type: "tms", url: "https://mapwarper.net/maps/tile/1/{z}/{x}/{y}.png", oldMap: true } },
    { kind: "raster", source: { id: "c", name: "A COG", type: "cog", url: "https://x/y.tif", oldMap: true } },
    { kind: "raster", source: { id: "l", name: "Local", type: "image-local", url: "local://1", oldMap: true } },
  ]
  const all = tileServiceRows(base, { active: [], tiles: {} }, maps)
  // The IIIF map: warped by the service first, Allmaps' tile server second.
  assert.equal(all[0].template, `${base}/raster-tiles/custom/{z}/{x}/{y}.png?url=${encodeURIComponent(maps[0].source.url)}&type=iiif`)
  assert.equal(all[0].label, "View B overlay: Allmaps map (tile service)")
  const rows = all.slice(1)
  assert.equal(rows[0].template, allmapsTileUrl(maps[0].source.url))
  assert.equal(rows[0].label, "View B overlay: Allmaps map (Allmaps tile server)")
  assert.equal(rows[1].template, maps[1].source.url)
  // The COG: the service's tiles first, the native GDAL layer second.
  assert.equal(rows[2].kind, "xyz")
  assert.equal(rows[2].template, `${base}/raster-tiles/custom/{z}/{x}/{y}.png?url=${encodeURIComponent("https://x/y.tif")}&type=cog`)
  assert.equal(rows[2].label, "A COG (tile service)")
  assert.equal(rows[3].kind, "native")
  assert.equal(rows[3].template, "/vsicurl/https://x/y.tif")
  assert.equal(rows[3].qgis, "Raster layer (GDAL)")
  assert.equal(rows[3].label, "A COG (QGIS native)")
  assert.equal(rows[4].template, null)
})

test("imagery retiled by the service, then QGIS's own layer", () => {
  const src: MapSourceRef[] = [
    { kind: "raster", source: { id: "w", name: "A WMS", type: "wms", url: "https://h/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=a&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256" } },
    { kind: "raster", source: { id: "t", name: "TMS", type: "tms", url: "https://h/{z}/{x}/{y}.png", scheme: "tms" } },
    { kind: "raster", source: { id: "p", name: "Archive", type: "tms", url: "pmtiles://https://h/a.pmtiles/{z}/{x}/{y}" } },
    { kind: "raster", source: { id: "i", name: "Picture", type: "image", url: "https://h/a.png" } },
    { kind: "vector", source: { id: "v", name: "Vectors", type: "pmtiles", url: "https://h/v.pmtiles" } },
  ]
  const rows = tileServiceRows(base, { active: [], tiles: {} }, src)
  assert.deepEqual(rows.map((r) => r.id), ["retiled-raster--w", "native-raster--w", "retiled-raster--t", "native-raster--t", "retiled-raster--p", "native-raster--p", "native-vector--v"])
  assert.ok(rows[0].separatorBefore === undefined || rows[0].separatorBefore === false)
  const q = new URL(rows[2].template!.replace(/\{(\w)\}/g, "0")).searchParams
  assert.equal(q.get("type"), "tms"); assert.equal(q.get("scheme"), "tms"); assert.equal(q.get("url"), "https://h/{z}/{x}/{y}.png")
  assert.match(rows[4].template!, /url=pmtiles%3A%2F%2Fhttps/)
})

test("QGIS native addresses by source type", () => {
  assert.deepEqual(qgisNative({ id: "v", type: "vrt", url: "https://h/a.vrt" }, "terrain")?.address, "/vsicurl/https://h/a.vrt")
  const wms = qgisNative({ id: "w", type: "wms-raw", url: "https://h/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=dem&BBOX={bbox-epsg-3857}" }, "terrain")!
  assert.equal(wms.layer, "WMS/WMTS layer"); assert.equal(wms.address, "https://h/wms"); assert.match(wms.note!, /layer dem/)
  const wcs = qgisNative({ id: "c", type: "wms-raw", url: "https://h/wcs?SERVICE=WCS&REQUEST=GetCoverage&COVERAGEID=elev&BBOX={bbox-epsg-3857}" }, "terrain")!
  assert.equal(wcs.layer, "WCS layer"); assert.match(wcs.note!, /coverage elev/)
  const arc = qgisNative({ id: "a", type: "wms-raw", url: "https://h/arcgis/rest/services/DEM/ImageServer/exportImage?bbox={bbox-epsg-3857}" }, "terrain")!
  assert.equal(arc.layer, "ArcGIS REST Server layer"); assert.equal(arc.address, "https://h/arcgis/rest/services/DEM/ImageServer")
  assert.deepEqual(qgisNative({ id: "p", type: "pmtiles", url: "pmtiles://https://h/b.pmtiles" }, "vector"), { layer: "Vector tiles (PMTiles)", address: "https://h/b.pmtiles", note: "Add Vector Tile Layer: a new generic connection with this URL (QGIS 3.32 or later)" })
  assert.equal(qgisNative({ id: "t", type: "tms", url: "https://h/{z}/{x}/{y}.png", scheme: "tms" }, "raster")!.address, "https://h/{z}/{x}/{-y}.png")
  assert.equal(qgisNative({ id: "g", type: "terrarium", url: "https://h/{z}/{x}/{y}.png" }, "terrain"), null)
  assert.equal(qgisNative({ id: "e", type: "cog", url: "gem15://dtm" }, "terrain"), null)
})

test("the tile at a place, filled", () => {
  const t = tileAt(48.8584, 2.2945, 15)
  assert.deepEqual(t, { z: 16, x: 33185, y: 22545 })
  assert.equal(fillTemplate("h/{z}/{x}/{y}.png?a=1", t), "h/16/33185/22545.png?a=1")
  assert.equal(fillTemplate("h/{z}/{x}/{-y}", { z: 1, x: 0, y: 0 }), "h/1/0/1")
})
