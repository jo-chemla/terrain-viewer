import type { TileImage } from "./tile-image"
// The mound (and pit) detector as the `tells://` maplibre custom protocol.
// The detector itself (the DoG of two local relief scales with its three
// vetoes, and the scale-space blob detector) is moundTile of
// @iconem/maplibre-dem-modes/mounds; this file is the address: the URL, its
// defaults, the finest zoom tiles are computed at, and the read through the
// app's core. The vector layer is named "tells".
//
// Output is an MVT (Mapbox Vector Tile) — the only way a maplibre custom protocol
// can deliver point features to a `{z}/{x}/{y}` vector source.
// See components/LayersAndSources/MapLayers.tsx.

import { appDemCore, buildProtocolUrl, type UpstreamEncoding } from "./normal-derived-protocol"
import { moundTile, MOUND_DEFAULTS as TELLS_DEFAULTS, MOUND_GPU_POLICY, type MoundOptions as TellsOptions } from "@iconem/maplibre-dem-modes/mounds"
import { reliefComputeOf, reliefComputeQuery } from "./relief-compute"

export {
  MOUND_GPU_POLICY, dogSigmaRangeM, MOUND_DOG_DEFAULTS as TELLS_DOG_DEFAULTS,
  type MoundOptions as TellsOptions, type MoundPolarity as TellsPolarity, type MoundMethod as TellsMethod,
} from "@iconem/maplibre-dem-modes/mounds"

const TELLS_PATH_RE = /^tells:\/\/(terrarium|mapbox)\/(\d+)\/([^/]+)\/(\d+)\/(-?\d+)\/(-?\d+)(?:\?(.*))?$/

/** Drawn marker diameter = this many times the mound's measured diameter
 *  (the tellsScaleMultiplier default; see tellsMeasuredScaleRadius in
 *  components/LayersAndSources/MapLayers.tsx). */
export const TELLS_MEASURED_SCALE_MULTIPLIER_DEFAULT = 10

/** Finest zoom the mound detector computes tiles at; MapLibre overzooms past it.
 *  Until 2026-12-07 this was 15 whatever the source, so on a LiDAR terrain
 *  the detector never saw a pixel finer than ~2.4 m (256 px tiles at 45°)
 *  and barrows under ~7 m were missed. Now the source's own maxzoom, never
 *  below 15 (a coarse source keeps the old behavior, its tiles upsampled)
 *  and at most 18. Per-tile cost does not grow with zoom (the LRM method
 *  reads a fixed set of ancestor tiles, the DoG method averages its grid
 *  down when the largest σ spans more than 8 px, lib/dog-blobs.ts), and a
 *  screen holds the same number of tiles at every zoom, so a finer cap only
 *  costs where you zoom in. */
export const TELLS_MIN_MAXZOOM = 15
export const TELLS_MAX_MAXZOOM = 18
export function tellsSourceMaxzoom(upstreamMaxzoom: number | undefined): number {
  const z = Number.isFinite(upstreamMaxzoom) ? Math.round(upstreamMaxzoom as number) : TELLS_MIN_MAXZOOM
  return Math.max(TELLS_MIN_MAXZOOM, Math.min(TELLS_MAX_MAXZOOM, z))
}

export function buildTellsProtocolUrl(
  upstreamTileTemplate: string, encoding: UpstreamEncoding, tileSize: number, opts: Partial<TellsOptions> = {},
): string {
  const o = { ...TELLS_DEFAULTS, ...opts }
  const base = buildProtocolUrl("tells", upstreamTileTemplate, encoding, tileSize)
  if (o.method === "dog") {
    // Only what the DoG method reads, so changing an LRM-only setting
    // (a veto, Tell Size) never refetches DoG tiles.
    const dog = new URLSearchParams({
      method: "dog",
      dMin: String(o.dogMinDiameterM),
      dMax: String(o.dogMaxDiameterM),
      dThr: String(o.dogThresholdM),
      dEdge: String(o.dogEdgeRatio),
      polarity: o.polarity,
    })
    return `${base}?${dog.toString()}${tellsComputeQuery("dog")}`
  }
  const params = new URLSearchParams({
    tellSize: String(o.tellSizeMeters),
    radius: String(o.radiusPx),
    minRelief: String(o.minReliefMeters),
    blobnessMin: String(o.blobnessMin),
    planMin: String(o.planMin),
    detHessMin: String(o.detHessianMin),
    measureScale: o.measureScale ? "1" : "0",
    polarity: o.polarity,
    vetoRes: o.vetoResolution,
  })
  return `${base}?${params.toString()}${tellsComputeQuery("lrm")}`
}

/** The setting "GPU compute for relief modes" in a mound address: only for a
 *  method the detector's policy gives a GPU path to (MOUND_GPU_POLICY: the
 *  difference of Gaussians, where a tile is large enough). For the local
 *  relief method the address, and so the cached tiles, are those of the CPU. */
function tellsComputeQuery(method: "dog" | "lrm"): string {
  return method === "dog" || MOUND_GPU_POLICY.lrm ? reliefComputeQuery("&") : ""
}

function num(q: URLSearchParams, key: string, fallback: number): number {
  const v = Number(q.get(key))
  return q.has(key) && Number.isFinite(v) ? v : fallback
}

export async function tellsProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const match = params.url.match(TELLS_PATH_RE)
  if (!match) throw new Error(`Invalid tells protocol URL: ${params.url}`)
  const [, encodingRaw, tileSizeStr, encodedTemplate, zStr, xStr, yStr, query] = match
  const encoding = encodingRaw as UpstreamEncoding
  const n = parseInt(tileSizeStr, 10)
  const upstreamTemplate = decodeURIComponent(encodedTemplate)
  const z = parseInt(zStr, 10)
  const x = parseInt(xStr, 10)
  const y = parseInt(yStr, 10)
  const signal = abortController.signal

  const q = new URLSearchParams(query ?? "")
  const opts: TellsOptions = {
    tellSizeMeters: q.has("tellSize") ? Number(q.get("tellSize")) : TELLS_DEFAULTS.tellSizeMeters,
    radiusPx: q.has("radius") ? Number(q.get("radius")) : TELLS_DEFAULTS.radiusPx,
    minReliefMeters: q.has("minRelief") ? Number(q.get("minRelief")) : TELLS_DEFAULTS.minReliefMeters,
    blobnessMin: q.has("blobnessMin") ? Number(q.get("blobnessMin")) : TELLS_DEFAULTS.blobnessMin,
    planMin: q.has("planMin") ? Number(q.get("planMin")) : TELLS_DEFAULTS.planMin,
    detHessianMin: q.has("detHessMin") ? Number(q.get("detHessMin")) : TELLS_DEFAULTS.detHessianMin,
    measureScale: q.get("measureScale") === "1",
    vetoResolution: q.get("vetoRes") === "fine" ? "fine" : TELLS_DEFAULTS.vetoResolution,
    polarity: q.get("polarity") === "pits" ? "pits" : q.get("polarity") === "both" ? "both" : "mounds",
    method: q.get("method") === "dog" ? "dog" : "lrm",
    dogMinDiameterM: num(q, "dMin", TELLS_DEFAULTS.dogMinDiameterM),
    dogMaxDiameterM: num(q, "dMax", TELLS_DEFAULTS.dogMaxDiameterM),
    dogThresholdM: num(q, "dThr", TELLS_DEFAULTS.dogThresholdM),
    dogEdgeRatio: num(q, "dEdge", TELLS_DEFAULTS.dogEdgeRatio),
    compute: reliefComputeOf(q.get("compute") ?? undefined),
  }
  const data = await moundTile({ core: appDemCore, tiles: upstreamTemplate, encoding, tileSize: n }, z, x, y, opts, signal, "tells")
  return { data }
}
