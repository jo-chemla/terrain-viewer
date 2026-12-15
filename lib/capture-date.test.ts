// node scripts/test-lib.mjs lib/capture-date.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { captureDateFromStac, captureDateFromTiffTags, gdalMetadataItems, isYearAlone, needsCaptureDateRead, normalizeCaptureDate, stacSidecarUrl } from "./capture-date.ts"

const NOW = Date.UTC(2026, 11, 14)

test("normalizeCaptureDate reads the forms files write", () => {
  assert.equal(normalizeCaptureDate("2019:07:15 08:54:45", NOW), "2019-07-15")
  assert.equal(normalizeCaptureDate("2019-07-15T08:54:45.682Z", NOW), "2019-07-15")
  assert.equal(normalizeCaptureDate("2019-07-15", NOW), "2019-07-15")
  assert.equal(normalizeCaptureDate("2019/07/15", NOW), "2019-07-15")
  assert.equal(normalizeCaptureDate("20190715", NOW), "2019-07-15")
  assert.equal(normalizeCaptureDate("20190715T085445", NOW), "2019-07-15")
  assert.equal(normalizeCaptureDate(" 2019-07-15 08:54 ", NOW), "2019-07-15")
})

test("normalizeCaptureDate refuses what is not a capture date", () => {
  assert.equal(normalizeCaptureDate("0000:00:00 00:00:00", NOW), null)
  assert.equal(normalizeCaptureDate("2019-02-30", NOW), null)
  assert.equal(normalizeCaptureDate("2019-13-01", NOW), null)
  assert.equal(normalizeCaptureDate("1700-01-01", NOW), null)
  assert.equal(normalizeCaptureDate("2031-01-01", NOW), null)
  assert.equal(normalizeCaptureDate("July 2019", NOW), null)
  assert.equal(normalizeCaptureDate("201907151", NOW), null)
  assert.equal(normalizeCaptureDate(undefined, NOW), null)
  assert.equal(normalizeCaptureDate(20190715, NOW), null)
})

test("gdalMetadataItems: names upper-cased, domains and bands included, entities decoded", () => {
  const xml = `<GDALMetadata>
  <Item name="AREA_OR_POINT">Area</Item>
  <Item name="AcquisitionDateTime" domain="IMAGERY">2019-07-15T08:54:45Z</Item>
  <Item name="DESCRIPTION" sample="0" role="description">Red &amp; co</Item>
</GDALMetadata>`
  const items = gdalMetadataItems(xml)
  assert.equal(items.get("ACQUISITIONDATETIME"), "2019-07-15T08:54:45Z")
  assert.equal(items.get("DESCRIPTION"), "Red & co")
  assert.equal(items.get("AREA_OR_POINT"), "Area")
})

test("captureDateFromTiffTags: acquisition items before the file's own date", () => {
  const gdal = `<GDALMetadata><Item name="TIFFTAG_DATETIME">2024:01:02 10:00:00</Item><Item name="ACQUISITIONDATETIME" domain="IMAGERY">2019-07-15T08:54:45Z</Item></GDALMetadata>`
  assert.deepEqual(captureDateFromTiffTags({ gdalMetadata: gdal, dateTime: "2024:01:02 10:00:00" }, NOW), { date: "2019-07-15", from: "GDAL metadata ACQUISITIONDATETIME" })
  // Landsat's DATE_ACQUIRED.
  assert.equal(captureDateFromTiffTags({ gdalMetadata: `<GDALMetadata><Item name="DATE_ACQUIRED">2001-05-04</Item></GDALMetadata>` }, NOW)?.date, "2001-05-04")
  // Only TIFFTAG_DATETIME: kept, said to be the file's date.
  const own = captureDateFromTiffTags({ gdalMetadata: `<GDALMetadata><Item name="TIFFTAG_DATETIME">2024:01:02 10:00:00</Item></GDALMetadata>` }, NOW)
  assert.equal(own?.date, "2024-01-02")
  assert.match(own?.from ?? "", /TIFFTAG_DATETIME/)
})

test("captureDateFromTiffTags: a JSON image description, then tag 306", () => {
  assert.equal(captureDateFromTiffTags({ imageDescription: JSON.stringify({ properties: { datetime: "2018-03-20T11:11:46Z" } }), dateTime: "2024:01:02 10:00:00" }, NOW)?.date, "2018-03-20")
  assert.equal(captureDateFromTiffTags({ imageDescription: "{ not json", dateTime: "2024:01:02 10:00:00" }, NOW)?.date, "2024-01-02")
  assert.match(captureDateFromTiffTags({ dateTime: "2024:01:02 10:00:00" }, NOW)?.from ?? "", /DateTime tag/)
  assert.equal(captureDateFromTiffTags({ imageDescription: "Drone ortho", dateTime: "0000:00:00 00:00:00" }, NOW), null)
  assert.equal(captureDateFromTiffTags({}, NOW), null)
})

test("captureDateFromStac: datetime, then start_datetime, then Planet's acquired", () => {
  assert.equal(captureDateFromStac({ type: "Feature", properties: { datetime: "2019-07-15T08:54:45Z" } }, NOW), "2019-07-15")
  assert.equal(captureDateFromStac({ properties: { datetime: null, start_datetime: "2020-01-01T00:00:00Z", end_datetime: "2020-12-31T00:00:00Z" } }, NOW), null)
  assert.equal(captureDateFromStac({ properties: { datetime: null, start_datetime: "2020-06-03T00:00:00Z", end_datetime: "2020-06-05T00:00:00Z" } }, NOW), "2020-06-03")
  assert.equal(captureDateFromStac({ properties: { acquired: "2021-06-01T10:00:00Z" } }, NOW), "2021-06-01")
  assert.equal(captureDateFromStac({ datetime: "2022-02-02" }, NOW), "2022-02-02")
  assert.equal(captureDateFromStac({ properties: {} }, NOW), null)
  assert.equal(captureDateFromStac(null, NOW), null)
})

test("a year written as its 1 January, or a period, is no capture day", () => {
  assert.equal(captureDateFromStac({ properties: { datetime: "2020-01-01T00:00:00Z" } }, NOW), null)
  assert.equal(captureDateFromStac({ properties: { datetime: "2020-07-01T00:00:00Z", start_datetime: "2020-01-01", end_datetime: "2020-12-31" } }, NOW), null)
  // A real capture on that day says its time.
  assert.equal(captureDateFromStac({ properties: { datetime: "2020-01-01T09:12:00Z" } }, NOW), "2020-01-01")
  assert.equal(captureDateFromTiffTags({ gdalMetadata: `<GDALMetadata><Item name="ACQUISITION_DATE">2020-01-01</Item></GDALMetadata>` }, NOW), null)
  for (const v of ["2020-01-01", "2020:01:01 00:00:00", "20200101", "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00+00:00"]) assert.equal(isYearAlone(v), true, v)
  for (const v of ["2020-01-02", "2020-01-01T10:00:00Z", "2020-11-01", undefined]) assert.equal(isYearAlone(v), false, String(v))
})

test("the file's own DateTime is weak evidence, the acquisition items are not", () => {
  assert.equal(captureDateFromTiffTags({ dateTime: "2024:01:02 10:00:00" }, NOW)?.weak, true)
  assert.equal(captureDateFromTiffTags({ gdalMetadata: `<GDALMetadata><Item name="DATE_ACQUIRED">2001-05-04</Item></GDALMetadata>` }, NOW)?.weak, undefined)
})

test("needsCaptureDateRead: the user's own undated GeoTIFFs, once", () => {
  const cog = { type: "cog", url: "https://x.org/a.tif" }
  assert.equal(needsCaptureDateRead(cog), true)
  assert.equal(needsCaptureDateRead({ type: "cog-local", url: "local-file://a" }), true)
  for (const s of [{ ...cog, captureDate: "2020-07-01" }, { ...cog, captureDateRead: true }, { ...cog, transient: true }, { ...cog, categorical: true }, { type: "tms", url: "https://x.org/{z}/{x}/{y}.png" }, { type: "cog", url: "https://x.org/{key}/a.tif" }]) assert.equal(needsCaptureDateRead(s), false, JSON.stringify(s))
})

test("stacSidecarUrl: the .json beside an http(s) GeoTIFF", () => {
  assert.equal(stacSidecarUrl("https://x.org/a/scene.tif"), "https://x.org/a/scene.json")
  assert.equal(stacSidecarUrl("https://x.org/a/scene.TIFF?sig=1"), "https://x.org/a/scene.json?sig=1")
  assert.equal(stacSidecarUrl("https://x.org/a/scene.png"), null)
  assert.equal(stacSidecarUrl("local-file://abc"), null)
})
