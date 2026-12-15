// The solar geometry of the standalone page public/sun-position-estimator.html,
// read out of the page itself: the noon elevation its Earth diagram shows,
// against cases with a known answer and against the page's full formula.
//
//   node scripts/test-lib.mjs lib/sun-estimator-page.test.ts   (from the repository root)
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const html = readFileSync("public/sun-position-estimator.html", "utf8")
const code = html.slice(html.indexOf("const deg2rad"), html.indexOf("function wrap24"))
const { noonElevation, sunPosition, declination, eot, riseSetUTC } = new Function(
  `${code}; return { noonElevation, sunPosition, declination, eot, riseSetUTC }`,
)() as {
  noonElevation: (lat: number, day: number) => number
  sunPosition: (lat: number, lon: number, day: number, utc: number) => { el: number; az: number }
  declination: (day: number) => number
  eot: (day: number) => number
  riseSetUTC: (lat: number, lon: number, day: number) => { riseUTC: number | null }
}
const JUNE = 172, EQUINOX = 81, DECEMBER = 355
const near = (a: number, b: number, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`)

test("declination at the solstices and the equinox", () => {
  near(declination(JUNE), 23.44); near(declination(DECEMBER), -23.44); near(declination(EQUINOX), 0)
})

test("known noon elevations", () => {
  near(noonElevation(0, EQUINOX), 90)
  near(noonElevation(23.44, JUNE), 90) // Tropic of Cancer
  near(noonElevation(-23.44, DECEMBER), 90) // Tropic of Capricorn
  near(noonElevation(90, EQUINOX), 0) // both poles on the horizon
  near(noonElevation(-90, EQUINOX), 0)
  near(noonElevation(90, JUNE), 23.44)
  near(noonElevation(66.56, DECEMBER), 0) // Arctic Circle
  near(noonElevation(48.8566, JUNE), 64.6); near(noonElevation(48.8566, DECEMBER), 17.7) // Paris
})

test("polar night", () => {
  near(noonElevation(78.22, DECEMBER), -11.67) // Longyearbyen
  assert.equal(riseSetUTC(78.22, 15.6, DECEMBER).riseUTC, null)
})

test("agrees with the full formula at solar noon, every day and latitude", () => {
  for (let lat = -90; lat <= 90; lat += 7.5) for (let day = 1; day <= 365; day += 4) {
    const lon = 37, noonUTC = 12 - lon / 15 - eot(day) / 60
    near(noonElevation(lat, day), sunPosition(lat, lon, day, noonUTC).el, 1e-4)
  }
})
