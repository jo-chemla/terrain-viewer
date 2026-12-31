#!/usr/bin/env node
// Builds the "everylandmark" part of lib/landmark-index.json: the models of EveryLandmark
// (github.com/AlbertAZ1992/every-landmark, each package MIT) that its rights ledger clears for
// download, placed on the map. The packages are "unplaced studies": metres, +X east, +Y up,
// +Z south, no position and no heading. So for each one:
//
//   - the position is Wikidata's (P625 of the package's `wikidata:` key, one SPARQL question),
//   - checked against OpenStreetMap (one Overpass question): the building tagged with the same
//     Wikidata id, or the one that holds the point. The model's plan, seen from above, is laid
//     over that outline at every heading (scripts/landmark-placement.mjs): the best fit gives
//     the heading and where the model's origin goes,
//   - a plan that fits as well turned a quarter or a half turn (a square tower, a nave) is
//     settled by a known feature (PLACED below: which way its front looks), or the heading is
//     marked uncertain and the model left out,
//   - PLACED also holds what was decided by eye, in the app over imagery, each with its reason.
//
// The models are never copied: the app reads them from jsDelivr at the commit pinned below (the
// release assets on github.com do not allow a cross-origin read), and turns them to their
// heading itself, since the landmarks library has none (lib/glb-turn.ts). Each file's SHA-256, from
// its package's manifest, is checked here and written to the index.
//
//   node scripts/build-landmarks-everylandmark.mjs            (63 MB of models, kept in .cache/landmarks-everylandmark)
//   node scripts/build-landmarks-everylandmark.mjs --refresh  (asks Wikidata and Overpass again)
//   node scripts/build-landmarks-everylandmark.mjs --only eiffel-tower --dry   (one model, nothing written)
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readIndex, writeIndex } from "./landmark-index-file.mjs"
import { encodePolygons, MIN_HOLE_M2, silhouette, simplify, TOLERANCE_M } from "./landmark-outline.mjs"
import { areaOf, fitPlan, glbTriangles, inPolygons, plan, polygonsOf, ringAreaM2, sameTurned, toLngLat, toMetres, turnBetween, turned } from "./landmark-placement.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CACHE = join(ROOT, ".cache/landmarks-everylandmark")
const REFRESH = process.argv.includes("--refresh"), DRY = process.argv.includes("--dry")
/** For looking at them in the app: the models that would be left out are written too, as the fit has them. Never committed. */
const REVIEW = process.argv.includes("--review")
const ONLY = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null
const AGENT = "landmark-placement-script/1.0 (open-source map project)"

/** The release the models are read from, as a commit: a tag can be moved, a commit cannot. */
export const PIN = { tag: "v1.2.0", commit: "64558a0b8c5480b256709c4001819077f7f5f373" }
const BASE = `https://cdn.jsdelivr.net/gh/AlbertAZ1992/every-landmark@${PIN.commit}/`
/** Packages of the repository that are not in the release, with why (read at commit e8c44381, 2026-12-31). */
const NOT_RELEASED = { "cn-tower": "3D preview only in the rights ledger (a community preview by div8k): shown on their site, no download, in no ZIP" }

const FIELDS = ["id", "name", "anchor", "heading", "bounds", "height", "bytes", "sha256", "author", "confidence", "placedBy", "outline"] // the same order in lib/landmark-sources.ts
const BRIDGES = new Set(["brooklyn-bridge", "golden-gate", "tower-bridge"])

/** What the packages do not say and a fit cannot find, a line per model that needs one:
 *   wikidata  the subject's id, for the packages that carry no `wikidata:` key (found by name, the label checked)
 *   element   the OpenStreetMap outline to fit, where the automatic choice is wrong or there is no Wikidata id
 *   front     the compass bearing the side of the model toward +Z looks at in reality: picks among the fit and its
 *             quarter and half turns (the packages by hpppxl state "the front faces +Z"; for the others, seen in the app)
 *   accept    the fit's own heading is right although a turned one fits as well: why
 *   heading, anchor   decided by eye, replacing the fit
 *   confidence, leaveOut   with `why`
 *  Each was looked at in the app over imagery (Chrome, 2026-12-31 and 2027-01-01), from above and from two sides. */
const PLACED = {
  "angkor-wat": { wikidata: "Q43473", front: 270, why: "the entrance and its causeway to the west" },
  "belem-tower": { front: 184, why: "the bastion toward the river, the tower on the land side" },
  "brandenburg-gate": { front: 90, why: "the quadriga drives east, into the city" },
  "brooklyn-bridge": { accept: "the same from both ends" },
  "castillo-san-marcos": { front: 180, why: "the entrance and its bridge to the south, toward the ravelin" },
  "cologne-cathedral": { front: 267, why: "the two towers at the west end" },
  "corner-tower": { leaveOut: "the Forbidden City has four such towers and the package names none" },
  "golden-gate": { accept: "the same from both ends" },
  "hagia-sophia": { wikidata: "Q12506", front: 303, why: "the entrance to the west-north-west, the apse opposite" },
  "hall-of-prayer": { element: "way/43921139" },
  "himeji-keep": { wikidata: "Q188754" },
  "independence-hall": { front: 189, why: "the bell tower on the south side" },
  "lincoln-memorial": { front: 90, why: "the steps to the east, toward the Reflecting Pool" },
  "notre-dame": { front: 295, why: "the two towers at the west end" },
  "old-point-loma": { accept: "the long side along the house in the imagery" },
  "old-town-bridge-tower": { accept: "the passage along the bridge" },
  "peace-tower": { leaveOut: "the model is 21 m wide where OpenStreetMap maps the tower 12 m wide (fit 0.35)" },
  "petra-treasury": { wikidata: "Q1259626", leaveOut: "a front carved in a cliff: the model is a free-standing block of invented rock, 76 m by 54 m, with nothing mapped to fit it to" },
  rijksmuseum: { wikidata: "Q190804", leaveOut: "a compressed study, 137 m by 44 m, where the museum is a block of 9,700 m2 (fit 0.49)" },
  "songyue-pagoda": { leaveOut: "the model is 16 m wide where OpenStreetMap maps the pagoda 9 m wide (fit 0.36)" },
  "st-basils-cathedral": { wikidata: "Q129846" },
  "statue-of-liberty": { wikidata: "Q9202", front: 152, why: "the statue looks south-east, down the harbor" },
  stonehenge: { wikidata: "Q39671", leaveOut: "stones, not a building: OpenStreetMap maps each stone apart and the package says its stones are approximate, so no heading can be fitted" },
  "sultan-abdul-samad": { leaveOut: "the model is the front range alone, a bar of 136 m by 21 m, where the building mapped is a U of 7,150 m2 (fit 0.32)" },
  "taj-mahal": { wikidata: "Q9141", front: 180, why: "the main gate and the gardens to the south" },
  "tokyo-station": { element: "relation/4856156" },
  "tower-bridge": { accept: "the same from both ends" },
  "white-tower": { front: 180, why: "the stair to the south, the chapel's apse to the east" },
}

// --- Files ---------------------------------------------------------------------------------

async function fetched(url, file, { revive = false, init } = {}) {
  const path = join(CACHE, file)
  if (existsSync(path) && !(REFRESH && revive)) return readFileSync(path)
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, headers: { "user-agent": AGENT, ...init?.headers } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = Buffer.from(await res.arrayBuffer())
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, data)
      return data
    } catch (err) {
      if (attempt >= 3) throw new Error(`${url}: ${err.message}`)
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
    }
  }
}
const pinned = (path) => fetched(BASE + path, `${PIN.commit.slice(0, 12)}/${path}`)
const json = (data) => JSON.parse(data.toString("utf8"))
const sha256 = (data) => createHash("sha256").update(data).digest("hex")

async function pool(items, n, job) {
  const out = []
  let next = 0
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; out[i] = await job(items[i]) } }))
  return out
}

// --- The packages cleared for download -----------------------------------------------------

/** Every package of the release, with `refused` for the ones not to use. A package is used when
 *  the rights ledger says "download" with redistribution, the review has not expired, the
 *  licence is MIT, and both files have the bytes and the SHA-256 its manifest states. */
async function packages() {
  const decisions = json(await pinned("rights/decisions.json"))
  const today = new Date().toISOString().slice(0, 10)
  return pool(Object.keys(decisions).sort(), 6, async (id) => {
    const d = decisions[id]
    const entry = json(await pinned(`models/${id}/entry.json`)), manifest = json(await pinned(`models/${id}/manifest.json`))
    const refused =
      d.use !== "download" ? `rights ledger: ${d.use}`
      : d.redistribution !== true ? "rights ledger: no redistribution"
      : !(d.expires > today) ? `review expired on ${d.expires}`
      : entry.license !== "MIT" ? `licence ${entry.license}`
      : manifest.units !== "m" || manifest.axes?.join() !== "east,up,south" ? "other units or axes"
      : null
    if (refused) return { id, refused }
    const files = {}
    for (const lod of ["far", "near"]) {
      const data = await pinned(`models/${id}/${lod}.glb`), stated = manifest.models[lod]
      if (data.length !== stated.bytes || sha256(data) !== stated.sha256) throw new Error(`${id}/${lod}.glb: not the file of its manifest (${data.length} bytes, ${sha256(data)})`)
      files[lod] = data
    }
    return { id, entry, manifest, decision: d, files }
  })
}

// --- Wikidata and OpenStreetMap ------------------------------------------------------------

/** P625 of every subject, one question. */
async function positions(qids) {
  const query = `SELECT ?item ?itemLabel ?coord WHERE { VALUES ?item { ${qids.map((q) => `wd:${q}`).join(" ")} } OPTIONAL { ?item wdt:P625 ?coord } SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`
  const body = json(await fetched(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, "wikidata.json", { revive: true, init: { headers: { accept: "application/sparql-results+json" } } }))
  const out = {}
  for (const row of body.results.bindings) {
    const q = row.item.value.split("/").pop(), at = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(row.coord?.value ?? "")
    out[q] ??= { label: row.itemLabel?.value, at: at ? [Number(at[1]), Number(at[2])] : null }
  }
  return out
}

/** What OpenStreetMap has for every model, one question: the elements tagged with its Wikidata
 *  id, the element named in PLACED, and the buildings and structures around its point. */
async function elements(models) {
  const parts = []
  for (const m of models) {
    if (m.qid) parts.push(`nwr[wikidata=${m.qid}];`)
    if (m.known.element) parts.push(`${m.known.element.replace("/", "(")});`)
    if (m.at && !BRIDGES.has(m.id)) {
      const r = Math.round(Math.min(220, Math.max(60, m.halfDiagonal + 40)))
      for (const k of ["building", "man_made", "historic"]) parts.push(`way(around:${r},${m.at[1]},${m.at[0]})[${k}];relation(around:${r},${m.at[1]},${m.at[0]})[${k}];`)
    }
  }
  const query = `[out:json][timeout:170];(${parts.join("")});out geom;`
  return json(await fetched("https://overpass-api.de/api/interpreter", "overpass.json", { revive: true, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `data=${encodeURIComponent(query)}` } })).elements
}

// --- One model -----------------------------------------------------------------------------

const withoutHoles = (polygons) => polygons.map(([outer]) => [outer])
const middleOf = (polygons) => {
  const pts = polygons.flatMap(([outer]) => outer)
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]
}

/** The model's plan over each outline OpenStreetMap offers, the best first. Several plans are
 *  tried: everything over 2.5 m, and what stands higher than an eighth, a quarter and four
 *  tenths of the model, since many models stand on a terrace or steps that OpenStreetMap does
 *  not count in the building (the Lincoln Memorial, a pagoda's platform). */
function fits(m, all) {
  const out = []
  for (const el of all) {
    const lngLat = polygonsOf(el)
    if (!lngLat.length) continue
    const filled = withoutHoles(lngLat).map((rings) => rings.map((r) => r.map((p) => toMetres(m.at, p))))
    const area = areaOf(filled), [cx, cy] = middleOf(filled), apart = Math.hypot(cx, cy)
    const name = `${el.type}/${el.id}`, tagged = !!m.qid && el.tags?.wikidata === m.qid, named = m.known.element === name
    const holds = inPolygons(0, 0, filled)
    if (m.known.element ? !named : !(tagged || holds || (apart < m.size && area > m.area * 0.35 && area < m.area * 3))) continue
    // A park, a walled city or a heritage boundary around the point is not the building.
    if (apart > 3000 || (!named && area > m.area * 12)) continue
    const outlines = lngLat.some((p) => p.length > 1) ? [filled, lngLat.map((rings) => rings.map((r) => r.map((p) => toMetres(m.at, p))))] : [filled]
    let best = null
    for (const outline of outlines) for (const [i, p] of m.plans.entries()) {
      const fit = fitPlan(p.samples, outline, m.cell)
      // A plan cut higher is kept only if it is clearly better: the whole model is the default.
      if (fit && (!best || fit.likeness > best.likeness + (i ? 0.04 : 0))) best = { ...fit, over: p.over }
    }
    if (best) out.push({ name, tagged, named, holds, apart, area, lngLat, tags: el.tags ?? {}, fit: best })
  }
  const rank = (c) => c.fit.likeness + (c.named ? 10 : c.tagged && c.fit.likeness >= 0.4 ? 1 : 0)
  return out.sort((a, b) => rank(b) - rank(a))
}

function place(m, all) {
  const { known } = m
  const base = { id: m.id, name: m.manifest.name, qid: m.qid, wikidata: m.at }
  if (known.leaveOut) return { ...base, leftOut: known.leaveOut }
  if (!m.at) return { ...base, leftOut: "no position: no Wikidata id and no outline named" }
  const candidates = fits(m, all), chosen = candidates[0]
  const found = chosen && (REVIEW || ((chosen.named || chosen.tagged || chosen.fit.likeness >= 0.6) && chosen.fit.likeness >= 0.3)) ? chosen : null
  if (!found && !(known.heading !== undefined && known.anchor)) return { ...base, leftOut: `no OpenStreetMap outline fits${chosen ? ` (the best, ${chosen.name}, at ${chosen.fit.likeness.toFixed(2)})` : ""}`, candidates }
  // The fit, then what a half or quarter turn would give, each said to be another look or not.
  const turns = found ? [{ turn: 0, heading: found.fit.heading, origin: found.fit.origin, likeness: found.fit.likeness }, ...found.fit.others] : []
  const alike = (turn) => { const s = sameTurned(m.plans[0].samples, m.cell, turn); return s.plan >= 0.9 && s.height <= 0.03 }
  const rivals = turns.slice(1).filter((t) => t.likeness >= turns[0].likeness - 0.06 && !alike(t.turn))
  let pick = turns[0], settled = rivals.length ? (known.accept ? "by eye" : null) : "fit"
  if (known.front !== undefined && found) {
    const wanted = known.front - 180
    pick = [...turns].sort((a, b) => Math.abs(turnBetween(wanted, a.heading)) - Math.abs(turnBetween(wanted, b.heading)))[0]
    settled = "known feature"
  }
  let heading = pick?.heading, origin = pick?.origin
  if (known.heading !== undefined) { heading = known.heading; settled = "by eye"; if (found && !known.anchor) origin = [...turns].sort((a, b) => Math.abs(turnBetween(heading, a.heading)) - Math.abs(turnBetween(heading, b.heading)))[0].origin }
  const anchor = known.anchor ?? toLngLat(m.at, origin)
  const likeness = found?.fit.likeness ?? 0
  // Sure when the outline settles it, or a known feature does on a good fit; what was only judged by eye stays "medium".
  const confidence = known.confidence ?? (!settled ? "low" : likeness >= 0.6 && settled !== "by eye" ? "high" : likeness >= 0.4 ? "medium" : "low")
  const result = {
    ...base, anchor, heading: ((heading % 360) + 360) % 360, likeness: pick?.likeness ?? likeness, over: found?.fit.over, element: found?.name, settled, confidence, why: known.why ?? known.accept,
    turns: turns.map((t) => `${t.turn}:${t.likeness.toFixed(2)}${t.turn && alike(t.turn) ? "=" : ""}`).join(" "),
    moved: Math.round(Math.hypot(...toMetres(m.at, anchor))), areaRatio: found ? m.area / found.area : null, candidates, footprint: found?.lngLat,
  }
  if (!settled) return { ...result, leftOut: `heading uncertain: the plan fits as well turned ${rivals.map((r) => r.turn).join(" or ")} degrees (${result.turns}) and no known feature settles it` }
  if (confidence === "low") return { ...result, leftOut: known.why ?? `the outline fits poorly (${likeness.toFixed(2)})` }
  return result
}

/** The row of the index: the place, and the outline of what the model hides (OpenStreetMap's
 *  building where one was found, and the model itself seen from above, since many are larger). */
function rowOf(m, p, authors) {
  const { min, max } = m.manifest.models.near
  const corners = [[min[0], -min[2]], [min[0], -max[2]], [max[0], -min[2]], [max[0], -max[2]]].map((c) => toLngLat(p.anchor, turned(c, p.heading)))
  const round = (v, n = 6) => Math.round(v * 10 ** n) / 10 ** n
  const bounds = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))].map((v) => round(v))
  const own = silhouette(m.triangles, BRIDGES.has(m.id)).map((rings) => rings.map((r) => r.map((q) => toLngLat(p.anchor, turned(q, p.heading)))))
  const osm = BRIDGES.has(m.id) ? [] : (p.footprint ?? []).map((rings) => rings
    .filter((r, i) => i === 0 || ringAreaM2(r.map((q) => toMetres(p.anchor, q))) >= MIN_HOLE_M2)
    .map((r) => simplify(r.map((q) => toMetres(p.anchor, q)), TOLERANCE_M).map((q) => toLngLat(p.anchor, q))).filter((r) => r.length >= 3)).filter((rings) => rings.length)
  const author = m.entry.authors.join(", ")
  if (!authors.includes(author)) authors.push(author)
  const values = {
    id: m.id, name: m.manifest.name, anchor: p.anchor.map((v) => round(v, 7)), heading: round(p.heading, 1), bounds, height: Math.ceil(m.manifest.height),
    bytes: [m.manifest.models.far.bytes, m.manifest.models.near.bytes], sha256: [m.manifest.models.far.sha256, m.manifest.models.near.sha256],
    author: authors.indexOf(author), confidence: p.confidence, placedBy: [p.qid, p.element, p.settled === "fit" ? null : p.settled].filter(Boolean).join(" "), outline: encodePolygons([...osm, ...own]),
  }
  return FIELDS.map((f) => values[f])
}

// --- All of them ---------------------------------------------------------------------------

const all = await packages()
const cleared = all.filter((p) => !p.refused)
console.log(`${all.length} packages at ${PIN.tag} (${PIN.commit.slice(0, 8)}), ${cleared.length} cleared for download, both files of each checked against its manifest`)
for (const p of all.filter((x) => x.refused)) console.log(`  refused: ${p.id}: ${p.refused}`)

const models = cleared.filter((p) => !ONLY || p.id === ONLY).map((p) => {
  const known = PLACED[p.id] ?? {}
  const triangles = glbTriangles(p.files.far)
  let [x0, x1, z0, z1, top] = [Infinity, -Infinity, Infinity, -Infinity, 0]
  for (const t of triangles) for (let k = 0; k < 9; k += 3) { x0 = Math.min(x0, t[k]); x1 = Math.max(x1, t[k]); z0 = Math.min(z0, t[k + 2]); z1 = Math.max(z1, t[k + 2]); top = Math.max(top, t[k + 1]) }
  const nearTop = glbTriangles(p.files.near).reduce((h, t) => Math.max(h, t[1], t[4], t[7]), 0)
  for (const [lod, h] of [["far", top], ["near", nearTop]]) if (Math.abs(h - p.manifest.height) > 0.02) throw new Error(`${p.id}/${lod}.glb is ${h} m high, its manifest says ${p.manifest.height}`)
  const size = Math.max(x1 - x0, z1 - z0), cell = Math.max(0.4, size / 90)
  const plans = [2.5, top / 8, top / 4, top * 0.4].filter((over, i) => i === 0 || over > 3).map((over) => ({ over, samples: plan(triangles, cell, { lowM: over, standing: false }) })).filter((p2) => p2.samples.length > 20)
  const qid = (p.entry.keys ?? []).find((k) => k.startsWith("wikidata:"))?.slice(9) ?? known.wikidata ?? null
  return { ...p, known, triangles, size, cell, plans, area: plans[0].samples.length * cell * cell, halfDiagonal: Math.hypot(x1 - x0, z1 - z0) / 2, qid, keyed: !known.wikidata && !!qid }
})

const where = await positions(models.map((m) => m.qid).filter(Boolean))
for (const m of models) m.at = m.qid ? where[m.qid]?.at ?? null : null
// A model placed by an outline alone: asked for by id, its middle is the point.
const osm = await elements(models)
for (const m of models) if (!m.at && m.known.element) {
  const el = osm.find((e) => `${e.type}/${e.id}` === m.known.element)
  if (el) m.at = middleOf(polygonsOf(el))
}

const placements = models.map((m) => { process.stderr.write(`${m.id} `); return { m, p: place(m, osm) } })
process.stderr.write("\n")
const authors = []
const rows = placements.filter(({ p }) => !p.leftOut || (REVIEW && p.anchor)).map(({ m, p }) => rowOf(m, { ...p, confidence: p.leftOut ? "medium" : p.confidence }, authors))

console.log(`\n${rows.length} placed, ${placements.length - rows.length} left out\n`)
console.log("| Model | Wikidata | Outline | Fit | Heading | Settled by | Moved | Confidence |\n| --- | --- | --- | ---: | ---: | --- | ---: | --- |")
for (const { p } of placements) if (!p.leftOut) console.log(`| ${p.name} | ${p.qid ?? "none"} | ${p.element ?? "none"} | ${p.likeness.toFixed(2)} | ${p.heading.toFixed(1)}° | ${p.settled}${p.settled !== "fit" && p.why ? `: ${p.why}` : ""} | ${p.moved} m | ${p.confidence} |`)
console.log("\nLeft out:")
for (const { p } of placements) if (p.leftOut) console.log(`  ${p.id}: ${p.leftOut}`)
for (const [id, why] of Object.entries(NOT_RELEASED)) console.log(`  ${id}: ${why}`)
if (process.argv.includes("--verbose")) for (const { m, p } of placements) {
  console.log(`\n## ${m.id} ${m.size.toFixed(0)} m, plan ${Math.round(m.area)} m2, ${p.turns ?? ""} over ${p.over?.toFixed(1) ?? "-"} ratio ${p.areaRatio?.toFixed(2) ?? "-"}`)
  for (const c of (p.candidates ?? []).slice(0, 4)) console.log(`  ${c.fit.likeness.toFixed(2)} h=${c.fit.heading.toFixed(1)} over ${c.fit.over.toFixed(1)} others ${c.fit.others.map((o) => o.likeness.toFixed(2)).join("/")} | ${c.name}${c.tagged ? " WD" : ""}${c.holds ? " holds" : ""} ${Math.round(c.apart)} m, ${Math.round(c.area)} m2 | ${["name", "building", "man_made", "historic"].map((k) => c.tags[k]).filter(Boolean).join(",")}`)
}

mkdirSync(CACHE, { recursive: true })
writeFileSync(join(CACHE, "report.json"), JSON.stringify(placements.map(({ p }) => ({ ...p, candidates: undefined, footprint: undefined })), null, 1))
if (!DRY && !ONLY) {
  const index = readIndex()
  if (!index) throw new Error("lib/landmark-index.json is missing: run scripts/build-landmark-index.mjs first")
  const reviewBy = cleared.map((p) => p.decision.expires).sort()[0]
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1))
  writeIndex({ ...index, everylandmark: { tag: PIN.tag, commit: PIN.commit, built: new Date().toISOString().slice(0, 10), reviewBy, count: rows.length, authors, fields: FIELDS, models: rows } })
}
