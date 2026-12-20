// Writes the gdaldem comparison fixture of packages/dem-core/test/kernels.test.ts:
//   node packages/dem-core/test/fixtures/make-gdaldem-fixture.mjs
// A 48 x 40 synthetic DEM, 10 m pixels, as raw Float32 (ENVI: dem.bil and its
// header), then `gdaldem` slope, aspect, TRI, TPI and roughness on it, each
// kept as raw Float32 too (little endian, row by row from the north-west).
// Needs gdaldem on the PATH (GDAL 3.3 or later: TRI is Riley's by default).
// The outputs are committed; run this again only to change the fixture.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
export const W = 48, H = 40, PIXEL_M = 10
export function fixtureDem() {
  const dem = new Float32Array(W * H)
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const x = c * PIXEL_M, y = r * PIXEL_M
    dem[r * W + c] = 300 + 0.31 * x - 0.17 * y + 25 * Math.sin(x / 37) * Math.cos(y / 53) + 9 * Math.sin((x + 2 * y) / 19)
      + 40 * Math.exp(-((x - 300) ** 2 + (y - 150) ** 2) / (2 * 45 ** 2))
  }
  return dem
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = mkdtempSync(join(tmpdir(), "gdaldem-fixture-"))
  const header = (name) => writeFileSync(join(dir, `${name}.hdr`), `ENVI\nsamples = ${W}\nlines = ${H}\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 4\ninterleave = bsq\nbyte order = 0\nmap info = {UTM, 1, 1, 500000, 5000000, ${PIXEL_M}, ${PIXEL_M}, 31, North, WGS-84}\n`)
  const dem = fixtureDem()
  writeFileSync(join(dir, "dem.bil"), Buffer.from(dem.buffer))
  header("dem")
  writeFileSync(join(here, "gdaldem-dem.f32"), Buffer.from(dem.buffer))
  // `gdaldem --version` prints the version and exits 1.
  let version
  try { version = execFileSync("gdaldem", ["--version"], { stdio: ["ignore", "pipe", "ignore"] }).toString() } catch (error) { version = String(error.stdout ?? "") }
  version = version.trim().replace(/,.*$/, "")
  for (const [mode, ...args] of [["slope"], ["aspect"], ["TRI"], ["TPI"], ["roughness"]]) {
    const out = join(dir, `${mode}.bil`)
    execFileSync("gdaldem", [mode, join(dir, "dem.bil"), out, "-of", "ENVI", ...args], { stdio: "ignore" })
    writeFileSync(join(here, `gdaldem-${mode.toLowerCase()}.f32`), readFileSync(out))
  }
  writeFileSync(join(here, "gdaldem.json"), JSON.stringify({ width: W, height: H, pixelSizeM: PIXEL_M, gdal: version, note: "gdaldem <mode> dem out -of ENVI; the outer ring is gdaldem's no-data (-9999)" }, null, 2) + "\n")
  rmSync(dir, { recursive: true, force: true })
  console.log(`written with ${version}`)
}
