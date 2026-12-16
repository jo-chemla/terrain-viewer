// The credit of a terrain source as the map's attribution line shows it:
// one function for the map (components/LayersAndSources/MapSources.tsx) and
// for the files the app writes (lib/export-origin.ts).
import customSources from "./custom-sources.json"
import { sourceCredit, withOperandCredits } from "./source-credit"
import { findTerrainSource } from "./terrain-catalog"
import type { TerrainSourceEntry } from "./source-schema"
import type { Credit } from "./export-origin"

const LIBRARY_TERRAIN = new Map((customSources.SAMPLE_TERRAIN_SOURCES as TerrainSourceEntry[]).map((s) => [s.id, s]))

/** A library or built-in entry by id, else the user's own. */
const findOperand = (id: string, customs: readonly TerrainSourceEntry[]) => LIBRARY_TERRAIN.get(id) ?? findTerrainSource(id, customs)

/** The source's credit (HTML, links kept); a difference credits both of its sources. */
export function terrainCredit(source: TerrainSourceEntry | null | undefined, customs: readonly TerrainSourceEntry[] = []): string | undefined {
  return source ? sourceCredit(withOperandCredits(source, (id) => findOperand(id, customs)), LIBRARY_TERRAIN.get(source.id)) : undefined
}

/** The same from an id, a Library entry not added yet included. */
export const terrainCreditById = (id: string | null | undefined, customs: readonly TerrainSourceEntry[] = []): string | undefined =>
  id ? terrainCredit(findTerrainSource(id, customs) ?? LIBRARY_TERRAIN.get(id), customs) : undefined

/** The same with the source's own licence, for a file made from it. */
export function terrainFileCredit(id: string | null | undefined, customs: readonly TerrainSourceEntry[] = []): Credit {
  const credit = terrainCreditById(id, customs)
  const source = id ? findTerrainSource(id, customs) ?? LIBRARY_TERRAIN.get(id) : undefined
  // A source added before its record had a licence takes the Library's.
  const library = source && LIBRARY_TERRAIN.get(source.id)
  return credit && { credit, licence: { name: source?.licenseName ?? library?.licenseName, url: source?.licenseUrl ?? library?.licenseUrl } }
}
