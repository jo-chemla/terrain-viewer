import type { TileImage } from "./tile-image"
// Shared "horizon angle" ray-marching core behind both svf-protocol.ts and
// openness-protocol.ts — Sky View Factor and (positive/negative) Openness are
// both built from the same underlying quantity (Yokoyama et al. 2002; Zakšek et
// al. 2011 for SVF): in each of several compass directions, march outward from
// the center pixel and find the steepest elevation angle to any point along that
// ray — the "horizon angle" in that direction. SVF and Openness then just apply
// different formulas to the same set of per-direction angles.
//
// Deliberately the *simplest* viable version, not the literature's full accuracy:
// - Fixed 8 compass directions (not the 16-32 RVT typically uses).
// - Integer-pixel ray steps (round to nearest same-zoom pixel each step) rather
//   than bilinear-sampling fractional points along the ray.
// - No anisotropic/weighted sky-sector integration for SVF — the common
//   simplified estimator (mean of sin(angle) across directions) instead of the
//   literature's per-sector solid-angle weighting.
// A later pass can raise direction count, switch to bilinear ray sampling, or
// adopt the more precise SVF integral — this just needs the same per-direction
// angles, so upgrading is additive, not a rewrite.
//
// PERFORMANCE — "fast" precision. The precise path above fetches a native-
// resolution halo `radiusPx` wide around the tile
// (fetchPaddedElevationGrid) — fine at small radii, but at a large one (32-64px)
// that's a lot of same-zoom neighbor-tile data to fetch and march through, per
// output tile. lib/local-dominance-protocol.ts sidesteps the equivalent cost for
// its own "look at neighbors at increasing radii" quantity via the tile pyramid:
// one coarse ancestor pixel per octave instead of marching every native pixel.
// That trick is NOT safely portable here as-is, though — it works for local
// dominance because that's a MEAN across many samples (a coarse per-octave
// sample is a legitimate low-pass proxy for an average), whereas horizon angle
// is a MAX: the single steepest obstruction along each ray. Coarsening the
// search risks silently skipping past a narrow, nearby ridge that dominates the
// true horizon angle — a systematic *underestimate* of occlusion, a worse
// failure mode than local dominance's smoothing bias.
//
// The compromise "fast" precision takes: within FAST_NATIVE_RADIUS_PX, only
// visit powers-of-two radii (1, 2, 4, 8, ...) instead of every native pixel —
// the same octave/pyramid idea as the far-field trick below, just one level
// earlier, so near-field cost grows with log2(radius) instead of radius. r=1
// (the single nearest, highest-leverage sample — largest angular contribution
// per unit missed) is always visited, and the exact requested radius is
// always visited too even if the doubling sequence overshoots it, so the
// user's slider setting is still a hard boundary. This means "fast" no longer
// exactly matches "precise" even at small radii the way it used to (it's a
// genuine approximation everywhere now, not just past FAST_NATIVE_RADIUS_PX) —
// beyond that radius, it additionally falls back to local dominance's
// one-ancestor-pixel-per-octave trick for the far field, where a given ring's
// angular contribution is small anyway (atan(height/distance) flattens with
// distance) and a missed peak costs less. Each far ring samples 3 angular
// sub-offsets (not local dominance's single sample) and takes their max, not
// their mean — still a MAX operation, just a cheap hedge against the ring's
// one sample point happening to land on a locally low spot in that direction.
// Neither trick recovers genuine sub-sample detail the way native marching
// does — both are an approximation offered as an opt-in speed/precision
// tradeoff, not a replacement for "precise".

import { horizonTile, type HorizonPrecision } from "@iconem/maplibre-dem-modes/relief"
import { appDemCore, type UpstreamEncoding } from "./normal-derived-protocol"
import type { HorizonAggregate } from "./horizon-kernel"
import type { ComputePath } from "@iconem/dem-core"
import { toTileImage } from "./tile-image"

export type { HorizonAggregate, HorizonPrecision }

// The tile itself (the near grid, the far rings of "fast" precision, the
// worker pool or the main thread in slices) is horizonTile of
// @iconem/maplibre-dem-modes/relief; the per-pixel loop is the horizon kernel
// of @iconem/dem-core.

export const RAD_TO_DEG = 180 / Math.PI

export interface RunHorizonAngleProtocolParams {
  upstreamTemplate: string
  encoding: UpstreamEncoding
  n: number
  z: number
  x: number
  y: number
  signal: AbortSignal
  radiusPx: number
  precision: HorizonPrecision
  sign: 1 | -1
  /** "svf": `(1 - mean(sin(clamp(angle, >=0)))) * 100`; "openness":
   *  `-mean(angle) * RAD_TO_DEG`. The one piece that differs between them. */
  aggregate: HorizonAggregate
  /** Where the tile is computed (the beta GPU paths). Default "cpu". */
  compute?: ComputePath
}

export async function runHorizonAngleProtocol(params: RunHorizonAngleProtocolParams): Promise<{ data: TileImage }> {
  const { upstreamTemplate, encoding, n, z, x, y, signal, radiusPx, precision, sign, aggregate, compute } = params
  const pixels = await horizonTile(
    { core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y,
    { radiusPx, precision, sign, aggregate, compute }, signal,
  )
  return { data: await toTileImage(pixels, n, n) }
}
