import type { DemCore, UpstreamEncoding } from "@iconem/dem-core"

/** Where a mode reads its elevation: a tile address, how it is encoded, the
 *  tile side, and the core to read through. A `demSource(...)` of
 *  @iconem/dem-core is one. */
export interface DemAddress {
  core: DemCore
  /** The tile address, with {z}, {x} and {y}. */
  tiles: string
  encoding: UpstreamEncoding
  tileSize: number
}
