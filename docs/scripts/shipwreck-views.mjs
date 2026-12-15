// The views of /docs/features/shipwrecks: one place for the link and for the
// picture made from it (capture-shipwreck-shots.mjs). Coordinates come from the
// published files only: INFOMAR's shipwreck layer (GSI numbers), Pelagos's
// GeoJSON (UKHO numbers) and its NOAA AWOIS record (S-49, recentred on the hull). `depth` is the color
// range in metres: the seabed around the wreck at the low end, its top at the
// high end.

// Not a library entry: the link names the service itself (terrainType says how
// to read it), so the source lives in the link alone.
const NOAA_BAG = "https://gis.ngdc.noaa.gov/arcgis/rest/services/bag_bathymetry/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=514,514&format=tiff&pixelType=F32&noData=-9999&noDataInterpretation=esriNoDataMatchAny&f=image"

export const VIEWS = [
  { slug: "marmora", lat: 50.51213, lng: -8.8132, zoom: 15, depth: [-123, -117] },
  { slug: "canadian", lat: 51.58657, lng: -10.8056, zoom: 15, depth: [-157, -150] },
  { slug: "uss-s-49", lat: 38.33155, lng: -76.48775, zoom: 17.6, depth: [-41, -33], source: "noaa-bag" },
  { slug: "lusitania", lat: 51.41242, lng: -8.54783, zoom: 15, depth: [-89, -76] },
  { slug: "justicia", lat: 55.66305, lng: -7.72031, zoom: 15, depth: [-68, -62] },
  { slug: "audacious", lat: 55.47146, lng: -7.75209, zoom: 15, depth: [-61, -53] },
  { slug: "vancouver-city", lat: 51.3872, lng: -7.0692, zoom: 15, depth: [-83.5, -80.5] },
  { slug: "amiral-zede", lat: 52.0868, lng: -6.202, zoom: 15, depth: [-77.5, -67] },
  { slug: "jersey-city", lat: 55.80613, lng: -9.22712, zoom: 15, depth: [-138, -135] },
  { slug: "normandiet", lat: 53.7779, lng: -5.6412, zoom: 15, depth: [-90, -82.5] },
  { slug: "cairo", lat: 51.7973, lng: -6.6497, zoom: 15, depth: [-70, -66.5] },
  { slug: "canova", lat: 51.7819, lng: -7.4062, zoom: 15, depth: [-74.5, -70.5] },
]

export function hrefOf(v) {
  const noaa = v.source === "noaa-bag"
  const q = new URLSearchParams({
    appMode: "terrain", viewMode: "2d", lat: v.lat, lng: v.lng, zoom: v.zoom, pitch: 0, bearing: 0,
    terrainSourceA: noaa ? NOAA_BAG : "custom-ie-infomar-bathy10",
    ...(noaa ? { terrainType: "wms-raw", sourceNames: `${encodeURIComponent(NOAA_BAG)}=${encodeURIComponent("NOAA BAG bathymetry (NCEI)")}` } : {}),
    showHillshade: true, hillshadeMethod: "combined", hillshadeExag: 1,
    showColorRelief: true, colorReliefOpacity: 0.75, colorRamp: "viridis", colorRampTab: "sdr",
    customHypsoMinMax: true, minElevation: v.depth[0], maxElevation: v.depth[1],
  })
  return `/?${q}`
}
