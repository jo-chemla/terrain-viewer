// Client-side Local Dominance tile computation, registered as the
// `local-dominance://` maplibre custom protocol. Same family as svf/openness
// (multi-direction terrain sampling) but a different quantity, and — crucially —
// a different sampling strategy built for speed (see below).
//
// Local Dominance (Hesse 2016; also RVT's "Local dominance"): place a virtual
// observer of eye height `oh` at each pixel and measure the angle DOWNWARD at
// which it sees the surrounding terrain, in several compass directions and at
// several distances, then average those angles. atan((zObserver − zTerrain) / d)
// is positive when the observer stands above what it's looking at, so the mean is
// high on local highs (mounds/ridges/tells that look down on their surroundings)
// and low/negative in enclosed depressions. It isolates closed mounds and pits,
// complementing Openness's general sky-exposure read.
//
// PERFORMANCE — pyramid octave sampling. A naive version samples every integer
// radius from minRadius to maxRadius at native resolution: directions ×
// (maxRadius−minRadius+1) atan calls per pixel over a maxRadius-wide halo — tens
// of millions of trig ops per tile plus a big neighbour fetch. Instead this snaps
// the annulus to powers of two and samples ONE ring per octave from the matching
// pyramid level (exactly LRM's ancestor-tile trick, lib/lrm-protocol.ts): a ring
// at native radius 2^L is a single 1-pixel step on the tile L levels up (already
// downsampled 2^L×, fetched once and shared across all 4^L fine sibling tiles).
// So a [2^a, 2^b] annulus costs directions × (b−a+1) samples (~a couple dozen)
// instead of directions × 2^b, and reads tiny coarse tiles instead of a wide
// native halo. The observer's own elevation is still read at full (native)
// resolution so local highs/lows aren't washed out.

import { localDominanceTile } from "@iconem/maplibre-dem-modes/relief"
import { appDemCore, buildProtocolUrl, type UpstreamEncoding } from "./normal-derived-protocol"
import { toTileImage, type TileImage } from "./tile-image"
import { RELIEF_COMPUTE_QUERY_RE, reliefComputeOf, reliefComputeQuery } from "./relief-compute"

// The end, `&compute=webgl2` or `&compute=webgpu`, is the beta GPU path (lib/relief-compute.ts).
const LD_URL_RE = new RegExp(String.raw`^local-dominance:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)\?rmin=(\d+)&rmax=(\d+)${RELIEF_COMPUTE_QUERY_RE}$`)

export function buildLocalDominanceProtocolUrl(
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number,
  minRadiusPx = 8, maxRadiusPx = 32,
): string {
  return `${buildProtocolUrl("local-dominance", upstreamTileTemplate, encoding, tileSize)}?rmin=${minRadiusPx}&rmax=${maxRadiusPx}${reliefComputeQuery("&")}`
}

export async function localDominanceProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(LD_URL_RE)
  if (!match) throw new Error(`Invalid Local Dominance protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, rminStr, rmaxStr, computeRaw] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)
  const signal = abortController.signal

  // The tile (the observer's own tile, one ancestor per octave, the worker
  // pool or the main thread in slices): @iconem/maplibre-dem-modes/relief.
  const pixels = await localDominanceTile(
    { core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y,
    { minRadiusPx: parseInt(rminStr, 10), maxRadiusPx: parseInt(rmaxStr, 10), compute: reliefComputeOf(computeRaw) }, signal,
  )
  return { data: await toTileImage(pixels, n, n) }
}
