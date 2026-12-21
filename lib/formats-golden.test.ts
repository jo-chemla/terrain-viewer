// node scripts/test-lib.mjs lib/formats-golden.test.ts
// The elevation format protocols (float32dem://, lerc://, quantized-mesh://,
// vrt://) on the fixtures of packages/maplibre-dem-formats/test/fixtures,
// compared with what was recorded in lib/fixtures/formats-golden.json before
// they moved to the package (the harness: lib/formats-golden-harness.ts).
// A difference fails. Re-record only when an output is meant to change:
//   UPDATE_FORMATS_GOLDEN=1 node scripts/test-lib.mjs lib/formats-golden.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { runFormatsGolden } from "./formats-golden-harness"

const FIXTURE = "lib/fixtures/formats-golden.json"

test("every format protocol returns the recorded bytes and asks the recorded addresses", async () => {
  const got = await runFormatsGolden()
  if (process.env.UPDATE_FORMATS_GOLDEN === "1" || !existsSync(FIXTURE)) {
    assert.ok(process.env.UPDATE_FORMATS_GOLDEN === "1", `${FIXTURE} is missing: record it with UPDATE_FORMATS_GOLDEN=1`)
    mkdirSync("lib/fixtures", { recursive: true })
    writeFileSync(FIXTURE, `{\n${Object.entries(got).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",\n")}\n}\n`)
    console.log(`recorded ${Object.keys(got).length} outputs in ${FIXTURE}`)
    return
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")) as typeof got
  const different = Object.keys({ ...want, ...got }).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(got[k]))
  assert.deepEqual(different, [], `${different.length} of ${Object.keys(want).length} outputs differ from ${FIXTURE}`)
})

test("the recorded format outputs are not degenerate", () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, { sha256?: string; error?: string; holes?: number }>
  const keys = Object.keys(want)
  assert.ok(keys.length >= 50, `only ${keys.length} outputs`)
  // The refusals are the cases written to be refused.
  const refused = keys.filter((k) => want[k].error)
  const expected = ["not-a-tiff", "json-error-body", "http-404", "nothing-there", "ion-no-token", "vrt/tile/12/2129/1454", "vrt/tile/12/2200/1454", "missing-index"]
  assert.ok(refused.every((k) => expected.some((e) => k.includes(e))), `unexpected refusals: ${refused.join(", ")}`)
  // Each format drew a tile, and the tiles with no-data have holes.
  for (const k of ["float32dem/tile/plain", "lerc/tile", "quantized-mesh/direct", "vrt/tile/12/2130/1454"]) assert.ok(want[k]?.sha256, `${k} has no pixels`)
  for (const k of ["float32dem/tile/nodata-floor-fill", "lerc/tile", "quantized-mesh/hole", "vrt/tile/12/2130/1454"]) assert.ok((want[k]?.holes ?? 0) > 0, `${k} has no hole`)
  assert.notEqual(want["float32dem/tile/plain"].sha256, want["float32dem/tile/nodata-floor-fill"].sha256)
  assert.notEqual(want["float32dem/tile/plain"].sha256, want["float32dem/tile/drift"].sha256)
})
