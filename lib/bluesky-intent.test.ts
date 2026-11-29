// Run with: node scripts/test-lib.mjs lib/bluesky-intent.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { BLUESKY_MAX_GRAPHEMES, blueskyComposeText, blueskyIntentUrl } from "./bluesky-intent.ts"

const count = (s: string) => Array.from(new (Intl as any).Segmenter(undefined, { granularity: "grapheme" }).segment(s)).length
const LINK = "https://terrain-viewer.iconem.com/?view=at/did:plc:abcdefghijklmnopqrstuvwx/3m7abcdefgh2k"

test("title, newline, link when it fits", () => {
  assert.equal(blueskyComposeText("Mont Blanc", LINK), `Mont Blanc\n${LINK}`)
  assert.equal(blueskyComposeText("  Mont Blanc \n", ` ${LINK} `), `Mont Blanc\n${LINK}`)
})

test("an empty text leaves the link alone", () => {
  assert.equal(blueskyComposeText("", LINK), LINK)
  assert.equal(blueskyComposeText("   ", LINK), LINK)
})

test("a long text is cut with an ellipsis, the link kept whole, 300 graphemes at most", () => {
  const out = blueskyComposeText("a".repeat(500), LINK)
  assert.equal(count(out), BLUESKY_MAX_GRAPHEMES)
  assert.ok(out.endsWith(`…\n${LINK}`))
})

test("a text of exactly the budget is not cut", () => {
  const text = "b".repeat(BLUESKY_MAX_GRAPHEMES - count(LINK) - 1)
  assert.equal(blueskyComposeText(text, LINK), `${text}\n${LINK}`)
  assert.ok(blueskyComposeText(`${text}c`, LINK).includes("…"))
})

test("graphemes, not code units: a family emoji counts once and is never split", () => {
  const family = "👨‍👩‍👧"
  const out = blueskyComposeText(family.repeat(400), LINK)
  assert.equal(count(out), BLUESKY_MAX_GRAPHEMES)
  const body = out.slice(0, out.indexOf("…"))
  assert.equal(body, family.repeat(BLUESKY_MAX_GRAPHEMES - count(LINK) - 2))
})

test("the cut drops trailing spaces before the ellipsis", () => {
  const out = blueskyComposeText(`${"word ".repeat(100)}`, LINK, { max: count(LINK) + 1 + 6 })
  assert.equal(out, `word…\n${LINK}`)
})

test("a custom separator is counted", () => {
  const out = blueskyComposeText("x".repeat(500), LINK, { separator: "\n\n" })
  assert.equal(count(out), BLUESKY_MAX_GRAPHEMES)
  assert.ok(out.endsWith(`…\n\n${LINK}`))
})

test("an address too long for any text is posted alone, whole", () => {
  const long = `https://example.com/?q=${"z".repeat(400)}`
  assert.equal(blueskyComposeText("Title", long), long)
  assert.equal(blueskyComposeText("Title", "https://e.x/a", { max: 14 }), "https://e.x/a")
})

test("the intent URL escapes the text into its only parameter", () => {
  const url = blueskyIntentUrl("Lac & Pic #1 ?", "https://e.x/?a=1&b=2")
  assert.equal(url, `https://bsky.app/intent/compose?text=${encodeURIComponent("Lac & Pic #1 ?\nhttps://e.x/?a=1&b=2")}`)
  const parsed = new URL(url)
  assert.equal(parsed.origin + parsed.pathname, "https://bsky.app/intent/compose")
  assert.deepEqual([...parsed.searchParams.keys()], ["text"])
  assert.equal(parsed.searchParams.get("text"), "Lac & Pic #1 ?\nhttps://e.x/?a=1&b=2")
})
