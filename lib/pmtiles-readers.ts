// One PMTiles reader per archive for the whole app: the map's `pmtiles://`
// protocol (TerrainViewer.tsx registers `pmtilesTile`) and the
// code that reads an archive by hand (the building shadows' tile reader,
// lib/building-tiles.ts) go through the same PMTiles instance, so the
// archive's header and directories are fetched once and shared: a vector
// overlay already drawn from Overture's archive leaves the shadows only
// the tiles themselves to range-request.
//
// MapLibre's types only: Protocol only shapes its answers for addProtocol.
import { PMTiles, Protocol } from "pmtiles"
import type { AddProtocolAction } from "maplibre-gl"

export const sharedPmtilesProtocol = new Protocol()

/** The `pmtiles://` handler the map gets. A picture or elevation tile the
 *  archive does not hold is an error, as a 404 is for plain tiles: MapLibre
 *  then draws the coarser tile above it. Protocol alone answers "no data",
 *  which counts as a loaded tile and leaves a hole, in an archive that is
 *  deeper in some places than in others (INFOMAR's wrecks: zoom 16 at a wreck,
 *  zoom 13 around it). Vector archives keep Protocol's empty tile. */
export const pmtilesTile: AddProtocolAction = async (request, controller) => {
  const result = await (sharedPmtilesProtocol.tile(request, controller) as ReturnType<AddProtocolAction>)
  if (!result.data && request.type !== "json") throw new Error(`No tile in the archive: ${request.url}`)
  return result
}

/** The reader of an archive address (with or without the `pmtiles://` prefix). */
export function pmtilesReader(url: string): PMTiles {
  const address = url.replace(/^pmtiles:\/\//, "")
  let reader = sharedPmtilesProtocol.get(address)
  if (!reader) {
    reader = new PMTiles(address)
    sharedPmtilesProtocol.add(reader)
  }
  return reader
}
