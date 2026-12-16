import { test } from "node:test"
import assert from "node:assert/strict"
import { seiUserData, tagRawH264 } from "./h264-sei"

const origin = { url: "https://example.org/?lat=1", description: "View. https://example.org/?lat=1", copyright: "© IGN, CC BY 4.0", software: "Terrain Viewer" }
const bytes = async (b: Blob) => [...new Uint8Array(await b.arrayBuffer())]

test("the unit states its size in 255s and ends with the stop bit", () => {
  const u = [...seiUserData("x".repeat(300))]
  assert.deepEqual(u.slice(0, 8), [0, 0, 0, 1, 6, 5, 255, 61])
  assert.equal(u.at(-1), 0x80)
  assert.equal(u.length, 8 + 316 + 1)
})

test("no start code can appear inside", () => {
  const u = [...seiUserData("a\u0000\u0000\u0001b")]
  assert.ok(!u.slice(4).some((b, i, a) => b === 0 && a[i + 1] === 0 && a[i + 2] <= 2))
})

test("first in the stream, after an access unit delimiter when there is one", async () => {
  const sps = [0, 0, 0, 1, 0x67, 66, 0, 30], aud = [0, 0, 0, 1, 9, 0xf0]
  const plain = await bytes(await tagRawH264(new Blob([Uint8Array.from(sps)], { type: "video/h264" }), origin))
  assert.equal(plain[4], 6)
  assert.deepEqual(plain.slice(-sps.length), sps)
  const withAud = await bytes(await tagRawH264(new Blob([Uint8Array.from([...aud, ...sps])], { type: "video/h264" }), origin))
  assert.deepEqual(withAud.slice(0, 11), [...aud, 0, 0, 0, 1, 6])
  assert.ok(Buffer.from(withAud).toString("utf8").includes("copyright: © IGN, CC BY 4.0"))
})
