// Run with: node scripts/test-lib.mjs lib/video-library.test.ts
import test from "node:test"
import assert from "node:assert/strict"
import { videoFileName } from "./video-library.ts"

test("videoFileName: a saved video's name as a safe file name", () => {
  assert.equal(videoFileName("2014-02-20 → 2026-01-08 · 1920×1080", "f"), "2014-02-20 - 2026-01-08 - 1920x1080")
  assert.equal(videoFileName('a/b\\c:"d?', "f"), "a-b-c-d")
  assert.equal(videoFileName("  ...  ", "terrain-1"), "terrain-1")
  assert.equal(videoFileName("x".repeat(300), "f").length, 120)
})
