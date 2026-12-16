// node scripts/test-lib.mjs lib/host-health.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { noteHostResult } from "./host-health"

test("a server is reported once, after three failures in a row", () => {
  const said: string[] = []
  const tell = (ok: boolean) => noteHostResult("a.test", ok, (t) => { said.push(t.key ?? "") })
  tell(false); tell(false); tell(true); tell(false); tell(false)
  assert.equal(said.length, 0)
  tell(false); tell(false); tell(false)
  assert.deepEqual(said, ["host-down-a.test"])
  tell(true); tell(false); tell(false); tell(false)
  assert.equal(said.length, 2)
})
