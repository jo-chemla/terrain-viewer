// Run with: node scripts/test-lib.mjs lib/poster.test.ts
// The poster export's pure parts: paper to pixels, the layout, the frame, the
// scale, the scale bar, the chunk plan and the PDF bytes.
import test from "node:test"
import assert from "node:assert/strict"
import {
  PAPER_SIZES, POSTER_STYLES, paperMm, paperPixels, posterLayout, mercatorX, mercatorY, lngFromMercatorX, latFromMercatorY,
  clampFrame, reshapeFrame, frameFromCorners, frameCorners, frameCenter, frameGroundWidthM, mapScale, formatScale,
  niceScaleBar, formatCoordinates, creditsText, posterRenderPlan, buildPosterPdf, jpegSize, CHUNK_CANVAS_PX, CHUNK_MARGIN_PX,
  EARTH_CIRCUMFERENCE_M, type PosterFrame,
} from "./poster.ts"

test("paper sizes in pixels", () => {
  assert.deepEqual(paperPixels("a4", "portrait", 300), { width: 2480, height: 3508 })
  assert.deepEqual(paperPixels("a2", "portrait", 300), { width: 4961, height: 7016 })
  assert.deepEqual(paperPixels("a3", "landscape", 150), { width: 2480, height: 1754 })
  assert.deepEqual(paperPixels("letter", "portrait", 300), { width: 2550, height: 3300 })
  assert.deepEqual(paperPixels("18x24", "landscape", 150), { width: 3600, height: 2700 })
  assert.deepEqual(paperPixels("sq30", "landscape", 300), { width: 3543, height: 3543 })
  assert.deepEqual(paperMm("50x70", "landscape"), { width: 700, height: 500 })
  assert.equal(PAPER_SIZES.length, 8)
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

test("the render plan covers the picture exactly, chunk by chunk", () => {
  const frame: PosterFrame = { cx: mercatorX(6.8652), cy: mercatorY(45.8326), width: 0.0006 }
  for (const [picture, dpi] of [[{ width: 4961, height: 5800 }, 300], [{ width: 1240, height: 1400 }, 150], [{ width: 3508, height: 2000 }, 300]] as const) {
    const plan = posterRenderPlan(picture, dpi, frame)
    assert.equal(plan.pixelRatio, dpi / 96)
    assert.ok(Number.isInteger(plan.canvasCss), "a whole number of CSS pixels")
    assert.equal(plan.canvasCss * plan.pixelRatio, CHUNK_CANVAS_PX)
    assert.equal(plan.tileDivisor, dpi === 300 ? 4 : 2)
    // The frame's width at the plan's zoom is the picture's width.
    assert.ok(Math.abs(512 * 2 ** plan.zoom * frame.width * plan.pixelRatio - picture.width) < 1e-6)
    // No gap, no overlap.
    let area = 0
    for (const c of plan.chunks) {
      area += c.width * c.height
      assert.ok(c.width > 0 && c.height > 0 && c.x + c.width <= picture.width && c.y + c.height <= picture.height)
      assert.ok(c.width <= CHUNK_CANVAS_PX - 2 * CHUNK_MARGIN_PX)
    }
    assert.equal(area, picture.width * picture.height)
    // A chunk's centre is where its canvas' centre falls in the frame.
    const first = plan.chunks[0]
    const inner = CHUNK_CANVAS_PX - 2 * CHUNK_MARGIN_PX
    assert.ok(Math.abs(mercatorX(first.lng) - (frame.cx - frame.width / 2 + (inner / 2 / picture.width) * frame.width)) < 1e-12)
    const c = frameCorners(frame, picture.width / picture.height)
    assert.ok(Math.abs(mercatorY(first.lat) - (c.north + (inner / 2 / picture.width) * frame.width)) < 1e-12)
  }
  assert.equal(posterRenderPlan({ width: 1240, height: 1400 }, 150, frame).chunks.length, 1)
  assert.equal(posterRenderPlan({ width: 4961, height: 5800 }, 300, frame).chunks.length, 12)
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
