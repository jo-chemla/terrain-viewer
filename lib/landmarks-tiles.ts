// Overture tiles rewritten for the Landmarks layers (maplibre-landmarks), in
// lib/landmarks-worker.ts, off the main thread. Two rewrites:
//
//   - Buildings with inferred roofs (Roofs: Inferred). The library builds a roof
//     only from a building's `roof_shape`, and Overture has one for few buildings
//     (in Paris about 2 % of buildings, half of the building parts). This copies
//     each building tile with a `tv_roof_shape` field: the stated shape, else a
//     guess from the building's class, floors and footprint (`tv_roof_inferred`
//     true), and the RoofsLayer reads that field instead. The guess: houses,
//     churches and farm buildings gabled; blocks of 4 to 9 floors mansard (the
//     Paris block, a guess anywhere else); lower buildings hipped; towers,
//     industry, retail, transport and footprints over 3000 m² flat. Building
//     parts are left as mapped (a part is drawn on purpose), and so is a
//     building drawn by its parts. The 3DTiled demo (jo-chemla/3dtiled-to-3dtiles,
//     buildings/roofs.js) guesses nothing: its untagged buildings stay flat.
//
//   - Overture's trees in Protomaps' names (keyless trees). The library's tree
//     filters read a `kind` of `tree` (points of `pois`), `forest`, `wood` or
//     `park` (polygons of `landuse`) and polygons of `water`: names hard-coded
//     there. Overture's base theme has the same OpenStreetMap trees as `land`
//     points of class `tree`, woods and forests as `land` polygons, parks in
//     `land_use`, water in `water`. This copies those, renamed, into a small
//     tile (a z13 tile of central Paris is 17 MB decoded, mostly roads; the copy
//     a few hundred kB).
//
// Geometry and feature ids are copied as they are (the roofs' feature-state is
// keyed by id).
//
//   node scripts/test-lib.mjs lib/landmarks-tiles.test.ts   (offline)
import Pbf from "pbf"
import { VectorTile, type VectorTileFeature, type VectorTileLayer } from "@mapbox/vector-tile"
import vtpbf from "vt-pbf"

/** The field the RoofsLayer reads in Inferred mode. */
export const ROOF_SHAPE_FIELD = "tv_roof_shape"
export const ROOF_INFERRED_FIELD = "tv_roof_inferred"

type Props = Record<string, string | number | boolean>

// Overture's building classes (from OSM's building=*).
const HOUSES = new Set(["house", "detached", "semidetached_house", "terrace", "bungalow", "cabin", "hut", "farm", "villa", "residential_house", "static_caravan"])
const BARNS = new Set(["barn", "farm_auxiliary", "shed", "stable", "cowshed", "sty", "garage", "garages", "boathouse", "allotment_house"])
const CHURCHES = new Set(["church", "chapel", "cathedral", "religious", "temple", "monastery"])
const FLAT_CLASSES = new Set(["industrial", "warehouse", "factory", "retail", "supermarket", "parking", "hangar", "manufacture", "train_station", "transportation", "stadium", "sports_hall", "grandstand", "greenhouse", "roof", "carport", "construction", "bunker", "storage_tank", "silo", "digester", "service", "kiosk", "toilets", "transformer_tower", "water_tower"])
const FLAT_SUBTYPES = new Set(["industrial", "transportation", "military"])
const MIN_AREA_M2 = 15
const MAX_AREA_M2 = 3000

const numberOf = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v
  return typeof n === "number" && Number.isFinite(n) ? n : undefined
}
const truthy = (v: unknown) => v === true || v === "true" || v === 1

/** A guessed roof shape for a building that states none, or null (flat). */
export function inferRoofShape(p: Props, areaM2: number): string | null {
  if (truthy(p.has_parts) || truthy(p.is_underground)) return null
  const height = numberOf(p.height)
  const floors = numberOf(p.num_floors) ?? (height !== undefined ? height / 3 : undefined)
  // Neither: the library draws no roof on a building of unknown height anyway.
  if (floors === undefined || !(floors > 0)) return null
  if (!(areaM2 >= MIN_AREA_M2) || areaM2 > MAX_AREA_M2) return null
  const cls = String(p.class ?? "").toLowerCase()
  const subtype = String(p.subtype ?? "").toLowerCase()
  if (CHURCHES.has(cls)) return "gabled"
  if (HOUSES.has(cls) || BARNS.has(cls) || subtype === "agricultural" || subtype === "outbuilding") return floors <= 4 ? "gabled" : null
  if (FLAT_CLASSES.has(cls) || FLAT_SUBTYPES.has(subtype)) return null
  if (floors >= 10) return null
  if (floors >= 4) return "mansard"
  return "hipped"
}

/** A footprint's area in m² from its tile geometry (rings in tile units). */
export function footprintAreaM2(rings: { x: number; y: number }[][], extent: number, z: number, y: number): number {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)))
  const metresPerUnit = (40075016.686 * Math.cos(lat)) / 2 ** z / extent
  let area = 0
  for (const ring of rings) {
    let a = 0
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j].x * ring[i].y - ring[i].x * ring[j].y
    area += a / 2 // outer rings and holes have opposite signs in MVT
  }
  return Math.abs(area) * metresPerUnit * metresPerUnit
}

type OutFeature = { id: number | undefined; type: 1 | 2 | 3; properties: Props; loadGeometry: () => { x: number; y: number }[][] }
type OutLayer = { name: string; extent: number; version: 2; length: number; feature: (i: number) => OutFeature }

const outLayer = (name: string, extent: number, features: OutFeature[]): OutLayer =>
  ({ name, extent, version: 2, length: features.length, feature: (i) => features[i] })

const copyOf = (f: VectorTileFeature, properties: Props): OutFeature => {
  const geometry = f.loadGeometry()
  return { id: f.id, type: f.type as 1 | 2 | 3, properties, loadGeometry: () => geometry }
}

const encode = (layers: OutLayer[]): Uint8Array => {
  const tile = { layers: Object.fromEntries(layers.filter((l) => l.length).map((l) => [l.name, l])) }
  return vtpbf.fromVectorTileJs(tile as never)
}

const decode = (data: ArrayBuffer | Uint8Array) => new VectorTile(new Pbf(data instanceof Uint8Array ? data : new Uint8Array(data)))

// Fields the Landmarks never read, dropped from the copy (the GERS sources
// list alone is a long JSON string per building).
const DROPPED = new Set(["sources", "names", "version", "source_tags"])

/** A building tile with `tv_roof_shape` on every building that has a stated or inferred roof. */
export function buildingsWithInferredRoofs(data: ArrayBuffer | Uint8Array, z: number, y: number): Uint8Array {
  const vt = decode(data)
  const layers: OutLayer[] = []
  for (const name of Object.keys(vt.layers)) {
    const layer: VectorTileLayer = vt.layers[name]
    const out: OutFeature[] = []
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i)
      const props: Props = {}
      for (const [k, v] of Object.entries(f.properties)) if (!DROPPED.has(k)) props[k] = v
      const geometry = f.loadGeometry()
      const stated = typeof props.roof_shape === "string" && props.roof_shape.trim() !== "" ? props.roof_shape : null
      if (stated) props[ROOF_SHAPE_FIELD] = stated
      else if (name === "building" && f.type === 3) {
        const guess = inferRoofShape(props, footprintAreaM2(geometry, layer.extent, z, y))
        if (guess) { props[ROOF_SHAPE_FIELD] = guess; props[ROOF_INFERRED_FIELD] = true }
      }
      out.push({ id: f.id, type: f.type as 1 | 2 | 3, properties: props, loadGeometry: () => geometry })
    }
    layers.push(outLayer(name, layer.extent, out))
  }
  return encode(layers)
}

/** Overture base-theme kinds the library scatters trees in (forest, wood: Overture's `land` classes). */
const LAND_KINDS = new Set(["forest", "wood"])
const LAND_USE_PARKS = new Set(["park", "garden", "cemetery"])

/** A Protomaps-named tile of an Overture base tile: `pois` (trees), `landuse` (forest, wood, park), `water`. */
export function overtureTreesTile(data: ArrayBuffer | Uint8Array): Uint8Array {
  const vt = decode(data)
  const pois: OutFeature[] = [], landuse: OutFeature[] = [], water: OutFeature[] = []
  let extent = 4096
  const land = vt.layers.land
  if (land) {
    extent = land.extent
    for (let i = 0; i < land.length; i++) {
      const f = land.feature(i)
      const cls = String(f.properties.class ?? "")
      if (f.type === 1 && cls === "tree") pois.push(copyOf(f, { kind: "tree" }))
      else if (f.type === 3 && LAND_KINDS.has(cls)) landuse.push(copyOf(f, { kind: cls }))
    }
  }
  const use = vt.layers.land_use
  if (use) {
    for (let i = 0; i < use.length; i++) {
      const f = use.feature(i)
      // Parks: Overture's `park` subtype (park, village green …), and public gardens and cemeteries.
      const subtype = String(f.properties.subtype ?? ""), cls = String(f.properties.class ?? "")
      if (f.type === 3 && (subtype === "park" || LAND_USE_PARKS.has(cls)) && cls !== "dog_park") landuse.push(copyOf(f, { kind: "park" }))
    }
  }
  const wet = vt.layers.water
  if (wet) {
    for (let i = 0; i < wet.length; i++) {
      const f = wet.feature(i)
      if (f.type === 3) water.push(copyOf(f, { kind: String(f.properties.class ?? "water") }))
    }
  }
  return encode([outLayer("pois", land?.extent ?? extent, pois), outLayer("landuse", land?.extent ?? extent, landuse), outLayer("water", wet?.extent ?? extent, water)])
}
