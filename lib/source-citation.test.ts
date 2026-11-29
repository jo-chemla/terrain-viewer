// Run with: node scripts/test-lib.mjs lib/source-citation.test.ts
// The `citation` and `doi` fields of the one source schema (lib/source-schema.ts):
// the helpers, and every list that carries them.
import test from "node:test"
import assert from "node:assert/strict"
import { bareDoi, doiUrl, isDoi } from "./source-schema.ts"
import lib from "./custom-sources.json" with { type: "json" }
import { BUILTIN_TERRAIN_SOURCES } from "./terrain-sources.ts"
import { BUILTIN_BASEMAP_SOURCES } from "./basemap-sources.ts"
import { ALL_DATED_IMAGERY_SOURCES } from "./dated-imagery.ts"

test("doiUrl links a bare DOI, and takes a doi.org link or a doi: prefix as well", () => {
  assert.equal(doiUrl("10.5281/zenodo.7254221"), "https://doi.org/10.5281/zenodo.7254221")
  assert.equal(doiUrl("https://doi.org/10.5281/zenodo.7254221"), "https://doi.org/10.5281/zenodo.7254221")
  assert.equal(doiUrl("doi:10.5067/HLS/HLSS30.002"), "https://doi.org/10.5067/HLS/HLSS30.002")
  assert.equal(bareDoi(" https://dx.doi.org/10.7910/DVN/3VDC4W "), "10.7910/DVN/3VDC4W")
})

test("isDoi takes a bare DOI only", () => {
  assert.ok(isDoi("10.5270/ESA-c5d3d65"))
  assert.ok(isDoi("10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001"))
  assert.ok(!isDoi("https://doi.org/10.5270/ESA-c5d3d65"))
  assert.ok(!isDoi("doi:10.5270/ESA-c5d3d65"))
  assert.ok(!isDoi("ESA-c5d3d65"))
})

type Cited = { id: string; citation?: string; doi?: string }
const lists: [string, readonly Cited[]][] = [
  ...Object.entries(lib).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v as Cited[]] as [string, Cited[]]),
  ["BUILTIN_TERRAIN_SOURCES", BUILTIN_TERRAIN_SOURCES],
  ["BUILTIN_BASEMAP_SOURCES", BUILTIN_BASEMAP_SOURCES],
  ["ALL_DATED_IMAGERY_SOURCES", ALL_DATED_IMAGERY_SOURCES],
]

test("every DOI is bare and comes with a citation that links it", () => {
  let n = 0
  for (const [list, entries] of lists) for (const e of entries) {
    if (e.doi === undefined) {
      assert.equal(e.citation, undefined, `${list} ${e.id}: a citation without its DOI`)
      continue
    }
    n++
    assert.ok(isDoi(e.doi), `${list} ${e.id}: "${e.doi}" is not a bare DOI`)
    assert.ok(e.citation?.trim(), `${list} ${e.id}: a DOI without a citation`)
    assert.ok(e.citation!.toLowerCase().includes(doiUrl(e.doi).toLowerCase()), `${list} ${e.id}: the citation does not link its DOI`)
  }
  assert.ok(n >= 40, `only ${n} cited sources`)
})

test("the datasets with a published DOI carry it", () => {
  const all = new Map(lists.flatMap(([, entries]) => entries.map((e) => [e.id, e] as const)))
  const expect: Record<string, string> = {
    "custom-global-cop30": "10.5270/ESA-c5d3d65",
    "custom-global-nasadem": "10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001",
    "custom-global-srtm-gl1": "10.5066/F7PR7TFT",
    "esa-worldcover-2021-map-tms": "10.5281/zenodo.7254221",
    "aws": "10.60489/RODA.6W7PSW",
    "hls": "10.5067/HLS/HLSS30.002",
  }
  for (const [id, doi] of Object.entries(expect)) assert.equal(all.get(id)?.doi, doi, id)
})
