// Known mounds: the heritage overlays of the Library (Heritage Watch AI's
// Wikidata, OpenStreetMap and national-inventory exports) cut down to the
// features that are mounds (tumuli, barrows, tells, kurgans, cairns), as
// MapLibre filters. The mound detector's "Known mounds" toggle draws them
// over its candidates, and scripts/eval-mound-detector.mjs scores the
// detector against the same features with the same filters.
//
// What the tiles carry (checked 2026-12-07 at Normanton Down, the Khabur and
// the Amuq plain):
//  - Wikidata (`wikidata` layer): `cls`, a comma list of the item's classes
//    WITH their superclasses (a bowl barrow lists Q34023 tumulus and
//    Q1584134 mound), so one class test catches every subclass.
//  - OSM (`osm` points, `shapes` footprints): only `historic` and `name`;
//    the export drops `archaeological_site=*` and `site_type=*`, so an
//    unnamed `historic=archaeological_site` barrow cannot be told from any
//    other site. Kept: `historic=tumulus` and mound words in the name.
//  - Inventories (`sources` layer): `name`, `source`, `kind`; Historic
//    England's titles ("Bowl barrow 450m south of ..."), Mérimée's
//    ("Tumulus de ..."), so mound words in the name.
//
// Plain TypeScript with no imports: build scripts read it through Node's
// type stripping.

/** Wikidata classes of mounds (verified with wbgetentities, 2026-12-07). */
export const MOUND_QIDS: readonly { qid: string; label: string }[] = [
  { qid: "Q34023", label: "tumulus (barrow)" },
  { qid: "Q1584134", label: "mound" },
  { qid: "Q755017", label: "tell (settlement mound)" },
  { qid: "Q5737", label: "burial mound, kurgan" },
  { qid: "Q7321974", label: "cairn" },
  { qid: "Q120804029", label: "tumuli group" },
  { qid: "Q2046325", label: "round barrow" },
  { qid: "Q2046310", label: "bowl barrow" },
  { qid: "Q1652352", label: "long barrow" },
]

/** Words that name a mound, looked for anywhere in a lower-cased name. */
export const MOUND_NAME_WORDS: readonly string[] = [
  "barrow", "tumul", "túmul", "kurgan", "курган", "cairn", "mound",
  "grafheuvel", "gravhøj", "gravhög", "hügelgrab", "grabhügel", "hügelgräber",
  "höyük", "hoyuk", "tepe", "tappeh", "kofun", "古墳", "تل ",
]
/** Words that name a mound only as a whole word ("Tell Brak", not
 *  "Castell"): looked for between spaces of the padded, lower-cased name. */
export const MOUND_NAME_WHOLE_WORDS: readonly string[] = ["tell", "tel", "tall", "tuma"]

type Expr = unknown[]

const lowerName = (field: string): Expr => ["downcase", ["to-string", ["coalesce", ["get", field], ""]]]
/** A name (any of `fields`) holding a mound word. */
export function moundNameFilter(fields: readonly string[] = ["name"]): Expr {
  const tests: Expr[] = []
  for (const f of fields) {
    for (const w of MOUND_NAME_WORDS) tests.push(["in", w, lowerName(f)])
    const padded: Expr = ["concat", " ", lowerName(f), " "]
    for (const w of MOUND_NAME_WHOLE_WORDS) tests.push(["in", ` ${w} `, padded])
  }
  return ["any", ...tests]
}

/** A Wikidata item of one of the mound classes (`cls` holds classes and
 *  superclasses, comma-separated: looked for between commas so that Q5737
 *  is not found in Q57371). */
export function moundClassFilter(): Expr {
  const cls: Expr = ["concat", ",", ["to-string", ["coalesce", ["get", "cls"], ""]], ","]
  return ["any", ...MOUND_QIDS.map(({ qid }) => ["in", `,${qid},`, cls])]
}

/** OSM: `historic=tumulus`, or a mound word in the name. */
export function moundOsmFilter(): Expr {
  return ["any", ["==", ["get", "historic"], "tumulus"], moundNameFilter(["name", "name_en"])]
}

/** The ids of the Known mounds entries (lib/vector-sources.ts), the
 *  overlays the detector's toggle adds, in drawing order. */
export const KNOWN_MOUND_SOURCE_IDS = ["known-mounds-inventories", "known-mounds-osm", "known-mounds-wikidata"] as const

/** The Known mounds' point radius (px at zoom 16, scaled down with zoom by
 *  pointRadiusExpression): 1.5 times the vector overlays' default of 6. */
export const KNOWN_MOUND_POINT_RADIUS = 9

/** Where the Known mounds' Zoom to button goes: the Normanton Down and
 *  Stonehenge Down barrow cemeteries (the detector's first evaluation area,
 *  scripts/eval-mound-detector.mjs), where all three exports hold mounds.
 *  Each entry needs its own: the base entries' samples (Paris for the
 *  inventories, Damascus for OSM, Rome for Wikidata) show heritage sites,
 *  not mounds, and Paris has none. */
export const KNOWN_MOUND_SAMPLE = { lng: -1.83, lat: 51.17, zoom: 14 } as const

/** Each Known mounds entry: the Library entry it filters and its filter. */
export const KNOWN_MOUND_SOURCES: readonly { id: (typeof KNOWN_MOUND_SOURCE_IDS)[number]; base: string; name: string; shortName: string; color: string; filter: () => Expr }[] = [
  { id: "known-mounds-wikidata", base: "hwai-heritage-wikidata", name: "Known mounds - Wikidata (tumuli, barrows, tells, kurgans, cairns)", shortName: "Mounds: Wikidata", color: "#facc15", filter: moundClassFilter },
  { id: "known-mounds-osm", base: "hwai-heritage-osm", name: "Known mounds - OpenStreetMap (historic=tumulus, mound names)", shortName: "Mounds: OSM", color: "#22d3ee", filter: moundOsmFilter },
  { id: "known-mounds-inventories", base: "hwai-heritage-inventories", name: "Known mounds - national inventories (mound names)", shortName: "Mounds: inventories", color: "#a3e635", filter: () => moundNameFilter(["name"]) },
]
