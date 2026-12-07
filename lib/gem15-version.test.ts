// GEM-15 versions as a protocol parameter (lib/vrt-protocol.ts, GEM15_RE):
// gem15://latest/<band>, gem15://<version>/<band>, gem15://<bucket folder>/<band>.
// Offline: the bucket listing is stubbed.
//
//   node scripts/test-lib.mjs lib/gem15-version.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { gem15FolderOf, gem15LatestFolder, isGem15Url, isCellRoutedUrl } from "./vrt-protocol"

test("URL forms the reader accepts", () => {
  for (const u of ["gem15://dtm", "gem15://dsm", "gem15://latest/dtm", "gem15://v1/dsm", "gem15://v1.1/dtm", "gem15://v1.1.0/dsm",
    "gem15://1.1.0/dtm", "gem15://gem-15/dtm", "gem15://gem-15_v1.1.0/dsm", "gem15://v2/dtm", "gem15://LATEST/DTM"]) {
    assert.ok(isGem15Url(u), u)
    assert.ok(isCellRoutedUrl(u), u)
  }
  for (const u of ["gem15://", "gem15://latest/", "gem15://v1/chm", "gem15://foo/dtm", "gem15://v1/x/dtm", "gem15://gem-16/dtm"]) {
    assert.ok(!isGem15Url(u), u)
  }
})

test("a version token names a bucket folder", () => {
  assert.equal(gem15FolderOf(undefined), null)
  assert.equal(gem15FolderOf("latest"), null)
  assert.equal(gem15FolderOf("v1"), "gem-15")
  assert.equal(gem15FolderOf("1.0.0"), "gem-15")
  assert.equal(gem15FolderOf("gem-15_v1.0.0"), "gem-15") // an index page only
  assert.equal(gem15FolderOf("gem-15"), "gem-15")
  assert.equal(gem15FolderOf("v1.1"), "gem-15_v1.1.0")
  assert.equal(gem15FolderOf("1.1.0"), "gem-15_v1.1.0")
  assert.equal(gem15FolderOf("gem-15_v1.1.0"), "gem-15_v1.1.0")
  assert.equal(gem15FolderOf("v2"), "gem-15_v2.0.0")
})

test("latest: the newest folder holding STAC items, listed once", async () => {
  const asked: string[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input))
    const prefix = url.searchParams.get("prefix")!
    asked.push(prefix)
    const body = prefix === "gem-15_v"
      ? { prefixes: ["gem-15_v1.0.0/", "gem-15_v1.10.0/", "gem-15_v1.1.0/", "gem-15_v1.2.0/", "gem-15_vx/"] }
      // 1.10.0 is the newest but still empty (being uploaded); 1.2.0 has items.
      : prefix === "gem-15_v1.2.0/stac/gem-15/" ? { prefixes: ["gem-15_v1.2.0/stac/gem-15/m10_m100/"] } : {}
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  try {
    assert.equal(await gem15LatestFolder(), "gem-15_v1.2.0")
    assert.equal(await gem15LatestFolder(), "gem-15_v1.2.0")
    assert.deepEqual(asked, ["gem-15_v", "gem-15_v1.10.0/stac/gem-15/", "gem-15_v1.2.0/stac/gem-15/"])
  } finally {
    globalThis.fetch = real
  }
})
