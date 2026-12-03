// node scripts/test-lib.mjs lib/eli-thumb.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { eliTileThumb } from "./eli-thumb"

test("ELI thumbnail: the tile under the point at the map's zoom less one, within the layer's range", () => {
  // Venice, z16.3 -> z15 (maxzoom 20).
  assert.equal(eliTileThumb({ tiles: ["https://a.t/{z}/{x}/{y}.png"], maxzoom: 20 }, 12.333, 45.4339, 16.3), "https://a.t/15/17506/11731.png")
  // Clamped to maxzoom; Esri's {z}/{y}/{x}.
  assert.equal(eliTileThumb({ tiles: ["https://e/tile/{z}/{y}/{x}"], maxzoom: 12 }, 12.333, 45.4339, 16.3), "https://e/tile/12/1466/2188")
  // TMS scheme flips y (xyz 1/1/0, the north-east quarter).
  assert.equal(eliTileThumb({ tiles: ["https://a.t/{z}/{x}/{y}.png"], scheme: "tms" }, 0.1, 0.1, 2), "https://a.t/1/1/1.png")
  // WMS: the tile's bbox in Web Mercator.
  const w = eliTileThumb({ tiles: ["https://w/wms?BBOX={bbox-epsg-3857}&WIDTH=256"] }, 0.1, 0.1, 2)!
  assert.equal(new URL(w).searchParams.get("BBOX"), "0.00,0.00,20037508.34,20037508.34")
  assert.equal(eliTileThumb({ tiles: ["https://q/{quadkey}.jpg"] }, 0.1, -0.1, 3), "https://q/30.jpg")
})

test("ELI thumbnail: Paris, the index's own templates as the package hydrates them", () => {
  // IGN BD Ortho (TMS path, xyz rows), z14 -> z13.
  assert.equal(eliTileThumb({ tiles: ["https://data.geopf.fr/tms/1.0.0/ORTHOIMAGERY.ORTHOPHOTOS/{z}/{x}/{y}.jpeg"], minzoom: 0, maxzoom: 19 }, 2.35, 48.86, 14),
    "https://data.geopf.fr/tms/1.0.0/ORTHOIMAGERY.ORTHOPHOTOS/13/4149/2818.jpeg")
  // The map zoomed out past the layer's minimum zoom: its first level (BANO starts at 12).
  assert.equal(eliTileThumb({ tiles: ["https://a.layers.openstreetmap.fr/bano/{z}/{x}/{y}.png"], minzoom: 12, maxzoom: 20 }, 2.35, 48.86, 9),
    "https://a.layers.openstreetmap.fr/bano/12/2074/1409.png")
  // A "*" in the path (the French cadastre) is part of the address, kept.
  assert.equal(eliTileThumb({ tiles: ["https://tms.cadastre.openstreetmap.fr/*/tout/{z}/{x}/{y}.png"], minzoom: 2, maxzoom: 22 }, 2.35, 48.86, 14),
    "https://tms.cadastre.openstreetmap.fr/*/tout/13/4149/2818.png")
  // A WMS with no zoom range (EOX cloudless): one 256 px tile of the grid.
  const w = new URL(eliTileThumb({ tiles: ["https://tiles.maps.eox.at/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=s2cloudless-2020_3857&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}"] }, 2.35, 48.86, 14)!)
  const [x0, y0, x1, y1] = w.searchParams.get("BBOX")!.split(",").map(Number)
  assert.ok(Math.abs((x1 - x0) - 40075016.686 / 2 ** 13) < 0.05 && Math.abs((y1 - y0) - (x1 - x0)) < 0.05)
  const [mx, my] = [(2.35 * Math.PI / 180) * 6378137, Math.log(Math.tan(Math.PI / 4 + (48.86 * Math.PI / 180) / 2)) * 6378137]
  assert.ok(x0 <= mx && mx <= x1 && y0 <= my && my <= y1, "the tile holds the clicked point")
  // Plain http is asked over https (what a browser does with an http picture on an https page).
  assert.equal(eliTileThumb({ tiles: ["http://openptmap.de/tiles/{z}/{x}/{y}.png"], minzoom: 4, maxzoom: 17 }, 2.35, 48.86, 14), "https://openptmap.de/tiles/13/4149/2818.png")
})

test("ELI thumbnail: none for a keyed layer or an unknown placeholder", () => {
  assert.equal(eliTileThumb({ tiles: ["https://a/{z}/{x}/{y}?k={apikey}"], requiresKeys: ["apikey"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: ["https://a/{z}/{x}/{y}?k={apikey}"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: ["ftp://a/{z}/{x}/{y}"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: ["https://a/{z}/{x}/{y}?t={time}"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: [] }, 0, 0, 5), undefined)
})
