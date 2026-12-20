// node scripts/test-lib.mjs lib/dem-golden.test.ts
// Every elevation mode protocol on a synthetic DEM, compared byte for byte
// with the outputs recorded in lib/fixtures/dem-golden.json (the harness and
// what it covers: lib/dem-golden-harness.ts). A difference fails. The
// fixture was recorded before the protocols moved to packages/ and must not
// be rewritten for a refactor: only when an output is meant to change, with
//   UPDATE_DEM_GOLDEN=1 node scripts/test-lib.mjs lib/dem-golden.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { runGolden } from "./dem-golden-harness"

const FIXTURE = "lib/fixtures/dem-golden.json"

test("every mode protocol returns the recorded bytes", async () => {
  const got = await runGolden()
  if (process.env.UPDATE_DEM_GOLDEN === "1" || !existsSync(FIXTURE)) {
    assert.ok(process.env.UPDATE_DEM_GOLDEN === "1", `${FIXTURE} is missing: record it with UPDATE_DEM_GOLDEN=1`)
    mkdirSync("lib/fixtures", { recursive: true })
    // One output a line: a difference reads as one changed line.
    writeFileSync(FIXTURE, `{\n${Object.entries(got).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",\n")}\n}\n`)
    console.log(`recorded ${Object.keys(got).length} outputs in ${FIXTURE}`)
    return
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")) as typeof got
  const different = Object.keys({ ...want, ...got }).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(got[k]))
  assert.deepEqual(different, [], `${different.length} of ${Object.keys(want).length} outputs differ from ${FIXTURE}`)
  assert.equal(Object.keys(got).length, Object.keys(want).length)
})

test("the recorded outputs are not degenerate", () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, { sha256?: string; error?: string }>
  const keys = Object.keys(want)
  assert.ok(keys.length > 400, `only ${keys.length} outputs`)
  const errors = keys.filter((k) => want[k].error)
  // The only refusals: a tile the "holes" source does not have.
  assert.ok(errors.every((k) => k.includes("/holes/64/10-528-360/") || k.includes("/demdiff/")), `unexpected refusals: ${errors.slice(0, 5).join(", ")}`)
  // Different modes give different tiles.
  const block = keys.filter((k) => k.startsWith("fetch/terrarium/64/10-530-360/"))
  assert.equal(new Set(block.map((k) => want[k].sha256)).size, block.length)
})
