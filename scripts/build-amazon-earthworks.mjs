#!/usr/bin/env node
// The known Amazonian archaeological sites of Walker et al. 2023 as one
// compact GeoJSON file the app serves from its own origin (public/vector/,
// not tracked: it lives on the dataset-indexes release, see
// scripts/dataset-assets.mjs):
//
//   amazon-sites-walker2023.geojson   one point per site: 1,253 earthworks
//                                     (geoglyphs, ring ditches, mound
//                                     villages), 455 Amazonian Dark Earth
//                                     sites, 373 other sites
//
// Source: Walker RS, Ferguson JR, Olmeda A, Hamilton MJ, Elghammer J,
// Buchanan B (2023). Predicting the geographic distribution of ancient
// Amazonian archaeological sites with machine learning. PeerJ 11:e15137,
// https://doi.org/10.7717/peerj.15137 (CC BY 4.0). Its data statement points
// to the code and data release, Zenodo https://doi.org/10.5281/zenodo.7651334
// (licence "other-open"), a snapshot of github.com/RobertSWalker/
// ancient_amazonia_archaeology at v1.0.0, whose submit.csv holds the sites:
// `type` (earthwork, ADE, other), `x`, `y` (WGS84 degrees) and 70 predictor
// columns (climate, soils, rivers) that are left out here. The CSV names no
// source paper per site, so the card says the compilation; how many
// decimals each coordinate was written with is kept, since the list mixes
// sites placed to 1 km (2 decimals) with surveyed ones.
//
//   node scripts/build-amazon-earthworks.mjs              from the v1.0.0 tag
//   node scripts/build-amazon-earthworks.mjs <submit.csv>  from a local copy
//
// Then: pnpm datasets:push public/vector/amazon-sites-walker2023.geojson
// and commit datasets.lock.json.
//
// The input is data, never code: it is only parsed as CSV text.
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "public", "vector")
export const WALKER_CSV = "https://raw.githubusercontent.com/RobertSWalker/ancient_amazonia_archaeology/v1.0.0/submit.csv"
export const WALKER_FILE = "amazon-sites-walker2023.geojson"

/** The CSV's `type` values, as the card names them. */
export const WALKER_TYPES = { earthwork: "Earthwork", ADE: "Amazonian Dark Earth", other: "Other site" }

/** One CSV line split on commas outside double quotes. */
function splitCsv(line) {
  const out = []
  let cur = "", quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++ } else quoted = !quoted }
    else if (c === "," && !quoted) { out.push(cur); cur = "" }
    else cur += c
  }
  out.push(cur)
  return out
}

/** Decimals a coordinate was written with ("-10.4828" -> 4). */
export const decimalsOf = (s) => { const m = /\.(\d+)/.exec(String(s).trim()); return m ? m[1].length : 0 }

/** What `decimals` decimals of a degree mean on the ground near the equator,
 *  as the card says it: "2 decimals (about 1 km)". It is how the
 *  coordinate was written, not a measured accuracy: 8 decimals may be a
 *  converted UTM or DMS value. */
export function precisionLabel(decimals) {
  if (decimals >= 5) return `${decimals} decimals (finer than 1 m as written)`
  const m = 111_320 / 10 ** decimals
  const near = m >= 1000 ? `${Math.round(m / 1000)} km` : `${Math.round(m / 10) * 10} m`
  return `${decimals} decimal${decimals === 1 ? "" : "s"} (about ${near})`
}

const round = (n) => Math.round(n * 1e6) / 1e6

/** The GeoJSON of Walker's submit.csv. */
export function buildWalker(csv) {
  const lines = String(csv).split(/\r?\n/).filter((l) => l.trim())
  const head = splitCsv(lines[0]).map((h) => h.trim())
  const iType = head.indexOf("type"), iX = head.indexOf("x"), iY = head.indexOf("y")
  if (iType < 0 || iX < 0 || iY < 0) throw new Error("submit.csv: no type, x, y columns")
  const features = []
  const seen = new Set()
  for (let r = 1; r < lines.length; r++) {
    const cells = splitCsv(lines[r])
    const type = cells[iType]?.trim(), xs = cells[iX]?.trim(), ys = cells[iY]?.trim()
    const x = Number(xs), y = Number(ys)
    if (!(type in WALKER_TYPES) || !xs || !ys || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) continue
    const key = `${type} ${xs} ${ys}`
    if (seen.has(key)) continue
    seen.add(key)
    // The larger of the two: R writes numbers without trailing zeros, so
    // -67.07 beside -10.4828 is a 4-decimal pair.
    const decimals = Math.max(decimalsOf(xs), decimalsOf(ys))
    features.push({ type: "Feature", properties: {
      type: WALKER_TYPES[type], source: "Walker et al. 2023 (compiled list)", precision: precisionLabel(decimals), decimals,
    }, geometry: { type: "Point", coordinates: [round(x), round(y)] } })
  }
  return { type: "FeatureCollection", features }
}

async function main() {
  const input = process.argv[2]
  let csv
  if (input) csv = await readFile(resolve(input), "utf8")
  else {
    const res = await fetch(WALKER_CSV)
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
    csv = await res.text()
  }
  const fc = buildWalker(csv)
  await mkdir(OUT, { recursive: true })
  const body = JSON.stringify(fc)
  await writeFile(join(OUT, WALKER_FILE), body)
  const by = {}
  for (const f of fc.features) by[f.properties.type] = (by[f.properties.type] ?? 0) + 1
  console.log(`${WALKER_FILE}: ${fc.features.length} features (${Object.entries(by).map(([k, v]) => `${v} ${k}`).join(", ")}), ${Math.round(Buffer.byteLength(body) / 1e3)} KB`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(`build-amazon-earthworks: ${e.message}`); process.exit(1) })
