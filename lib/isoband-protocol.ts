// The Iso-line "at a value" as vector tiles, registered as `isoband://`:
// the tile and its one-pixel halo of the measure's DEM-shaped template
// (the terrain, a derived mode, luma:// over a light) run through marching
// squares at one threshold (d3-contour), which yields the POLYGONS of the
// area at or above the value; the line is those polygons' boundary. One
// geometry for both, so the fill stops exactly on the line, with no raster
// resampling between them. Two layers in the tile: "isoband" (polygons) and
// "isoline" (the rings as lines, minus the segments that run along the
// grid's border, which are the tile edge, not a contour).
//
// d3-contour places the value of pixel i at i + 0.5 and closes rings along
// the grid's outer edge; the grid is the padded one (halo 1), so a polygon
// reaches one pixel past the tile on every side (the vector tile's buffer),
// and adjacent tiles' fills meet without a seam.
import { appDemCore, buildProtocolUrl, type UpstreamEncoding } from "./normal-derived-protocol"
import { isolineTile } from "@iconem/maplibre-dem-modes/isolines"

const ISOBAND_URL_RE = /^isoband:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?v=(-?[\d.]+)(?:&s=(\d+))?(?:&m=(\d+))?$/

/** `smooth`: a box blur of that many pixels on the measure before the line
 *  is traced (the halo grows with it, so tiles still meet); `minLength`:
 *  runs of the line shorter than that many pixels are dropped. Both for
 *  the cliff line, which wants the outline of the steep areas rather than
 *  every wiggle and speck of the full-resolution measure. */
export function buildIsobandProtocolUrl(upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, value: number, opts: { smooth?: number; minLength?: number } = {}): string {
  const extra = `${opts.smooth ? `&s=${Math.round(opts.smooth)}` : ""}${opts.minLength ? `&m=${Math.round(opts.minLength)}` : ""}`
  return `${buildProtocolUrl("isoband", upstreamTileTemplate, encoding, tileSize)}?v=${Number.isFinite(value) ? value : 0}${extra}`
}

// The tracing (marching squares, the blur, the two layers) is isolineTile of
// @iconem/maplibre-dem-modes/isolines; the address is this protocol's.
export async function isobandProtocol(params: { url: string }, abortController: AbortController): Promise<{ data: Uint8Array }> {
  const match = params.url.match(ISOBAND_URL_RE)
  if (!match) throw new Error(`Invalid isoband protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, vStr, sStr, mStr] = match
  const data = await isolineTile(
    { core: appDemCore, tiles: decodeURIComponent(encodedTemplate), encoding: encodingRaw as UpstreamEncoding, tileSize: parseInt(tileSizeStr, 10) },
    parseInt(zStr, 10), parseInt(xStr, 10), parseInt(yStr, 10),
    { value: parseFloat(vStr), smooth: sStr ? parseInt(sStr, 10) : 0, minLength: mStr ? parseInt(mStr, 10) : 0 },
    abortController.signal,
  )
  return { data }
}
