// The heritage overlays removed from the Library on 2026-12-10, as entries
// for the tests that exercised generic features through them (compact
// GeoJSON, app files, paged ArcGIS, feature cards). Not imported by the app.
import type { VectorSourceEntry } from "../source-schema"
import retired from "./retired-heritage-sources.json"

const ENTRIES = (retired as unknown as { entries: VectorSourceEntry[] }).entries
  .map((s) => ({ ...s, kind: "vector" as const, section: s.section ?? ("library" as const) }))

/** A retired entry by id (throws on an unknown id, so a typo fails loudly). */
export function retiredHeritageSource(id: string): VectorSourceEntry {
  const e = ENTRIES.find((s) => s.id === id)
  if (!e) throw new Error(`no retired heritage source ${id}`)
  return e
}

export const RETIRED_HERITAGE_SOURCES: readonly VectorSourceEntry[] = ENTRIES
