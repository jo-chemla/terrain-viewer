import { appDemCore, type UpstreamEncoding } from "./normal-derived-protocol"
import { toTileImage, type TileImage } from "./tile-image"
import {
  differenceTile, fetchOperand as fetchOperandOf, sampleOperand, sampleOperandTile, fillTileTemplate, type Operand,
} from "@iconem/maplibre-dem-modes/difference"

/**
 * `demdiff://` - a derived DEM that is the difference of two elevation
 * sources, tile by tile: minuend minus subtrahend. The canonical use is a
 * normalised height model, DSM minus DTM: what stands on the ground
 * (canopy, buildings) with the ground itself subtracted, so 0 is bare
 * earth and 25 m is a 25 m tree, whatever the terrain underneath.
 *
 * The output is an ordinary Terrain-RGB tile, so the result behaves like any
 * other terrain source: 3D terrain shows the objects' heights, and every viz
 * mode (hillshade, hypsometric tint, slope, contours, ...) reads the
 * difference as if it were elevation - a hypsometric ramp from 0 to 40 m is
 * a canopy-height map.
 *
 * Both operands are fetched through the same decoded-tile cache the viz
 * protocols use (cog://, titiler, TMS, float32dem:// all work), at the same
 * z/x/y, so the two grids line up pixel for pixel whatever their native
 * resolutions; an operand with no tile that deep is read from its nearest
 * ancestor tile and upsampled bilinearly. A pixel missing from either side
 * (nodata, or nothing within 6 zoom levels) is written as 0 m, flagged with
 * alpha 254 so downstream decoders know it is a hole while MapLibre keeps
 * the terrain flat there rather than digging a pit to the Terrain-RGB
 * floor.
 *
 * URL: demdiff://<encA>/<encB>/<tileSize>/<encoded template A>/<encoded template B>/{z}/{x}/{y}
 */
// The size segment may carry each operand's start depth, "256~2~0": an
// operand whose tiles are larger than the output's (a 1024 px WMS under
// 256 px difference tiles) is read from its ancestor that many levels up, at
// its own pixel density, instead of asking it for every small tile.
//
// Two more fields may follow, "256~0~0~17~12": each operand's maxzoom (in its
// own tile numbering, empty when unknown). A 30 m DEM under a 0.5 m DSM has
// no tile at z18, and without this every tile first asked the coarse source
// for z18, z17 ... down to z12, one failed request after another, before
// reaching the tile that exists; past 6 levels it gave up (2026-11-17).
//
// The offset segment may carry a dead band, "0~0.5": a difference smaller
// than that many metres either way is written as the Terrain-RGB floor
// (-10000 m) with alpha 0, i.e. not drawn. For the nDSM mode only (its
// color-relief paints the floor transparent, the tile service reads alpha 0
// as no data): changes below the DEMs' own error stay off the map. The
// difference *source* never sets it, its tiles are a terrain.
const DEMDIFF_URL_RE = /^demdiff:\/\/(terrarium|mapbox)\/(terrarium|mapbox)\/(\d+)(?:~(\d+)~(\d+)(?:~(\d*)~(\d*))?)?\/(-?[\d.]+)(?:~([\d.]+))?\/([^/]+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)$/

export function buildDemDiffUrl(
  minuend: { template: string; encoding: UpstreamEncoding; tileSize?: number; maxzoom?: number },
  subtrahend: { template: string; encoding: UpstreamEncoding; tileSize?: number; maxzoom?: number },
  tileSize: number,
  /** Metres added to every difference (see CustomTerrainSource.diffOffsetM). */
  offsetM = 0,
  /** Differences with |value| below this many metres (offset included) are
   *  not drawn; 0 = off. */
  deadbandM = 0,
): string {
  // Embedded templates keep their own {z}/{x}/{y} percent-encoded so
  // maplibre's literal placeholder substitution only touches the trailing ones.
  const depth = (op: { tileSize?: number }) => Math.max(0, Math.round(Math.log2((op.tileSize ?? tileSize) / tileSize)))
  const dA = depth(minuend), dB = depth(subtrahend)
  const max = (op: { maxzoom?: number }) => (typeof op.maxzoom === "number" && Number.isFinite(op.maxzoom) ? String(Math.round(op.maxzoom)) : "")
  const mA = max(minuend), mB = max(subtrahend)
  const size = mA || mB ? `${tileSize}~${dA}~${dB}~${mA}~${mB}` : dA || dB ? `${tileSize}~${dA}~${dB}` : `${tileSize}`
  const band = Number.isFinite(deadbandM) && deadbandM > 0 ? `~${deadbandM}` : ""
  return `demdiff://${minuend.encoding}/${subtrahend.encoding}/${size}/${offsetM}${band}/${encodeURIComponent(minuend.template)}/${encodeURIComponent(subtrahend.template)}/{z}/{x}/{y}`
}

// The reading of the two operands, the sampling and the writing of the tile
// are @iconem/maplibre-dem-modes/difference (src/difference-tiles.ts); the
// address above and the app's core are this file's.
export { sampleOperand, sampleOperandTile, fillTileTemplate, type Operand }

/** An operand's tile at z/x/y or its nearest ancestor that exists, through
 *  the app's core (fetchOperand of the package). */
export function fetchOperand(template: string, enc: UpstreamEncoding, z: number, x: number, y: number, signal: AbortSignal, startDepth = 0): Promise<Operand | null> {
  return fetchOperandOf(appDemCore, template, enc, z, x, y, signal, startDepth)
}

export async function demDiffProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const m = params.url.match(DEMDIFF_URL_RE)
  if (!m) throw new Error(`Invalid demdiff protocol URL: ${params.url}`)
  const [, encA, encB, sizeStr, dAStr, dBStr, mAStr, mBStr, offsetStr, deadbandStr, tplA, tplB, zS, xS, yS] = m
  const z = parseInt(zS, 10), x = parseInt(xS, 10), y = parseInt(yS, 10)
  // Start depth: the tile-size shift, or deeper when the operand is known to
  // stop above the zoom that shift would ask for.
  const depth = (dStr: string | undefined, maxStr: string | undefined) => {
    const d = parseInt(dStr ?? "0", 10) || 0
    return maxStr ? Math.max(d, z - parseInt(maxStr, 10)) : d
  }
  const n = parseInt(sizeStr, 10)
  const out = await differenceTile(
    appDemCore,
    { tiles: decodeURIComponent(tplA), encoding: encA as UpstreamEncoding, startDepth: depth(dAStr, mAStr) },
    { tiles: decodeURIComponent(tplB), encoding: encB as UpstreamEncoding, startDepth: depth(dBStr, mBStr) },
    n, z, x, y,
    { offset: parseFloat(offsetStr) || 0, deadband: deadbandStr ? parseFloat(deadbandStr) || 0 : 0 },
    abortController.signal,
  )
  return { data: await toTileImage(out, n, n) }
}
