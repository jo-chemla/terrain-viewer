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

test("ELI thumbnail: none for a keyed layer, plain http or an unknown placeholder", () => {
  assert.equal(eliTileThumb({ tiles: ["https://a/{z}/{x}/{y}?k={apikey}"], requiresKeys: ["apikey"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: ["http://a/{z}/{x}/{y}"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: ["https://a/{z}/{x}/{y}?t={time}"] }, 0, 0, 5), undefined)
  assert.equal(eliTileThumb({ tiles: [] }, 0, 0, 5), undefined)
})
