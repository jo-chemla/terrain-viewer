// node scripts/test-lib.mjs lib/pmtiles-readers.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { pmtilesTile, sharedPmtilesProtocol } from "./pmtiles-readers"

const archive = (tileType: number) => ({
  source: { getKey: () => `https://host/${tileType}.pmtiles` },
  getHeader: async () => ({ tileType }),
  getZxy: async (z: number) => (z <= 13 ? { data: new Uint8Array([1]).buffer } : undefined),
})
for (const t of [1, 4]) sharedPmtilesProtocol.add(archive(t) as never)
const ask = (t: number, z: number) => pmtilesTile({ url: `pmtiles://https://host/${t}.pmtiles/${z}/0/0`, type: t === 4 ? "image" : "arrayBuffer" }, new AbortController())

test("a raster tile the archive lacks is an error, so the map draws its parent", async () => {
  assert.equal(((await ask(4, 13)).data as Uint8Array).length, 1)
  await assert.rejects(ask(4, 16), /No tile in the archive/)
})

test("a vector tile the archive lacks stays an empty tile", async () => {
  assert.equal(((await ask(1, 16)).data as Uint8Array).length, 0)
})
