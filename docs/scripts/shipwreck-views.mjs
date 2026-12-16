// The views of the shipwreck galleries: one place for the link a card opens
// (docs/src/components/wrecks.tsx) and for the pictures made from it
// (capture-shipwreck-shots.mjs). Positions come from the published files only.
// `ref` is the wreck's GSI number in INFOMAR's inventory, whose own picture the
// card then shows; the others show ours, /docs/screenshots/shipwrecks/<slug>.jpg.

export const VIEWS = [
  { slug: "marmora", ref: 540, lat: 50.51213, lng: -8.8132, zoom: 15 },
  { slug: "canadian", ref: 122, lat: 51.58657, lng: -10.8056, zoom: 15 },
  { slug: "uss-s-49", lat: 38.33155, lng: -76.48775, zoom: 17.6, source: "custom-us-noaa-bag-bathy", pelagos: "AWOIS_2648" },
  { slug: "lusitania", ref: 155, lat: 51.41242, lng: -8.54783, zoom: 15 },
  { slug: "justicia", ref: 58, lat: 55.66305, lng: -7.72031, zoom: 15 },
  { slug: "audacious", ref: 111, lat: 55.47146, lng: -7.75209, zoom: 15 },
  { slug: "vancouver-city", ref: 482, lat: 51.3872, lng: -7.0692, zoom: 15 },
  { slug: "amiral-zede", ref: 464, lat: 52.0868, lng: -6.202, zoom: 15 },
  { slug: "jersey-city", ref: 2, lat: 55.80613, lng: -9.22712, zoom: 15 },
  { slug: "normandiet", ref: 595, lat: 53.7779, lng: -5.6412, zoom: 15 },
  { slug: "cairo", ref: 434, lat: 51.7973, lng: -6.6497, zoom: 15 },
  { slug: "canova", ref: 377, lat: 51.7819, lng: -7.4062, zoom: 15 },
]

// The wrecks on fine grids are in fine-wrecks.json (what was searched and
// dropped: .claude/memory/fine-bathymetry-wrecks.md).
const SERVICES = { "noaa-bag": "custom-us-noaa-bag-bathy", "rws-bodemhoogte": "custom-nl-rws-bathy1" }
/** A fine-wrecks.json record as a view. */
export const fineView = ({ slug, name, lat, lng, zoom, service }) => ({ slug, place: name, lat, lng, zoom, source: SERVICES[service] })

/** The app's link to a wreck: hillshade under the color ramp, the range read
 *  from the terrain on arrival (hypsoRange=view), the wreck's name in the
 *  search box (place).
 *  @param {{ lat: number, lng: number, zoom: number, source?: string, place?: string }} view */
export function wreckHref({ lat, lng, zoom, source, place }) {
  const q = new URLSearchParams({
    appMode: "terrain", viewMode: "2d", lat, lng, zoom, pitch: 0, bearing: 0,
    terrainSourceA: source ?? "custom-ie-infomar-bathy10",
    showHillshade: true, hillshadeMethod: "combined", hillshadeExag: 1,
    showColorRelief: true, colorReliefOpacity: 0.6, colorRamp: "viridis", colorRampTab: "sdr", hypsoRange: "view",
    ...(place ? { place } : {}),
  })
  return `/?${q}`
}

/** The library source of INFOMAR's own survey grids around the wrecks
 *  (build-infomar-cutouts.py); which wrecks it holds: src/generated/infomar-cutouts.json. */
export const CUTOUTS = "custom-ie-infomar-wrecks"

/** The zoom at which a hull is some 260 pixels long: it then fits in one of
 *  two views side by side, the sidebar open, on a laptop. */
const hullZoom = (lat, length) =>
  Math.round(10 * Math.min(18, Math.max(15.5, Math.log2(78271.517 * Math.cos((lat * Math.PI) / 180) * 260 / length)))) / 10

/** The same wreck twice, side by side, close up and the hull in the middle of
 *  each view: the streamed 10 m grid on the left, the survey's own grid on the
 *  right, on one range of colors (read from the left view).
 *  @param {{ lat: number, lng: number, place?: string, length?: number }} wreck */
export const compareHref = ({ lat, lng, place, length }) =>
  `${wreckHref({ lat, lng, zoom: hullZoom(lat, length || 100), place })}&${new URLSearchParams({ splitStyle: "side-by-side", gridLayout: "2x1", terrainSourceB: CUTOUTS })}`

export const hrefOf = wreckHref
