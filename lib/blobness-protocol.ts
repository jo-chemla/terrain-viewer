// Client-side structure-tensor "blobness" tile computation, registered as the
// `blobness://` maplibre custom protocol. See lib/normal-derived-protocol.ts for
// the shared pipeline. Unlike TRI/TPI/Roughness (plain 3x3 neighborhood
// aggregations), blobness needs the Horn gradient *at* each of the 9 cells of a
// 3x3 neighborhood, and each of those gradients itself needs its own 3x3
// neighborhood — so it reads a 5x5 (halo=2) window (its own tile loop,
// blobnessProtocol below) rather than runNormalDerivedProtocol's fixed 3x3 ElevationWindow.
//
// This is the Förstner/Harris-style structure tensor: J = [[Ixx, Ixy], [Ixy, Iyy]]
// where Ixx/Iyy/Ixy are the 3x3-box-averaged gx², gy², gx·gy (gx, gy the Horn
// gradient at each of the 9 sub-cells) — literally a local 2D PCA of the window's
// gradient vectors: J's eigenvalues are the variance of those vectors along its
// eigenvectors. Three modes share this one protocol, selected by a `?mode=` suffix
// (see buildBlobnessProtocolUrl), all read off the same tensor:
//  - "blobness": det(J)/trace(J) (the harmonic-mean-ish combination of both
//    eigenvalues) — large where gradient direction varies across the window in
//    every direction (peaks, pits, saddles, knolls — "blob-like" surface features)
//    and near zero on a uniform slope or straight ridge/valley, where the gradient
//    barely changes direction even though its magnitude may be large. Conflates
//    "how blob-like" with "how steep", the same way Casorati curvature and
//    det-hessian each conflate magnitude and shape in their own way.
//  - "eigen-ratio": λmin/λmax (0-100, as a percentage) — isolates the *shape*
//    question alone, independent of magnitude: 0 where the gradient field is
//    perfectly coherent (an edge — slope, ridge, or valley, all equally "linear"),
//    100 where it's perfectly isotropic (a blob — peak/pit/saddle). Two patches
//    with the same blobness score but different steepness will still read
//    differently here; two with different steepness but the same *shape* won't.
//  - "orientation": the direction a linear feature runs, as a compass axis
//    0-180° (an axis has no inherent direction — 0° and 180° are the same
//    axis, unlike Aspect's full 0-360° compass bearing): a ridge, valley or
//    fault line running north-south reads 0° (or 180°), one running
//    east-west 90°, one running north-east to south-west 45°. It is the
//    axis of the tensor's MINOR eigenvector, i.e. the dominant gradient
//    direction (the major eigenvector, across the feature) turned by 90°;
//    until 2026-11-26 the value was that across-axis itself (a north-south
//    ridge read 90°), which nobody read the intended way. On a plane the
//    "feature" is the contour: a plane rising to the north-east reads 135°.
//    Not mirrored, unlike Aspect was: Horn's dx (west - east) and dy (south -
//    north) are both negated, and the tensor is quadratic in them
//    (blobness-protocol.test.ts).
//    Most meaningful where eigen-ratio is low (a coherent edge) and closer
//    to noise where it's high (an isotropic blob has no dominant axis).

import {
  sharedTileCache, fetchPaddedElevationGrid, tileGroundResolutionM, buildProtocolUrl, type UpstreamEncoding,
} from "./normal-derived-protocol"
import { terrariumTile } from "./elevation-encoding"
import { toTileImage, type TileImage } from "./tile-image"
import { computeStructureTensorValues, type BlobnessMode } from "./kernels/structure-tensor"

export { computeStructureTensor, computeBlobness, eigenRatioFromTensor, orientationFromTensor, type BlobnessMode } from "./kernels/structure-tensor"

const BLOBNESS_URL_RE = /^blobness:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?mode=(blobness|eigen-ratio|orientation)$/

export function buildBlobnessProtocolUrl(
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, mode: BlobnessMode = "blobness",
): string {
  return `${buildProtocolUrl("blobness", upstreamTileTemplate, encoding, tileSize)}?mode=${mode}`
}

// The tile's pixel loop is a plain function (lib/kernels/structure-tensor.ts);
// values first, pixels after (terrariumTile: the bytes writeTerrariumPx wrote).
export async function blobnessProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(BLOBNESS_URL_RE)
  if (!match) throw new Error(`Invalid blobness protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, modeRaw] = match
  const mode = (modeRaw as BlobnessMode) ?? "blobness"
  const n = parseInt(tileSizeStr, 10)
  const z = parseInt(zStr, 10), x = parseInt(xStr, 10), y = parseInt(yStr, 10)
  const HALO = 2
  const { padded, stride } = await fetchPaddedElevationGrid(
    sharedTileCache, decodeURIComponent(encodedTemplate), encodingRaw as UpstreamEncoding, z, x, y, n, abortController.signal, HALO,
  )
  const values = new Float64Array(n * n)
  computeStructureTensorValues(padded, stride, n, n, 1 / tileGroundResolutionM(n, z, y), mode, values)
  return { data: await toTileImage(terrariumTile(values), n, n) }
}
