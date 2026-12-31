// A synthetic terrain for the find_areas test: a plane climbing east at 20
// degrees, with one flat square of 500 m in it. Served as Terrarium tiles of
// 256 px from a made-up address through the engine's tile fetcher, so the
// test needs no network.
//
//   node fixtures/flat-patch.mjs    records the tiles the test asks for (flat-patch/z/x/y.png)
//
// The tiles are recorded once and tracked: the test reads the files, and a
// tile it asks for that was not recorded is a 404, as on a real server.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

export const TEMPLATE = "https://flat-patch.invalid/{z}/{x}/{y}.png"
/** The square: its centre in degrees, its side in metres. */
export const PATCH = { lng: 0.011, lat: 0.011, sideM: 500 }
export const SLOPE_DEG = 20
/** The box the test asks about, inside tile 14/8192/8191. */
export const BOX = [0.004, 0.004, 0.018, 0.018]

const EARTH = 2 * Math.PI * 6378137
const M_PER_DEG = EARTH / 360
const SIDE = 256
const dir = fileURLToPath(new URL("./flat-patch/", import.meta.url))

/** Elevation at a longitude and latitude (near the equator, where a degree is the same length both ways). */
export function elevationAt(lng, lat) {
  const half = PATCH.sideM / 2 / M_PER_DEG
  const inside = Math.abs(lng - PATCH.lng) <= half && Math.abs(lat - PATCH.lat) <= half
  return 1000 + Math.tan((SLOPE_DEG * Math.PI) / 180) * ((inside ? PATCH.lng : lng) * M_PER_DEG)
}

async function makeTile(z, x, y) {
  const sharp = createRequire(new URL("../../tile-server/package.json", import.meta.url))("sharp")
  const n = SIDE * 2 ** z, rgb = Buffer.alloc(SIDE * SIDE * 3)
  for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) {
    const lng = ((x * SIDE + i + 0.5) / n) * 360 - 180
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * SIDE + j + 0.5)) / n))) * 180) / Math.PI
    const t = elevationAt(lng, lat) + 32768, whole = Math.floor(t), p = (j * SIDE + i) * 3
    rgb[p] = whole >> 8; rgb[p + 1] = whole & 255; rgb[p + 2] = Math.floor((t - whole) * 256)
  }
  return sharp(rgb, { raw: { width: SIDE, height: SIDE, channels: 3 } }).png({ compressionLevel: 9 }).toBuffer()
}

/** The tile fetcher of the fixture (dem.mjs setTileFetcher). `record`: make and keep the tiles asked for. */
export function fixtureFetcher({ record = false, asked = [] } = {}) {
  return async (url) => {
    const m = /^https:\/\/flat-patch\.invalid\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(url)
    if (!m) throw new Error(`The fixture was asked for ${url}`)
    asked.push(m.slice(1).join("/"))
    const file = `${dir}${m[1]}/${m[2]}/${m[3]}.png`
    if (record && !existsSync(file)) { mkdirSync(`${dir}${m[1]}/${m[2]}`, { recursive: true }); writeFileSync(file, await makeTile(+m[1], +m[2], +m[3])) }
    return existsSync(file) ? { status: 200, bytes: new Uint8Array(readFileSync(file)) } : { status: 404, bytes: null }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { setTileFetcher } = await import("../../tile-server/dem.mjs")
  const { findAreas } = await import("../area-tools.mjs")
  const asked = []
  setTileFetcher(fixtureFetcher({ record: true, asked }))
  const r = await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }, { mode: "tri", max: 1 }] })
  // The coarser level a request at 40 m reads.
  await findAreas({ bbox: BOX, source: TEMPLATE, criteria: [{ mode: "slope", max: 5 }], resolutionM: 40 })
  console.log(`recorded ${[...new Set(asked)].join(", ")}; ${r.features.length} area(s), ${r.features[0]?.properties.areaM2} m²`)
  process.exit(0)
}
