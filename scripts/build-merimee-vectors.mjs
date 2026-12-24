#!/usr/bin/env node
// Builds the Mérimée overlay: the buildings and sites protected as Monuments
// historiques in France, one point each, from the Ministry of Culture's open
// export of the Mérimée base (data.gouv.fr, Licence Ouverte 2.0):
//   https://www.data.gouv.fr/datasets/immeubles-proteges-au-titre-des-monuments-historiques-2
//
// The export is a 100 MB CSV (pipe separated, 78 columns). The overlay keeps
// what a map needs: the reference (the link to the record on POP), the title,
// the kind of building, the commune and department, the protection (classé,
// inscrit) with its date, the century and the field (Domaine); coordinates
// rounded to 5 decimals (about 1 m); minified. Records without coordinates are
// counted and left out.
//
//   node scripts/build-merimee-vectors.mjs                from the Ministry's file (downloads 100 MB to a temp folder, deleted after)
//   node scripts/build-merimee-vectors.mjs <merimee.csv>  from a downloaded export
//
// Then: pnpm datasets:push public/vector/merimee-monuments-historiques.geojson
// and commit datasets.lock.json.
//
// The input is data, never code: it is only parsed as text.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
export const OUT_FILE = join(ROOT, "public", "vector", "merimee-monuments-historiques.geojson")
export const MERIMEE_CSV = "https://ministere-culture.s3.sbg.io.cloud.ovh.net/POP/merimee.csv"
const TITLE_MAX = 110
/** The file is "compact" GeoJSON (format: "compact" on its entry): short
 *  property keys named by a top-level `keys` member, put back by the app
 *  (expandCompactGeoJSON in lib/vector-sources.ts). It saves 3 MB of 13. */
export const KEYS = { r: "ref", n: "name", k: "kind", c: "commune", d: "dept", p: "protection", y: "year", s: "century", o: "domain", l: "place" }
const SHORT = Object.fromEntries(Object.entries(KEYS).map(([k, v]) => [v, k]))

/** Rows of a delimited text whose fields may be quoted, hold the separator,
 *  line breaks and doubled quotes. */
export function* parseDelimited(text, sep = "|") {
  let row = [], field = "", quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++ } else quoted = false }
      else field += c
    } else if (c === '"') quoted = true
    else if (c === sep) { row.push(field); field = "" }
    else if (c === "\n") { row.push(field); field = ""; yield row; row = [] }
    else if (c !== "\r") field += c
  }
  if (field || row.length) { row.push(field); yield row }
}

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim()
const cap = (s, max = TITLE_MAX) => {
  const t = clean(s)
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 30)).replace(/[\s,;:.]+$/, "") + "…"
}
const round = (n) => Math.round(n * 1e5) / 1e5

/** One of "classé", "inscrit", "classé et inscrit", "" from the register's
 *  wording ("classé MH partiellement ; inscrit MH", …). */
export function protectionOf(raw) {
  const t = clean(raw).toLowerCase()
  const c = /class/.test(t), i = /inscri/.test(t)
  return c && i ? "classé et inscrit" : c ? "classé" : i ? "inscrit" : ""
}
/** The year of the first protection named in "1930/11/30 : classé MH ; …". */
export function protectionYear(raw) {
  const m = /(1[89]\d\d|20\d\d)/.exec(clean(raw))
  return m ? Number(m[1]) : undefined
}

export function buildMerimee(csvText) {
  const rows = parseDelimited(csvText)
  const header = rows.next().value.map((h) => h.replace(/^\uFEFF/, ""))
  const at = (name) => { const i = header.indexOf(name); if (i < 0) throw new Error(`Mérimée export: column ${name} is missing`); return i }
  const col = {
    ref: at("Reference"), title: at("Titre_editorial_de_la_notice"), kind: at("Denomination_de_l_edifice"), commune: at("Commune_forme_index"),
    dept: at("Departement_format_numerique"), protection: at("Typologie_de_la_protection"), dated: at("Date_et_typologie_de_la_protection"),
    century: at("Format_abrege_du_siecle_de_construction"), domain: at("Domaine"), place: at("Lieudit"), coords: at("coordonnees_au_format_WGS84"),
  }
  const features = []
  let total = 0, unplaced = 0
  for (const r of rows) {
    if (r.length < header.length || !/^PA/.test(r[col.ref])) continue
    total++
    const [lat, lng] = clean(r[col.coords]).split(",").map(Number)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { unplaced++; continue }
    const p = {
      ref: clean(r[col.ref]), name: cap(r[col.title]) || cap(r[col.kind]), kind: cap(r[col.kind], 60), commune: clean(r[col.commune]),
      dept: clean(r[col.dept]), protection: protectionOf(r[col.protection]), year: protectionYear(r[col.dated]),
      century: cap(r[col.century], 40), domain: cap(r[col.domain], 50), place: cap(r[col.place], 50),
    }
    const short = {}
    for (const [k, v] of Object.entries(p)) if (v !== "" && v !== undefined) short[SHORT[k]] = v
    features.push({ type: "Feature", properties: short, geometry: { type: "Point", coordinates: [round(lng), round(lat)] } })
  }
  features.sort((a, b) => a.properties.r.localeCompare(b.properties.r))
  return { collection: { type: "FeatureCollection", keys: KEYS, features }, total, unplaced }
}

async function main() {
  let file = process.argv[2], temp
  if (!file) {
    temp = await mkdtemp(join(tmpdir(), "merimee-"))
    file = join(temp, "merimee.csv")
    const res = await fetch(MERIMEE_CSV, { headers: { "User-Agent": "terrain-viewer-build/1.0" } })
    if (!res.ok) throw new Error(`${MERIMEE_CSV}: ${res.status}`)
    await writeFile(file, Buffer.from(await res.arrayBuffer()))
  }
  try {
    const { collection, total, unplaced } = buildMerimee(await readFile(file, "utf8"))
    await mkdir(dirname(OUT_FILE), { recursive: true })
    const json = JSON.stringify(collection)
    await writeFile(OUT_FILE, json)
    const by = {}
    for (const f of collection.features) by[f.properties.p ?? "(none)"] = (by[f.properties.p ?? "(none)"] ?? 0) + 1
    console.log(`${collection.features.length} monuments placed of ${total} (${unplaced} without coordinates), ${(json.length / 1e6).toFixed(1)} MB -> ${OUT_FILE}`)
    console.log(by)
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true })
  }
}

// Run as a script only (a test bundles this file under another name).
if (/build-merimee-vectors\.mjs$/.test(process.argv[1] ?? "") && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
