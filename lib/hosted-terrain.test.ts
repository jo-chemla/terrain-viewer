// node scripts/test-lib.mjs lib/hosted-terrain.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { isHostedTerrain, writeHoles } from "./hosted-terrain"
import { terrariumToElevation } from "./elevation-encoding"
import { migrateLegacyUrlKeys } from "./url-keys"
import lib from "./custom-sources.json"

const hosted = lib.SAMPLE_TERRAIN_SOURCES.filter((s) => isHostedTerrain(s.url))

test("an archive is told by its path", () => {
  assert.ok(isHostedTerrain("pmtiles://https://terrain-viewer.iconem.com/hosted-terrain/a.pmtiles/{z}/{x}/{y}"))
  assert.ok(!isHostedTerrain("pmtiles://https://terrain-viewer.iconem.com/bathymetry/infomar-wrecks.pmtiles/{z}/{x}/{y}"))
})

test("outside the data becomes -10000 m, the data is left alone", () => {
  const p = new Uint8ClampedArray([128, 140, 64, 255, 128, 140, 65, 255])
  writeHoles(p)
  assert.equal(terrariumToElevation(p[0], p[1], p[2]), 140.25)
  assert.equal(terrariumToElevation(p[4], p[5], p[6]), -10000)
})

test("the Library's hosted entries: 512 px Terrarium, no deeper than the mark allows", () => {
  assert.ok(hosted.length >= 3)
  for (const s of hosted) {
    assert.equal(s.type, "terrarium")
    assert.equal(s.tileSize, 512)
    assert.ok(s.maxzoom! <= 18 && s.bounds && s.attribution && s.licenseName, s.id)
  }
})

test("a link to one of the three old Kiuic entries opens the hosted one", () => {
  const p = new URLSearchParams("sourceA=custom-mx-gliht-kiuic2-kmz&terrainSourceB=custom-mx-gliht-kiuic3-kmz&basemapSourceA=gliht-kiuic1-kmz-grey")
  assert.ok(migrateLegacyUrlKeys(p))
  assert.equal(p.get("terrainSourceA"), "custom-mx-gliht-kiuic")
  assert.equal(p.get("terrainSourceB"), "custom-mx-gliht-kiuic")
  assert.equal(p.get("basemapSourceA"), "gliht-kiuic1-kmz-grey")
  assert.ok(hosted.some((s) => s.id === "custom-mx-gliht-kiuic"))
})
