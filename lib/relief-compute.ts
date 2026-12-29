// Where the relief and analysis tiles are computed: the beta setting "GPU
// compute for relief modes" (Settings > Beta; local, not in the URL).
//
// The setting lives in lib/settings-atoms.ts (reliefComputeAtom), which keeps
// this module's copy in step: the tile-address builders of sky view,
// openness, local dominance, cast shadows, the local relief model (pyramid)
// and, since 2026-12-29, slope, aspect, TRI, TPI, roughness, the curvatures
// and the structure tensor's measures read it here, so they need no
// argument for it and the tile service, which has no settings, builds the
// addresses it always built.
//
// The path is part of the tile address (`compute=webgl2`): the tile cache
// keys on the address, so a tile of one path is never served for another and
// a change of the setting draws the tiles again. "cpu" adds nothing: the
// addresses, and the cache entries, of before the setting existed.
//
// "auto" (since 2026-12-26) lets the core choose for each tile: WebGPU, else
// WebGL 2, else the CPU (autoOrder in packages/dem-core/src/gpu/index.ts).
import type { ComputePath } from "@iconem/dem-core"

export type ReliefComputePath = "cpu" | "auto" | "webgl2" | "webgpu"
export const RELIEF_COMPUTE_PATHS: readonly ReliefComputePath[] = ["cpu", "auto", "webgl2", "webgpu"]

let current: ReliefComputePath = "cpu"

export function reliefComputePath(): ReliefComputePath { return current }
export function setReliefComputePath(path: ReliefComputePath): void {
  current = RELIEF_COMPUTE_PATHS.includes(path) ? path : "cpu"
}

/** What a tile address ends with for the path in use: `first` is "?" for an
 *  address without a query yet, "&" otherwise. */
export function reliefComputeQuery(first: "?" | "&"): string {
  return current === "cpu" ? "" : `${first}compute=${current}`
}

/** The end of a tile-address pattern that reads the path back (one group). */
export const RELIEF_COMPUTE_QUERY_RE = "(?:[?&]compute=(webgl2|webgpu|auto))?"

/** The path an address asks for. */
export function reliefComputeOf(captured: string | undefined): ComputePath {
  return captured === "webgl2" || captured === "webgpu" || captured === "auto" ? captured : "cpu"
}
