// lib/landmark-index.json, read and written the same way by the scripts that each build a part of
// it: scripts/build-landmark-index.mjs (Barrelman, Codriver) and
// scripts/build-landmarks-everylandmark.mjs (EveryLandmark). One model a line, so a rebuild is
// readable in a diff, and a part that a script does not build is written back as it was.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const INDEX_FILE = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "lib/landmark-index.json")
/** Over this, the build says so and still writes: the catalogs grow (Barrelman by about 300 models a
 *  week in December 2026), and an index left stale costs more than a larger one, since a model
 *  without an outline hides the middle of its rectangle. */
export const WARN_KB = 600
/** What stops the build: more bytes per model than the encoding should give (127 on 2026-12-29,
 *  131 with EveryLandmark's rows, which carry two hashes each), i.e. a simplification or an
 *  encoding that went wrong, not a catalog that grew. */
export const MAX_BYTES_PER_MODEL = 140

export const readIndex = () => (existsSync(INDEX_FILE) ? JSON.parse(readFileSync(INDEX_FILE, "utf8")) : null)

const rows = (list) => list.map((m) => JSON.stringify(m)).join(",\n")

/** The index as text. `everylandmark` is optional: an index built before that catalog was added. */
export function indexText(index) {
  const { outlines, ...b } = index.barrelman, { models, ...c } = index.codriver
  const { models: placed, ...e } = index.everylandmark ?? {}
  const text = `{"note":${JSON.stringify(index.note)},"built":"${index.built}",
"barrelman":{${JSON.stringify(b).slice(1, -1)},"outlines":{
${Object.entries(outlines).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",\n")}}},
"codriver":{${JSON.stringify(c).slice(1, -1)},"models":[
${rows(models)}]}${index.everylandmark ? `,
"everylandmark":{${JSON.stringify(e).slice(1, -1)},"models":[
${rows(placed)}]}` : ""}}
`
  JSON.parse(text)
  return text
}

/** Writes the index, after the two checks on its size. */
export function writeIndex(index) {
  const text = indexText(index)
  const kb = Math.round(Buffer.byteLength(text) / 1000)
  console.log(`lib/landmark-index.json: ${kb} KB`)
  const count = index.barrelman.count + index.codriver.count + (index.everylandmark?.count ?? 0)
  const perModel = Math.round(Buffer.byteLength(text) / count)
  console.log(`${perModel} bytes per model (limit ${MAX_BYTES_PER_MODEL})`)
  if (perModel > MAX_BYTES_PER_MODEL) throw new Error(`${perModel} bytes per model, over ${MAX_BYTES_PER_MODEL}: look at what grew (holes, simplification, a new field) before raising it`)
  if (kb > WARN_KB) console.warn(`WARNING: over ${WARN_KB} KB. Written all the same; see WARN_KB.`)
  writeFileSync(INDEX_FILE, text)
}
