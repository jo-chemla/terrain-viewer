// node scripts/test-lib.mjs lib/export-origin.test.ts
// What the app's files say about themselves: the keyless link, the credits
// with their licences, and the tags as written in a GeoTIFF and a video.
import { test } from "node:test"
import assert from "node:assert/strict"
import { fromArrayBuffer } from "geotiff"
import { BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat } from "mediabunny"
import { creditsWithLicences, creditText, fileOrigin, keylessUrl } from "./export-origin.ts"
import { encodeFloat32GeoTiff, encodeRgbaGeoTiff } from "./float-geotiff.ts"
import { buildRgbGeoTiff } from "./rgb-geotiff.ts"
import { georefFromBbox } from "./output-crs.ts"
import { captureDateFromTiffTags } from "./capture-date.ts"
import { terrainCreditById, terrainFileCredit } from "./terrain-credit.ts"
import { tagVideo } from "./video-tags.ts"
import customSources from "./custom-sources.json"

const APP = "https://terrain-viewer.iconem.com/"
const origin = fileOrigin({
  what: "Terrain Viewer export, élévation", href: `${APP}?lat=45.9&lng=7.65&zoom=13`, made: "Exported",
  credits: ['<a href="https://geo.example/fr">© Données géographiques, Česko</a>'],
  own: [{ name: "x", attribution: "© Données géographiques, Česko", infoUrl: "https://geo.example/fr", licenseName: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" }],
})

test("keylessUrl: no key, token or signature, at any level of encoding", () => {
  const SECRETS = ["s3cr3tVALUE", "AKIAEXAMPLE", "abc%2Fdef", "eyJhbGci.eyJzdWIi.sig-_9", "hunter22"]
  const inner = [
    "https://tiles.example/{z}/{x}/{y}.png?api_key=s3cr3tVALUE&v=2",
    "https://tiles.example/{z}/{x}/{y}.png?v=2&access_token=eyJhbGci.eyJzdWIi.sig-_9",
    "https://b.s3.amazonaws.com/dem.tif?X-Amz-Credential=AKIAEXAMPLE%2F2026&X-Amz-Signature=s3cr3tVALUE&X-Amz-Security-Token=abc%2Fdef%3D%3D",
    "https://acc.blob.core.windows.net/c/dem.tif?sv=2024&sig=abc%2Fdef%3D",
    "https://d1.cloudfront.net/dem.tif?Expires=1&Policy=s3cr3tVALUE&Signature=s3cr3tVALUE&Key-Pair-Id=AKIAEXAMPLE",
    "https://jo:hunter22@host.example/dem.tif",
    "https://basemaps.linz.govt.nz/{z}/{x}/{y}.webp?api=s3cr3tVALUE",
  ]
  for (const u of inner) {
    for (const href of [
      `${APP}?terrainSourceA=${encodeURIComponent(u)}&zoom=12`,
      `${APP}?sourceNames=${encodeURIComponent(`${encodeURIComponent(u)}=${encodeURIComponent("My DEM")}`)}&zoom=12`,
      `${APP}?drawingUrl=${encodeURIComponent(`${u},https://x.org/b.geojson`)}&zoom=12`,
    ]) {
      const out = keylessUrl(href)
      let decoded = out
      for (let i = 0; i < 3; i++) { for (const s of SECRETS) assert.ok(!decoded.includes(s), `${s} in ${decoded}`); decoded = decodeURIComponent(decoded) }
      assert.match(out, /&zoom=12$/)
      // The rest of the address is still there.
      assert.match(decoded, /dem\.tif|\{z\}\/\{x\}\/\{y\}/)
    }
  }
})

test("keylessUrl: the stored keys anywhere, placeholders and ordinary links untouched", () => {
  assert.equal(keylessUrl(`${APP}?basemapSource=https://x.org/my-stored-key/%7Bz%7D.png`, ["my-stored-key", "", "a"]), `${APP}?basemapSource=https://x.org/KEY_REMOVED/%7Bz%7D.png`)
  const sh = "https://sh.dataspace.copernicus.eu/ogc/wms/01234567-89ab-cdef-0123-456789abcdef?LAYERS=A"
  for (const u of [sh, encodeURIComponent(sh)]) assert.ok(!keylessUrl(`${APP}?basemapSource=${u}`).includes("456789abcdef"))
  for (const href of [
    `${APP}?terrainSourceA=mapterhorn&lat=45.97&lng=7.65&zoom=13&showSlope=true&colorRamp=a-b#h`,
    `${APP}?basemapSource=${encodeURIComponent("https://tiles.planet.com/{z}/{x}/{y}.png?api_key={planetKey}")}`,
    `${APP}?place=Monkey%20Island&sourceNames=${encodeURIComponent("https%3A%2F%2Fx.org%2Fa.tif=Donkey")}`,
  ]) assert.equal(keylessUrl(href), href)
})

test("credits: plain text, once each, with the licence on record", () => {
  assert.equal(creditText('<a href="https://a.b">A &amp; B &lt;c&gt;</a> &#169; &copy;'), "A & B <c> © ©")
  const [one, ...rest] = creditsWithLicences([terrainCreditById("mapterhorn"), terrainCreditById("mapterhorn"), undefined])
  assert.equal(rest.length, 0)
  assert.match(one, /Mapterhorn/)
  // A credit that already names its licence only gets the link.
  assert.deepEqual(creditsWithLicences(["Lab, CC BY 4.0"], [{ attribution: "Lab, CC BY 4.0", licenseName: "CC BY 4.0", licenseUrl: "https://l.org" }]), ["Lab, CC BY 4.0 (licence: https://l.org)"])
  // One credit under two licences: none is claimed.
  assert.deepEqual(creditsWithLicences(["Lab"], [{ attribution: "Lab", licenseName: "CC BY 4.0" }, { attribution: "Lab", licenseName: "CC BY-NC 4.0" }]), ["Lab"])
  // ... unless the file's own source says which.
  const flanders = (customSources.SAMPLE_TERRAIN_SOURCES as { id: string; name: string; licenseName?: string }[]).find((s) => s.name.startsWith("BEL - Flanders") && s.licenseName)!
  assert.ok(creditsWithLicences([terrainFileCredit(flanders.id)])[0].includes(flanders.licenseName!))
  // A difference: each source with its own.
  assert.deepEqual(creditsWithLicences(["A; B"], [{ attribution: "A", licenseName: "CC0" }, { attribution: "B", licenseName: "ODbL 1.0" }]), ["A (licence: CC0); B (licence: ODbL 1.0)"])
  assert.match(creditsWithLicences(["Unknown agency"])[0], /^Unknown agency$/)
  assert.match(fileOrigin({ what: "x", href: APP, credits: [] }).copyright, /Data credits: see the sources of the linked view/)
})

const W = 3, H = 2
const BBOX = { west: 0, south: 0, east: 300, north: 200 }
const floats = new Float32Array([1, 2, NaN, 4, 5, 6.5])
const written: [string, () => Promise<ArrayBuffer>][] = [
  ["float32", async () => encodeFloat32GeoTiff(floats, W, H, BBOX, 3857, undefined, origin)],
  ["rgba", async () => encodeRgbaGeoTiff(new Uint8Array(W * H * 4).fill(7), W, H, BBOX, 3857, undefined, origin)],
  ["rgb", async () => (await buildRgbGeoTiff(new Uint8Array(6), new Uint8Array(6), new Uint8Array(6), W, H, georefFromBbox(BBOX, 3857, W, H), undefined, origin)).arrayBuffer()],
]

/** Every tag of the one IFD, straight from the bytes. */
function readIfd(buf: ArrayBuffer) {
  const dv = new DataView(buf), n = dv.getUint16(8, true)
  return Array.from({ length: n }, (_, i) => {
    const at = 10 + i * 12, type = dv.getUint16(at + 2, true), count = dv.getUint32(at + 4, true)
    return { tag: dv.getUint16(at, true), type, count, bytes: type === 2 ? new Uint8Array(buf, count > 4 ? dv.getUint32(at + 8, true) : at + 8, count) : null }
  })
}

for (const [name, write] of written) test(`GeoTIFF ${name}: the three tags round trip in UTF-8, the rest is kept`, async () => {
  const buf = await write()
  const ifd = readIfd(buf)
  assert.deepEqual(ifd.map((e) => e.tag), ifd.map((e) => e.tag).sort((a, b) => a - b))
  const text = (tag: number) => {
    const b = ifd.find((e) => e.tag === tag)!.bytes!
    assert.equal(b[b.length - 1], 0)
    assert.equal(b.indexOf(0), b.length - 1)
    return new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(0, -1))
  }
  assert.equal(text(270), origin.description)
  assert.equal(text(33432), origin.copyright)
  assert.equal(text(305), origin.software)
  assert.match(text(33432), /© Données géographiques, Česko \(licence: CC BY 4\.0, https/)
  assert.equal(ifd.some((e) => e.tag === 306), false)
  const image = await (await fromArrayBuffer(buf)).getImage()
  assert.deepEqual(image.getBoundingBox(), [0, 0, 300, 200])
  assert.equal((image.getGeoKeys() as { ProjectedCSTypeGeoKey: number }).ProjectedCSTypeGeoKey, 3857)
  if (name === "float32") {
    assert.ok(Number.isNaN(image.getGDALNoData()))
    assert.deepEqual([...((await image.readRasters())[0] as Float32Array)], [...floats])
  }
})

test("our own description is no capture date, whatever the view's link or the layer's date", () => {
  const dated = fileOrigin({ what: "Terrain Viewer export, Esri Wayback, 2019-04-03", href: `${APP}?historicalDate=2019-04-03&sourceMeta=${encodeURIComponent('{"captureDate":"2019-04-03"}')}`, credits: [] })
  for (const o of [origin, dated]) assert.equal(captureDateFromTiffTags({ imageDescription: o.description, gdalMetadata: null, dateTime: null }), null)
})

/** A video of five VP9 key frames a second apart, the last one held for 3 s. */
async function video(webm: boolean): Promise<Blob> {
  const target = new BufferTarget()
  const output = new Output({ format: webm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: "fragmented" }), target })
  const source = new EncodedVideoPacketSource("vp9")
  output.addVideoTrack(source)
  await output.start()
  const meta = { decoderConfig: { codec: "vp09.00.10.08", codedWidth: 64, codedHeight: 32 } }
  for (let i = 0; i < 5; i++) await source.add(new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, 3, 0xf0, 1, i]), "key", i, i === 4 ? 3 : 1), meta)
  await output.finalize()
  return new Blob([target.buffer!], { type: webm ? "video/webm" : "video/mp4" })
}
const samples = async (blob: Blob) => {
  const track = (await new Input({ source: new BlobSource(blob), formats: [MP4, WEBM] }).getPrimaryVideoTrack())!
  const out: string[] = []
  for await (const p of new EncodedPacketSink(track).packets()) out.push(`${p.type} ${p.timestamp} ${p.duration} ${[...p.data].join()}`)
  return out
}

for (const webm of [false, true]) test(`video ${webm ? "WebM" : "MP4"}: tags written, samples untouched`, async () => {
  const before = await video(webm)
  const after = await tagVideo(before, origin)
  assert.equal(after.type, before.type)
  const tags = await new Input({ source: new BlobSource(after), formats: [MP4, WEBM] }).getMetadataTags()
  assert.equal(tags.title, "Terrain Viewer animation")
  assert.equal(tags.comment, origin.url)
  assert.equal(tags.raw![webm ? "COPYRIGHT" : "cprt"], origin.copyright)
  assert.equal(tags.raw![webm ? "ENCODER" : "©too"], origin.software)
  assert.equal(tags.raw![webm ? "DESCRIPTION" : "desc"], origin.description)
  assert.deepEqual(await samples(after), await samples(before))
  assert.equal((await samples(after)).length, 5)
})

test("a bare stream with no container is refused, not mangled", async () => {
  await assert.rejects(tagVideo(new Blob([new Uint8Array(64).fill(1)], { type: "video/mp4" }), origin))
})
