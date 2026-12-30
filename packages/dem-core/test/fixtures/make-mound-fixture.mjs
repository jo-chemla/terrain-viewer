// Writes the recorded elevation of packages/dem-core/test/gpu-mounds.test.ts:
//   node packages/dem-core/test/fixtures/make-mound-fixture.mjs
// The north-west 256 x 256 pixels of two Mapterhorn tiles (512 px, zoom 12,
// Terrarium heights in steps of 1/256 m): the Alps south of Verbier (heights
// from 2600 to 4300 m, where float32 sums lose the most) and the Khabur
// plain in Syria (flat ground, 320 to 345 m). Kept as heights x 256, whole
// numbers, each minus the one before it, Int32 little endian, gzipped.
// Needs the network and `sharp` (a dependency of docs/). The outputs are
// committed; run this again only to change the fixture.
import { createRequire } from "node:module"
import { writeFileSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const sharp = createRequire(join(here, "../../../../docs/package.json"))("sharp")
const SIZE = 256
const tiles = { "mound-alps": [12, 2131, 1458], "mound-khabur": [12, 2511, 1599] }
for (const [name, [z, x, y]] of Object.entries(tiles)) {
  const response = await fetch(`https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`, { signal: AbortSignal.timeout(60000) })
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  const { data, info } = await sharp(Buffer.from(await response.arrayBuffer())).raw().toBuffer({ resolveWithObject: true })
  const deltas = new Int32Array(SIZE * SIZE)
  let before = 0, low = Infinity, high = -Infinity
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    const p = (r * info.width + c) * info.channels
    const units = (data[p] * 256 + data[p + 1] - 32768) * 256 + data[p + 2]
    deltas[r * SIZE + c] = units - before
    before = units
    low = Math.min(low, units / 256); high = Math.max(high, units / 256)
  }
  const bytes = gzipSync(Buffer.from(deltas.buffer), { level: 9 })
  writeFileSync(join(here, `${name}.i32.gz`), bytes)
  console.log(`${name}: z${z}/${x}/${y}, ${low} to ${high} m, ${bytes.length} bytes`)
}
