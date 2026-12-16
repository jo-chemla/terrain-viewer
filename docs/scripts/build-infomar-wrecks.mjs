#!/usr/bin/env node
// The INFOMAR shipwrecks gallery (docs/content/docs/features/infomar-shipwrecks.mdx):
// writes docs/src/generated/infomar-wrecks.json and the thumbnails in
// docs/public/screenshots/shipwrecks/infomar/<GSI number>.webp.
//
//   node docs/scripts/build-infomar-wrecks.mjs            everything
//   node docs/scripts/build-infomar-wrecks.mjs --no-images   the list only
//   then: pnpm docs:media:push, and commit docs/media.lock with the JSON
//
// Two public sources, read again at each run:
//   - INFOMAR's shipwreck layer (GSI and Marine Institute, CC BY 4.0): the
//     wrecks, their pictures, 3D models and PDF sheets. The pictures are
//     INFOMAR's own, shrunk; the card links the full one.
//   - Pelagos (Michael Sechrest), which states no licence: only the facts of
//     a record are kept (its number, the proposed name, its tier, the sonar
//     batch it is listed in), each with a link to the record. None of its
//     texts or pictures.
// For each wreck, INFOMAR's own depth grids are asked which of them has data
// there, so a card opens the 10 m grid where it exists and the 25 m elsewhere.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const OUT = path.join(DOCS, "src/generated/infomar-wrecks.json")
const THUMBS = path.join(DOCS, "public/screenshots/shipwrecks/infomar")
const LAYER = "https://gsi.geodata.gov.ie/server/rest/services/Marine/IE_GSI_MI_Shipwrecks_IE_Waters_WGS84_LAT/FeatureServer/0"
const GRIDS = "https://gsi.geodata.gov.ie/imagehost/rest/services/Marine"
const PELAGOS = "https://mjsechrest2.github.io/pelagos-shipwreck-forensics"

const getJson = async (url, body) => {
  const r = await fetch(url, body ? { method: "POST", body: new URLSearchParams(body), signal: AbortSignal.timeout(120000) } : { signal: AbortSignal.timeout(120000) })
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  return r.json()
}

const infomar = (await getJson(`${LAYER}/query?where=1%3D1&outFields=*&resultRecordCount=2000&f=json`)).features.map((f) => f.attributes)
const pelagos = await getJson(`${PELAGOS}/data/pelagos_v33_master_245_wrecks.json`)
const html = await (await fetch(`${PELAGOS}/index.html`)).text()
const plates = JSON.parse(html.slice(html.indexOf("const PLATES = ") + 15, html.indexOf("];", html.indexOf("const PLATES = ")) + 1))

// Pelagos's batch: named in the record, else the plate whose title lists the wreck.
const batchOf = (w) => {
  const said = /Batch (\d+)/.exec(`${w.notes} ${w.proof} ${JSON.stringify(w)}`)?.[1]
  if (said) return Number(said)
  const name = w.name.replace(/\(.*/, "").trim()
  return plates.find((p) => `${p.title} ${p.subtitle}`.includes(name) || `${p.title} ${p.subtitle}`.includes(name.replace(/^\S+ /, "")))?.batch
}
const tierOf = (w) => (w.confidence_tier.startsWith("Confirmed") ? 0 : Number(/Tier (\d)/.exec(w.confidence_tier)[1]))
const km = (a, w) => Math.hypot((a.LATITUDE - w.lat) * 111.2, (a.LONGITUDE - w.lon) * 111.2 * Math.cos((w.lat * Math.PI) / 180))

// An ADMIRALTY record within 300 m of an INFOMAR one is the same wreck.
const byRef = new Map(), elsewhere = []
for (const w of pelagos) {
  const p = { id: w.wreck_id, name: w.name, tier: tierOf(w), lost: w.date }
  const gsi = /^GSI_(\d+)$/.exec(w.wreck_id)?.[1]
  const near = gsi ? infomar.find((a) => a.GSI_REF === Number(gsi)) : infomar.find((a) => km(a, w) < 0.3)
  if (near && gsi) byRef.set(near.GSI_REF, { ...p, batch: batchOf(w) })
  else if (near && !byRef.has(near.GSI_REF)) byRef.set(near.GSI_REF, p)
  else if (!near) elsewhere.push({ ...p, theater: w.theater, page: w.dossier_url, lat: w.lat, lng: w.lon, depth: w.depth_m })
}

// Which grid has data at each wreck.
async function samples(service, rows) {
  const out = new Set()
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100)
    const r = await getJson(`${GRIDS}/${service}/ImageServer/getSamples`, {
      f: "json", geometryType: "esriGeometryMultipoint", returnFirstValueOnly: "true",
      geometry: JSON.stringify({ points: part.map((a) => [a.LONGITUDE, a.LATITUDE]), spatialReference: { wkid: 4326 } }),
    })
    for (const s of r.samples ?? []) if (Number.isFinite(parseFloat(s.value))) out.add(part[s.locationId].GSI_REF)
  }
  return out
}
const fine = await samples("IE_GSI_MI_Bathymetry_10m_Inshore_IE_WGS84_LAT_GRID", infomar)
const coarse = await samples("IE_GSI_MI_Bathymetry_25m_IE_Waters_WGS84_LAT_GRID", infomar)

// Pictures.
fs.mkdirSync(THUMBS, { recursive: true })
const failed = []
if (!process.argv.includes("--no-images")) {
  const todo = infomar.filter((a) => a.URL_IMAGE && !fs.existsSync(path.join(THUMBS, `${a.GSI_REF}.webp`)))
  let i = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length) {
      const a = todo[i++]
      try {
        const r = await fetch(encodeURI(decodeURI(a.URL_IMAGE.trim())), { signal: AbortSignal.timeout(90000) })
        if (!r.ok) throw new Error(String(r.status))
        await sharp(Buffer.from(await r.arrayBuffer())).resize(640, 480, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toFile(path.join(THUMBS, `${a.GSI_REF}.webp`))
      } catch (e) { failed.push(`${a.GSI_REF}: ${e.message}`) }
    }
  }))
}

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ""))
const wrecks = infomar.map((a) => {
  // "Unknown" in a name field is no name.
  const name = a.VESSELNAME && !/^unknown/i.test(a.VESSELNAME.trim()) ? a.VESSELNAME.trim() : undefined
  return clean({
    ref: a.GSI_REF, name, type: /unknown/i.test(a.VESSELTYPE ?? "unknown") ? undefined : a.VESSELTYPE.trim(),
    lost: a.DATE_LOSS === null ? undefined : new Date(a.DATE_LOSS).toISOString().slice(0, 10),
    lat: Number(a.LATITUDE.toFixed(5)), lng: Number(a.LONGITUDE.toFixed(5)), length: a.WRECKLEN_M || undefined, depth: a.H2ODEPTH_M ? Math.round(a.H2ODEPTH_M) : undefined,
    grid: fine.has(a.GSI_REF) ? 10 : coarse.has(a.GSI_REF) ? 25 : undefined,
    image: a.URL_IMAGE?.trim(), thumb: fs.existsSync(path.join(THUMBS, `${a.GSI_REF}.webp`)) || undefined,
    model: a.URL3DMODEL?.trim().replace(/\/embed\/?$/, ""), pdf: a.URL_PDF?.trim(), pelagos: byRef.get(a.GSI_REF),
  })
}).sort((a, b) => a.ref - b.ref)
elsewhere.sort((a, b) => a.theater.localeCompare(b.theater) || a.tier - b.tier || a.name.localeCompare(b.name))

const line = (rows) => `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]`
fs.writeFileSync(OUT, `{"read": "${new Date().toISOString().slice(0, 10)}", "wrecks": ${line(wrecks)}, "elsewhere": ${line(elsewhere)}}\n`)
const n = (f) => wrecks.filter(f).length
console.log(`${wrecks.length} wrecks: ${n((w) => w.name)} named, ${n((w) => w.pelagos)} in Pelagos, ${n((w) => w.thumb)} pictures, ${n((w) => w.model)} models, ${n((w) => w.pdf)} sheets; grid 10 m ${n((w) => w.grid === 10)}, 25 m ${n((w) => w.grid === 25)}, none ${n((w) => !w.grid)}; ${elsewhere.length} Pelagos wrecks elsewhere`)
console.log("both a name and a proposal:", wrecks.filter((w) => w.name && w.pelagos).map((w) => `${w.ref} ${w.name} / ${w.pelagos.name}`))
if (failed.length) { console.error(`${failed.length} pictures failed:\n${failed.join("\n")}`); process.exit(1) }
