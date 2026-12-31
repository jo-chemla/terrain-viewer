// Checks that need no network: the geometry helpers, the marks' addresses,
// and find_areas on a recorded synthetic terrain with a known answer
// (fixtures/flat-patch.mjs). Run by `pnpm test` before the live checks.
import assert from "node:assert/strict"
import { normalizeMarks, maskGroups, traceGroup, simplifyRing, ringArea2, rewind, bboxOf, fitBox, MARK_LIMITS } from "./geo.mjs"
import { pack, unpack, marksUrl, marksText, marksDataUrl, INLINE_CHARS, PLACEHOLDER_ORIGIN } from "./marks.mjs"

/** RFC 7946, as far as a reader depends on it: positions are [longitude,
 *  latitude] in range, lines have two positions, rings are closed, have
 *  four, and follow the right-hand rule (outer counter-clockwise, holes
 *  clockwise). Returns the number of positions. */
export function assertValidGeoJson(fc, what = "GeoJSON") {
  assert.equal(fc.type, "FeatureCollection", what)
  let positions = 0
  const pos = (c) => { assert.ok(Array.isArray(c) && c.length === 2 && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90, `${what}: position ${JSON.stringify(c)}`); positions++ }
  const geom = (g) => {
    if (g.type === "Point") pos(g.coordinates)
    else if (g.type === "MultiPoint") g.coordinates.forEach(pos)
    else if (g.type === "LineString") { assert.ok(g.coordinates.length >= 2, `${what}: a line of one position`); g.coordinates.forEach(pos) }
    else if (g.type === "MultiLineString") g.coordinates.forEach((l) => geom({ type: "LineString", coordinates: l }))
    else if (g.type === "Polygon") {
      g.coordinates.forEach((ring, i) => {
        ring.forEach(pos)
        assert.ok(ring.length >= 4, `${what}: a ring of ${ring.length} positions`)
        assert.deepEqual(ring[0], ring[ring.length - 1], `${what}: an open ring`)
        assert.ok(i === 0 ? ringArea2(ring) > 0 : ringArea2(ring) < 0, `${what}: ring ${i} is wound the wrong way`)
      })
    } else if (g.type === "MultiPolygon") g.coordinates.forEach((p) => geom({ type: "Polygon", coordinates: p }))
    else if (g.type === "GeometryCollection") g.geometries.forEach(geom)
    else assert.fail(`${what}: geometry type ${g.type}`)
  }
  for (const f of fc.features) { assert.equal(f.type, "Feature"); assert.ok(f.properties && typeof f.properties === "object"); geom(f.geometry) }
  return positions
}

if (process.argv[1]?.endsWith("test-offline.mjs")) {
  // ── Marks: what a model sends, made valid ────────────────────────────────
  {
    // A clockwise, open ring with a third coordinate and too many decimals; a hole wound the same way.
    const { collection } = normalizeMarks({
      geojson: { type: "FeatureCollection", features: [
        { type: "Feature", properties: { name: "Zone", nested: { no: 1 }, n: 3 }, geometry: { type: "Polygon", coordinates: [[[0, 0, 5], [0, 2], [2, 2], [2.00000049, 0]], [[0.5, 0.5], [0.5, 1], [1, 1], [1, 0.5], [0.5, 0.5]]] } },
        { type: "Feature", properties: { site: "S1" }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] } },
      ] },
      points: [{ lat: 45.9763, lng: 7.6586, label: "Summit" }], color: "#e11d48", labelProperty: "site",
    })
    assertValidGeoJson(collection, "marks")
    const [zone, lines, point] = collection.features
    assert.deepEqual(zone.geometry.coordinates[0], [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], "closed, counter-clockwise, 2D, six decimals")
    assert.ok(ringArea2(zone.geometry.coordinates[1]) < 0, "the hole is clockwise")
    assert.deepEqual(zone.properties, { name: "Zone", n: 3, label: "Zone", color: "#e11d48" })
    assert.equal(lines.properties.label, "S1"); assert.equal(point.properties.label, "Summit")
    assert.deepEqual(point.geometry.coordinates, [7.6586, 45.9763], "longitude first")
    assert.deepEqual(bboxOf(collection), [0, 0, 7.6586, 45.9763])
    // A bare geometry and a single Feature are taken too.
    assert.equal(normalizeMarks({ geojson: { type: "Point", coordinates: [1, 2] } }).collection.features.length, 1)
    assert.equal(normalizeMarks({ geojson: { type: "Feature", properties: null, geometry: { type: "LineString", coordinates: [[1, 2], [3, 4]] } } }).collection.features.length, 1)
    // Refusals that say what to change.
    assert.throws(() => normalizeMarks({ geojson: { type: "Point", coordinates: [45.9, 120] } }), /latitude 120 is outside.*\[longitude, latitude\]/)
    assert.throws(() => normalizeMarks({ geojson: { type: "Point", coordinates: [200, 10] } }), /longitude 200/)
    assert.throws(() => normalizeMarks({ geojson: { type: "Polygon", coordinates: [[[0, 0], [1, 1]]] } }), /at least 3 positions/)
    assert.throws(() => normalizeMarks({ geojson: { type: "Topology" } }), /is not GeoJSON/)
    assert.throws(() => normalizeMarks({}), /Nothing to mark/)
    assert.throws(() => normalizeMarks({ points: Array.from({ length: 11 }, (_, i) => ({ lat: i, lng: i })) }, { ...MARK_LIMITS, features: 10 }), /11 features: 10 at most/)
    assert.throws(() => normalizeMarks({ geojson: { type: "LineString", coordinates: Array.from({ length: 50 }, (_, i) => [i, 0]) } }, { ...MARK_LIMITS, vertices: 40 }), /50 positions: 40 at most/)
    assert.throws(() => normalizeMarks({ points: [{ lat: 1, lng: 1, label: "x".repeat(200) }] }, { ...MARK_LIMITS, bytes: 100 }), /KB at most/)
    const cam = fitBox([7.6, 45.9, 7.7, 46.0])
    assert.ok(Math.abs(cam.lat - 45.95) < 0.001 && Math.abs(cam.lng - 7.65) < 1e-9 && cam.zoom > 10.5 && cam.zoom < 11.5, JSON.stringify(cam)) // 11.1 km tall in 78 % of 500 px
    assert.equal(fitBox([1, 1, 1, 1]).zoom, 15)
    console.log("marks: closed, wound right, lon/lat, limits and refusals")
  }

  // ── A mask made into polygons ────────────────────────────────────────────
  {
    const rows = ["........", ".###..#.", ".#.#.#..", ".###....", "....##..", "....##.."]
    const W = 8, H = rows.length, mask = new Uint8Array(W * H)
    rows.forEach((r, y) => [...r].forEach((c, x) => { mask[y * W + x] = c === "#" ? 1 : 0 }))
    const { groups, total } = maskGroups(mask, W, H)
    assert.equal(total, 4); assert.deepEqual(groups.map((g) => g.pixels.length), [8, 4, 1, 1], "two pixels touching by a corner are two groups")
    const ring = traceGroup(groups[0].pixels, W)
    assert.deepEqual(ring, [[[1, 1], [4, 1], [4, 4], [1, 4], [1, 1]], [[2, 2], [2, 3], [3, 3], [3, 2], [2, 2]]], "an outer ring and its hole, corners only")
    // The area of the rings is the number of pixels.
    for (const g of groups) assert.equal(traceGroup(g.pixels, W).reduce((a, r) => a + ringArea2(r) / 2, 0), g.pixels.length)
    assert.deepEqual(maskGroups(mask, W, H, { minArea: 2, keep: 1 }), { groups: [groups[0]], total: 2 })
    // A group pinched at a corner (4 neighbours join it elsewhere): one outer ring that does not cross itself.
    const pinch = ["##.", "#..", "#.#", "###"], PW = 3, pm = new Uint8Array(12)
    pinch.forEach((r, y) => [...r].forEach((c, x) => { pm[y * PW + x] = c === "#" ? 1 : 0 }))
    const pg = maskGroups(pm, PW, 4).groups
    assert.equal(pg.length, 1)
    const pr = traceGroup(pg[0].pixels, PW)
    assert.equal(pr.length, 1); assert.equal(ringArea2(pr[0]) / 2, 8)
    // A staircase simplifies to its diagonal within one pixel; a square keeps its corners.
    const stairs = [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2], [3, 2], [3, 3], [4, 3], [4, 4], [0, 4], [0, 0]]
    assert.ok(simplifyRing(stairs, 1).length < stairs.length)
    assert.deepEqual(simplifyRing([[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], 1), [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]])
    assert.equal(simplifyRing([[0, 0], [1, 0], [1, 0.1], [0, 0.1], [0, 0]], 1), null, "a sliver simplifies to nothing")
    assert.ok(ringArea2(rewind([[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]])[0]) > 0)
    console.log("mask to polygons: groups, holes, corners, simplification")
  }

  // ── Marks as an address ──────────────────────────────────────────────────
  {
    const small = { type: "FeatureCollection", features: [{ type: "Feature", properties: { label: "é ü 日本" }, geometry: { type: "Point", coordinates: [7.6586, 45.9763] } }] }
    assert.equal(unpack(pack(JSON.stringify(small))), JSON.stringify(small))
    assert.throws(() => unpack("not packed!")); assert.throws(() => unpack("AAAA"))
    const a = marksUrl(small, "Candidate sites #1", "https://mcp.example.com")
    assert.ok(!a.stored && /^https:\/\/mcp\.example\.com\/marks\/Candidate-sites-1\.geojson\?d=[\w-]+$/.test(a.url), a.url)
    assert.equal(marksText(a.url), JSON.stringify(small), "the address alone gives the GeoJSON back")
    assert.equal(marksText(marksUrl(small, "x", PLACEHOLDER_ORIGIN).url), JSON.stringify(small))
    // Too large for an address: kept in a file, named by a hash.
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const big = { type: "FeatureCollection", features: Array.from({ length: 1500 }, () => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [Math.round(rnd() * 1e6) / 1e6, Math.round(rnd() * 1e6) / 1e6] } })) }
    assert.ok(pack(JSON.stringify(big)).length > INLINE_CHARS)
    const b = marksUrl(big, "big", "https://mcp.example.com")
    assert.ok(b.stored && /\?id=[0-9a-f]{24}$/.test(b.url) && b.url.length < 120, b.url)
    assert.equal(marksText(b.url), JSON.stringify(big))
    assert.equal(marksText("https://mcp.example.com/marks/x.geojson?id=000000000000000000000000"), null)
    assert.equal(marksText("https://mcp.example.com/marks/x.geojson?id=../../etc/passwd"), null)
    assert.equal(marksText("https://mcp.example.com/other/x.geojson?d=AAAA"), null)
    assert.match(marksDataUrl(small, "Sites", 4000), /^data:application\/geo\+json;name=Sites;enc=deflate;base64,/)
    assert.equal(marksDataUrl(big, "big", 4000), null, "too long for a link: none")
    console.log(`marks address: packed in the address up to ${INLINE_CHARS} characters, a file beyond`)
  }

  // ── find_areas on the recorded terrain: one flat square in a 20° slope ───
  {
    const { setTileFetcher } = await import("../tile-server/dem.mjs")
    const { findAreas, terrainFeatures, AREA_LIMITS } = await import("./area-tools.mjs")
    const { TEMPLATE, PATCH, BOX, SLOPE_DEG, fixtureFetcher } = await import("./fixtures/flat-patch.mjs")
    const asked = []
    setTileFetcher(fixtureFetcher({ asked }))
    const M = (2 * Math.PI * 6378137) / 360, half = PATCH.sideM / 2 / M
    const r = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }, { mode: "tri", max: 1 }] })
    assertValidGeoJson(r, "find_areas")
    assert.equal(r.features.length, 1, "one flat area")
    const [f] = r.features, p = f.properties, s = r.summary
    // The square is 250,000 m²; the pixels on its edge see the step and fail: one and a half pixel a side.
    assert.ok(p.areaM2 > 205000 && p.areaM2 < 250000, `area ${p.areaM2}`)
    assert.ok(Math.abs(p.areaM2 - (PATCH.sideM - 3 * s.resolutionM) ** 2) < 0.06 * PATCH.sideM ** 2, `area ${p.areaM2} at ${s.resolutionM} m`)
    assert.ok(p.mean_slope < 0.5 && p.mean_tri < 0.1, JSON.stringify(p))
    const [cx, cy] = p.centroid.split(",").map(Number)
    assert.ok(Math.abs(cx - PATCH.lng) * M < 10 && Math.abs(cy - PATCH.lat) * M < 10, `centroid ${p.centroid}`)
    assert.equal(f.geometry.coordinates.length, 1, "no hole")
    assert.ok(f.geometry.coordinates[0].length <= 9, `a square, simplified: ${f.geometry.coordinates[0].length} positions`)
    for (const [x, y] of f.geometry.coordinates[0]) assert.ok(Math.abs(x - PATCH.lng) <= half && Math.abs(y - PATCH.lat) <= half, "the outline is inside the square")
    assert.equal(p.rank, 1); assert.match(p.label, /^1 · \d+(\.\d+)? ha$/)
    assert.deepEqual(s.criteria, [{ mode: "slope", unit: "degree", max: 5 }, { mode: "tri", unit: "m", max: 1 }])
    assert.ok(Math.abs(s.resolutionM - 9.55) < 0.05 && s.validShare === 1 && s.areasFound === 1 && s.sourceTiles === 1, JSON.stringify(s))
    assert.ok(Math.abs(s.passingAreaM2 - p.areaM2) < 1 && Math.abs(s.passingShare - p.areaM2 / (1558 * 1558)) < 0.01)
    // The complement: everything but the square and its edge, with the square as a hole.
    const steep = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", min: SLOPE_DEG - 1, max: SLOPE_DEG + 1 }] })
    assertValidGeoJson(steep, "find_areas, steep")
    assert.equal(steep.features.length, 1); assert.equal(steep.features[0].geometry.coordinates.length, 2, "the square is a hole")
    assert.ok(Math.abs(steep.features[0].properties.mean_slope - SLOPE_DEG) < 0.2)
    // Every pixel corner kept without simplification; none when nothing passes.
    const raw = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }], simplifyPx: 0 })
    assertValidGeoJson(raw, "find_areas, unsimplified")
    assert.deepEqual((await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", min: 85 }] })).features, [])
    // A coarser grid on request; the answer still the square.
    const coarse = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }], resolutionM: 40 })
    assert.ok(Math.abs(coarse.summary.resolutionM - 40) < 0.5 && coarse.features.length === 1 && coarse.features[0].properties.areaM2 > 120000)
    assert.match((await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }], resolutionM: 1 })).summary.note, /computed at the source's resolution/)

    // Limits, each refused with what to ask instead.
    const refused = async (args, limits, pattern) => { await assert.rejects(findAreas({ source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }], ...args }, limits), (e) => { assert.match(e.message, pattern); assert.equal(e.limit, true); return true }) }
    const before = asked.length
    await refused({ bbox: [0, 0, 0.5, 0.5], resolutionM: 10 }, undefined, /too large for this resolution: 55\.7 km by 55\.7 km at 10 m a pixel is 5566 pixels on its longest side, 1024 at most\. Ask for resolutionM of 54\.\d or more, or a box of at most 10\.2 km a side/)
    await refused({ bbox: BOX }, { ...AREA_LIMITS, tiles: 0 }, /needs 1 tiles of the source for each criterion, 0 at most/)
    await refused({ bbox: BOX, criteria: Array.from({ length: 5 }, () => ({ mode: "slope", max: 5 })) }, undefined, /5 criteria: 4 at most/)
    assert.equal(asked.length, before, "a refused request fetches no tile")
    await assert.rejects(findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope" }] }), /needs min, max or both/)
    await assert.rejects(findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "hillshade", max: 1 }] }), /No values for mode "hillshade"/)
    await assert.rejects(findAreas({ bbox: [1, 1, 0, 0], source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }] }), /east > west/)
    // No more polygons than asked, and it says so: a checkerboard of elevation bands.
    const bands = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "aspect", min: 0, max: 360 }], maxPolygons: 1, minAreaM2: 0 })
    assert.ok(bands.features.length <= 1)
    const many = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }], maxPolygons: 500 })
    assert.ok(many.features.length <= AREA_LIMITS.polygons)
    console.log(`find_areas on the recorded terrain: the flat square, ${p.areaM2} m² of 250000 (its edge pixels see the step), ${f.geometry.coordinates[0].length - 1} corners; limits refused before any tile is fetched`)

    // The contour lines of the same terrain run north-south, except round the square.
    const lines = await terrainFeatures({ bbox: BOX, kind: "contours", source: TEMPLATE, intervalM: 100 })
    assertValidGeoJson(lines, "terrain_features")
    assert.ok(lines.features.length >= 4 && lines.features.every((l) => l.geometry.type === "LineString" && l.properties.ele % 100 === 0), JSON.stringify(lines.summary))
    for (const l of lines.features) for (const [x, y] of l.geometry.coordinates) assert.ok(x >= BOX[0] - 1e-6 && x <= BOX[2] + 1e-6 && y >= BOX[1] - 1e-6 && y <= BOX[3] + 1e-6, "clipped to the box")
    await assert.rejects(terrainFeatures({ bbox: [0, 0, 1, 1], kind: "contours", source: TEMPLATE, zoom: 14 }), /too large for zoom 14: \d+ tiles, 16 at most\. Ask for zoom \d+ or less/)
    console.log(`terrain_features on the recorded terrain: ${lines.features.length} contour lines, clipped to the box`)
  }
  console.log("ok (offline)")
  process.exit(0)
}
