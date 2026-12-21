// float32dem://: a WMS, a WCS or an ArcGIS ImageServer that answers a
// Float32 GeoTIFF, as raster-dem tiles. The reading itself (the request, its
// retries, sparse files, an extent that drifted, the no-data fill) is
// @iconem/maplibre-dem-formats/geotiff (packages/maplibre-dem-formats); this
// file keeps what belongs to the app: the address format and its markers,
// and the note to lib/host-health.ts when a server stops answering.
import { fetchFloat32Raster as fetchFloat32Request, readRastersSparse, type Float32RequestOptions } from "@iconem/maplibre-dem-formats/geotiff"
import { terrariumPixels } from "@iconem/maplibre-dem-formats"
import { noteHostResult } from "./host-health"
import { NODATA_FILL_PARAM, NODATA_FLOOR_PARAM } from "./nodata"
import { toTileImage, type TileImage } from "./tile-image"

export { readRastersSparse }

/**
 * Ported from public/maplibre-raster-dem-wms-float32-generic.html (the IGN LidarHD
 * WMS-raw demo). Registers a `float32dem://` maplibre custom protocol: fetches a WMS
 * GetMap request that returns a raw Float32 GeoTIFF (band 0 = elevation in meters,
 * no RGB encoding), then re-encodes it in-memory as a Terrarium PNG so it can be
 * consumed directly as a `raster-dem` source (encoding: "terrarium") — skipping any
 * encode/decode round trip through byte-packed pixels, and giving far finer precision
 * for the *source* data than Terrain-RGB's fixed 0.1m step would: Terrarium's fractional
 * byte (B channel = (elevation - floor(elevation)) * 256) resolves to ~1/256m, i.e. ~4mm,
 * vs Terrain-RGB's 10cm — meaningful for LidarHD-grade data.
 *
 * URL format: float32dem://<host+path, no scheme> — the actual request is always made
 * over https. Use `{bbox-epsg-3857}` in the WMS query string; maplibre substitutes it
 * per-tile the same way it does for ordinary `type: "raster"` WMS sources.
 */
// Anti-aliasing supersampling for UNDERZOOMED WMS requests — dormant, not
// enabled on any shipped source yet. Rationale (IGN LiDAR-HD moiré,
// 2026-08-21): at mid zooms a mercator tile pixel spans many native-grid
// cells, and WMS servers typically fill a small GetMap by POINT-DECIMATING
// their native grid during reprojection — no low-pass filter — which
// aliases sub-meter texture into a beat-pattern grid that hillshade's
// derivative amplifies. Opting a source in = appending
// `&__supersample=2` (or 3/4) to its GetMap URL template: the protocol
// strips the marker, multiplies the request's WIDTH/HEIGHT by the factor,
// and BOX-downsamples the decoded floats back to the original size before
// Terrarium packing. Box (full-footprint average), deliberately NOT
// bilinear: bilinear is an interpolator — it only ever weighs the ~4
// samples nearest each output point, so at ratios ≥2 it skips input
// samples entirely and the aliasing survives; the box kernel integrates
// every sample in the F×F footprint exactly once, i.e. a proper
// decimation prefilter matched to the factor. Costs F² pixels per request.
const SUPERSAMPLE_RE = /[?&]__supersample=(\d+)/i

// Nodata fill for out-of-coverage cells — dormant unless a source opts in.
// Measured against IGN LiDAR-HD MNT/MNS (2026-09-12, Rade de Brest): the WMS
// returns a **-9999 sentinel** (declared in the GeoTIFF's GDAL_NODATA tag), never
// NaN — so the `isFinite` guard in the encode loop below fires on exactly zero
// samples, and a -9999 m pit sails straight through (it does NOT wrap: -9999 +
// 32768 = 22769 is in range, so Terrarium round-trips it exactly).
//
// Worse, the server's LAMB93 -> 3857 reprojection *interpolates* the sentinel
// against valid neighbours, smearing a fringe of intermediate garbage around
// every coverage boundary — a straddling MNT tile measured ~46951 cells at
// exactly -9999 plus ~1400 more spread continuously over -9374, -5000, -1000,
// -100, -50, -10. So an exact `v === nodata` test leaves a halo of deep pits,
// and so does any fixed floor placed down near the sentinel.
//
// The smear is strictly one-directional — blending -9999 with valid terrain can
// only land *below* the valid range, never above — so testing from below erases
// sentinel and fringe together, in one pass, with no hole bookkeeping:
//
//     if (v <= floor) v = fill
//
// The floor/fill pair and its "either implies the other" rule are shared with the
// COG path — see lib/nodata.ts for the full semantics. A URL is all this protocol
// receives, so the pair arrives as two markers appended by source-builder.ts
// (or hand-written on the source), stripped here before the GetMap goes out:
//
//   &__nodatafill=<meters>   what a hole is replaced with
//   &__nodatafloor=<meters>  at or below this = hole
//
// Neither marker = data passed through untouched, so generic float32dem:// sources
// (incl. real bathymetry) are unaffected.
//
// The IGN sources ship floor -20 / fill 0. The floor sits under the Etang de
// Lavalduc's -5..-10 m bed with margin, so no genuine French terrain is eaten;
// the fill sits at sea level because IGN's holes are water abutting a valid
// surface measuring -2.4 to -2.6 m, leaving a ~2.4 m step at the coverage
// boundary where filling at the floor would leave ~17.6 m of ledge for terrain
// skirts to hang off.
const NODATAFILL_RE = new RegExp(`[?&]${NODATA_FILL_PARAM}=(-?\\d+(?:\\.\\d+)?)`, "i")
const NODATAFLOOR_RE = new RegExp(`[?&]${NODATA_FLOOR_PARAM}=(-?\\d+(?:\\.\\d+)?)`, "i")

// WCS 2.0 request-shape rewrite. Most raw-elevation services this protocol talks
// to are WCS *1.0* GetCoverage, which takes `BBOX=minx,miny,maxx,maxy` +
// WIDTH/HEIGHT — byte-identical to the WMS GetMap shape, so `{bbox-epsg-3857}`
// templates straight in and no rewrite is needed (Norway, Finland, AHN, NRW,
// Baden-Wurttemberg, Brandenburg, Meckl.-Vorpommern, BKG, UK EA, Flanders).
//
// WCS *2.0* dropped BBOX entirely: it wants one `subset=` per axis and
// `scaleSize=` instead of WIDTH/HEIGHT. Sending BBOX to a 2.0.1 endpoint returns
// HTTP 504 (measured against TINITALY). Since maplibre can only ever substitute
// a comma-joined bbox, the conversion has to happen here.
//
// Opt in with `&__wcs2subset=<xAxis>,<yAxis>[,ogc|axis]`. The axis LABELS are
// part of the marker because servers disagree: TINITALY (Italy) publishes X/Y
// for a projected CRS, Digital Earth Africa publishes x/y, EMODnet Long/Lat,
// and Poland's GUGiK `y x` where y is easting. Getting them backwards silently
// returns the wrong region rather than an error, so it is explicit, not guessed.
//
// The third field picks how `scaleSize` names its axes, because the two servers
// we support want OPPOSITE spellings and reject the other outright:
//   ogc  (default) - OGC grid-axis URIs, .../1/i(W),.../1/j(H). TINITALY needs
//                    this and 404s on plain labels.
//   axis           - reuse the subset labels, x(W),y(H). Digital Earth Africa
//                    needs this and 500s on the OGC URIs.
//   ij             - bare grid labels, i(W),j(H). GeoServer (Helsinki,
//                    Rijkswaterstaat) answers ScaleAxisUndefined to both others.
const WCS2SUBSET_RE = /[?&]__wcs2subset=([A-Za-z]+),([A-Za-z]+)(?:,(ogc|axis|ij))?/i

/** A float32dem:// address as the request to make and the package's options:
 *  https, the three markers taken out of the address. */
export function float32Request(rawUrl: string): { url: string; options: Float32RequestOptions } {
  let url = "https://" + rawUrl.replace(/^float32dem:\/\//, "")
  const options: Float32RequestOptions = {}
  const ssMatch = url.match(SUPERSAMPLE_RE)
  if (ssMatch) {
    options.supersample = Math.max(1, Math.min(4, parseInt(ssMatch[1], 10) || 1))
    url = url.replace(SUPERSAMPLE_RE, "")
  }
  const wcs2Match = url.match(WCS2SUBSET_RE)
  if (wcs2Match) {
    options.wcs2 = { x: wcs2Match[1], y: wcs2Match[2], scale: wcs2Match[3]?.toLowerCase() as "ogc" | "axis" | "ij" | undefined }
    url = url.replace(WCS2SUBSET_RE, "")
  }
  const fillMatch = url.match(NODATAFILL_RE)
  const floorMatch = url.match(NODATAFLOOR_RE)
  if (fillMatch) { options.nodataFill = parseFloat(fillMatch[1]); url = url.replace(NODATAFILL_RE, "") }
  if (floorMatch) { options.nodataFloor = parseFloat(floorMatch[1]); url = url.replace(NODATAFLOOR_RE, "") }
  return { url, options }
}

/** Fetches and decodes one float32 GeoTIFF GetMap/WCS response into
 *  elevations, with every marker (supersample, WCS 2.0, nodata fill) applied.
 *  The tile handler below encodes the result; the export's region reader
 *  (lib/region-readers.ts) uses the floats directly, for a whole area in one
 *  request. */
export async function fetchFloat32Raster(rawUrl: string, signal?: AbortSignal): Promise<{ data: ArrayLike<number>; width: number; height: number; hole?: Uint8Array }> {
  const { url, options } = float32Request(rawUrl)
  return fetchFloat32Request(url, { ...options, signal, onHostResult: (host, ok) => noteHostResult(host, ok) })
}

export async function float32demProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const raster = await fetchFloat32Raster(params.url, abortController.signal)
  // Terrarium, a hole at its fill height with alpha 254 (terrariumPixels).
  return { data: await toTileImage(terrariumPixels(raster), raster.width, raster.height) }
}
