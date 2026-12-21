// Writes the fixtures of the format tests (run once; the files are kept in
// the repository so the tests need neither network nor GDAL):
//   node packages/maplibre-dem-formats/test/fixtures/make-fixtures.mjs
//
// - wms-64.tif, wms-drift-64.tif, wms-128.tif, sparse-64.tif: what a WMS,
//   a WCS or an ImageServer answers for one tile, as Float32 GeoTIFF, with
//   a -9999 no-data value, its smear, NaN cells and a +3.4e38 patch.
// - cog-3857.tif, cog-4326.tif: small tiled GeoTIFFs with one overview.
// - mosaic.vrt and vrt-a.tif, vrt-b.tif: a two-file VRT with a no-data value.
// - mesh-*.terrain: quantized-mesh tiles (a regular grid of triangles).
// The LERC tile is written by make-lerc-fixture.py (Esri's encoder).
import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const SHORT = 3, LONG = 4, ASCII = 2, DOUBLE = 12
const SIZE = { [SHORT]: 2, [LONG]: 4, [ASCII]: 1, [DOUBLE]: 8 }

/** A little-endian TIFF of several images. Each: `tags` (tag, type, values;
 *  a string for ASCII) and `blocks` (the strips or tiles, Uint8Array, or
 *  null for a block the file does not hold: offset and byte count 0).
 *  The offsets tag (273 or 324) and the byte counts tag (279 or 325) are
 *  filled in here. */
function tiff(images) {
  const enc = new TextEncoder()
  const laid = images.map((img) => {
    const tiled = img.tags.some((t) => t[0] === 322)
    const tags = [...img.tags, [tiled ? 324 : 273, LONG, img.blocks.map(() => 0)], [tiled ? 325 : 279, LONG, img.blocks.map((b) => (b ? b.byteLength : 0))]]
      .map(([tag, type, values]) => ({ tag, type, values: typeof values === "string" ? Array.from(enc.encode(values + "\0")) : values }))
      .sort((a, b) => a.tag - b.tag)
    return { tags, blocks: img.blocks, offsetsTag: tiled ? 324 : 273 }
  })
  // Layout: header, then per image its IFD, its out-of-line values, its blocks.
  let cursor = 8
  for (const img of laid) {
    img.ifdAt = cursor
    cursor += 2 + img.tags.length * 12 + 4
    for (const t of img.tags) {
      const bytes = t.values.length * SIZE[t.type]
      if (bytes > 4) { cursor += cursor % 2; t.at = cursor; cursor += bytes }
    }
    cursor += (4 - (cursor % 4)) % 4
    const offsets = []
    for (const b of img.blocks) { offsets.push(b ? cursor : 0); if (b) cursor += b.byteLength }
    img.tags.find((t) => t.tag === img.offsetsTag).values = offsets
    cursor += (4 - (cursor % 4)) % 4
  }
  const buffer = new ArrayBuffer(cursor)
  const view = new DataView(buffer), bytes = new Uint8Array(buffer)
  view.setUint8(0, 0x49); view.setUint8(1, 0x49); view.setUint16(2, 42, true); view.setUint32(4, 8, true)
  const put = (t, at) => t.values.forEach((v, i) => {
    if (t.type === SHORT) view.setUint16(at + i * 2, v, true)
    else if (t.type === LONG) view.setUint32(at + i * 4, v, true)
    else if (t.type === ASCII) view.setUint8(at + i, v)
    else view.setFloat64(at + i * 8, v, true)
  })
  laid.forEach((img, k) => {
    view.setUint16(img.ifdAt, img.tags.length, true)
    img.tags.forEach((t, i) => {
      const at = img.ifdAt + 2 + i * 12
      view.setUint16(at, t.tag, true); view.setUint16(at + 2, t.type, true); view.setUint32(at + 4, t.values.length, true)
      if (t.at != null) { view.setUint32(at + 8, t.at, true); put(t, t.at) } else put(t, at + 8)
    })
    view.setUint32(img.ifdAt + 2 + img.tags.length * 12, laid[k + 1]?.ifdAt ?? 0, true)
    const offsets = img.tags.find((t) => t.tag === img.offsetsTag).values
    img.blocks.forEach((b, i) => { if (b) bytes.set(b, offsets[i]) })
  })
  return bytes
}

const f32bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

/** GeoKeyDirectory of EPSG:3857 (projected) or EPSG:4326 (geographic). */
const geoKeys = (epsg) => epsg === 4326
  ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326]
  : [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg]

/** The tags of a Float32 image over `bbox` ([minX, minY, maxX, maxY]). */
function floatTags(width, height, bbox, epsg, nodata, extra = []) {
  const tags = [
    [256, LONG, [width]], [257, LONG, [height]], [258, SHORT, [32]], [259, SHORT, [1]], [262, SHORT, [1]],
    [277, SHORT, [1]], [284, SHORT, [1]], [339, SHORT, [3]],
    [33550, DOUBLE, [(bbox[2] - bbox[0]) / width, (bbox[3] - bbox[1]) / height, 0]],
    [33922, DOUBLE, [0, 0, 0, bbox[0], bbox[3], 0]],
    [34735, SHORT, geoKeys(epsg)],
    ...extra,
  ]
  if (nodata != null) tags.push([42113, ASCII, String(nodata)])
  return tags
}
const stripped = (data, width, height, bbox, epsg, nodata) =>
  tiff([{ tags: [...floatTags(width, height, bbox, epsg, nodata), [278, LONG, [height]]], blocks: [f32bytes(data)] }])

/** A tiled image's blocks: `tile` px a side, row by row; `skip(tx, ty)` true leaves a block out. */
function tileBlocks(data, width, height, tile, skip = () => false) {
  const blocks = []
  for (let ty = 0; ty < Math.ceil(height / tile); ty++) for (let tx = 0; tx < Math.ceil(width / tile); tx++) {
    if (skip(tx, ty)) { blocks.push(null); continue }
    const out = new Float32Array(tile * tile)
    for (let r = 0; r < tile; r++) for (let c = 0; c < tile; c++) {
      const x = tx * tile + c, y = ty * tile + r
      out[r * tile + c] = x < width && y < height ? data[y * width + x] : 0
    }
    blocks.push(f32bytes(out))
  }
  return blocks
}
const tiledTags = (tile) => [[322, LONG, [tile]], [323, LONG, [tile]]]

// --- The ground: a function of Web Mercator metres, so every file and every
// zoom shows the same relief.
const R = 6378137, HALF = Math.PI * R
function ground(mx, my) {
  const u = mx / 1000, v = my / 1000
  return 1200 + 400 * Math.sin(u * 0.9) * Math.cos(v * 0.7) + 150 * Math.sin(u * 3.1 + v * 2.3) + 12 * Math.sin(u * 17) * Math.sin(v * 13)
}
function tileBbox(z, x, y) {
  const span = (2 * HALF) / 2 ** z
  return [-HALF + x * span, HALF - (y + 1) * span, -HALF + (x + 1) * span, HALF - y * span]
}
/** Row by row from the north-west, pixel centres. */
function sample(width, height, bbox, f) {
  const out = new Float32Array(width * height)
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
    out[r * width + c] = f(bbox[0] + ((c + 0.5) / width) * (bbox[2] - bbox[0]), bbox[3] - ((r + 0.5) / height) * (bbox[3] - bbox[1]), c / width, r / height)
  }
  return out
}

// The tile every WMS fixture answers: 12/2130/1454 (the Alps).
export const WMS_TILE = [12, 2130, 1454]
const wmsBbox = tileBbox(...WMS_TILE)
/** The ground with what a real server leaves in it: a -9999 block, its
 *  smear along the block's edge, NaN cells, a float-max patch, a lake bed
 *  below sea level (real, must survive a floor of -20). */
function wmsGround(mx, my, fx, fy) {
  if (fx > 0.6 && fy < 0.3) return -9999
  if (fx > 0.55 && fy < 0.35) return [-9374, -5000, -1000, -100, -50, -30][Math.floor((fx * 977 + fy * 613) % 6)]
  if (fx < 0.1 && fy > 0.85) return NaN
  if (fx > 0.9 && fy > 0.9) return 3.4028234663852886e38
  if (Math.hypot(fx - 0.3, fy - 0.6) < 0.08) return -7.5
  return ground(mx, my)
}
const grow = ([a, b, c, d], k) => [a - (c - a) * k, b - (d - b) * k * 0.6, c + (c - a) * k * 0.4, d + (d - b) * k]

const files = {
  "wms-64.tif": stripped(sample(64, 64, wmsBbox, wmsGround), 64, 64, wmsBbox, 3857, -9999),
  // A server that answered a larger extent than asked (5 % and less, uneven).
  "wms-drift-64.tif": stripped(sample(64, 64, grow(wmsBbox, 0.05), (mx, my) => {
    const fx = (mx - wmsBbox[0]) / (wmsBbox[2] - wmsBbox[0]), fy = (wmsBbox[3] - my) / (wmsBbox[3] - wmsBbox[1])
    return wmsGround(mx, my, fx, fy)
  }), 64, 64, grow(wmsBbox, 0.05), 3857, -9999),
  "wms-128.tif": stripped(sample(128, 128, wmsBbox, wmsGround), 128, 128, wmsBbox, 3857, -9999),
  // Tiled, the north-east block missing (offset and byte count 0), no no-data tag.
  "sparse-64.tif": tiff([{ tags: [...floatTags(64, 64, wmsBbox, 3857, null), ...tiledTags(32)], blocks: tileBlocks(sample(64, 64, wmsBbox, ground), 64, 64, 32, (tx, ty) => tx === 1 && ty === 0) }]),
}

// A COG over four zoom-12 tiles (2130..2131 x 1454..1455) and a margin, in
// Web Mercator, 128 px, with a 64 px overview; NaN in a corner.
{
  const a = tileBbox(12, 2130, 1454), b = tileBbox(12, 2131, 1455)
  const span = a[2] - a[0]
  const bbox = [a[0] - span * 0.1, b[1] + span * 0.3, b[2] - span * 0.4, a[3] + span * 0.1]
  const f = (mx, my, fx, fy) => (fx > 0.8 && fy > 0.8 ? NaN : ground(mx, my))
  const full = sample(128, 128, bbox, f), half = sample(64, 64, bbox, f)
  files["cog-3857.tif"] = tiff([
    { tags: [...floatTags(128, 128, bbox, 3857, "nan"), ...tiledTags(64)], blocks: tileBlocks(full, 128, 128, 64) },
    { tags: [[256, LONG, [64]], [257, LONG, [64]], [258, SHORT, [32]], [259, SHORT, [1]], [262, SHORT, [1]], [277, SHORT, [1]], [284, SHORT, [1]], [339, SHORT, [3]], [254, LONG, [1]], ...tiledTags(64)], blocks: tileBlocks(half, 64, 64, 64) },
  ])
  // The same ground in degrees (rows evenly spaced in latitude), -9999 where it has none.
  const lon = (mx) => (mx / HALF) * 180, lat = (my) => (Math.atan(Math.exp((my / HALF) * Math.PI)) * 360) / Math.PI - 90
  const mercX = (lo) => (lo / 180) * HALF, mercY = (la) => (Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)) / Math.PI) * HALF
  const deg = [lon(bbox[0]), lat(bbox[1]), lon(bbox[2]), lat(bbox[3])]
  files["cog-4326.tif"] = tiff([{ tags: [...floatTags(112, 80, deg, 4326, -9999), ...tiledTags(64)], blocks: tileBlocks(sample(112, 80, deg, (lo, la, fx, fy) => (fx < 0.15 && fy < 0.2 ? -9999 : ground(mercX(lo), mercY(la)))), 112, 80, 64) }])
}

// A VRT of two files side by side in Web Mercator, 96 px each, over the WMS
// tile and its eastern neighbour; -9999 is the mosaic's no-data value.
{
  const a = tileBbox(12, 2130, 1454), b = tileBbox(12, 2131, 1454)
  const f = (mx, my, fx, fy) => (fy > 0.75 && fx > 0.5 ? -9999 : ground(mx, my))
  files["vrt-a.tif"] = stripped(sample(96, 96, a, f), 96, 96, a, 3857, -9999)
  files["vrt-b.tif"] = stripped(sample(96, 96, b, (mx, my, fx, fy) => (fx < 0.2 ? NaN : ground(mx, my) + 5)), 96, 96, b, 3857, -9999)
  const px = (a[2] - a[0]) / 96
  files["mosaic.vrt"] = new TextEncoder().encode(`<VRTDataset rasterXSize="192" rasterYSize="96">
  <SRS>EPSG:3857</SRS>
  <GeoTransform>${a[0]}, ${px}, 0, ${a[3]}, 0, ${-px}</GeoTransform>
  <VRTRasterBand dataType="Float32" band="1">
    <NoDataValue>-9999</NoDataValue>
    <SimpleSource>
      <SourceFilename relativeToVRT="1">vrt-a.tif</SourceFilename>
      <SourceBand>1</SourceBand>
      <SrcRect xOff="0" yOff="0" xSize="96" ySize="96" />
      <DstRect xOff="0" yOff="0" xSize="96" ySize="96" />
    </SimpleSource>
    <ComplexSource>
      <SourceFilename relativeToVRT="1">vrt-b.tif</SourceFilename>
      <SourceBand>1</SourceBand>
      <SrcRect xOff="0" yOff="0" xSize="96" ySize="96" />
      <DstRect xOff="96" yOff="0" xSize="96" ySize="96" />
      <NODATA>-9999</NODATA>
    </ComplexSource>
  </VRTRasterBand>
</VRTDataset>
`)
}

// Quantized-mesh tiles (quantized-mesh-1.0): a regular grid of (side + 1)²
// vertices over one geographic tile, heights from `height(lon, lat)`.
function quantizedMesh(level, col, row, side, height) {
  // Vertices are numbered by first use, which the high-water mark encoding of the indices needs.
  const n = side + 1
  const order = new Map()
  const tris = []
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1
    for (const v of [a, b, c, b, d, c]) { if (!order.has(v)) order.set(v, order.size); tris.push(order.get(v)) }
  }
  const span = 360 / 2 ** (level + 1)
  const west = -180 + col * span, south = -90 + row * span
  const count = order.size
  const us = new Array(count), vs = new Array(count), hs = new Array(count)
  let min = Infinity, max = -Infinity
  for (const [grid, k] of order) {
    const i = grid % n, j = Math.floor(grid / n)
    us[k] = Math.round((i / side) * 32767); vs[k] = Math.round((j / side) * 32767)
    hs[k] = height(west + (i / side) * span, south + (j / side) * span)
    min = Math.min(min, hs[k]); max = Math.max(max, hs[k])
  }
  const zig = (v) => ((v << 1) ^ (v >> 31)) & 0xffff
  const buffer = new ArrayBuffer(88 + 4 + count * 6 + 4 + tris.length * 2 + 16), view = new DataView(buffer)
  let at = 24
  view.setFloat32(at, min, true); view.setFloat32(at + 4, max, true); at = 88
  view.setUint32(at, count, true); at += 4
  for (const list of [us, vs, hs.map((h) => Math.round(((h - min) / (max - min || 1)) * 32767))]) {
    let prev = 0
    for (const value of list) { view.setUint16(at, zig(value - prev), true); at += 2; prev = value }
  }
  view.setUint32(at, tris.length / 3, true); at += 4
  let highest = 0
  for (const index of tris) { view.setUint16(at, highest - index, true); at += 2; if (index === highest) highest++ }
  return new Uint8Array(buffer)
}
{
  const mercX = (lo) => (lo / 180) * HALF, mercY = (la) => (Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)) / Math.PI) * HALF
  const h = (lo, la) => ground(mercX(lo), mercY(la))
  // The geographic tiles under the Web Mercator tile 12/2130/1454 at level 12
  // (z - 1 + the default detail offset 1), and one at level 11 for the
  // fallback to a coarser level.
  const [w, s, e, n] = (() => { const b = tileBbox(...WMS_TILE); const lon = (mx) => (mx / HALF) * 180, lat = (my) => (Math.atan(Math.exp((my / HALF) * Math.PI)) * 360) / Math.PI - 90; return [lon(b[0]), lat(b[1]), lon(b[2]), lat(b[3])] })()
  for (const level of [12, 11]) {
    const span = 360 / 2 ** (level + 1)
    for (let col = Math.floor((w + 180) / span); col <= Math.floor((e - 1e-9 + 180) / span); col++) {
      for (let row = Math.floor((s + 90) / span); row <= Math.floor((n - 1e-9 + 90) / span); row++) {
        files[`mesh-${level}-${col}-${row}.terrain`] = quantizedMesh(level, col, row, level === 12 ? 12 : 6, h)
      }
    }
  }
}

for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(here, name), bytes)
  console.log(`${name}: ${bytes.byteLength} bytes`)
}
