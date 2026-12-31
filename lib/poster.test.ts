// Run with: node scripts/test-lib.mjs lib/poster.test.ts
// The poster export's pure parts: paper to pixels, the layout, the frame, the
// scale, the scale bar, the plans of the pieces (top-down and as seen), the
// tiles a poster needs, and the files' bytes read back (PNG chunks, EXIF, the
// JPEG's segments, the PDF and its Info dictionary).
import test from "node:test"
import assert from "node:assert/strict"
import {
  PAPER_SIZES, POSTER_STYLES, paperMm, paperPixels, posterLayout, mercatorX, mercatorY, lngFromMercatorX, latFromMercatorY,
  clampFrame, reshapeFrame, frameFromCorners, frameCorners, frameCenter, frameGroundWidthM, mapScale, formatScale,
  niceScaleBar, formatCoordinates, creditsText, posterRenderPlan, posterPieces, posterSeenPlan, posterUprightPlan, seenHorizon, tileSourceNeed, tileNeedText,
  buildPosterPdf, jpegSize, CHUNK_MARGIN_PX, MAX_PIECE_CANVAS_PX, EARTH_CIRCUMFERENCE_M, crc32, pngChunks, pngText, pngWithMetadata,
  buildPosterExif, jpegWithMetadata, posterPdfInfo, pdfInfo, posterPngText, posterDescription, POSTER_MADE_WITH,
  posterCustomLayerPlan, posterNotices, boxMeetsFrame, frameBox, lngLatBox, unprintedKindOf, layerDrawnAt, isTellsSource, printModeAddress, rasterTileZoom, PRINT_MAX_RAY_PX,
  winAnsiBytes, helveticaWidth, pdfTextLayer, pdfTextLayerText, posterShareUrl, posterGeoref, worldFileNumbers, worldFile, pdfGeoViewport, posterSidecars, pngAuxXml, WEB_MERCATOR_WKT,
  paddedCentre, posterSlide, slidePadding, cameraMoved,
  type PosterFrame, type PosterMetadata,
} from "./poster.ts"

test("paper sizes in pixels", () => {
  assert.deepEqual(paperPixels("a4", "portrait", 300), { width: 2480, height: 3508 })
  assert.deepEqual(paperPixels("a2", "portrait", 300), { width: 4961, height: 7016 })
  assert.deepEqual(paperPixels("a1", "portrait", 150), { width: 3508, height: 4967 })
  assert.deepEqual(paperPixels("a1", "landscape", 300), { width: 9933, height: 7016 })
  assert.deepEqual(paperPixels("a3", "landscape", 150), { width: 2480, height: 1754 })
  assert.deepEqual(paperPixels("letter", "portrait", 300), { width: 2550, height: 3300 })
  assert.deepEqual(paperPixels("18x24", "landscape", 150), { width: 3600, height: 2700 })
  assert.deepEqual(paperPixels("sq30", "landscape", 300), { width: 3543, height: 3543 })
  assert.deepEqual(paperMm("50x70", "landscape"), { width: 700, height: 500 })
  assert.equal(PAPER_SIZES.length, 9)
  for (const p of PAPER_SIZES) assert.ok(p.widthMm <= p.heightMm, `${p.id} is stored portrait`)
})

test("the layout keeps the picture and the caption on the sheet, in whole pixels", () => {
  for (const paper of PAPER_SIZES) {
    for (const orientation of ["portrait", "landscape"] as const) {
      for (const dpi of [150, 300]) {
        for (const { id } of POSTER_STYLES) {
          const sheet = paperPixels(paper.id, orientation, dpi)
          const l = posterLayout(sheet, id)
          for (const r of [l.map, l.caption]) {
            for (const v of [r.x, r.y, r.width, r.height]) assert.ok(Number.isInteger(v), `${paper.id} ${id}: ${v}`)
            assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= sheet.width && r.y + r.height <= sheet.height, `${paper.id} ${orientation} ${id}`)
            assert.ok(r.width > 0 && r.height > 0)
          }
          assert.ok(l.caption.y >= l.map.y + l.map.height, "the caption is under the picture")
        }
      }
    }
  }
  const band = posterLayout({ width: 2480, height: 3508 }, "band")
  assert.deepEqual([band.map.x, band.map.y, band.map.width], [0, 0, 2480], "full bleed")
  assert.ok(posterLayout({ width: 2480, height: 3508 }, "margin").map.x > 0)
})

test("Mercator fractions and back", () => {
  assert.equal(mercatorX(0), 0.5)
  assert.ok(Math.abs(mercatorY(0) - 0.5) < 1e-12)
  assert.ok(Math.abs(mercatorY(85.0511287798) - 0) < 1e-6)
  for (const lat of [-70, -12.5, 0, 45.8326, 80]) assert.ok(Math.abs(latFromMercatorY(mercatorY(lat)) - lat) < 1e-9)
  assert.ok(Math.abs(lngFromMercatorX(mercatorX(6.8652)) - 6.8652) < 1e-12)
})

test("the frame: corners, resize with the aspect kept, reshape, limits", () => {
  const aspect = 210 / 297
  const frame: PosterFrame = { cx: 0.5, cy: 0.4, width: 0.01 }
  const c = frameCorners(frame, aspect)
  assert.ok(Math.abs((c.east - c.west) / (c.south - c.north) - aspect) < 1e-9)

  // Dragging the south-east corner further east: the width follows, the
  // north-west corner stays.
  const pulled = frameFromCorners({ x: c.west, y: c.north }, { x: c.west + 0.02, y: c.north + 0.001 }, aspect)
  assert.ok(Math.abs(pulled.width - 0.02) < 1e-12)
  const pc = frameCorners(pulled, aspect)
  assert.ok(Math.abs(pc.west - c.west) < 1e-12 && Math.abs(pc.north - c.north) < 1e-12)
  // Dragging towards the north-west of the anchor flips the frame over it.
  const flipped = frameFromCorners({ x: 0.5, y: 0.5 }, { x: 0.49, y: 0.49 }, 1)
  assert.deepEqual([flipped.cx, flipped.cy, flipped.width].map((v) => Number(v.toFixed(6))), [0.495, 0.495, 0.01])

  // Portrait to landscape: same centre, same diagonal.
  const turned = reshapeFrame(frame, aspect, 1 / aspect)
  assert.equal(turned.cx, frame.cx)
  assert.ok(Math.abs(turned.width * Math.hypot(1, aspect) - frame.width * Math.hypot(1, 1 / aspect)) < 1e-12)

  // Never taller than the world, never out of it.
  const huge = clampFrame({ cx: 0.5, cy: 0.01, width: 5 }, 0.5)
  assert.equal(huge.width, 0.5)
  assert.equal(huge.cy, 0.5)
  assert.deepEqual(frameCenter({ cx: 1.25, cy: 0.5, width: 0.1 }).lng, -90)
})

test("the map scale from the ground width and the print width", () => {
  // 5 km across 200 mm of paper.
  assert.equal(mapScale(5000, 200), 25000)
  // At the equator a frame of 1/1000 of the world is 40.075 km wide; at 60° N half that.
  assert.ok(Math.abs(frameGroundWidthM({ cx: 0.5, cy: 0.5, width: 0.001 }) - EARTH_CIRCUMFERENCE_M / 1000) < 1e-6)
  const at60 = frameGroundWidthM({ cx: 0.5, cy: mercatorY(60), width: 0.001 })
  assert.ok(Math.abs(at60 - EARTH_CIRCUMFERENCE_M / 2000) < 1e-3)
  assert.equal(formatScale(25000), "1:25\u202f000")
  assert.equal(formatScale(24871), "1:24\u202f900")
  assert.equal(formatScale(1234567), "1:1\u202f230\u202f000")
  assert.equal(formatScale(512), "1:512")
  assert.equal(formatScale(0), "1:?")
})

test("the scale bar is the longest round length that fits", () => {
  assert.deepEqual(niceScaleBar(1234), { meters: 1000, label: "1 km" })
  assert.deepEqual(niceScaleBar(4999), { meters: 2000, label: "2 km" })
  assert.deepEqual(niceScaleBar(5000), { meters: 5000, label: "5 km" })
  assert.deepEqual(niceScaleBar(999), { meters: 500, label: "500 m" })
  assert.deepEqual(niceScaleBar(73), { meters: 50, label: "50 m" })
  assert.deepEqual(niceScaleBar(260000), { meters: 200000, label: "200 km" })
  assert.deepEqual(niceScaleBar(0.3), { meters: 0.2, label: "20 cm" })
  assert.deepEqual(niceScaleBar(0), { meters: 0, label: "" })
  for (const max of [3, 17, 480, 9000, 123456]) {
    const { meters } = niceScaleBar(max)
    assert.ok(meters <= max && meters > max / 2.5, `${max} -> ${meters}`)
  }
})

test("coordinates and credits as text", () => {
  assert.equal(formatCoordinates(45.83263, 6.86517), "45.8326° N, 6.8652° E")
  assert.equal(formatCoordinates(-13.1631, -72.545), "13.1631° S, 72.5450° W")
  assert.equal(
    creditsText(["<a href=\"https://mapterhorn.com\">&copy; Mapterhorn</a>", "© OpenStreetMap  contributors", "<a href=\"https://mapterhorn.com\">&copy; Mapterhorn</a>", "Esri &amp; Maxar", ""]),
    "© Mapterhorn · © OpenStreetMap contributors · Esri & Maxar",
  )
})

test("the pieces: as few as the canvas allows, a canvas no larger than a piece and its margin", () => {
  for (const [picture, dpi] of [[{ width: 1091, height: 1404 }, 150], [{ width: 2182, height: 1280 }, 150], [{ width: 4366, height: 5608 }, 300], [{ width: 5198, height: 6740 }, 300], [{ width: 3543, height: 2870 }, 300]] as const) {
    const p = posterPieces(picture, dpi)
    assert.equal(p.pixelRatio, dpi / 96)
    // Whole CSS pixels that are whole device pixels.
    for (const v of [p.canvasCss.width, p.canvasCss.height, p.canvas.width, p.canvas.height]) assert.ok(Number.isInteger(v), `${v}`)
    assert.equal(p.canvasCss.width * p.pixelRatio, p.canvas.width)
    assert.equal(p.canvasCss.height * p.pixelRatio, p.canvas.height)
    assert.ok(p.canvas.width <= MAX_PIECE_CANVAS_PX && p.canvas.height <= MAX_PIECE_CANVAS_PX)
    // No gap, no overlap, every piece inside its canvas with the margin around it.
    let area = 0
    for (const c of p.pieces) {
      area += c.width * c.height
      assert.ok(c.width > 0 && c.height > 0 && c.x + c.width <= picture.width && c.y + c.height <= picture.height)
      assert.ok(c.width + 2 * CHUNK_MARGIN_PX <= p.canvas.width && c.height + 2 * CHUNK_MARGIN_PX <= p.canvas.height)
    }
    assert.equal(area, picture.width * picture.height)
    // The canvas is not wider than a piece, its margin and the rounding to whole CSS pixels (under 25 device pixels).
    assert.ok(p.canvas.width - (p.pieces[0].width + 2 * CHUNK_MARGIN_PX) < 25, `${p.canvas.width} for ${p.pieces[0].width}`)
    assert.ok(p.canvas.height - (p.pieces[0].height + 2 * CHUNK_MARGIN_PX) < 25)
  }
  // An A4 and an A3 at 150 dpi, an A3 at 300 dpi: one piece. An A2 at 300 dpi: four, a 50 x 70 cm: four.
  assert.equal(posterPieces({ width: 1091, height: 1404 }, 150).pieces.length, 1)
  assert.equal(posterPieces({ width: 2182, height: 1280 }, 150).pieces.length, 1)
  assert.equal(posterPieces({ width: 3087, height: 3998 }, 300).pieces.length, 2)
  assert.equal(posterPieces({ width: 4366, height: 5608 }, 300).pieces.length, 4)
  assert.equal(posterPieces({ width: 5198, height: 6740 }, 300).pieces.length, 4)
  // The A4's canvas is 1300 x 1625 px, not the 2000 x 2000 px of before: 2.1 Mpx of tiles to load instead of 4.
  assert.deepEqual(posterPieces({ width: 1091, height: 1404 }, 150).canvas, { width: 1300, height: 1625 })
  // A GPU with a smaller limit gets more, smaller pieces.
  const small = posterPieces({ width: 4366, height: 5608 }, 300, 2048)
  assert.ok(small.canvas.width <= 2048 && small.canvas.height <= 2048)
  assert.equal(small.pieces.length, 12)
})

test("pieces with a neighbour start on whole CSS pixels, so raster tiles are snapped alike in each", () => {
  for (const dpi of [150, 300]) for (const paper of ["a2", "a1", "50x70", "18x24"] as const) for (const style of ["margin", "band"] as const) {
    const map = posterLayout(paperPixels(paper, "portrait", dpi), style).map
    const plan = posterPieces(map, dpi)
    for (const p of plan.pieces) {
      assert.ok(Number.isInteger(p.x / plan.pixelRatio) && Number.isInteger(p.y / plan.pixelRatio), `${paper} ${dpi} ${style}: piece at ${p.x}, ${p.y}`)
      assert.ok(p.width + 2 * CHUNK_MARGIN_PX <= plan.canvas.width && p.height + 2 * CHUNK_MARGIN_PX <= plan.canvas.height)
      assert.ok(plan.canvas.width <= MAX_PIECE_CANVAS_PX && plan.canvas.height <= MAX_PIECE_CANVAS_PX)
    }
    // The pieces tile the picture exactly.
    assert.equal(plan.pieces.reduce((n, p) => n + p.width * p.height, 0), map.width * map.height)
  }
  // An A1 at 150 dpi: two pieces, the second 1975 px down (1264 CSS px), not 1965 (1257.6).
  const a1 = posterPieces(posterLayout(paperPixels("a1", "portrait", 150), "margin").map, 150)
  assert.deepEqual(a1.pieces.map((p) => p.y), [0, 1975])
})

test("the top-down plan puts the frame on the picture, piece by piece", () => {
  const frame: PosterFrame = { cx: mercatorX(6.8652), cy: mercatorY(45.8326), width: 0.0006 }
  for (const [picture, dpi] of [[{ width: 4961, height: 5800 }, 300], [{ width: 1240, height: 1400 }, 150], [{ width: 3508, height: 2000 }, 300]] as const) {
    const plan = posterRenderPlan(picture, dpi, frame)
    assert.equal(plan.tileDivisor, dpi === 300 ? 4 : 2)
    // The frame's width at the plan's zoom is the picture's width.
    assert.ok(Math.abs(512 * 2 ** plan.zoom * frame.width * plan.pixelRatio - picture.width) < 1e-6)
    // A piece's centre is where its canvas' centre falls in the frame.
    const c = frameCorners(frame, picture.width / picture.height)
    const perPixel = frame.width / picture.width
    for (const chunk of plan.chunks) {
      assert.ok(Math.abs(mercatorX(chunk.lng) - (c.west + (chunk.x - CHUNK_MARGIN_PX + plan.canvas.width / 2) * perPixel)) < 1e-12)
      assert.ok(Math.abs(mercatorY(chunk.lat) - (c.north + (chunk.y - CHUNK_MARGIN_PX + plan.canvas.height / 2) * perPixel)) < 1e-12)
    }
  }
  assert.equal(posterRenderPlan({ width: 1240, height: 1400 }, 150, frame).chunks.length, 1)
  assert.equal(posterRenderPlan({ width: 4961, height: 5800 }, 300, frame).chunks.length, 4)
})

test("the plan of a view as seen: one perspective cut in sub-frusta", () => {
  // A screen rectangle of 600 x 772 CSS px of a view 900 px tall, on an A4 picture at 150 dpi.
  const view = { height: 900, fov: 36.87 }
  const one = posterSeenPlan({ width: 1091, height: 1404 }, 150, { width: 600, height: 772 }, view)
  assert.equal(one.pieces.length, 1)
  assert.ok(Math.abs(one.magnification - 1091 / 1.5625 / 600) < 1e-12)
  assert.ok(Math.abs(2 ** one.zoomDelta - one.magnification) < 1e-12)
  // The camera's distance to the centre is the live one, magnified: (h / 2) / tan(fov / 2).
  const distance = (one.magnification * 900) / 2 / Math.tan((36.87 * Math.PI) / 360)
  assert.ok(Math.abs(one.canvasCss.height / 2 / Math.tan((one.fov * Math.PI) / 360) - distance) < 1e-6)
  // One piece: its canvas is centred on the picture up to the rounding of the canvas (under 8 CSS px).
  assert.ok(Math.abs(one.pieces[0].offset.x) < 8 && Math.abs(one.pieces[0].offset.y) < 8)

  // An A2 at 300 dpi: four pieces, each a sub-frustum of the same camera.
  const picture = { width: 4366, height: 5608 }
  const four = posterSeenPlan(picture, 300, { width: 600, height: (600 * 5608) / 4366 }, view)
  assert.equal(four.pieces.length, 4)
  const d4 = (four.magnification * 900) / 2 / Math.tan((36.87 * Math.PI) / 360)
  assert.ok(Math.abs(four.canvasCss.height / 2 / Math.tan((four.fov * Math.PI) / 360) - d4) < 1e-6)
  for (const p of four.pieces) {
    // The centre of perspective, from the piece's canvas centre, is the picture's centre.
    const canvasCentre = { x: (p.x - CHUNK_MARGIN_PX + four.canvas.width / 2) / four.pixelRatio, y: (p.y - CHUNK_MARGIN_PX + four.canvas.height / 2) / four.pixelRatio }
    assert.ok(Math.abs(canvasCentre.x + p.offset.x - picture.width / 2 / four.pixelRatio) < 1e-9)
    assert.ok(Math.abs(canvasCentre.y + p.offset.y - picture.height / 2 / four.pixelRatio) < 1e-9)
  }
  // The four shifts are symmetric: left and right pieces mirror each other up to the rounding of the canvas.
  assert.ok(four.pieces[0].offset.x > 0 && four.pieces[1].offset.x < 0 && four.pieces[0].offset.y > 0 && four.pieces[2].offset.y < 0)

  // The horizon: at 60 degrees of pitch it is tan(30) x 0.85 camera distances above the centre.
  const h = seenHorizon(60, one, view, 0.5)
  assert.ok(Math.abs(one.principalY - 386 * one.magnification * 1.5625) < 1e-9)
  assert.ok(Math.abs(h.horizonY - (one.principalY - distance * Math.tan(Math.PI / 6) * 0.85 * 1.5625)) < 1e-6)
  assert.ok(Math.abs(h.blendPx - 0.5 * one.magnification * 450 * 1.5625) < 1e-9)
  // Top-down the horizon is far above the picture.
  assert.ok(seenHorizon(0, one, view, 0.5).horizonY < -10000)
  // A rectangle off the view's centre of perspective: the same camera, the shifts moved with it.
  const off = posterSeenPlan({ width: 1091, height: 1404 }, 150, { width: 600, height: 772 }, view, undefined, { x: 100, y: 500 })
  assert.equal(off.fov, one.fov)
  assert.ok(Math.abs(off.pieces[0].offset.x - one.pieces[0].offset.x - (100 - 300) * one.magnification) < 1e-9)
  assert.ok(Math.abs(off.pieces[0].offset.y - one.pieces[0].offset.y - (500 - 386) * one.magnification) < 1e-9)
  assert.ok(Math.abs(off.principalY - 500 * one.magnification * 1.5625) < 1e-9)
})

test("the tiles a poster needs, and whether the source has the print's resolution", () => {
  // A frame of 1/1024 of the world on a 2048 px picture at 300 dpi: the map is at zoom 12 - log2(3.125) + ... = log2(2048 / 3.125 / (512 / 1024)).
  const frame: PosterFrame = { cx: 0.5 + 1 / 4096, cy: 0.4, width: 1 / 1024 }
  const picture = { width: 2048, height: 2048 }
  const zoom = Math.log2(2048 / 3.125 / (512 / 1024))
  // A 512 px DEM drawn with 128 px tiles: zoom 12.36 + 2 rounds to 12, where the frame is exactly 4 x 4 tiles... of zoom 12.
  const dem = tileSourceNeed(picture, frame, zoom, { printTileSize: 128, texels: 512, maxzoom: 14 })
  assert.equal(dem.zoom, 12)
  assert.equal(dem.tiles, 4 * 5)
  assert.equal(dem.atCeiling, false)
  // 2048 px over 4 tiles of 512 texels: one printed pixel per texel.
  assert.equal(dem.stretch, 1)
  assert.equal(tileNeedText("Terrain", dem, 300), "Terrain: 20 tiles at z12, matches 300 dpi")
  // The same source ending at z10: a quarter of the tiles across, enlarged 4 times.
  const capped = tileSourceNeed(picture, frame, zoom, { printTileSize: 128, texels: 512, maxzoom: 10 })
  assert.deepEqual([capped.zoom, capped.atCeiling, capped.stretch], [10, true, 4])
  assert.equal(capped.tiles, 2 * 2)
  assert.equal(tileNeedText("Terrain", capped, 300), "Terrain: 4 tiles at z10, the source ends at z10, so it is enlarged 4× (about 75 dpi)")
  // Imagery in 256 px tiles drawn with 128 px tiles: one zoom deeper than its texels need, 0.5 px per texel... of zoom 13.
  const imagery = tileSourceNeed(picture, frame, zoom, { printTileSize: 128, texels: 256, maxzoom: 19 })
  assert.deepEqual([imagery.zoom, imagery.stretch], [12, 2])
  assert.equal(tileNeedText("Imagery", imagery, 300), "Imagery: 20 tiles at z12, drawn at about 150 dpi (the source goes to z19)")
  // An estimate says so; a source that starts deeper than the print has nothing to draw.
  assert.equal(tileNeedText("Terrain", dem, 300, true), "Terrain: about 20 tiles at z12, matches 300 dpi")
  const none = tileSourceNeed(picture, frame, zoom, { printTileSize: 128, texels: 512, minzoom: 13, maxzoom: 14 })
  assert.equal(none.tiles, 0)
  assert.equal(tileNeedText("Terrain", none, 300), "Terrain: no tiles at z12, the source starts deeper")
  // A frame across the antimeridian counts its tiles on both sides.
  const across = tileSourceNeed({ width: 1024, height: 512 }, { cx: 1, cy: 0.5, width: 0.25 }, 3, { printTileSize: 512, texels: 512 })
  assert.equal(across.zoom, 3)
  assert.equal(across.tiles, 2 * 2)
})

test("the PDF is one well-formed page of the paper's size", () => {
  // The start of a JPEG: SOI, a JFIF segment, then a baseline frame header of 300 x 200.
  const jpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x2c, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
  assert.deepEqual(jpegSize(jpeg), { width: 300, height: 200 })
  assert.equal(jpegSize(Uint8Array.from([1, 2, 3])), null)

  const pdf = buildPosterPdf(jpeg, { width: 300, height: 200 }, { width: 297, height: 210 }, "Chamonix (été)")
  const text = Buffer.from(pdf).toString("latin1")
  assert.ok(text.startsWith("%PDF-1.4\n"))
  assert.ok(text.endsWith("%%EOF\n"))
  // A4 landscape: 297 mm = 841.89 pt, 210 mm = 595.276 pt.
  assert.match(text, /\/MediaBox \[0 0 841\.89 595\.276\]/)
  assert.match(text, /\/Width 300 \/Height 200 /)
  assert.match(text, /\/Filter \/DCTDecode \/Length 41 /)
  assert.match(text, /q 841\.89 0 0 595\.276 0 0 cm \/Im0 Do Q/)
  // The title, UTF-16BE: "Ch" then the rest.
  assert.ok(text.includes("/Title <FEFF00430068"))

  // startxref points at the table, and every entry at its object.
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1])
  assert.equal(text.slice(startxref, startxref + 9), "xref\n0 7\n")
  const entries = text.slice(startxref + 9).match(/\d{10} \d{5} [nf]\r\n/g)!
  assert.equal(entries.length, 7)
  assert.equal(entries[0], "0000000000 65535 f\r\n")
  entries.slice(1).forEach((e, i) => {
    const offset = Number(e.slice(0, 10))
    assert.equal(text.slice(offset, offset + `${i + 1} 0 obj\n`.length), `${i + 1} 0 obj\n`)
  })
  // The image stream holds the JPEG's bytes untouched.
  const at = text.indexOf("stream\n") + 7
  assert.deepEqual([...pdf.subarray(at, at + jpeg.length)], [...jpeg])
  assert.equal(text.slice(at + jpeg.length, at + jpeg.length + 10), "\nendstream")
  assert.match(text, /trailer\n<< \/Size 7 \/Root 1 0 R \/Info 6 0 R >>/)
})

const META: PosterMetadata = {
  title: "Chamonix (été)", subtitle: "Mont Blanc", credits: "© Mapterhorn · Esri, Maxar, Earthstar Geographics",
  shareUrl: "https://terrain-viewer.iconem.com/?lat=45.8326&lng=6.8652&zoom=11", center: { lat: 45.8326, lng: 6.8652 }, scale: 57400,
  imageryDate: "2021-06-12", sheet: "A4 portrait, 150 dpi", dpi: 150, created: new Date(Date.UTC(2026, 11, 26, 9, 30, 5)),
}

/** A TIFF directory read back: tag to its values (ASCII as a string, rationals as numbers). */
function readIfd(tiff: Uint8Array, at: number): Map<number, string | number[]> {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const out = new Map<number, string | number[]>()
  const n = view.getUint16(at, true)
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12
    const tag = view.getUint16(e, true), type = view.getUint16(e + 2, true), count = view.getUint32(e + 4, true)
    const size = [0, 1, 1, 2, 4, 8][type] * count
    const where = size > 4 ? view.getUint32(e + 8, true) : e + 8
    if (type === 2) out.set(tag, new TextDecoder().decode(tiff.subarray(where, where + count - 1)))
    else if (type === 5) out.set(tag, Array.from({ length: count }, (_, k) => view.getUint32(where + 8 * k, true) / view.getUint32(where + 8 * k + 4, true)))
    else out.set(tag, Array.from({ length: count }, (_, k) => (type === 3 ? view.getUint16(where + 2 * k, true) : type === 4 ? view.getUint32(where + 4 * k, true) : tiff[where + k])))
  }
  return out
}

function checkExif(exif: Uint8Array) {
  assert.deepEqual([...exif.subarray(0, 8)], [0x49, 0x49, 42, 0, 8, 0, 0, 0], "a little-endian TIFF whose directory is at 8")
  const main = readIfd(exif, 8)
  assert.match(main.get(0x010e) as string, /^Chamonix \(été\), Mont Blanc\. Centre 45\.8326° N, 6\.8652° E\. Scale 1:57 400\. Imagery of 2021-06-12\. A4 portrait, 150 dpi\. View: https:\/\/terrain-viewer\.iconem\.com\/\?lat=45\.8326/)
  assert.equal(main.get(0x0131), "Terrain Viewer (https://terrain-viewer.iconem.com)")
  assert.equal(main.get(0x8298), "© Mapterhorn · Esri, Maxar, Earthstar Geographics")
  assert.equal(main.get(0x0132), "2026:12:26 09:30:05")
  assert.deepEqual([main.get(0x011a), main.get(0x011b), main.get(0x0128)], [[150], [150], [2]])
  const gps = readIfd(exif, (main.get(0x8825) as number[])[0])
  assert.deepEqual([gps.get(1), gps.get(3)], ["N", "E"])
  const degrees = (v: number[]) => v[0] + v[1] / 60 + v[2] / 3600
  assert.ok(Math.abs(degrees(gps.get(2) as number[]) - 45.8326) < 1e-6)
  assert.ok(Math.abs(degrees(gps.get(4) as number[]) - 6.8652) < 1e-6)
}

test("the metadata of a PNG, read back: text chunks, the print resolution, EXIF", () => {
  // CRC-32 of "IEND" (the last chunk of every PNG) and of the standard check string.
  assert.equal(crc32(Uint8Array.from("IEND", (c) => c.charCodeAt(0))), 0xae426082)
  assert.equal(crc32(Uint8Array.from("123456789", (c) => c.charCodeAt(0))), 0xcbf43926)

  // The smallest PNG: a 1 x 1 transparent pixel.
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"))
  assert.deepEqual(pngChunks(png).map((c) => c.type), ["IHDR", "IDAT", "IEND"])
  const exif = buildPosterExif(META)
  const out = pngWithMetadata(png, { text: posterPngText(META), dpi: 150, exif })
  const chunks = pngChunks(out)
  // Everything new sits between the header and the pixels; the pixels are untouched.
  // (é, ©, · and ° are all Latin-1: plain tEXt chunks.)
  assert.deepEqual(chunks.map((c) => c.type), ["IHDR", "pHYs", "eXIf", "tEXt", "tEXt", "tEXt", "tEXt", "tEXt", "tEXt", "tEXt", "IDAT", "IEND"])
  // A text outside Latin-1 goes in an iTXt chunk, as UTF-8, and reads back whole.
  const wide = pngWithMetadata(png, { text: { Title: "Ōtautahi 東京 – 🗻" } })
  assert.deepEqual(pngChunks(wide).map((c) => c.type), ["IHDR", "iTXt", "IDAT", "IEND"])
  assert.equal(pngText(wide).Title, "Ōtautahi 東京 – 🗻")
  assert.deepEqual([...chunks.at(-2)!.data], [...pngChunks(png)[1].data])
  // Every chunk's CRC is right.
  for (let at = 8; at < out.length;) {
    const length = new DataView(out.buffer).getUint32(at)
    assert.equal(new DataView(out.buffer).getUint32(at + 8 + length), crc32(out.subarray(at + 4, at + 8 + length)))
    at += 12 + length
  }
  // 150 dpi is 5906 pixels per metre.
  const phys = new DataView(chunks[1].data.buffer, chunks[1].data.byteOffset, 9)
  assert.deepEqual([phys.getUint32(0), phys.getUint32(4), phys.getUint8(8)], [5906, 5906, 1])
  const text = pngText(out)
  assert.equal(text.Title, "Chamonix (été)")
  assert.equal(text.Software, "Terrain Viewer (https://terrain-viewer.iconem.com)")
  assert.equal(text.Source, META.shareUrl)
  assert.equal(text.Copyright, META.credits)
  assert.equal(text.Description, posterDescription(META))
  assert.equal(text["Creation Time"], "2026-12-26T09:30:05.000Z")
  assert.equal(text.Comment, POSTER_MADE_WITH)
  checkExif(chunks[2].data)

  // A tilted view has no scale and no imagery date to state; an untitled poster still has a title.
  const tilted = posterPngText({ ...META, title: "", subtitle: "", scale: null, imageryDate: null })
  assert.equal(tilted.Title, "Terrain Viewer poster")
  assert.match(tilted.Description, /^Centre 45\.8326° N, 6\.8652° E\. Tilted view, no single scale\. A4 portrait/)
  // The bytes come back as they were when they are not a PNG.
  assert.equal(pngWithMetadata(Uint8Array.of(1, 2, 3), { dpi: 150 }).length, 3)
})

test("the metadata of the PDF and of its JPEG, read back", () => {
  const jpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x2c, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
  const exif = buildPosterExif(META)
  const out = jpegWithMetadata(jpeg, { dpi: 300, exif })
  // The JFIF header now says 300 dots per inch.
  assert.deepEqual([...out.subarray(13, 18)], [1, 0x01, 0x2c, 0x01, 0x2c])
  // The EXIF segment follows the JFIF one, and the frame header is still found after it.
  assert.deepEqual([...out.subarray(20, 22)], [0xff, 0xe1])
  assert.equal((out[22] << 8) | out[23], exif.length + 8)
  assert.equal(String.fromCharCode(...out.subarray(24, 28)), "Exif")
  checkExif(out.subarray(30, 30 + exif.length))
  assert.deepEqual(jpegSize(out), { width: 300, height: 200 })
  assert.equal(out.length, jpeg.length + exif.length + 10)

  const info = posterPdfInfo(META)
  const pdf = buildPosterPdf(out, { width: 300, height: 200 }, { width: 297, height: 210 }, info)
  const back = pdfInfo(pdf)
  assert.equal(back.Title, "Chamonix (été)")
  assert.equal(back.Creator, "Terrain Viewer (https://terrain-viewer.iconem.com)")
  assert.equal(back.Producer, "Terrain Viewer poster export")
  assert.equal(back.Subject, `${posterDescription(META)} Credits: ${META.credits}`)
  assert.equal(back.Author, undefined)
  assert.equal(back.Keywords, "Terrain Viewer, map, poster, 45.8326° N, 6.8652° E, 1:57 400, imagery 2021-06-12")
  assert.match(Buffer.from(pdf).toString("latin1"), /\/CreationDate \(D:20261226093005Z\)/)
  // The JPEG in the PDF is the one with the EXIF.
  const text = Buffer.from(pdf).toString("latin1")
  assert.match(text, new RegExp(`/Filter /DCTDecode /Length ${out.length} `))
})

test("custom layers go under the same layer on the print as on screen", () => {
  const style = (id: string) => ({ id, custom: false })
  const live = (id: string) => ({ id, custom: true, printable: true })
  // Bottom first, as map.getLayersOrder() gives them.
  const plan = posterCustomLayerPlan([
    style("background"), style("basemap"), live("matcap-live"), style("slot-matcap"), style("hillshade"),
    live("phong-live"), style("slot-phong"), live("shadow-live"), style("slot-shadows"), style("labels"),
  ])
  // Top first: each `before` is in the print when its layer is added.
  assert.deepEqual(plan.add, [
    { id: "shadow-live", before: "slot-shadows" },
    { id: "phong-live", before: "slot-phong" },
    { id: "matcap-live", before: "slot-matcap" },
  ])
  assert.deepEqual(plan.skipped, [])
})

test("a custom layer under another one, on top of the style, or not printable", () => {
  const plan = posterCustomLayerPlan([
    { id: "basemap", custom: false },
    { id: "phong-live", custom: true, printable: true },
    { id: "landmarks-roofs", custom: true },
    { id: "shadow-live", custom: true, printable: true },
    { id: "labels", custom: false },
    { id: "landmarks-models", custom: true, printable: false },
    { id: "matcap-live", custom: true, printable: true },
  ])
  assert.deepEqual(plan.add, [
    // Nothing above it: on top of everything.
    { id: "matcap-live", before: undefined },
    { id: "shadow-live", before: "labels" },
    // Under the copy of the custom layer above it, not under the one left out.
    { id: "phong-live", before: "shadow-live" },
  ])
  assert.deepEqual(plan.skipped, ["landmarks-roofs", "landmarks-models"])
  assert.deepEqual(posterCustomLayerPlan([]), { add: [], skipped: [] })
  assert.deepEqual(posterCustomLayerPlan([{ id: "a", custom: false }]), { add: [], skipped: [] })
})

test("landmark models and a warped map with a copy are printed; roofs and trees are told", () => {
  // The live map with the Landmarks section on and an Allmaps overlay: the
  // models and the warped map hand a copy to the print (posterClone), the
  // roofs and the trees do not.
  const plan = posterCustomLayerPlan([
    { id: "basemap", custom: false },
    { id: "overlay-basemap-abc", custom: true, printable: true },
    { id: "labels", custom: false },
    { id: "landmarks-trees", custom: true, printable: false },
    { id: "landmarks-roofs", custom: true, printable: false },
    { id: "landmarks-models", custom: true, printable: true },
  ])
  assert.deepEqual(plan.add, [
    { id: "landmarks-models", before: undefined },
    { id: "overlay-basemap-abc", before: "labels" },
  ])
  assert.deepEqual(plan.skipped, ["landmarks-trees", "landmarks-roofs"])
  // Only what is left out is told: no notice for the models or the warped map.
  const frame = frameBox({ cx: mercatorX(2.35), cy: mercatorY(48.855), width: 0.0001 }, 1)
  const notices = posterNotices(frame, plan.skipped.map((id) => ({ kind: unprintedKindOf(id), boxes: [frame] })), 1)
  assert.deepEqual(notices.map((n) => n.kind), ["roofs", "trees"])
  assert.ok(!notices.some((n) => /models|Allmaps/.test(n.text)))
  // A models layer or a warped map with no copy (an older library) is still told.
  const old = posterCustomLayerPlan([{ id: "landmarks-models", custom: true }, { id: "overlay-basemap-abc", custom: true }])
  assert.deepEqual(posterNotices(frame, old.skipped.map((id) => ({ kind: unprintedKindOf(id), boxes: [frame] })), 1).map((n) => n.kind), ["landmarks", "warped"])
})

test("a notice for a layer the poster leaves out, only when something of it is in the frame", () => {
  // A top-down frame over Paris, about 4 km wide, in Mercator fractions.
  const frame = frameBox({ cx: mercatorX(2.35), cy: mercatorY(48.855), width: 0.0001 }, 1)
  const notreDame = lngLatBox([2.3488, 48.8525, 2.3508, 48.8535])
  const eiffel = lngLatBox([2.2936, 48.8576, 2.2955, 48.8590])
  // On, in the frame: told. On, out of the frame: not told. Off (not listed): not told.
  assert.deepEqual(posterNotices(frame, [{ kind: "landmarks", boxes: [eiffel, notreDame] }], 1), [{ kind: "landmarks", text: "3D landmark models are not printed" }])
  assert.deepEqual(posterNotices(frame, [{ kind: "landmarks", boxes: [eiffel] }], 1), [])
  assert.deepEqual(posterNotices(frame, [{ kind: "landmarks", boxes: [] }], 1), [])
  assert.deepEqual(posterNotices(frame, [], 1), [])
  // A warped map that only overlaps the frame's corner counts; one that stops short does not.
  assert.deepEqual(posterNotices(frame, [{ kind: "warped", boxes: [lngLatBox([2.30, 48.80, 2.3325, 48.8440])] }], 1).map((n) => n.text), ["Warped maps (Allmaps) are not printed"])
  assert.deepEqual(posterNotices(frame, [{ kind: "warped", boxes: [lngLatBox([2.30, 48.80, 2.3315, 48.8440])] }], 1), [])
  // A candidate is a point.
  const point = (lng: number, lat: number) => lngLatBox([lng, lat, lng, lat])
  assert.deepEqual(posterNotices(frame, [{ kind: "tells", boxes: [point(2.36, 48.85)] }], 1).map((n) => n.text), ["Tells candidates are not printed"])
  assert.deepEqual(posterNotices(frame, [{ kind: "tells", boxes: [point(2.36, 48.9)] }], 1), [])
  // Several kinds: one notice each, in a fixed order, the same text once.
  assert.deepEqual(posterNotices(frame, [
    { kind: "tells", boxes: [point(2.35, 48.855)] }, { kind: "warped", boxes: [notreDame] }, { kind: "warped", boxes: [notreDame] },
    { kind: "trees", boxes: [notreDame] }, { kind: "roofs", boxes: [eiffel] }, { kind: "landmarks", boxes: [notreDame] },
  ], 1).map((n) => n.kind), ["landmarks", "trees", "warped", "tells"])
  // A custom layer of unknown place is always told, by its id.
  assert.deepEqual(posterNotices(frame, [{ kind: "other", boxes: [], id: "my-layer" }], 1), [{ kind: "other", text: "Layer “my-layer” is not printed" }])
  // Bounds not known yet (NaN): nothing.
  assert.deepEqual(posterNotices(frame, [{ kind: "warped", boxes: [{ minX: NaN, minY: 0, maxX: 1, maxY: 1 }] }], 1), [])
})

test("the frame meets a box on another copy of the world, and across the antimeridian", () => {
  const fiji = lngLatBox([177, -19, -179, -16])
  assert.ok(fiji.maxX > 1)
  // A frame dragged past 180° E (cx above 1), and one west of 180° W.
  assert.ok(boxMeetsFrame(frameBox({ cx: mercatorX(180.5), cy: mercatorY(-17.5), width: 0.002 }, 1), fiji, 1))
  assert.ok(boxMeetsFrame(frameBox({ cx: mercatorX(-179.5), cy: mercatorY(-17.5), width: 0.002 }, 1), fiji, 1))
  assert.ok(boxMeetsFrame(frameBox({ cx: mercatorX(2.35) + 2, cy: mercatorY(48.855), width: 0.0001 }, 1), lngLatBox([2.34, 48.85, 2.36, 48.86]), 1))
  assert.ok(!boxMeetsFrame(frameBox({ cx: mercatorX(170), cy: mercatorY(-17.5), width: 0.002 }, 1), fiji, 1))
  // The screen does not wrap: a box a screen away is out.
  const screen = { minX: 400, minY: 100, maxX: 1000, maxY: 900 }
  assert.ok(boxMeetsFrame(screen, { minX: 990, minY: 890, maxX: 1200, maxY: 1000 }))
  assert.ok(!boxMeetsFrame(screen, { minX: 1001, minY: 100, maxX: 1200, maxY: 900 }))
  assert.ok(!boxMeetsFrame(screen, { minX: 500, minY: 901, maxX: 600, maxY: 950 }))
})

test("the kind of a layer the print cannot copy, and the detector's sources", () => {
  assert.equal(unprintedKindOf("landmarks-models"), "landmarks")
  assert.equal(unprintedKindOf("landmarks-roofs"), "roofs")
  assert.equal(unprintedKindOf("landmarks-trees"), "trees")
  assert.equal(unprintedKindOf("overlay-basemap-abc"), "warped")
  assert.equal(unprintedKindOf("my-layer"), "other")
  assert.ok(isTellsSource("tellsSource") && isTellsSource("tellsSourceUnfiltered") && isTellsSource("tellsSourceFrozen"))
  assert.ok(!isTellsSource("terrainSource") && !isTellsSource(undefined))
})

test("the tile zoom of a raster source at a map zoom", () => {
  assert.equal(rasterTileZoom(12.6, 512), 13)
  assert.equal(rasterTileZoom(13.7, 512), 14)
  assert.equal(rasterTileZoom(13.7, 256), 15)
  assert.equal(rasterTileZoom(13.7, 128), 16)
  assert.equal(rasterTileZoom(13.7, 128, 0, 14), 14, "no deeper than the source")
  assert.equal(rasterTileZoom(2, 512, 5), 5)
  assert.equal(rasterTileZoom(-3, 512), 0)
})

test("radii counted in tile pixels cover the same ground on tiles a zoom or two deeper", () => {
  const dem = "terrarium/512/https%3A%2F%2Ftiles.example%2F%7Bz%7D%2F%7Bx%7D%2F%7By%7D.png/{z}/{x}/{y}"
  // Sky view and openness: the ray doubles per zoom, up to the print's limit.
  assert.equal(printModeAddress(`svf://${dem}?r=8&precision=fast`, 1), `svf://${dem}?r=16&precision=fast`)
  assert.equal(printModeAddress(`svf://${dem}?r=8&precision=fast&compute=webgl2`, 2), `svf://${dem}?r=32&precision=fast&compute=webgl2`)
  assert.equal(printModeAddress(`openness://${dem}?r=32&mode=negative&precision=precise`, 2), `openness://${dem}?r=128&mode=negative&precision=precise`)
  assert.equal(printModeAddress(`openness://${dem}?r=32&mode=positive&precision=fast`, 5), `openness://${dem}?r=${PRINT_MAX_RAY_PX}&mode=positive&precision=fast`)
  // Local dominance: both radii.
  assert.equal(printModeAddress(`local-dominance://${dem}?rmin=8&rmax=32`, 1), `local-dominance://${dem}?rmin=16&rmax=64`)
  // The LRM's pyramid: one level more per zoom; its radii in metres stay.
  assert.equal(printModeAddress(`lrm://${dem}?k=4`, 2), `lrm://${dem}?k=6`)
  assert.equal(printModeAddress(`lrm://${dem}?k=6`, 3), `lrm://${dem}?k=8`)
  assert.equal(printModeAddress(`lrm://${dem}?g=8,18,35&w=0.45,0.35,0.2`, 2), `lrm://${dem}?g=8,18,35&w=0.45,0.35,0.2`)
  // The shadow tiles are left alone: their protocol drops a light or a radius that is not the live map's.
  assert.equal(printModeAddress(`shadow://110/14/256/${dem}`, 1), `shadow://110/14/256/${dem}`)
  // The upstream's own address is not read: a `k=` or `r=` in it stays.
  const odd = "terrarium/512/https%3A%2F%2Ftiles.example%2F%7Bz%7D.png%3Fk%3D3%26r%3D9/{z}/{x}/{y}"
  assert.equal(printModeAddress(`svf://${odd}?r=8&precision=fast`, 1), `svf://${odd}?r=16&precision=fast`)
})

test("an address is left alone when the zoom is the same or the mode has no radius in pixels", () => {
  const dem = "terrarium/512/x/{z}/{x}/{y}"
  for (const address of [`svf://${dem}?r=8&precision=fast`, `lrm://${dem}?k=4`, `shadow://110/14/256/${dem}`]) assert.equal(printModeAddress(address, 0), address)
  for (const address of [`slope://${dem}`, `tpi://${dem}`, `matcap://${dem}?r=30`, "https://tiles.example/{z}/{x}/{y}.png?r=8", `cog://x?k=2`]) {
    assert.equal(printModeAddress(address, 2), address)
  }
  // A print coarser than the screen: the radius shrinks, never under a pixel or a level.
  assert.equal(printModeAddress(`svf://${dem}?r=8&precision=fast`, -1), `svf://${dem}?r=4&precision=fast`)
  assert.equal(printModeAddress(`svf://${dem}?r=2&precision=fast`, -3), `svf://${dem}?r=1&precision=fast`)
  assert.equal(printModeAddress(`lrm://${dem}?k=2`, -3), `lrm://${dem}?k=1`)
})

// A frame over Chamonix on an A3 portrait with a white margin, 150 dpi.
const geoSheet = paperPixels("a3", "portrait", 150)
const geoLayout = posterLayout(geoSheet, "margin")
const geoFrame: PosterFrame = { cx: mercatorX(6.8652), cy: mercatorY(45.8326), width: 0.0004 }

test("the georeference of a top-down poster: the picture's edges in Web Mercator metres", () => {
  const geo = posterGeoref(geoFrame, geoLayout)
  const half = (0.0004 * EARTH_CIRCUMFERENCE_M) / 2
  // EPSG:3857 by its textbook formula: x = R λ, y = R ln tan(π/4 + φ/2), R = 6 378 137 m.
  const R = 6378137, rad = Math.PI / 180
  assert.ok(Math.abs((geo.west + geo.east) / 2 - R * 6.8652 * rad) < 1e-6, String((geo.west + geo.east) / 2))
  assert.ok(Math.abs((geo.north + geo.south) / 2 - R * Math.log(Math.tan(Math.PI / 4 + (45.8326 * rad) / 2))) < 1e-6, String((geo.north + geo.south) / 2))
  assert.ok(Math.abs(geo.east - geo.west - 2 * half) < 1e-6)
  // The picture's shape is the frame's: square pixels.
  assert.ok(Math.abs((geo.north - geo.south) / geoLayout.map.height - (geo.east - geo.west) / geoLayout.map.width) < 1e-9)
  assert.deepEqual(geo.map, geoLayout.map)
  // A frame on another copy of the world comes back between 180° W and 180° E.
  const far = posterGeoref({ ...geoFrame, cx: geoFrame.cx + 2 }, geoLayout)
  assert.ok(Math.abs(far.west - geo.west) < 1e-3)
})

test("the world file: square pixels, no rotation, the centre of the sheet's first pixel", () => {
  const geo = posterGeoref(geoFrame, geoLayout)
  const [a, d, b, e, c, f] = worldFileNumbers(geo)
  const res = (geo.east - geo.west) / geoLayout.map.width
  assert.ok(Math.abs(a - res) < 1e-12 && Math.abs(e + res) < 1e-9)
  assert.equal(d, 0); assert.equal(b, 0)
  // Pixel (col, row) has its centre at (c + a * col, f + e * row): the map
  // picture's first pixel starts half a pixel before, on the frame's north-west corner.
  const m = geoLayout.map
  assert.ok(Math.abs(c + a * (m.x - 0.5) - geo.west) < 1e-6)
  assert.ok(Math.abs(f + e * (m.y - 0.5) - geo.north) < 1e-6)
  assert.ok(Math.abs(c + a * (m.x + m.width - 0.5) - geo.east) < 1e-6)
  assert.ok(Math.abs(f + e * (m.y + m.height - 0.5) - geo.south) < 1e-6)
  // Full bleed: the picture starts at the sheet's corner.
  const band = posterLayout(geoSheet, "band")
  const bandGeo = posterGeoref(geoFrame, band)
  const w = worldFileNumbers(bandGeo)
  assert.ok(Math.abs(w[4] - (bandGeo.west + w[0] / 2)) < 1e-6 && Math.abs(w[5] - (bandGeo.north - w[0] / 2)) < 1e-6)
  const lines = worldFile(geo).trim().split("\n")
  assert.equal(lines.length, 6)
  assert.deepEqual(lines.map(Number), [a, d, b, e, c, f])
  const files = posterSidecars("Chamonix_poster.png", geo)
  assert.deepEqual(Object.keys(files), ["Chamonix_poster.pgw", "Chamonix_poster.prj", "Chamonix_poster.png.aux.xml"])
  assert.equal(files["Chamonix_poster.prj"], WEB_MERCATOR_WKT)
  assert.match(pngAuxXml(), /<SRS[^>]*>PROJCS\[&quot;WGS 84 \/ Pseudo-Mercator&quot;/)
  assert.ok(!/[()\\]/.test(WEB_MERCATOR_WKT), "the WKT goes as it is in a PDF string")
})

test("the PDF's viewport: the picture's box on the page and its corners in degrees", () => {
  const geo = posterGeoref(geoFrame, geoLayout)
  const page = { width: 841.89, height: 1190.551 }
  const vp = pdfGeoViewport(geo, page)
  const m = geoLayout.map
  // Lower-left and upper-right, y up, in points.
  assert.ok(Math.abs(vp.bbox[0] - (m.x / geoSheet.width) * page.width) < 1e-9)
  assert.ok(Math.abs(vp.bbox[3] - (1 - m.y / geoSheet.height) * page.height) < 1e-9)
  assert.ok(vp.bbox[0] < vp.bbox[2] && vp.bbox[1] < vp.bbox[3])
  assert.ok(Math.abs((vp.bbox[2] - vp.bbox[0]) / (vp.bbox[3] - vp.bbox[1]) - m.width / m.height) < 1e-3)
  // South-west, north-west, north-east, south-east as latitude then longitude.
  const c = frameCorners(geoFrame, m.width / m.height)
  const want = [
    latFromMercatorY(c.south), lngFromMercatorX(c.west), latFromMercatorY(c.north), lngFromMercatorX(c.west),
    latFromMercatorY(c.north), lngFromMercatorX(c.east), latFromMercatorY(c.south), lngFromMercatorX(c.east),
  ]
  vp.gpts.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `GPTS ${i}: ${v} for ${want[i]}`))
  assert.deepEqual(vp.lpts, [0, 0, 0, 1, 1, 1, 1, 0])
  assert.ok(Math.abs((vp.gpts[0] + vp.gpts[2]) / 2 - 45.8326) < 0.01 && Math.abs((vp.gpts[1] + vp.gpts[5]) / 2 - 6.8652) < 1e-6)
})

test("a geospatial PDF carries the viewport; a poster as seen has none", () => {
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
  const text = (pdf: Uint8Array) => Array.from(pdf, (ch) => String.fromCharCode(ch)).join("")
  const plain = text(buildPosterPdf(jpeg, geoSheet, { width: 297, height: 420 }, { Title: "Chamonix" }))
  assert.ok(!plain.includes("/VP") && !plain.includes("/Measure") && plain.startsWith("%PDF-1.4"))
  const bytes = buildPosterPdf(jpeg, geoSheet, { width: 297, height: 420 }, { Title: "Chamonix" }, posterGeoref(geoFrame, geoLayout))
  const geo = text(bytes)
  assert.match(geo, /\/VP \[ << \/Type \/Viewport \/Name \(Map\) \/BBox \[[\d. ]+\] \/Measure 7 0 R >> \]/)
  assert.match(geo, /7 0 obj\n<< \/Type \/Measure \/Subtype \/GEO \/Bounds \[0 0 0 1 1 1 1 0\] \/GPTS \[[\d. -]+\] \/LPTS \[0 0 0 1 1 1 1 0\] \/GCS 8 0 R/)
  assert.match(geo, /8 0 obj\n<< \/Type \/PROJCS \/EPSG 3857 \/WKT \(PROJCS\[/)
  assert.match(geo, /\/Size 9 \/Root 1 0 R \/Info 6 0 R/)
  assert.equal(pdfInfo(bytes).Title, "Chamonix")
  // Every object where the cross-reference table says.
  const xref = Number(/startxref\n(\d+)/.exec(geo)![1])
  const offsets = [...geo.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map((mm) => Number(mm[1]))
  assert.equal(offsets.length, 8)
  offsets.forEach((o, i) => assert.ok(geo.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`))
})

test("a layer outside its zoom range draws nothing on the print", () => {
  // OpenFreeMap Liberty's shaded relief: a raster layer that ends at zoom 7.
  assert.equal(layerDrawnAt({ maxzoom: 7 }, 13.1), false)
  assert.equal(layerDrawnAt({ maxzoom: 7 }, 6.9), true)
  assert.equal(layerDrawnAt({ maxzoom: 7 }, 7), false)
  assert.equal(layerDrawnAt({ minzoom: 14 }, 13.9), false)
  assert.equal(layerDrawnAt({ minzoom: 14 }, 14), true)
  assert.equal(layerDrawnAt({}, 3), true)
})

// ------------------------------------------------- the PDF's text layer

test("WinAnsi bytes: Latin-1 as it is, Windows-1252's own, look-alikes, the rest dropped", () => {
  const str = (t: string) => winAnsiBytes(t).map((b) => b.toString(16).padStart(2, "0")).join(" ")
  assert.equal(str("Az~"), "41 7a 7e")
  assert.equal(str("été © 45.8326° N · ×"), "e9 74 e9 20 a9 20 34 35 2e 38 33 32 36 b0 20 4e 20 b7 20 d7")
  assert.equal(str("… – — ’ € ™ œ"), "85 20 96 20 97 20 92 20 80 20 99 20 9c")
  // The scale's narrow no-break space, a no-break space, a tab: spaces.
  assert.equal(str("1:25\u202f000\u00a0m\tx"), "31 3a 32 35 20 30 30 30 20 6d 20 78")
  // Outside the encoding: without its accent, a look-alike, or nothing.
  assert.equal(str("Łódź Kraków ń ș"), "4c f3 64 7a 20 4b 72 61 6b f3 77 20 6e 20 73")
  assert.equal(str("48°51′24″ → ﬁn"), "34 38 b0 35 31 27 32 34 22 20 2d 3e 20 66 69 6e")
  assert.equal(str("富士山 Fuji 🗻 Ελλάδα"), "20 46 75 6a 69 20 20")
  assert.equal(str("a\u00adb\u0301\u0000"), "61 62")
  for (const b of winAnsiBytes("Żółć 日本 \u{1f600} ĀāŐő ½ ﬃ")) assert.ok(b >= 0x20 && b <= 0xff && b !== 0x7f)
})

test("Helvetica widths", () => {
  assert.equal(helveticaWidth(winAnsiBytes(" ")), 278)
  assert.equal(helveticaWidth(winAnsiBytes("Hello")), 722 + 556 + 222 + 222 + 556)
  assert.equal(helveticaWidth(winAnsiBytes("é©…")), 556 + 737 + 1000)
  // Every code the encoder can give has a width.
  for (let b = 0x20; b <= 0xff; b++) {
    const defined = ![0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d].includes(b)
    if (defined) assert.ok(helveticaWidth([b]) > 0, `code ${b.toString(16)}`)
  }
})

test("the text layer: invisible, each piece at its place, its size and its drawn width", () => {
  // An A4 at 150 dpi: 1240 x 1754 px on 595.276 x 841.89 pt, 0.48 pt per px.
  const image = { width: 1240, height: 1754 }, page = { width: 595.276, height: 841.89 }
  const layer = pdfTextLayer([{ text: "Mont ", x: 100, y: 1600, size: 50, width: 140 }, { text: "Blanc", x: 240, y: 1600, size: 50, width: 130 }], image, page)
  const lines = layer.trim().split("\n")
  assert.equal(lines[0], "BT 3 Tr")
  assert.equal(lines.at(-1), "ET")
  const piece = /^\/F1 ([\d.]+) Tf ([\d.]+) Tz 1 0 0 1 ([\d.]+) ([\d.]+) Tm <([0-9A-F]+)> Tj$/
  const [, size, stretch, x, y, hex] = piece.exec(lines[1])!.map(Number) as unknown as number[]
  const k = 595.276 / 1240
  assert.ok(Math.abs(size - 50 * k) < 0.01)
  assert.ok(Math.abs(x - 100 * k) < 0.01)
  // Up from the page's bottom.
  assert.ok(Math.abs(y - (1754 - 1600) * (841.89 / 1754)) < 0.01)
  assert.equal(piece.exec(lines[1])![5], "4D6F6E7420")
  assert.ok(Number.isNaN(hex))
  // Stretched so that Helvetica's own width becomes the drawn one.
  const natural = (helveticaWidth(winAnsiBytes("Mont ")) / 1000) * size
  assert.ok(Math.abs((natural * stretch) / 100 - 140 * k) < 0.05)
  assert.match(lines[2], piece)
  // Nothing to write: no layer. A piece with no character left, or no width, is skipped.
  assert.equal(pdfTextLayer([], image, page), "")
  assert.equal(pdfTextLayer([{ text: "富士山", x: 1, y: 1, size: 10, width: 30 }, { text: "a", x: 1, y: 1, size: 10, width: 0 }, { text: "a", x: NaN, y: 1, size: 10, width: 5 }], image, page), "")
})

test("a PDF with a text layer: a font named, not embedded; the same objects before it", () => {
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
  const ascii = (bytes: Uint8Array) => Array.from(bytes, (c) => String.fromCharCode(c)).join("")
  const image = { width: 1240, height: 1754 }, pageMm = { width: 210, height: 297 }
  const runs = [
    { text: "Kraków ", x: 80, y: 1500, size: 46, width: 190 }, { text: "(Łódź) \\ 富士", x: 270, y: 1500, size: 46, width: 200 },
    { text: "1:25\u202f000", x: 1000, y: 1600, size: 13, width: 60 }, { text: "© OpenStreetMap…", x: 80, y: 1700, size: 11, width: 150 },
  ]
  const plain = ascii(buildPosterPdf(jpeg, image, pageMm, { Title: "Kraków" }))
  assert.ok(!plain.includes("/Font") && !plain.includes(" Tj"))
  const bytes = buildPosterPdf(jpeg, image, pageMm, { Title: "Kraków" }, null, runs)
  const pdf = ascii(bytes)
  assert.match(pdf, /\/Resources << \/XObject << \/Im0 4 0 R >> \/Font << \/F1 7 0 R >> >>/)
  assert.match(pdf, /7 0 obj\n<< \/Type \/Font \/Subtype \/Type1 \/BaseFont \/Helvetica \/Encoding \/WinAnsiEncoding >>/)
  assert.ok(!pdf.includes("/FontFile") && !pdf.includes("/FontDescriptor"))
  assert.match(pdf, /\/Im0 Do Q\nBT 3 Tr\n/)
  assert.deepEqual(pdfTextLayerText(bytes), ["Kraków ", "(Lódz) \\ ", "1:25 000", "© OpenStreetMap…"])
  assert.equal(pdfInfo(bytes).Title, "Kraków")
  // The content stream's stated length is its true length, and every offset of the table points at its object.
  const stream = /5 0 obj\n<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream/.exec(pdf)!
  assert.equal(Number(stream[1]), stream[2].length)
  const xref = Number(/startxref\n(\d+)/.exec(pdf)![1])
  assert.equal(pdf.slice(xref, xref + 4), "xref")
  const offsets = Array.from(pdf.slice(xref).matchAll(/(\d{10}) 00000 n/g), (m) => Number(m[1]))
  assert.equal(offsets.length, 7)
  offsets.forEach((o, i) => assert.equal(pdf.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`))
  assert.match(pdf, /\/Size 8 \/Root 1 0 R \/Info 6 0 R/)
  // Only plain ASCII in the text layer, whatever was written.
  assert.ok(/^[\x20-\x7e\n]*$/.test(stream[2]))
  // Geospatial: the georeference keeps objects 7 and 8, the font is 9.
  const frame: PosterFrame = { cx: 0.519, cy: 0.357, width: 0.0002 }
  const layout = posterLayout(image, "margin")
  const geo = ascii(buildPosterPdf(jpeg, image, pageMm, { Title: "Kraków" }, posterGeoref(frame, layout), runs))
  assert.match(geo, /\/Font << \/F1 9 0 R >> >> \/Contents 5 0 R \/VP \[ << \/Type \/Viewport/)
  assert.match(geo, /\/Measure 7 0 R/)
  assert.match(geo, /7 0 obj\n<< \/Type \/Measure/)
  assert.match(geo, /8 0 obj\n<< \/Type \/PROJCS/)
  assert.match(geo, /9 0 obj\n<< \/Type \/Font/)
  assert.match(geo, /\/Size 10 /)
})

// ------------------------------- things that stand up on a top-down poster

test("a top-down poster with standing things: the screen's camera, whatever the paper and the resolution", () => {
  // The screen: 900 px high at zoom 17.2, MapLibre's field of view. Its camera is
  // 1350 screen pixels from the ground (462 m at Notre-Dame's latitude).
  const live = { zoom: 17.2, height: 900, fov: 36.87 }
  const liveDistance = live.height / 2 / Math.tan((live.fov * Math.PI) / 360)
  const frame: PosterFrame = { cx: 0.50653, cy: 0.35218, width: 0.0000075 }
  for (const [paper, orientation, dpi] of [["a4", "landscape", 150], ["a4", "landscape", 300], ["a3", "landscape", 300], ["a2", "portrait", 150], ["a1", "portrait", 300], ["letter", "portrait", 150]] as const) {
    const picture = posterLayout(paperPixels(paper, orientation, dpi), "margin").map
    const print = posterRenderPlan(picture, dpi, frame)
    const plan = posterUprightPlan(picture, dpi, print, live)
    // The camera's distance to the ground, read from a piece's canvas and its field of view,
    // in the print map's CSS pixels; brought to the screen's zoom it is the screen's.
    const distance = plan.canvasCss.height / 2 / Math.tan((plan.fov * Math.PI) / 360)
    assert.ok(Math.abs(distance * 2 ** (live.zoom - print.zoom) - liveDistance) < 1e-6 * liveDistance, `${paper} ${dpi}: ${distance * 2 ** (live.zoom - print.zoom)} against ${liveDistance}`)
    // What the print map's own camera gave: nearer the ground when the canvas is lower than the screen at that zoom.
    const own = plan.canvasCss.height / 2 / Math.tan((live.fov * Math.PI) / 360)
    if (paper === "a4") assert.ok(own * 2 ** (live.zoom - print.zoom) < 0.6 * liveDistance)
    // The same pieces as the top-down plan, and one centre of perspective for all:
    // each piece's shift, brought back to the picture, is the same point.
    assert.deepEqual(plan.pieces.map(({ x, y, width, height }) => ({ x, y, width, height })), print.chunks.map(({ x, y, width, height }) => ({ x, y, width, height })))
    for (const piece of plan.pieces) {
      const cx = (piece.offset.x + (piece.x - CHUNK_MARGIN_PX + plan.canvas.width / 2) / plan.pixelRatio) * plan.pixelRatio
      const cy = (piece.offset.y + (piece.y - CHUNK_MARGIN_PX + plan.canvas.height / 2) / plan.pixelRatio) * plan.pixelRatio
      assert.ok(Math.abs(cx - picture.width / 2) < 1e-6 && Math.abs(cy - picture.height / 2) < 1e-6)
    }
  }
})

test("a top-down poster with standing things: the camera over the point the screen's is over", () => {
  const live = { zoom: 17.2, height: 900, fov: 36.87 }
  const picture = { width: 1606, height: 874 }
  const print = { zoom: 18 }
  // The view's centre a third of the way across the picture: a tower there stands straight.
  const plan = posterUprightPlan(picture, 150, print, live, undefined, { x: 0.18, y: 0.6 })
  assert.deepEqual(plan.under, { x: 0.18, y: 0.6 })
  const piece = plan.pieces[0]
  const cx = (piece.offset.x + (piece.x - CHUNK_MARGIN_PX + plan.canvas.width / 2) / plan.pixelRatio) * plan.pixelRatio
  const cy = (piece.offset.y + (piece.y - CHUNK_MARGIN_PX + plan.canvas.height / 2) / plan.pixelRatio) * plan.pixelRatio
  assert.ok(Math.abs(cx - 0.18 * picture.width) < 1e-6 && Math.abs(cy - 0.6 * picture.height) < 1e-6)
  // A frame left far from the view: no further than one picture away. No number: the middle.
  assert.deepEqual(posterUprightPlan(picture, 150, print, live, undefined, { x: -40, y: 7 }).under, { x: -1, y: 2 })
  assert.deepEqual(posterUprightPlan(picture, 150, print, live, undefined, { x: NaN, y: 0.5 }).under, { x: 0.5, y: 0.5 })
  assert.deepEqual(posterUprightPlan(picture, 150, print, live).under, { x: 0.5, y: 0.5 })
})

test("the link of a top-down poster opens its frame, not the screen the export was made on", () => {
  // The view was at Notre-Dame, tilted and turned; the frame is over the Louvre.
  const frame: PosterFrame = { cx: mercatorX(2.3376), cy: mercatorY(48.8606), width: 0.00002 }
  const link = new URL(posterShareUrl("https://terrain-viewer.iconem.com/?viewMode=3d&lat=48.853&lng=2.3499&zoom=17.2&pitch=55&bearing=-30&showLandmarks=true", frame, 1440))
  assert.equal(link.searchParams.get("lat"), "48.86060")
  assert.equal(link.searchParams.get("lng"), "2.33760")
  // The frame takes six tenths of the screen: 864 px of 512 x 2^zoom x 0.00002.
  assert.ok(Math.abs(512 * 2 ** Number(link.searchParams.get("zoom")) * frame.width - 864) < 5)
  assert.equal(link.searchParams.get("pitch"), null)
  assert.equal(link.searchParams.get("bearing"), null)
  assert.equal(link.searchParams.get("viewMode"), "3d")
  assert.equal(link.searchParams.get("showLandmarks"), "true")
  // A frame dragged onto another copy of the world: a longitude between 180 W and 180 E.
  assert.equal(new URL(posterShareUrl("https://x.test/?lat=1", { ...frame, cx: frame.cx + 1 }, 1440)).searchParams.get("lng"), "2.33760")
  assert.equal(posterShareUrl("not an address", frame, 1440), "not an address")
})

test("the slide under the frame: the padding that puts the camera's centre at the frame's middle", () => {
  // A 1440 x 900 window, the sidebar open on the right (372 px), the poster panel on the left (376 px).
  const size = { width: 1440, height: 900 }
  const base = { top: 0, bottom: 0, left: 0, right: 372 }
  assert.deepEqual(paddedCentre(size, base), { x: 534, y: 450 })
  // The frame in the middle of the room beside the panel, a little above the middle (the caption is below).
  const frameCentre = { x: (376 + 1440 - 372) / 2, y: 431.5 }
  const slide = posterSlide(size, base, frameCentre)
  assert.deepEqual(slide, { x: 188, y: -18.5 })
  const padding = slidePadding(base, slide)
  assert.deepEqual(padding, { top: 0, bottom: 37, left: 376, right: 372 })
  assert.deepEqual(paddedCentre(size, padding), frameCentre)
  // No slide, no change; the same object, so nothing is eased.
  assert.equal(slidePadding(base, null), base)
  assert.deepEqual(slidePadding(base, { x: 0, y: 0 }), base)
  // Whatever the frame's place, the centre lands on it and no side goes under its base.
  for (const centre of [{ x: 100, y: 100 }, { x: 1300, y: 800 }, { x: 534, y: 450 }, { x: 720.25, y: 12.75 }]) {
    for (const b of [base, { top: 10, bottom: 180, left: 40, right: 0 }]) {
      const p = slidePadding(b, posterSlide(size, b, centre))
      const got = paddedCentre(size, p)
      assert.ok(Math.abs(got.x - centre.x) < 1e-9 && Math.abs(got.y - centre.y) < 1e-9)
      assert.ok(p.left >= b.left && p.right >= b.right && p.top >= b.top && p.bottom >= b.bottom)
    }
  }
  // The sidebar closing moves the frame and the base centre alike: the slide stays, one ease.
  const closed = { ...base, right: 0 }
  assert.deepEqual(posterSlide(size, closed, { x: (376 + 1440) / 2, y: 431.5 }), slide)
  // A phone: the frame goes under the panel, in the view's middle; nothing slides.
  assert.deepEqual(posterSlide({ width: 390, height: 800 }, { top: 0, bottom: 0, left: 0, right: 0 }, { x: 195, y: 400 }), { x: 0, y: 0 })
})

test("the map was moved while the poster panel was open, or not", () => {
  const at = { lng: 2.3499, lat: 48.853, zoom: 16, bearing: 0, pitch: 0 }
  assert.equal(cameraMoved(at, { ...at }), false)
  // Half a pixel at zoom 16 (a pixel is 360 / (512 * 2^16) degrees of longitude).
  const px = 360 / (512 * 2 ** 16)
  assert.equal(cameraMoved(at, { ...at, lng: at.lng + 0.5 * px }), false)
  assert.equal(cameraMoved(at, { ...at, lng: at.lng + 2 * px }), true)
  // A pixel north is fewer degrees than a pixel east, by the latitude's cosine.
  assert.equal(cameraMoved(at, { ...at, lat: at.lat + 2 * px * Math.cos((at.lat * Math.PI) / 180) }), true)
  assert.equal(cameraMoved(at, { ...at, lat: at.lat + 0.5 * px * Math.cos((at.lat * Math.PI) / 180) }), false)
  assert.equal(cameraMoved(at, { ...at, zoom: 16.02 }), true)
  assert.equal(cameraMoved(at, { ...at, zoom: 16.001 }), false)
  assert.equal(cameraMoved(at, { ...at, pitch: 0.2 }), true)
  assert.equal(cameraMoved(at, { ...at, bearing: 0.2 }), true)
  // A bearing of 180 and -180 is one bearing; the date line is one meridian.
  assert.equal(cameraMoved({ ...at, bearing: 180 }, { ...at, bearing: -180 }), false)
  assert.equal(cameraMoved({ ...at, lng: 180 }, { ...at, lng: -180 }), false)
})
