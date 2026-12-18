#!/usr/bin/env node
// Builds public/coverage/hosted-terrain.geojson: the outline of the data in each archive this
// project hosts itself (public/hosted-terrain/*.pmtiles), one polygon per separate piece, and the
// squares of INFOMAR's survey grids around the Irish wrecks (public/bathymetry/infomar-wrecks.pmtiles).
//
// It is read from the archives, so it needs none of the original files: the last bit of blue says
// whether a pixel lies outside the data (lib/hosted-terrain.ts). What a piece is (name, licence,
// DOI) comes from the library entry whose bounds hold it, the rest from the source catalog.
//
//   node scripts/build-hosted-terrain-coverage.mjs
//   pnpm datasets:push public/coverage/hosted-terrain.geojson --release hosted-terrain   # then commit the lock
// docs/content/docs/dev/hosted-terrain.mdx
import { open, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { area, bbox } from "@turf/turf"
import { PMTiles } from "pmtiles"
import sharp from "sharp"
import { cellsToFeatures } from "./coverage-grid.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const ARCHIVES = join(ROOT, "public/hosted-terrain"), OUT = join(ROOT, "public/coverage/hosted-terrain.geojson")
const TILE = 512
/** The finest zoom whose data is at most this many pixels: 2 to 10 m a pixel. */
const MAX_CELLS = 600_000
/** Pieces and holes smaller than this are noise of the survey. */
const MIN_M2 = 2_000

async function openArchive(path) {
  const file = await open(path)
  const source = { getKey: () => path, getBytes: async (offset, length) => {
    const buffer = new Uint8Array(length)
    const { bytesRead } = await file.read(buffer, 0, length, offset)
    return { data: buffer.buffer.slice(0, bytesRead) }
  } }
  return { tiles: new PMTiles(source), close: () => file.close() }
}

/** Pixels that hold data at zoom z, as [column, row] of the world grid. */
async function dataCells(tiles, header, z) {
  const n = 2 ** z, col = (lng) => Math.floor(((lng + 180) / 360) * n)
  const row = (lat) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)
  const cells = []
  for (let y = row(header.maxLat); y <= row(header.minLat); y++) for (let x = col(header.minLon); x <= col(header.maxLon); x++) {
    const tile = await tiles.getZxy(z, x, y)
    if (!tile) continue
    const { data, info } = await sharp(Buffer.from(tile.data)).raw().toBuffer({ resolveWithObject: true })
    for (let i = 0; i < TILE * TILE; i++) if ((data[i * info.channels + 2] & 1) === 0) cells.push([x * TILE + (i % TILE), y * TILE + Math.floor(i / TILE)])
    if (cells.length > MAX_CELLS) return null
  }
  return cells
}

const library = Object.values(JSON.parse(await readFile(join(ROOT, "lib/custom-sources.json"), "utf8"))).flat().filter((s) => s?.url?.includes("/hosted-terrain/"))
const features = []
for (const file of (await readdir(ARCHIVES)).filter((f) => f.endsWith(".pmtiles")).sort()) {
  const id = basename(file, ".pmtiles")
  const meta = JSON.parse(await readFile(join(ROOT, "hosted-terrain/source-catalog", id, "metadata.json"), "utf8"))
  const { tiles, close } = await openArchive(join(ARCHIVES, file))
  const header = await tiles.getHeader()
  let z = header.maxZoom + 1, cells = null
  while (!cells) cells = await dataCells(tiles, header, --z)
  await close()
  const world = TILE * 2 ** z
  const toLonLat = ([x, y]) => [(x / world) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * 180) / Math.PI]
  const degrees = 360 / world
  const pieces = cellsToFeatures(cells, toLonLat, { tolerance: 1.5 * degrees, precision: 6 })
  for (const f of pieces) {
    f.geometry.coordinates = f.geometry.coordinates.filter((ring, i) => i === 0 || area({ type: "Polygon", coordinates: [ring] }) >= MIN_M2)
    const m2 = area(f)
    if (m2 < MIN_M2) continue
    const [w, s, e, n] = bbox(f), x = (w + e) / 2, y = (s + n) / 2
    const entry = library.find((l) => l.url.includes(`/${file}/`) && l.bounds[0] <= x && x <= l.bounds[2] && l.bounds[1] <= y && y <= l.bounds[3])
    if (!entry) throw new Error(`${id}: no library entry holds the piece at ${x.toFixed(4)}, ${y.toFixed(4)}`)
    f.properties = { source: id, library: entry.id, name: entry.name, producer: meta.producer, license: entry.licenseName, website: entry.infoUrl, resolution: meta.resolution, maxzoom: header.maxZoom, km2: Math.round(m2 / 1e4) / 100 }
    features.push(f)
  }
  console.log(`${id}: read at zoom ${z}, ${cells.length} pixels, ${features.filter((f) => f.properties.source === id).map((f) => `${f.properties.km2} km2 (${f.geometry.coordinates.length - 1} holes, ${f.geometry.coordinates.flat().length} points)`).join(", ")}`)
}

// The INFOMAR archive (public/bathymetry/infomar-wrecks.pmtiles, release infomar-wrecks) has no
// outside mark: around each square it holds INFOMAR's 10 m grid. Its squares come from the list the
// build wrote (docs/scripts/build-infomar-cutouts.py): 600 m around each wreck, north up here (the
// cut is on the survey's UTM grid, a few degrees off north, so a corner can be 15 m away).
{
  const cut = JSON.parse(await readFile(join(ROOT, "docs/src/generated/infomar-cutouts.json"), "utf8")).wrecks
  const wrecks = new Map(JSON.parse(await readFile(join(ROOT, "docs/src/generated/infomar-wrecks.json"), "utf8")).wrecks.map((w) => [String(w.ref), w]))
  const entry = Object.values(JSON.parse(await readFile(join(ROOT, "lib/custom-sources.json"), "utf8"))).flat().find((s) => s?.id === "custom-ie-infomar-wrecks")
  const HALF = 300, r6 = (v) => Math.round(v * 1e6) / 1e6
  let n = 0
  for (const [ref, c] of Object.entries(cut)) {
    const w = wrecks.get(ref)
    if (!w) continue
    const dy = HALF / 111_320, dx = HALF / (111_320 * Math.cos((w.lat * Math.PI) / 180))
    const ring = [[w.lng - dx, w.lat - dy], [w.lng + dx, w.lat - dy], [w.lng + dx, w.lat + dy], [w.lng - dx, w.lat + dy], [w.lng - dx, w.lat - dy]].map(([x, y]) => [r6(x), r6(y)])
    features.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { source: "infomar-wrecks", library: entry.id, name: w.name || `Wreck ${ref}`, wreck: Number(ref), survey: c.survey,
      producer: "Geological Survey Ireland & Marine Institute (INFOMAR)", license: entry.licenseName, website: entry.infoUrl, resolution: `${c.cell} m`, maxzoom: entry.maxzoom, km2: 0.36 } })
    n++
  }
  console.log(`infomar-wrecks: ${n} squares of 600 m`)
}
const json = JSON.stringify({ type: "FeatureCollection", features })
await writeFile(OUT, json)
console.log(`hosted-terrain.geojson: ${features.length} pieces, ${(json.length / 1024).toFixed(0)} KB`)
