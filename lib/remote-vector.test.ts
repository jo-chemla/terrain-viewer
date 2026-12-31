import test from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync } from "node:zlib"
import { fetchVectorData, geoJsonDataUrl, nameFromUrl } from "./remote-vector"

const collection = { type: "FeatureCollection", features: [{ type: "Feature", properties: { label: "A+b/c" }, geometry: { type: "Point", coordinates: [7.6586, 45.9763] } }] }
const text = JSON.stringify(collection)
const read = async (url: string) => {
  const got = await fetchVectorData(url)
  assert.ok("data" in got && got.format === "geojson")
  return JSON.parse(new TextDecoder().decode((got as { data: ArrayBuffer }).data))
}

test("a GeoJSON data: address is read without a request, plain or deflated", async () => {
  assert.deepEqual(await read(`data:application/geo+json;name=Test-marks;base64,${Buffer.from(text).toString("base64")}`), collection)
  assert.deepEqual(await read(`data:application/json;base64,${Buffer.from(text).toString("base64")}`), collection)
  const packed = deflateRawSync(Buffer.from(text)).toString("base64")
  assert.deepEqual(await read(`data:application/geo+json;name=x;enc=deflate;base64,${packed}`), collection)
  // A query-string parser turns the base64's "+" into a space.
  assert.deepEqual(await read(`data:application/geo+json;enc=deflate;base64,${packed.replace(/\+/g, " ")}`), collection)
})

test("a data: address names its layer; other schemes are refused", async () => {
  assert.equal(nameFromUrl("data:application/geo+json;name=Candidate-sites;base64,e30="), "Candidate sites")
  assert.equal(nameFromUrl("data:application/geo+json;base64,e30="), "Marks")
  assert.equal(nameFromUrl("https://host/a/sites.geojson?d=1"), "sites")
  assert.equal(geoJsonDataUrl("data:text/html;base64,e30="), null)
  await assert.rejects(fetchVectorData("data:text/html;base64,e30="), /expected an http/)
  await assert.rejects(fetchVectorData("javascript:alert(1)"), /expected an http/)
  await assert.rejects(fetchVectorData("data:application/geo+json;enc=deflate;base64,AAAA"), /cannot be read/)
})
